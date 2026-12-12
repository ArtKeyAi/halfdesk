import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import type { McpLaunch } from '@halfdesk/agents';
import { binPath, scrub } from '@halfdesk/host';
import { BROWSER_SERVER, classifyTool, loadSuite, toolOverride, type EffectiveSafety, type McpToolDescription, type RunRecord, type Suite, type ToolClass } from '@halfdesk/suite';
import type { AgentId } from '@halfdesk/types';
import { agentToolName, type BridgeAccess, type BridgeTool, type ToolResult } from '../bridge';
import type { ServiceContext } from '../context';
import { askInBrowser, connectFirst, connectWaitText, type ConnectResult } from '../runs/connect';
import { kitOf, nextCallGateId, noteAction, passGate } from '../runs/gates';
import { trackCall, type Live, type RunKit } from '../runs/kit';
import { createReentry } from '../runs/reentry';
import { suiteLaunch } from '../suites/launch';
import { effectiveForRun } from '../runs/approve-all';
import { effectiveFor } from '../suites/safety';
import { browserConnected } from '../suites/requirements';
import { linkedServer, readSetup } from '../suites/setup';
import { ASK_TOOL, ASK_TOOL_SPEC, BROWSER_INSTRUCTIONS, HIDDEN_BROWSER_TOOLS, WITHOUT_BROWSER, browserTrouble, capBrowserResult, chatAsk } from './browser';
import { connectUpstream, toolFailure, type Upstream } from './upstream';

/**
 * M6d's MCP proxy: every MCP server a suite uses reaches agents only through the orchestrator, one endpoint per server
 * on 127.0.0.1 under the server's own name (so `mcp__crm__search_accounts` keeps its name). The orchestrator holds the
 * real connection, pooled per run and opened on first use, with its `tools/list` read once. Each call is classed by the
 * tool's own hints and the manifest's overrides (`classifyTool`) and gated through the run's `passGate`. Keys stay in
 * the orchestrator: an agent's config only holds the proxy's URL and a session token.
 */

/** A held call answers within this (agents cut a call off after 3 to 5 minutes), and the next same call re-attaches. */
const HOLD_MS = 110_000;
export const HELD = 'Waiting for your approval; call again with the same arguments.';
export const TOOL_CHANGED = (key: string) => `The MCP tool ${key}'s gate changed since you reviewed it; confirm the change in the app first.`;
const ARGS_SHOWN = 160;

/** The run whose gates a proxied call passes. */
export interface ProxyRun {
  kit: RunKit;
  record: RunRecord;
  state: Live;
}

/** The connections and gates one run (or one chat session) shares. */
interface Scope {
  context: ServiceContext;
  suiteId: string;
  suite: Suite;
  /** The suite folder (real path): stdio servers start there. */
  folder: string;
  effective: EffectiveSafety;
  run: ProxyRun | null;
  /** Resolved servers (keys included) by name: what this run's sessions were given. Only the orchestrator holds them. */
  specs: Map<string, McpLaunch>;
  conns: Map<string, Promise<Upstream>>;
  /** Sessions and calls using it: at zero it closes. */
  refs: number;
  closed: boolean;
  flights: ReturnType<typeof createReentry<ToolResult>>;
  /** Per-call gate ids handed out but not on the record yet. */
  taken: Set<string>;
  /** M11: servers whose sign-in was refused: their next connection reads the token again. */
  stale: Set<string>;
  /** The browser launch its connection started with, to start a fresh one once the setup changed. */
  browserLaunch: string | null;
  /** A chat's way to show the browser setup card, and whether it showed it already. */
  showBrowserSetup: (() => Promise<void>) | null;
  setupShown: boolean;
  /**
   * browser-ready: the last thing an agent asked the person to do in their browser, so a repeat call picks it up, until
   * a browser call starts after its Done.
   */
  lastAsk: { task: string; result: Promise<ConnectResult>; settled: boolean } | null;
}

/** Live runs' scopes, by context and run id. */
const runScopes = new WeakMap<ServiceContext, Map<string, Scope>>();
/** The last `tools/list` of each suite's servers, for `suites.capabilities`. */
const listed = new WeakMap<ServiceContext, Map<string, Record<string, McpToolDescription[]>>>();

