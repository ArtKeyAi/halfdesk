import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { Readable, Writable } from 'node:stream';
import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientConnection,
  type McpServer,
  type RequestPermissionResponse,
} from '@agentclientprotocol/sdk';
import type { AgentEvent, AgentId, PermissionMode, RequestAnswer } from '@halfdesk/types';
import type { AgentSession, McpLaunch, SessionOptions } from '../adapter';
import { createEmitter } from '../emitter';
import { readImages } from '../images';
import { readLines, spawnAgent, startTimeout, stopChild } from '../process';
import { configShows, modelWrites, readConfig } from './models';
import { autoAllows } from './modes';
import { createTranslator, promptContent, promptFailure, turnEndEvents, type PermissionAsk } from './translate';

/** One ACP agent: how to launch it for a mode. Everything else about the protocol is shared. */
export interface AcpAgent {
  id: AgentId;
  name: string;
  /** What starts it in a terminal, for the advice when it doesn't start. */
  command: string;
  /** Writes any app-owned files a launch needs, and returns its arguments and environment. */
  launch(mode: PermissionMode, env: Record<string, string>): Promise<{ args: string[]; env: Record<string, string> }>;
  /** True when one process can serve both modes (the same settings profile). */
  sameProcess(a: PermissionMode, b: PermissionMode): boolean;
  /** The agent's own session mode for one of ours. */
  sessionMode(mode: PermissionMode): string;
  /** The message for a failed `session/new`, such as "not signed in". */
  explainStartError(message: string): string;
}

export interface AcpSession extends AgentSession {
  /** The `session/new` or `session/resume` reply, for models and plan details. */
  readonly reply: unknown;
}

const START_TIMEOUT_MS = 60_000;
const TURN_STOP_TIMEOUT_MS = 20_000;
const CLOSE_GRACE_MS = 3_000;

interface Running {
  child: ChildProcessWithoutNullStreams;
  connection: ClientConnection;
  exited: Promise<number | null>;
  stderr: () => string;
  /** Set when the app ends this process on purpose to replace it. */
  replaced: boolean;
  /** Whether the agent said at `initialize` that it takes images in a prompt. */
  images: boolean;
}

interface Pending {
  ask: PermissionAsk;
  resolve: (response: RequestPermissionResponse) => void;
}

interface Turn {
  ended: boolean;
  done: Promise<void>;
  finish: () => void;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]);
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const cancelled: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };
const selected = (optionId: string): RequestPermissionResponse => ({ outcome: { outcome: 'selected', optionId } });

export function toAcpServers(servers: McpLaunch[] = []): McpServer[] {
  return servers.map((server) =>
    server.type === 'stdio'
      ? { name: server.name, command: server.command, args: server.args, env: Object.entries(server.env).map(([name, value]) => ({ name, value })) }
      : { type: 'http', name: server.name, url: server.url, headers: Object.entries(server.headers).map(([name, value]) => ({ name, value })) },
  );
}

