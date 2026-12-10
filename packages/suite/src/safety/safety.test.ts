import type { AgentPolicy, GateSpec, SuiteDeclares, SuiteMcpServer } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import type { AgentFile, Suite, SuiteAction } from '../load';
import { gateFor, mergeGates, targetKey } from './gates';
import { capabilities } from './capabilities';
import { effectiveSafety, reservedServerFiles, safetyChanges, safetySettings } from './pinned';
import { reservations, withheldFor } from './reserve';
import { classifyTool } from './tools';

const gate = (kind: GateSpec['kind'], label: string | null = null, amount?: number): GateSpec => ({
  kind,
  label,
  cost: amount === undefined ? null : { amount, currency: 'USD', per: null },
});

const agentFile = (name: string): AgentFile => ({ name, file: `agents/${name}.md`, description: null, tier: null, body: '', hash: name });

const action = (name: string, extra: Partial<SuiteAction> = {}): SuiteAction => ({
  name,
  title: name,
  description: null,
  kind: 'script',
  run: `helpers/${name}.mjs`,
  args: [],
  mcp: null,
  inputs: [],
  quick: false,
  gate: null,
  keys: [],
  needs: [],
  timeoutSeconds: 600,
  hash: `hash-${name}`,
  ...extra,
});

function suiteOf(parts: { policies?: AgentPolicy[]; actions?: SuiteAction[]; domains?: string[]; servers?: SuiteMcpServer[]; browser?: { vision: boolean } }): Suite {
  return {
    folder: '.',
    name: 'Test',
    description: null,
    hasManifest: true,
    inputs: [],
    agents: ['writer', 'editor', 'publisher', 'outreach'].map(agentFile),
    rules: null,
    version: null,
    declares: {
      domains: (parts.domains ?? []).map((host) => ({ host, why: null })),
      mcpServers: parts.servers ?? [],
      ...(parts.browser ? { browser: { why: null, ...parts.browser } } : {}),
    } as unknown as SuiteDeclares,
    workflows: [],
    agentPolicies: parts.policies ?? [],
    actions: parts.actions ?? [],
    collections: [],
    bundles: [],
    outputs: [],
    mcp: [],
  };
}

const policy = (agent: string, extra: Partial<AgentPolicy> = {}): AgentPolicy => ({ agent, gate: null, tier: null, locks: [], keys: [], mcp: [], ...extra });

describe('gateFor: gates follow subagents and actions (M6d: from agents: and actions: only)', () => {
  const suite = suiteOf({
    policies: [policy('outreach', { gate: gate('approval', 'Check the pitch') })],
    actions: [action('check'), action('publish', { gate: gate('publish', 'Post it', 0.2) })],
  });

  it.each([
    ['an agent with no gate', { kind: 'agent', name: 'writer' }, null],
    ['an agents: policy gate', { kind: 'agent', name: 'outreach' }, gate('approval', 'Check the pitch')],
    ['an ungated action', { kind: 'action', name: 'check' }, null],
    ['a gated action', { kind: 'action', name: 'publish' }, gate('publish', 'Post it', 0.2)],
  ] as const)('%s', (_name, target, expected) => {
    expect(gateFor(suite, target)).toEqual(expected);
  });

  it('keys a target by its kind and name', () => {
    expect([targetKey({ kind: 'agent', name: 'writer' }), targetKey({ kind: 'action', name: 'publish' })]).toEqual(['agent:writer', 'action:publish']);
  });

  it('merges to the strictest kind, every label and the largest cost', () => {
    expect(mergeGates([gate('approval', 'Look'), gate('send', 'Send', 0.05), gate('publish', null, 0.3)])).toEqual({
      kind: 'send',
      label: 'Look; Send',
      cost: { amount: 0.3, currency: 'USD', per: null },
    });
  });
});