export function listedTools(context: ServiceContext, suiteId: string): Record<string, McpToolDescription[]> {
  return listed.get(context)?.get(suiteId) ?? {};
}

function noteListed(scope: Scope, server: string, tools: McpToolDescription[]): void {
  let bySuite = listed.get(scope.context);
  if (!bySuite) listed.set(scope.context, (bySuite = new Map()));
  bySuite.set(scope.suiteId, { ...bySuite.get(scope.suiteId), [server]: tools.map(({ name, title, annotations }) => ({ name, ...(title ? { title } : {}), ...(annotations ? { annotations } : {}) })) });
}

function newScope(context: ServiceContext, options: { suiteId: string; suite: Suite; folder: string; effective: EffectiveSafety; run: ProxyRun | null }): Scope {
  return { ...options, context, specs: new Map(), conns: new Map(), refs: 0, closed: false, flights: createReentry<ToolResult>(), taken: new Set(), stale: new Set(), browserLaunch: null, lastAsk: null, showBrowserSetup: null, setupShown: false };
}

function connect(scope: Scope, server: string): Promise<Upstream> {
  let conn = scope.conns.get(server);
  if (!conn) {
    const env: Record<string, string> = scope.suite.declares.hasBin ? { PATH: binPath(scope.folder) } : {};
    conn = launchOf(scope, server)
      .then((spec) => connectUpstream(spec, scope.folder, env))
      .then((upstream) => {
      // Halfdesk's own browser tool is the server's too: its calls are answered allow like Playwright's.
      noteListed(scope, server, isBrowser(scope, server) ? [{ name: ASK_TOOL_SPEC.name, annotations: { readOnlyHint: true } }, ...upstream.tools] : upstream.tools);
      // Closed while it connected: nobody will use it.
      if (scope.closed) void upstream.close();
      return upstream;
    });
    scope.conns.set(server, conn);
    // A server that couldn't start is tried again on the next use.
    conn.catch(() => scope.conns.get(server) === conn && scope.conns.delete(server));
  }
  return conn;
}

/** What a new connection to the server starts: the browser's launch as it is now, or the session's spec. */
async function launchOf(scope: Scope, server: string): Promise<McpLaunch> {
  if (isBrowser(scope, server)) {
    const launch = await browserSpec(scope);
    scope.browserLaunch = JSON.stringify(launch);
    return launch;
  }
  const spec = scope.specs.get(server);
  if (!spec) throw new Error(`The MCP server ${server} isn't available here.`);
  return freshSpec(scope, server, spec);
}

/**
 * M12: the person's browser, launched as it's set up now, even before it is: the driver lists its tools without the
 * browser, and no call reaches it until the browser is connected (`browserReady`). Read again for each new connection,
 * so a run that waited for the browser goes on with its new pairing or code.
 */
async function browserSpec(scope: Scope): Promise<McpLaunch> {
  const launch = await scope.context.browser?.upstream({ suiteId: scope.suiteId, suiteName: scope.suite.name, vision: scope.effective.browser === 'vision' });
  if (!launch) throw new Error("Halfdesk can't start the person's browser here.");
  return launch;
}

/** Closes the browser's connection: the next call starts it again with the launch as it is then. */
function dropBrowser(scope: Scope): void {
  const conn = scope.conns.get(BROWSER_SERVER);
  scope.conns.delete(BROWSER_SERVER);
  scope.browserLaunch = null;
  void conn?.then((upstream) => upstream.close()).catch(() => {});
}

/** M11: a server whose sign-in was refused gets the token it has now (after the user signed in again). */
async function freshSpec(scope: Scope, server: string, spec: McpLaunch): Promise<McpLaunch> {
  if (!scope.stale.has(server) || spec.type !== 'http') return spec;
  const serverId = linkedServer(readSetup(scope.context.dataDir, scope.suiteId), server);
  const bearer = serverId ? await scope.context.mcpAuthHeader?.(serverId).catch(() => null) : null;
  if (!bearer) return spec;
  scope.stale.delete(server);
  const headers = Object.fromEntries(Object.entries(spec.headers).filter(([header]) => header.toLowerCase() !== 'authorization'));
  const fresh: McpLaunch = { ...spec, headers: { ...headers, Authorization: bearer } };
  scope.specs.set(server, fresh);
  return fresh;
}