/** Starts an ACP agent, opens or resumes a session, and sets its model and mode. Rejects if any step fails. */
export async function startAcpSession(file: string, agent: AcpAgent, options: SessionOptions): Promise<AcpSession> {
  // The folder's final path: inside a packaged (MSIX) app, AppData is redirected, and agy resolves file paths
  // to the redirected location. Given the unresolved folder, agy didn't treat its own files as inside it, and
  // strict stopped asking before in-folder edits.
  const cwd = await realpath(options.cwd).catch(() => options.cwd);
  const emitter = createEmitter<AgentEvent>();
  const mcpServers = toAcpServers(options.mcpServers);
  const translator = createTranslator(agent, cwd, mcpServers.map((server) => server.name));
  const pending = new Map<string, Pending>();
  // Events wait here until the caller subscribes, so nothing is emitted before `start` resolves.
  let queue: AgentEvent[] | null = [];
  let mode = options.mode;
  let sessionId: string | null = null;
  let reply: unknown = null;
  let hadTurn = false;
  let turn: Turn | null = null;
  let current: Running | null = null;
  /** The newest process, even one still starting, so a failed or timed-out start can end it. */
  let latest: Running | null = null;
  let switching: Promise<void> | null = null;
  let closing: Promise<void> | null = null;
  let finished = false;
  let markFinished!: () => void;
  const whenFinished = new Promise<void>((resolve) => (markFinished = resolve));

  const emit = (event: AgentEvent) => {
    if (finished) return;
    if (queue) queue.push(event);
    else emitter.emit(event);
  };

  function cancelPending(): void {
    for (const [requestId, request] of pending) {
      pending.delete(requestId);
      request.resolve(cancelled);
      emit({ type: 'requestCancelled', requestId });
    }
  }

  function endTurn(events: AgentEvent[]): void {
    const active = turn;
    if (!active || active.ended) return;
    active.ended = true;
    cancelPending();
    for (const event of events) emit(event);
    turn = null;
    active.finish();
  }

  /** The last step of a session: nothing is emitted after `exit`. */
  function finish(code: number | null, reason: string): void {
    if (finished) return;
    endTurn([{ type: 'turnEnd', status: 'failed', error: reason }]);
    cancelPending();
    emit({ type: 'exit', code });
    finished = true;
    markFinished();
  }

  async function onPermission(params: unknown, signal: AbortSignal): Promise<RequestPermissionResponse> {
    const ask = translator.permission(params);
    if (!ask) {
      emit({ type: 'error', message: `${agent.name} sent a permission request the app couldn't read, so it was refused.` });
      return cancelled;
    }
    if (ask.allowOptionId && autoAllows(mode, ask, cwd)) return selected(ask.allowOptionId);
    const requestId = randomUUID();
    return new Promise<RequestPermissionResponse>((resolve) => {
      pending.set(requestId, { ask, resolve });
      signal.addEventListener('abort', () => {
        if (!pending.delete(requestId)) return;
        resolve(cancelled);
        emit({ type: 'requestCancelled', requestId });
      });
      emit({ type: 'permission', requestId, toolName: ask.toolName, kind: ask.kind, title: ask.title, detail: ask.detail, paths: ask.paths });
    });
  }

  async function launch(launchMode: PermissionMode): Promise<Running> {
    const { args, env } = await agent.launch(launchMode, options.env ?? {});
    const child = spawnAgent(file, args, { cwd, env });
    // A write racing the process's exit fails with EPIPE; the exit itself is reported once, below.
    child.stdin.on('error', () => {});
    let stderrTail = '';
    readLines(child.stderr, (line) => {
      stderrTail = `${stderrTail}\n${line}`.slice(-1_000);
    });
    const app = client({ name: 'halfdesk' })
      .onNotification(methods.client.session.update, (raw: unknown) => raw, ({ params }) => {
        for (const event of translator.update(params)) emit(event);
      })
      .onRequest(methods.client.session.requestPermission, (raw: unknown) => raw, ({ params, signal }) => onPermission(params, signal));
    const connection = app.connect(
      ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>),
    );
    const running: Running = {
      child,
      connection,
      replaced: false,
      images: false,
      stderr: () => stderrTail.trim(),
      exited: new Promise((resolve) => child.once('close', (code) => resolve(code))),
    };
    latest = running;
    void running.exited.then((code) => {
      connection.close();
      if (running.replaced || running !== current) return;
      finish(code, running.stderr() || `${agent.name} stopped (exit code ${code}).`);
    });

    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    const exitedEarly = running.exited.then((code) =>
      Promise.reject(new Error(running.stderr() || `${agent.name} exited at start (exit code ${code}).`)),
    );
    exitedEarly.catch(() => {});
    const init = await Promise.race([
      connection.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        // The client serves no files or terminals: agy ignores them, and gating happens through permissions.
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'halfdesk', version: '0.1.0' },
      }),
      exitedEarly,
    ]);
    running.images = init.agentCapabilities?.promptCapabilities?.image === true;
    return running;
  }

  /** Opens a new session (or resumes `resumeId`) on `running`, then sets the model and mode. */
  async function open(running: Running, resumeId: string | null): Promise<void> {
    const agentApi = running.connection.agent;
    try {
      reply = resumeId
        ? await agentApi.request(methods.agent.session.resume, { sessionId: resumeId, cwd, mcpServers })
        : await agentApi.request(methods.agent.session.new, { cwd, mcpServers });
    } catch (error) {
      throw new Error(agent.explainStartError(errorText(error)));
    }
    sessionId = resumeId ?? (reply as { sessionId: string }).sessionId;
    // A new or resumed session starts on the agent's default model and mode, so both are set every time.
    if (options.model) {
      const writes = modelWrites(readConfig((reply as { configOptions?: unknown }).configOptions), options.model, options.effort);
      const at = options.effort ? ` at ${options.effort} thinking` : '';
      if (!writes) throw new Error(`${agent.name} doesn't offer the model ${options.model}${at}.`);
      let config: unknown = null;
      for (const write of writes) {
        const result = await agentApi.request(methods.agent.session.setConfigOption, { sessionId, ...write });
        config = result.configOptions;
      }
      if (!configShows(readConfig(config), writes)) throw new Error(`${agent.name} didn't switch to the model ${options.model}.`);
    }
    await agentApi.request(methods.agent.session.setMode, { sessionId, modeId: agent.sessionMode(mode) });
  }

  const startedModel = () => options.model ?? (reply as { models?: { currentModelId?: string } } | null)?.models?.currentModelId ?? null;

  try {
    current = await withTimeout(launch(mode), START_TIMEOUT_MS, startTimeout(agent.name, START_TIMEOUT_MS, agent.command).message);
    await withTimeout(open(current, options.resumeId ?? null), START_TIMEOUT_MS, `${agent.name} didn't open a session in time.`);
  } catch (error) {
    const started = latest as Running | null;
    if (started) {
      started.replaced = true;
      await stopChild(started.child, 0);
    }
    throw error;
  }
  hadTurn = Boolean(options.resumeId);
  emit({ type: 'started', sessionId, model: startedModel() });

  function live(): Running {
    if (finished || closing || !current) throw new Error(`${agent.name} has exited.`);
    return current;
  }

  /** Replaces the process with one for `next`'s settings profile, and picks the session up there. */
  async function relaunch(next: PermissionMode): Promise<void> {
    const old = live();
    old.replaced = true;
    await stopChild(old.child, CLOSE_GRACE_MS);
    await old.exited;
    mode = next;
    try {
      current = await withTimeout(launch(next), START_TIMEOUT_MS, startTimeout(agent.name, START_TIMEOUT_MS, agent.command).message);
      // A session with no turn yet isn't stored, so it can't be resumed: open a fresh one instead.
      await withTimeout(open(current, hadTurn ? sessionId : null), START_TIMEOUT_MS, `${agent.name} didn't reopen the session in time.`);
      if (!hadTurn) emit({ type: 'started', sessionId, model: startedModel() });
    } catch (error) {
      const failed = latest as Running | null;
      if (failed && failed !== old) {
        failed.replaced = true;
        await stopChild(failed.child, 0);
      }
      emit({ type: 'error', message: errorText(error) });
      finish(null, errorText(error));
      throw error;
    }
  }

  async function interrupt(): Promise<void> {
    const active = turn;
    if (!active || finished || !current || !sessionId) return;
    await current.connection.agent.notify(methods.agent.session.cancel, { sessionId }).catch(() => {});
    cancelPending();
    await withTimeout(active.done, TURN_STOP_TIMEOUT_MS, `${agent.name} didn't stop the turn in time.`);
  }

  const session: AcpSession = {
    agentId: agent.id,
    get sessionId() {
      return sessionId;
    },
    get reply() {
      return reply;
    },

    onEvent(listener) {
      const off = emitter.on(listener);
      if (queue) {
        const waiting = queue;
        queue = null;
        for (const event of waiting) emitter.emit(event);
      }
      return off;
    },

    async prompt(text, images = []) {
      const read = images.length ? await readImages(images) : [];
      if (switching) await switching;
      const running = live();
      if (turn) throw new Error(`${agent.name} is still working on the last message.`);
      let finishTurn!: () => void;
      const done = new Promise<void>((resolve) => (finishTurn = resolve));
      const active: Turn = { ended: false, done, finish: finishTurn };
      turn = active;
      hadTurn = true;
      try {
        const result = await running.connection.agent.request(methods.agent.session.prompt, {
          sessionId: sessionId ?? '',
          prompt: promptContent(text, read, running.images),
        });
        endTurn(turnEndEvents(result));
      } catch (error) {
        endTurn([{ type: 'turnEnd', status: 'failed', error: promptFailure(errorText(error)) }]);
      }
      await done;
    },

    async answer(requestId, answer: RequestAnswer) {
      const request = pending.get(requestId);
      if (!request) throw new Error('That request is no longer open.');
      if (answer.type !== 'permission') throw new Error(`${agent.name} didn't ask a question.`);
      pending.delete(requestId);
      const optionId = answer.decision === 'allow' ? request.ask.allowOptionId : request.ask.rejectOptionId;
      if (answer.decision === 'deny') translator.decline(request.ask.toolCallId);
      request.resolve(optionId ? selected(optionId) : cancelled);
    },

    async setMode(next) {
      if (switching) await switching;
      const running = live();
      if (next === mode) return;
      if (agent.sameProcess(mode, next)) {
        if (agent.sessionMode(next) !== agent.sessionMode(mode) && sessionId) {
          await running.connection.agent.request(methods.agent.session.setMode, { sessionId, modeId: agent.sessionMode(next) });
        }
        mode = next;
        return;
      }
      if (turn) throw new Error(`Wait for the turn to end before switching ${agent.name} to or from Auto.`);
      switching = relaunch(next).finally(() => {
        switching = null;
      });
      await switching;
    },

    interrupt,

    close() {
      closing ??= (async () => {
        await switching?.catch(() => {});
        await interrupt().catch(() => {});
        const running = current;
        if (running && !finished) {
          await stopChild(running.child, CLOSE_GRACE_MS);
          await running.exited;
        }
        await whenFinished;
      })();
      return closing;
    },
  };
  return session;
}
