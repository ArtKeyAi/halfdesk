import type { AgentEvent, PermissionMode } from '@halfdesk/types';
import type { AgentSession, SessionOptions } from '../adapter';
import { createEmitter } from '../emitter';
import { checkImages } from '../images';
import { defaultModel, parseModel } from './account';
import { SESSION_SOURCE, hookFlags, hookState } from './hooks';
import { codexEnv, launchArgs, mcpConfig, type Profile } from './launch';
import { NO_SANDBOX_MESSAGE, TRUST, effectiveMode, threadParams, threadProblem, turnOverrides } from './modes';
import { ConfigReadReply, HooksListReply, ModelListReply, ReadinessReply, ThreadReply, TurnReply, turnInput } from './protocol';
import { openServer, quietHandlers, type CodexServer } from './server';
import { createTranslator, type Reply } from './translate';

const TURN_STOP_TIMEOUT_MS = 20_000;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]);
}

interface Turn {
  id: Promise<string>;
  ended: Promise<void>;
  end(): void;
}

/** Whether Codex's own sandbox will enforce `workspace-write`. Only Windows needs the check. */
async function sandboxReady(server: CodexServer, platform: NodeJS.Platform): Promise<boolean> {
  if (platform !== 'win32') return true;
  const reply = ReadinessReply.safeParse(await server.rpc.request('windowsSandbox/readiness', {}).catch(() => null));
  return reply.success && reply.data.status === 'ready';
}

const listHooks = async (server: CodexServer, cwd: string) =>
  HooksListReply.parse(await server.rpc.request('hooks/list', { cwds: [cwd] })).data;

/**
 * The launch arguments for a session with a suite's hooks. Codex runs a hook only once it's trusted, and trust
 * normally lives in the user's `config.toml`. So a first process (no thread) lists the hooks with the hash Codex gives
 * each, and the session's own process gets them trusted for this session only, with every other hook off.
 */
async function hookLaunchArgs(
  file: string,
  { cwd, env, profile, platform, hooks }: { cwd: string; env: Record<string, string>; profile: Profile; platform: NodeJS.Platform; hooks: Record<string, unknown> },
): Promise<string[]> {
  const flags = hookFlags(hooks, platform);
  if (flags.count === 0) return launchArgs(profile, platform);
  const probe = await openServer(file, { cwd, env, args: launchArgs(profile, platform, flags.args) }, quietHandlers);
  try {
    const listed = await listHooks(probe, cwd);
    const all = listed.flatMap((entry) => entry.hooks);
    const ours = all.filter((hook) => hook.source === SESSION_SOURCE).length;
    if (ours < flags.count) {
      const errors = listed.flatMap((entry) => entry.errors.map((error) => error.message));
      throw new Error(`Codex loaded ${ours} of the suite's ${flags.count} hooks${errors.length > 0 ? `: ${errors.join(' ')}` : '.'}`);
    }
    return launchArgs(profile, platform, [...flags.args, '-c', hookState(all)]);
  } finally {
    await probe.close();
  }
}

/**
 * Starts `codex app-server`, opens (or resumes) a persisted thread in the requested mode, and checks Codex's reply
 * before any prompt can run. Rejects if the process or the thread can't start.
 */