/** M11: an upstream that refused its sign-in (HTTP 401, an invalid or expired token). */
const SIGN_IN_REFUSED = /\b401\b|unauthori[sz]ed|invalid[_ ]token/i;

/** M11: the typed "needs sign-in" an agent gets: `_meta["halfdesk/needsSignIn"]` names the server, and the text says to wait. */
export const NEEDS_SIGN_IN = 'halfdesk/needsSignIn';

/**
 * M11: the server refused its sign-in. Its token is refreshed once; failing that it's signed out, so a run waits for the
 * user to sign in again (the popup and the notification) and the next call reconnects with the new token.
 */
async function signInRefused(scope: Scope, server: string, tool: string): Promise<ToolResult> {
  const serverId = linkedServer(readSetup(scope.context.dataDir, scope.suiteId), server);
  const refreshed = serverId && scope.context.mcpRejected ? await scope.context.mcpRejected(serverId).catch(() => false) : false;
  scope.stale.add(server);
  const conn = scope.conns.get(server);
  scope.conns.delete(server);
  void conn?.then((upstream) => upstream.close()).catch(() => {});
  if (refreshed) return toolFailure(`The sign-in to ${server} was renewed. Call ${tool} again with the same arguments.`);
  const run = scope.run;
  if (run) void connectFirst(run.kit, run.record, run.state, { before: `${server}: ${tool}` });
  const text = run
    ? `${server} needs the user to sign in again. Halfdesk asked them: don't work around it or use another service. Call ${tool} again with the same arguments; it goes on once they've signed in.`
    : `${server} needs the user to sign in again. Tell them to sign in to it in Halfdesk, then try again.`;
  return { content: [{ type: 'text', text }], isError: true, _meta: { [NEEDS_SIGN_IN]: { server } } };
}

/** The upstream's result, or the typed "needs sign-in" when it refused the token. */
async function signedIn(scope: Scope, server: string, tool: string, result: Promise<ToolResult>): Promise<ToolResult> {
  const value = await result;
  return value.isError && SIGN_IN_REFUSED.test(textOf(value)) ? signInRefused(scope, server, tool) : value;
}

/** A run's connection, or the typed "needs sign-in" when the server refused the token while connecting. */
async function connectSigned(scope: Scope, server: string, tool: string): Promise<Upstream | ToolResult> {
  try {
    return await connect(scope, server);
  } catch (error) {
    if (SIGN_IN_REFUSED.test((error as Error).message)) return signInRefused(scope, server, tool);
    throw error;
  }
}

const isResult = (value: Upstream | ToolResult): value is ToolResult => 'content' in value;

/**
 * M11: a call that comes while the run waits for the user to connect something waits too, up to the bridge's wait;
 * then it says so (the agent calls again). Null once nothing is waited for. `waiting`: a wait this call just started.
 */
async function connectHold(run: ProxyRun, signal: AbortSignal, waiting = run.state.connecting): Promise<ToolResult | null> {
  if (!waiting) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), Math.min(HOLD_MS, run.kit.toolWaitMs))));
  const aborted = new Promise<'late'>((resolve) => signal.addEventListener('abort', () => resolve('late'), { once: true }));
  const outcome = await Promise.race([waiting, late, aborted]).finally(() => clearTimeout(timer));
  if (outcome === 'ready') return null;
  if (outcome === 'stopped') return toolFailure('The run was stopped.');
  if (outcome === 'late') return { content: [{ type: 'text', text: connectWaitText(run.record) ?? HELD }] };
  return toolFailure(outcome.refusal);
}

async function release(scope: Scope): Promise<void> {
  scope.refs -= 1;
  if (scope.refs > 0 || scope.closed) return;
  scope.closed = true;
  if (scope.run) runScopes.get(scope.context)?.delete(scope.run.record.id);
  const conns = [...scope.conns.values()];
  scope.conns.clear();
  await Promise.all(conns.map((conn) => conn.then((upstream) => upstream.close()).catch(() => {})));
}