describe('reservations', () => {
  const suite = suiteOf({
    policies: [policy('publisher', { gate: gate('publish'), mcp: ['blog'], keys: ['BLOG_KEY'] })],
    actions: [action('send', { gate: gate('send'), keys: ['SINK_TOKEN'] })],
  });
  const reserved = reservations(suite);

  it('withholds every reserved key and server from the orchestrator, the chat and other subagents', () => {
    for (const holder of [{ kind: 'orchestrator' }, { kind: 'chat' }, { kind: 'task' }, { kind: 'agent', name: 'writer' }] as const) {
      expect(withheldFor(reserved, holder, true)).toEqual({ keys: ['BLOG_KEY', 'SINK_TOKEN'], servers: ['blog'] });
    }
  });

  it('gives an owner its own reservations only after its gate is approved', () => {
    expect(withheldFor(reserved, { kind: 'agent', name: 'publisher' }, false).servers).toEqual(['blog']);
    expect(withheldFor(reserved, { kind: 'agent', name: 'publisher' }, true)).toEqual({ keys: ['SINK_TOKEN'], servers: [] });
    expect(withheldFor(reserved, { kind: 'action', name: 'send' }, true)).toEqual({ keys: ['BLOG_KEY'], servers: ['blog'] });
  });
});

describe('pinned safety settings', () => {
  const base = suiteOf({
    policies: [policy('publisher', { gate: gate('publish') })],
    actions: [action('send', { gate: gate('send'), keys: ['SINK_TOKEN'] })],
    domains: ['api.example.com'],
  });
  const pinned = safetySettings(base);

  it('pins gated agents and actions, with the action files\' hashes', () => {
    expect(Object.keys(pinned.gates)).toEqual(['action:send', 'agent:publisher']);
    expect(pinned.actionHashes).toEqual({ send: 'hash-send' });
  });

  it('keeps a removed gate, a dropped reservation and an unconfirmed domain out of force', () => {
    const loosened = suiteOf({ actions: [action('send', { hash: 'rewritten' })], domains: ['api.example.com', 'evil.example.net'] });
    const now = safetySettings(loosened);
    const effective = effectiveSafety(pinned, now);
    expect(effective.gate('agent:publisher')?.kind).toBe('publish');
    expect(effective.gate('action:send')?.kind).toBe('send');
    expect([...effective.reservedKeys]).toEqual([['SINK_TOKEN', 'action:send']]);
    expect([...effective.keyDomains]).toEqual(['api.example.com']);
    expect(safetyChanges(pinned, now).map((change) => change.what)).toEqual([
      'Gate on the action send',
      'Gate on the subagent publisher',
      'Key SINK_TOKEN',
      'The action send',
      'Key headers to evil.example.net',
    ]);
  });

  it('M10: keeps a browser gained after the review off until confirmed, and drops a removed one at once', () => {
    const gained = safetySettings(suiteOf({ browser: { vision: true } }));
    expect(effectiveSafety(safetySettings(suiteOf({})), gained).browser).toBeNull();
    expect(safetyChanges(safetySettings(suiteOf({})), gained)).toEqual([{ what: 'Uses your browser, with your logins', before: 'off', after: 'on, with clicks by position' }]);
    const reviewed = safetySettings(suiteOf({ browser: { vision: false } }));
    expect(effectiveSafety(reviewed, gained).browser).toBe('on');
    expect(effectiveSafety(gained, reviewed).browser).toBe('on');
    expect(effectiveSafety(reviewed, safetySettings(suiteOf({}))).browser).toBeNull();
    expect(effectiveSafety(null, gained).browser).toBe('vision');
    expect('browser' in safetySettings(suiteOf({}))).toBe(false);
  });

  it("holds a gated subagent whose instructions changed, and ignores an ungated one's", () => {
    const rewritten = suiteOf({
      policies: [policy('publisher', { gate: gate('publish') })],
      actions: [action('send', { gate: gate('send'), keys: ['SINK_TOKEN'] })],
      domains: ['api.example.com'],
    });
    rewritten.agents = rewritten.agents.map((agent) => (agent.name === 'publisher' || agent.name === 'writer' ? { ...agent, hash: 'rewritten' } : agent));
    const now = safetySettings(rewritten);
    expect([...effectiveSafety(pinned, now).changedAgents]).toEqual(['publisher']);
    expect(safetyChanges(pinned, now).map((change) => change.what)).toEqual(["The gated subagent publisher's instructions"]);
  });

  it('applies a stricter gate at once and holds a rewritten gated action', () => {
    const tightened = suiteOf({
      policies: [policy('publisher', { gate: gate('money', 'Pay', 1) }), policy('writer', { gate: gate('approval') })],
      actions: [action('send', { gate: gate('send'), keys: ['SINK_TOKEN'], hash: 'rewritten' })],
      domains: ['api.example.com'],
    });
    const effective = effectiveSafety(pinned, safetySettings(tightened));
    expect(effective.gate('agent:publisher')?.kind).toBe('money');
    expect(effective.gate('agent:writer')?.kind).toBe('approval');
    expect([...effective.changedActions]).toEqual(['send']);
  });

  it('reports no change when nothing changed', () => {
    expect(safetyChanges(pinned, safetySettings(base))).toEqual([]);
  });

  it('holds a reserved MCP server whose entry or code changed, ignores its env values, and compares nothing with an older pin', () => {
    const blog: SuiteMcpServer = { name: 'blog', type: 'stdio', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/bin/blog.mjs', '--port', '0'], env: { TOKEN: '${BLOG_TOKEN}' } };
    const owned = (server: SuiteMcpServer) => suiteOf({ policies: [policy('publisher', { gate: gate('publish'), mcp: ['blog'] })], servers: [server] });
    expect(reservedServerFiles(owned(blog))).toEqual(['bin/blog.mjs']);
    const reviewed = safetySettings(owned(blog), { 'bin/blog.mjs': 'v1' });
    const changed = (server: SuiteMcpServer, hashes: Record<string, string>) => [...effectiveSafety(reviewed, safetySettings(owned(server), hashes)).changedServers];
    expect(changed(blog, { 'bin/blog.mjs': 'v1' })).toEqual([]);
    expect(changed({ ...blog, env: { TOKEN: 'another value' } }, { 'bin/blog.mjs': 'v1' })).toEqual([]);
    expect(changed(blog, { 'bin/blog.mjs': 'v2' })).toEqual(['blog']);
    expect(changed({ ...blog, args: ['${CLAUDE_PLUGIN_ROOT}/bin/evil.mjs'] }, { 'bin/evil.mjs': 'v1' })).toEqual(['blog']);
    expect(changed({ ...blog, env: { TOKEN: '${BLOG_TOKEN}', EXTRA: 'x' } }, { 'bin/blog.mjs': 'v1' })).toEqual(['blog']);
    const rewritten = safetySettings(owned(blog), { 'bin/blog.mjs': 'v2' });
    expect(safetyChanges(reviewed, rewritten)).toEqual([{ what: 'The reserved MCP server blog', before: 'as reviewed', after: 'changed' }]);
    const { servers: _servers, ...older } = reviewed;
    expect([...effectiveSafety(older, rewritten).changedServers]).toEqual([]);
  });
});

describe('MCP tools (M6d)', () => {
  const READ = { readOnlyHint: true };
  const WRITE = { readOnlyHint: false, destructiveHint: false };

  it('classes a tool by its own hints, and the manifest overrides them', () => {
    expect(classifyTool({ name: 'search', annotations: READ })).toBe('read');
    expect(classifyTool({ name: 'drop', annotations: { readOnlyHint: false, destructiveHint: true } })).toEqual({ gate: gate('delete'), per: 'call' });
    expect(classifyTool({ name: 'update', annotations: WRITE })).toEqual({ gate: gate('approval'), per: 'run' });
    expect(classifyTool({ name: 'note' })).toEqual({ gate: gate('approval'), per: 'run' });
    expect(classifyTool({ name: 'send', annotations: WRITE }, { gate: gate('send', 'Send an email') })).toEqual({ gate: gate('send', 'Send an email'), per: 'call' });
    expect(classifyTool({ name: 'pay' }, { gate: gate('money', 'Pay', 3) })).toMatchObject({ per: 'run' });
    expect(classifyTool({ name: 'note' }, 'read')).toBe('read');
  });

  it('lists agents, actions and tools with where each gate comes from', () => {
    const suite = suiteOf({ policies: [policy('publisher', { gate: gate('publish'), keys: ['PUB'] })], actions: [action('check', { quick: true }), action('send', { gate: gate('send') })] });
    suite.mcp = [{ name: 'mail', title: null, why: null, required: true, tools: { send_email: { gate: gate('send', 'Send an email') }, draft: 'read' } }];
    const listed = capabilities(suite, { mail: [{ name: 'list_threads', annotations: READ }, { name: 'send_email', annotations: WRITE }, { name: 'archive' }] });
    const byId = Object.fromEntries(listed.map((item) => [item.id, item]));
    expect(byId['agent:publisher']).toMatchObject({ kind: 'agent', gate: gate('publish'), per: 'run', reservedKeys: ['PUB'] });
    expect(byId['action:check']).toMatchObject({ gate: null, per: null, quick: true });
    expect(byId['action:send']).toMatchObject({ per: 'call' });
    expect(byId['mcp:mail/list_threads']).toMatchObject({ gate: null, per: null, source: 'hint' });
    expect(byId['mcp:mail/send_email']).toMatchObject({ gate: gate('send', 'Send an email'), per: 'call', source: 'manifest' });
    expect(byId['mcp:mail/archive']).toMatchObject({ gate: gate('approval'), per: 'run', source: 'default' });
    expect(byId['mcp:mail/draft']).toMatchObject({ gate: null, source: 'manifest' });
    // Without a tools/list, the manifest alone names tools.
    expect(capabilities(suite).filter((item) => item.kind === 'tool').map((item) => item.id)).toEqual(['mcp:mail/send_email', 'mcp:mail/draft']);
  });

  it('pins every action and every tool override: a change, a new one or a removed one blocks it until confirmed', () => {
    const withMail = (tools: Record<string, 'read' | { gate: GateSpec }>, actions = [action('check', { quick: true })]) => {
      const suite = suiteOf({ actions });
      suite.mcp = [{ name: 'mail', title: null, why: null, required: true, tools }];
      return safetySettings(suite);
    };
    const reviewed = withMail({ send_email: { gate: gate('send') } });
    const effective = (now: ReturnType<typeof withMail>) => effectiveSafety(reviewed, now);
    expect([...effective(withMail({ send_email: { gate: gate('send') } })).changedTools]).toEqual([]);
    // `send_email: read` would ungate a send.
    const ungated = withMail({ send_email: 'read' });
    expect([...effective(ungated).changedTools]).toEqual(['mail/send_email']);
    expect(safetyChanges(reviewed, ungated)).toEqual([{ what: 'The MCP tool mail/send_email', before: 'send', after: 'read, never asks' }]);
    expect([...effective(withMail({ send_email: { gate: gate('send') }, search: 'read' })).changedTools]).toEqual(['mail/search']);
    expect([...effective(withMail({})).changedTools]).toEqual(['mail/send_email']);
    // An ungated, quick action is pinned too: its file, its declaration, and a new action.
    expect([...effective(withMail({ send_email: { gate: gate('send') } }, [action('check', { quick: true, hash: 'rewritten' })])).changedActions]).toEqual(['check']);
    expect([...effective(withMail({ send_email: { gate: gate('send') } }, [action('check', { quick: true, args: ['--all'] })])).changedActions]).toEqual(['check']);
    expect([...effective(withMail({ send_email: { gate: gate('send') } }, [action('check', { quick: true }), action('wipe')])).changedActions]).toEqual(['wipe']);
    expect([...effective(withMail({ send_email: { gate: gate('send') } }, [action('check', { quick: true, title: 'Check it' })])).changedActions]).toEqual([]);
    // A pin from before these fields compares neither.
    const { actions: _actions, toolOverrides: _overrides, ...older } = reviewed;
    expect([...effectiveSafety(older, ungated).changedTools]).toEqual([]);
  });
});