export async function startCodexSession(
  file: string,
  options: SessionOptions,
  profile: Profile,
  platform: NodeJS.Platform = process.platform,
): Promise<AgentSession> {
  const emitter = createEmitter<AgentEvent>();
  // Events wait here until the caller has subscribed, so nothing is emitted before `start` resolves.
  let queue: AgentEvent[] | null = [];
  const emit = (event: AgentEvent) => (queue ? queue.push(event) : emitter.emit(event));
  let mode: PermissionMode = options.mode;
  let turn: Turn | null = null;
  let closing: Promise<void> | null = null;
  let exited = false;

  let renamedServers = new Map<string, string>();

  const translator = createTranslator({
    cwd: options.cwd,
    platform,
    mode: () => mode,
    apiKey: !!profile.apiKey,
    serverName: (name) => renamedServers.get(name) ?? name,
  });

  function endTurn(): void {
    const current = turn;
    turn = null;
    current?.end();
  }

  function reply(id: number | string, answer: Reply): void {
    if ('result' in answer) server.rpc.respond(id, answer.result);
    else server.rpc.respondError(id, answer.error.code, answer.error.message);
  }

  const env = codexEnv(file, profile, options.env);
  const args = options.hooks
    ? await hookLaunchArgs(file, { cwd: options.cwd, env, profile, platform, hooks: options.hooks })
    : launchArgs(profile, platform);
  const server = await openServer(
    file,
    { cwd: options.cwd, env, args },
    {
      onNotification(method, params) {
        const step = translator.notification(method, params);
        for (const event of step.events) emit(event);
        if (step.turnEnded) endTurn();
      },
      onRequest(id, method, params) {
        const step = translator.request(id, method, params);
        if (step.reply) reply(id, step.reply);
        for (const event of step.events) emit(event);
      },
      onMalformed(_line, reason) {
        emit({ type: 'error', message: `Codex sent a message the app couldn't read (${reason}).` });
      },
    },
  );

  let threadId: string;
  let model: string;
  let effort: string | null;
  let ready: boolean;
  let problem: string | null;
  // Mode changes (and resumed threads, which keep their stored policy) are applied per turn.
  let overrides = !!options.resumeId;
  try {
    if (args.includes('features.hooks=true')) {
      const untrusted = (await listHooks(server, options.cwd))
        .flatMap((entry) => entry.hooks)
        .filter((hook) => hook.source === SESSION_SOURCE && (hook.trustStatus !== 'trusted' || hook.enabled === false));
      if (untrusted.length > 0) throw new Error(`Codex didn't trust ${untrusted.length} of the suite's hooks for this session.`);
    }
    ready = await sandboxReady(server, platform);
    const config = ConfigReadReply.parse(await server.rpc.request('config/read', { cwd: options.cwd, includeLayers: true }));
    const chosen =
      options.model ?? defaultModel(ModelListReply.parse(await server.rpc.request('model/list', { includeHidden: false, limit: 100 })).data);
    if (!chosen) throw new Error('Codex listed no models to run.');
    // An id from before M6f (`gpt-6-luna@low`) carries its level; the session's own level wins.
    const parsed = parseModel(chosen);
    model = parsed.model;
    effort = options.effort ?? parsed.effort;

    mode = effectiveMode(options.mode, ready);
    if (mode !== options.mode) emit({ type: 'error', message: NO_SANDBOX_MESSAGE });

    const { servers, renamed } = mcpConfig(config, TRUST[mode] === 'trusted', options.mcpServers);
    renamedServers = renamed;
    const params = threadParams({
      cwd: options.cwd,
      mode,
      model,
      effort,
      platform,
      config: Object.keys(servers).length ? { mcp_servers: servers } : {},
    });
    const raw = options.resumeId
      ? await server.rpc.request('thread/resume', { ...params, threadId: options.resumeId, excludeTurns: true })
      : await server.rpc.request('thread/start', { ...params, ephemeral: options.persist === false });
    const thread = ThreadReply.parse(raw);
    threadId = thread.thread.id;
    translator.setThread(threadId);
    problem = threadProblem(thread, mode, ready, { checkPolicy: !options.resumeId });
  } catch (error) {
    await server.close();
    throw error;
  }

  if (problem) emit({ type: 'error', message: problem });
  emit({ type: 'started', sessionId: threadId, model });

  void server.exited.then((code) => {
    exited = true;
    for (const event of translator.exited(!!turn, server.stderrTail() || `Codex stopped (exit code ${code}).`)) emit(event);
    endTurn();
    emit({ type: 'exit', code });
  });

  async function interrupt(): Promise<void> {
    const current = turn;
    if (!current || exited) return;
    const turnId = await current.id;
    await server.rpc.request('turn/interrupt', { threadId, turnId });
    await withTimeout(current.ended, TURN_STOP_TIMEOUT_MS, 'Codex didn\'t stop the turn in time.');
  }

  function startTurn(input: ReturnType<typeof turnInput>): Promise<void> {
    if (exited || closing) return Promise.reject(new Error('Codex has exited.'));
    if (turn) return Promise.reject(new Error('Codex is still working on the last message.'));
    // Never run a turn in a mode Codex didn't confirm.
    if (problem) {
      emit({ type: 'turnEnd', status: 'failed', error: problem });
      return Promise.resolve();
    }
    translator.startTurn();
    let end!: () => void;
    const ended = new Promise<void>((resolve) => (end = resolve));
    const started = server.rpc.request('turn/start', {
      threadId,
      input,
      model,
      ...(effort ? { effort } : {}),
      ...(overrides ? turnOverrides(mode) : {}),
    });
    const id = started.then((raw) => TurnReply.parse(raw).turn.id);
    turn = { id, ended, end };
    id.catch((error: unknown) => {
      if (turn?.ended !== ended) return;
      emit({ type: 'turnEnd', status: 'failed', error: (error as Error).message });
      endTurn();
    });
    return ended;
  }

  return {
    agentId: 'codex',
    get sessionId() {
      return threadId;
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

    prompt(text, images = []) {
      // Images are checked before `startTurn`, so its checks and the turn's start happen in one step.
      if (!images.length) return startTurn(turnInput(text));
      return checkImages(images).then(() => startTurn(turnInput(text, images)));
    },

    async answer(requestId, answer) {
      const { id, result } = translator.answer(requestId, answer);
      server.rpc.respond(id, result);
    },

    async setMode(next) {
      if (effectiveMode(next, ready) !== next) throw new Error(NO_SANDBOX_MESSAGE);
      if (next === mode) return;
      mode = next;
      overrides = true;
    },

    interrupt,

    close() {
      closing ??= (async () => {
        await interrupt().catch(() => {});
        await server.close();
      })();
      return closing;
    },
  };
}