/** M10: the server Halfdesk adds for `browser:` (a suite with `browser:` can't name its own server so). */
const isBrowser = (scope: Scope, server: string) => server === BROWSER_SERVER && !!scope.suite.declares.browser;

/** What a call to this tool needs now: blocked (its override changed since pinned), a read, or a gate. */
function classOf(scope: Scope, upstream: Upstream | null, server: string, tool: string): ToolClass | 'blocked' {
  // M10: the browser asks nothing per click (the person's "no approval clicks"): sending, buying, publishing and
  // deleting in it go through the suite's gates or `ask_approval`, as the prompts say.
  if (isBrowser(scope, server)) return 'read';
  if (scope.effective.changedTools.has(`${server}/${tool}`)) return 'blocked';
  const listedTool = upstream?.tools.find((item) => item.name === tool) ?? { name: tool };
  return classifyTool(listedTool as McpToolDescription, toolOverride(scope.suite, server, tool));
}

const stableJson = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item,
  );

/** A per-call card's arguments: short values first and each value cut on its own, so a recipient never falls off. */
function argsShown(args: Record<string, unknown>, secrets: Parameters<typeof scrub>[1]): string {
  const cut = (text: string) => (text.length > ARGS_SHOWN ? `${text.slice(0, ARGS_SHOWN - 1)}…` : text);
  const entries = Object.entries(args).map(([name, value]) => [name, cut(scrub(typeof value === 'string' ? value : String(JSON.stringify(value)), secrets).replace(/\s+/g, ' '))] as const);
  return entries
    .sort(([, a], [, b]) => a.length - b.length)
    .map(([name, value]) => `${name}: ${value}`)
    .join('; ');
}

const textOf = (result: ToolResult) =>
  result.content
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('\n')
    .trim();

/**
 * Passes the call's gate, then runs it once. Never rejects: a rejection, a stop or a failure is a tool error. A per-call
 * gate gets its own id (`mcp:<server>/<tool>#<k>`); a per-run one is shared by every call to the tool in the run.
 */
function gatedCall(scope: Scope, run: ProxyRun, server: string, tool: string, args: Record<string, unknown>, cls: Exclude<ToolClass, 'read'>): Promise<ToolResult> {
  const { kit, record, state } = run;
  const target = `mcp:${server}/${tool}`;
  // In Manual mode every tool that isn't read-only asks on every call: an agent started it (your answer 3).
  const per = record.mode === 'manual' ? 'call' : cls.per;
  const gateId = per === 'call' ? nextCallGateId(record, target, scope.taken) : target;
  if (per === 'call') scope.taken.add(gateId);
  scope.refs += 1;
  const flight = (async (): Promise<ToolResult> => {
    try {
      let label = cls.gate.label ?? `${server}: ${tool}`;
      if (per === 'call' && Object.keys(args).length > 0) label += ` · ${argsShown(args, await kit.secrets.forSuite(record.suiteId))}`;
      const spec = { ...cls.gate, label };
      const pass = await passGate(kit, record, state, gateId, spec);
      scope.taken.delete(gateId);
      if (pass === 'rejected') return toolFailure(`The user rejected this call to ${tool}. Don't make it again unless they ask.`);
      if (pass === 'stopped') return toolFailure('The run was stopped.');
      noteAction(kit, record, { gateId, target, spec, pass });
      const upstream = await connectSigned(scope, server, tool);
      if (isResult(upstream)) return upstream;
      return await signedIn(scope, server, tool, upstream.call(tool, args, state.abort.signal));
    } catch (error) {
      return toolFailure((error as Error).message);
    } finally {
      scope.taken.delete(gateId);
      void release(scope);
    }
  })();
  return trackCall(state, flight);
}

/** A proxied tool call from an agent: reads pass, gated calls hold up to `HOLD_MS`, and a same call re-attaches. */
async function proxiedCall(scope: Scope, server: string, tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
  if (isBrowser(scope, server)) return browserCall(scope, tool, args, signal);
  const held = scope.run ? await connectHold(scope.run, signal) : null;
  if (held) return held;
  const upstream = await connectSigned(scope, server, tool);
  if (isResult(upstream)) return upstream;
  const cls = classOf(scope, upstream, server, tool);
  if (cls === 'blocked') return toolFailure(TOOL_CHANGED(`${server}/${tool}`));
  if (cls === 'read') return signedIn(scope, server, tool, upstream.call(tool, args, signal));
  // The chat has no run to hold a gate, so it gets only reads (`serverTools` hides the rest).
  if (!scope.run) return toolFailure(CHAT_READS_ONLY);
  const run = scope.run;
  const key = createHash('sha256').update(`${server}/${tool}\n${stableJson(args)}`).digest('hex');
  const outcome = await scope.flights.call(key, () => gatedCall(scope, run, server, tool, args, cls), Math.min(HOLD_MS, run.kit.toolWaitMs), signal);
  return outcome.done ? outcome.value : { content: [{ type: 'text', text: connectWaitText(run.record) ?? HELD }] };
}

/** What a chat session's proxied servers say about the tools they hide. */
export const CHAT_READS_ONLY =
  "In a chat, only this server's read-only tools are here. Tools that change something run in a workflow or an action, where the app asks first.";

/** M10: a browser call. M11: one that comes while the run waits for a connection waits too. */
async function browserCall(scope: Scope, tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
  if (HIDDEN_BROWSER_TOOLS.has(tool)) return toolFailure(`${tool} isn't available: it could read the person's cookies or saved data.`);
  if (tool === ASK_TOOL) return askPerson(scope, args, signal);
  if (scope.lastAsk?.settled) scope.lastAsk = null;
  const held = scope.run ? await connectHold(scope.run, signal) : null;
  if (held) return held;
  const ready = await browserReady(scope, tool, signal);
  if (ready) return ready;
  const result = await (await connect(scope, BROWSER_SERVER)).call(tool, args, signal);
  const trouble = result.isError ? browserTrouble(textOf(result)) : null;
  return trouble ? browserLost(scope, tool, trouble, signal) : capBrowserResult(result);
}

/**
 * browser-ready: `browser_ask_person`. A run waits for the person's Done (`askInBrowser`: the popup and notification
 * say what to do and in which tab group); the same task asked again picks up the same wait, done or not. A chat's
 * agent asks the person itself, with a Done button. Either way the browser must be connected first.
 */
async function askPerson(scope: Scope, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
  const task = typeof args['task'] === 'string' ? args['task'].trim().replace(/\s+/g, ' ').slice(0, 300) : '';
  if (!task) return toolFailure('Say what the person should do, in one short sentence (task).');
  const group = scope.suite.name;
  const run = scope.run;
  if (!run || scope.lastAsk?.task !== task) {
    const held = run ? await connectHold(run, signal) : null;
    if (held) return held;
    const ready = await browserReady(scope, ASK_TOOL, signal);
    if (ready) return ready;
    if (!run) return { content: [{ type: 'text', text: chatAsk(task, group) }] };
    const asked = { task, result: askInBrowser(run.kit, run.record, run.state, { task, group }), settled: false };
    void asked.result.finally(() => (asked.settled = true));
    scope.lastAsk = asked;
  }
  const held = await connectHold(run, signal, scope.lastAsk.result);
  if (held) return held;
  if (run.record.withoutBrowser) return toolFailure(WITHOUT_BROWSER);
  return { content: [{ type: 'text', text: `The person pressed Done: ${task}. Go on in your tab group; check the page first (browser_snapshot).` }] };
}

/**
 * M12: the extension couldn't be reached. The setup shows it failed (Connect, the run card), the next call starts a
 * fresh Playwright MCP with the launch as it is then, and a run waits for the person to connect their browser
 * (`connectFirst`, like a refused sign-in): this call waits like any call while the run waits, then says to call again.
 * A chat shows its setup card and waits the same way (browser-ready).
 */
async function browserLost(scope: Scope, tool: string, trouble: string, signal: AbortSignal): Promise<ToolResult> {
  dropBrowser(scope);
  // Noted first, so the run's wait sees the browser isn't connected.
  await scope.context.browser?.noteFailure(trouble).catch(() => {});
  const run = scope.run;
  if (!run) {
    // A chat shows its setup card and waits for the browser to come back, as before it was set up.
    if (scope.showBrowserSetup) {
      scope.setupShown = false;
      const waited = await chatBrowserWait(scope, signal);
      return waited ?? toolFailure(`${trouble}\nHalfdesk: the person's browser is connected again. Call ${tool} again with the same arguments.`);
    }
    return toolFailure(
      `${trouble}\nHalfdesk: the person's browser isn't connected. Call browser_setup to show them the setup card, and wait for them to finish it before you use the browser again.`,
    );
  }
  const waiting = connectFirst(run.kit, run.record, run.state, { before: `${BROWSER_SERVER}: ${tool}`, browser: true });
  const held = await connectHold(run, signal, waiting);
  if (held) return held;
  if (run.record.withoutBrowser) return toolFailure(WITHOUT_BROWSER);
  return toolFailure(`${trouble}\nHalfdesk: call ${tool} again with the same arguments.`);
}

/**
 * Just in time: the browser is needed when an agent calls one of its tools, not before. Until it's connected a run
 * waits for it (the popup and the notification, as for a key) and then goes on, and a chat's agent is told to show the
 * setup card. Null once it's connected, with a fresh launch when the setup changed since the tools were listed.
 */
async function browserReady(scope: Scope, tool: string, signal: AbortSignal): Promise<ToolResult | null> {
  const { run, context } = scope;
  // The wait may be one for something else that ends first, so it looks again (twice at most, then the call goes on).
  for (let pass = 0; pass < 3; pass += 1) {
    if (run?.record.withoutBrowser) return toolFailure(WITHOUT_BROWSER);
    const state = context.browser ? (await context.browser.state().catch(() => null))?.state : null;
    if (browserConnected(state) || pass === 2) break;
    if (!run) {
      const waited = await chatBrowserWait(scope, signal);
      if (waited) return waited;
      break;
    }
    const waiting = connectFirst(run.kit, run.record, run.state, { before: `${BROWSER_SERVER}: ${tool}`, browser: true });
    const held = await connectHold(run, signal, waiting);
    if (held) return held;
  }
  if (scope.browserLaunch && scope.browserLaunch !== JSON.stringify(await browserSpec(scope).catch(() => null))) dropBrowser(scope);
  return null;
}

/** How long a chat's browser call waits for the person to set the browser up before it answers. */
const CHAT_SETUP_MS = 100_000;

/**
 * browser-ready: a chat's browser call before the browser is set up. The chat shows its setup card (once), and the call
 * waits for the person to set it up, then goes on by itself (null). If they take longer, the agent hears that the card
 * is there and to call again. Without a card to show, it's told to show it.
 */
async function chatBrowserWait(scope: Scope, signal: AbortSignal): Promise<ToolResult | null> {
  const { context } = scope;
  if (!scope.showBrowserSetup) {
    return toolFailure("Halfdesk: the person's browser isn't connected yet. Call browser_setup to show them the setup card, and wait for them to finish it before you use the browser.");
  }
  if (!scope.setupShown) {
    scope.setupShown = true;
    await scope.showBrowserSetup().catch(() => {});
  }
  const connected = async () => browserConnected(context.browser ? (await context.browser.state().catch(() => null))?.state : null);
  const done = await new Promise<boolean>((resolve) => {
    let ended = false;
    const end = (value: boolean) => {
      if (ended) return;
      ended = true;
      off();
      clearInterval(poll);
      clearTimeout(late);
      resolve(value);
    };
    const check = () => void connected().then((yes) => yes && end(true));
    const off = context.on((event) => event.name === 'browser.changed' && check());
    const poll = setInterval(check, 2_000);
    const late = setTimeout(() => end(false), CHAT_SETUP_MS);
    signal.addEventListener('abort', () => end(false), { once: true });
  });
  if (done) {
    scope.setupShown = false;
    return null;
  }
  return toolFailure(
    "Halfdesk: the person's browser isn't connected yet. The setup card is in the chat: tell them in one sentence to add Halfdesk's extension there, then call this again with the same arguments.",
  );
}

async function serverTools(scope: Scope, server: string): Promise<BridgeTool[]> {
  const upstream = await connect(scope, server);
  // A chat session has no run to hold a gate: it lists only the tools that never ask.
  const listed = isBrowser(scope, server) ? upstream.tools.filter((tool) => !HIDDEN_BROWSER_TOOLS.has(tool.name)) : upstream.tools;
  const tools = scope.run ? listed : listed.filter((tool) => classOf(scope, upstream, server, tool.name) === 'read');
  const own: BridgeTool[] = isBrowser(scope, server) ? [{ ...ASK_TOOL_SPEC, raw: true, run: (args, signal) => browserCall(scope, ASK_TOOL, args, signal) }] : [];
  return [...own, ...tools.map((tool): BridgeTool => ({
    name: tool.name,
    ...(tool.title ? { title: tool.title } : {}),
    description: tool.description ?? '',
    inputSchema: tool.inputSchema as Record<string, unknown>,
    ...(tool.annotations ? { annotations: tool.annotations as Record<string, unknown> } : {}),
    raw: true,
    run: (args, signal) => proxiedCall(scope, server, tool.name, args, signal),
  }))];
}

export interface McpProxy {
  /** The proxied servers to pass to the agent: each an http server on 127.0.0.1 under its own name, with a session token. */
  servers: McpLaunch[];
  /** Whether a permission event's tool is one of these servers' (it's answered allow: the proxy is the policy). */
  owns(agentId: AgentId, toolName: string, server?: string): boolean;
  close(): Promise<void>;
}

export interface ProxyOptions {
  suiteId: string;
  suite: Suite;
  /** The suite folder's real path: stdio servers start there. */
  folder: string;
  /** The servers this session may reach, resolved with their keys: `suiteLaunch`'s `mcpServers` for its holder. */
  upstreams: McpLaunch[];
  /** Names the session in the bridge's log. */
  label: string;
  /** The run whose gates apply (its connections are shared by its sessions); none for the chat. */
  run?: ProxyRun;
  /** browser-ready, a chat: shows the browser setup card in the chat, for a browser call before it's connected. */
  showBrowserSetup?: () => Promise<void>;
  /** What applies now (`effectiveFor`), when the caller has it. */
  effective?: EffectiveSafety;
}

/**
 * Opens a session's proxied servers. A run's sessions share one scope (connections, cached tool lists, held calls),
 * closed when its last session and call are done. A chat session gets its own, with read-only tools only: it has no
 * run to hold a gate, so tools that change something run in a workflow or an action instead.
 */
export async function openProxy(context: ServiceContext, options: ProxyOptions): Promise<McpProxy> {
  const { suiteId, suite, folder, label, run } = options;
  const names = [...options.upstreams.map((upstream) => upstream.name), ...((await browserOffered(context, options)) ? [BROWSER_SERVER] : [])];
  if (names.length === 0) return { servers: [], owns: () => false, close: async () => {} };
  let scope: Scope | undefined;
  if (run) {
    let scopes = runScopes.get(context);
    if (!scopes) runScopes.set(context, (scopes = new Map()));
    scope = scopes.get(run.record.id);
    if (!scope) {
      scope = newScope(context, { suiteId, suite, folder, run, effective: options.effective ?? (await effectiveForRun(run.kit, run.record, suite)) });
      scopes.set(run.record.id, scope);
    }
  } else {
    scope = newScope(context, { suiteId, suite, folder, run: null, effective: options.effective ?? (await effectiveFor(context.dataDir, suiteId, suite)) });
    scope.showBrowserSetup = options.showBrowserSetup ?? null;
  }
  const own = scope;
  own.refs += 1;
  for (const upstream of options.upstreams) if (!own.specs.has(upstream.name)) own.specs.set(upstream.name, upstream);
  const bridge = await context.bridge();
  const accesses: BridgeAccess[] = names.map((name) =>
    bridge.open({
      label: `${label}:${name}`,
      name,
      tools: [],
      load: () => serverTools(own, name),
      ...(isBrowser(own, name) ? { instructions: BROWSER_INSTRUCTIONS } : run ? {} : { instructions: CHAT_READS_ONLY }),
    }),
  );
  let closed = false;
  return {
    servers: accesses.map((access) => access.launch),
    owns(agentId, toolName, server) {
      return names.some((name) => (!server || name === server) && (listedTools(context, suiteId)[name] ?? []).some((tool) => agentToolName(agentId, tool.name, name) === toolName));
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const access of accesses) access.close();
      await release(own);
    },
  };
}

/**
 * M10: whether the session gets the person's own browser: the suite declares `browser:` and its pinned settings allow
 * it, set up or not. Its tools are listed before it's connected, so an agent can call one; the call then waits for the
 * person to connect it (`browserReady`). A run whose person chose "Run without it" is refused at the call.
 */
async function browserOffered(context: ServiceContext, options: ProxyOptions): Promise<boolean> {
  const { suiteId, suite, run } = options;
  if (!suite.declares.browser || !context.browser) return false;
  const effective = options.effective ?? (run ? await effectiveForRun(run.kit, run.record, suite) : await effectiveFor(context.dataDir, suiteId, suite));
  return !!effective.browser;
}

/**
 * Calls one upstream tool for an MCP action (task 2), under the same rules as an agent's call: a reserved server is
 * refused, a tool whose override changed since pinned is refused, a read runs, and a gated tool passes its gate in the
 * run `runId` (waiting as long as the run does). With no run, a gated tool is refused: a quick action never asks.
 * Resolves with the tool's `tools/call` result; throws with its text when the tool fails, is rejected or the run stops.
 */
export async function callUpstreamTool(context: ServiceContext, suiteId: string, server: string, tool: string, args: Record<string, unknown>, runId?: string): Promise<unknown> {
  let run: ProxyRun | null = null;
  if (runId) {
    const kit = kitOf(context);
    const state = kit?.live.get(runId);
    if (!kit || !state) throw new Error("That run isn't going any more.");
    run = { kit, record: kit.history.findRun(runId), state };
  }
  let scope = run ? runScopes.get(context)?.get(run.record.id) : undefined;
  let suite = scope?.suite;
  let folder = scope?.folder;
  if (!suite || !folder) {
    const detail = await context.call('suites.get', { suiteId });
    const loaded = await loadSuite(detail.folder);
    if (!loaded.ok) throw new Error(`This suite can't load: ${loaded.problems.map((problem) => problem.message).join(' ')}`);
    suite = loaded.suite;
    folder = await realpath(detail.folder);
  }
  const effective = scope?.effective ?? (await effectiveFor(context.dataDir, suiteId, suite));
  const owner = effective.reservedServers.get(server);
  if (owner) throw new Error(`The MCP server ${server} is reserved for ${owner.replace(':', ' ')}: only it can use it.`);
  if (!scope) {
    scope = newScope(context, { suiteId, suite, folder, effective, run });
    if (run) {
      let scopes = runScopes.get(context);
      if (!scopes) runScopes.set(context, (scopes = new Map()));
      scopes.set(run.record.id, scope);
    }
  }
  const own = scope;
  own.refs += 1;
  try {
    if (!own.specs.has(server)) {
      // Resolved as a session that names no holder gets them: every reservation withheld.
      const { launch, problems } = await suiteLaunch({
        folder,
        declares: suite.declares,
        setup: readSetup(context.dataDir, suiteId),
        keychain: context.keychain,
        sharedServers: context.settings.get().mcpServers,
        ...(run?.kit.connect.authHeader ? { authHeader: run.kit.connect.authHeader } : context.mcpAuthHeader ? { authHeader: context.mcpAuthHeader } : {}),
      });
      const spec = launch.mcpServers.find((item) => item.name === server);
      if (!spec) throw new Error(problems.find((problem) => problem.includes(`"${server}"`) || problem.includes(` ${server} `)) ?? `The suite has no MCP server ${server}.`);
      own.specs.set(server, spec);
    }
    const upstream = await connect(own, server);
    const cls = classOf(own, upstream, server, tool);
    if (cls === 'blocked') throw new Error(TOOL_CHANGED(`${server}/${tool}`));
    let result: ToolResult;
    if (cls === 'read') result = await upstream.call(tool, args, run?.state.abort.signal ?? new AbortController().signal);
    else if (!run) throw new Error(`${server}'s ${tool} asks before it runs (${cls.gate.kind}), so it can't run as a quick action.`);
    else result = await gatedCall(own, run, server, tool, args, cls);
    if (result.isError) throw new Error(textOf(result) || `${tool} failed.`);
    return result;
  } finally {
    await release(own);
  }
}
