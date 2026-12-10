import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentEvent, PermissionMode, RequestAnswer } from '@halfdesk/types';
import type { AgentSession, SessionOptions } from '../adapter';
import { createEmitter } from '../emitter';
import { checkImages } from '../images';
import { connectedDefault, splitModelId } from './catalog';
import { profileDirs, serverEnv, sessionConfig, shellEnv } from './launch';
import { denies, modeRules, NO_SUBAGENTS, type PermissionRule } from './modes';
import { AgentList, promptBody, SessionInfo } from './protocol';
import type { EngineSetup } from './providers';
import { startServer, type OpenCodeServer } from './server';
import { createTranslator, formReply, permissionReply } from './translate';

const CONNECT_TIMEOUT_MS = 10_000;
const TURN_STOP_TIMEOUT_MS = 20_000;
const AGENT_POLLS = 20;
const LOST_STREAM = 'Lost the event stream from the model engine.';

export interface LaunchContext {
  dataDir: string;
  /** The connected providers: config for the local and custom ones, and every key as a variable. */
  providers: EngineSetup;
  /** Test seam: extra config merged into the session's `opencode.json`. */
  extraConfig?: Record<string, unknown>;
}

/** A server plus a per-session config folder, for one session or one inspection. Removes the folder on stop. */
export async function launch(file: string, context: LaunchContext, options: Pick<SessionOptions, 'cwd' | 'env' | 'mcpServers'>) {
  const dirs = profileDirs(context.dataDir);
  const configDir = join(dirs.runs, randomBytes(4).toString('hex'));
  const { config, secrets: mcpSecrets } = sessionConfig(options.mcpServers);
  await Promise.all([dirs.xdgConfig, dirs.home, configDir].map((dir) => mkdir(dir, { recursive: true })));
  await writeFile(join(configDir, 'opencode.json'), JSON.stringify({ ...config, ...context.providers.config, ...context.extraConfig }, null, 2));
  const secrets = { ...context.providers.secrets, ...mcpSecrets };
  const env = serverEnv({ dataDir: context.dataDir, configDir, cwd: options.cwd, secrets, extra: options.env });
  let server: OpenCodeServer;
  try {
    server = await startServer(file, { cwd: options.cwd, env });
  } catch (error) {
    await rm(configDir, { recursive: true, force: true });
    throw error;
  }
  return {
    server,
    /** The shell's environment, when there are secrets to keep out of it; null otherwise. */
    scrubbed: Object.keys(secrets).length ? shellEnv(env, Object.keys(secrets)) : null,
    async stop() {
      await server.stop();
      await rm(configDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

/** The build agent's own rules. Agents load lazily, so a fresh server may need a moment. */
async function buildAgentRules(server: OpenCodeServer, location: Record<string, string>): Promise<PermissionRule[]> {
  for (let attempt = 0; attempt < AGENT_POLLS; attempt++) {
    const agents = AgentList.safeParse(await server.request('GET', '/api/agent', { query: location }));
    const build = agents.success ? agents.data.data.find((agent) => agent.id === 'build') : undefined;
    if (build) return build.permissions;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return [];
}

export async function startOpenCodeSession(file: string, context: LaunchContext, options: SessionOptions): Promise<AgentSession> {
  const { server, scrubbed, stop } = await launch(file, context, options);
  const emitter = createEmitter<AgentEvent>();
  const translator = createTranslator({ cwd: options.cwd, providerNames: context.providers.names });
  // Events wait here until the caller has subscribed, so nothing is emitted before `start` resolves.
  let queue: AgentEvent[] | null = [];
  // Server events wait here until the root session id is known.
  let early: unknown[] | null = [];
  let sessionId: string | null = null;
  let turn: { ended: Promise<void>; end: () => void } | null = null;
  let mode = options.mode;
  let agentDenies: PermissionRule[] = [];
  let exitedCode: number | null | undefined;
  let closing: Promise<void> | null = null;
  let streamLost = false;
  let connected!: () => void;
  const isConnected = new Promise<void>((resolve) => (connected = resolve));

  const emit = (event: AgentEvent) => {
    if (exitedCode !== undefined) return;
    if (queue) queue.push(event);
    else emitter.emit(event);
  };

  function endTurn(): void {
    const current = turn;
    turn = null;
    current?.end();
  }

  function scrubChild(childId: string): void {
    if (!scrubbed) return;
    server.request('PUT', `/api/session/${childId}/environment`, { body: { variables: scrubbed } }).catch((error: unknown) => {
      emit({ type: 'error', message: `Couldn't hide the provider keys from a subagent's shell: ${(error as Error).message}` });
    });
  }

  function handleRaw(raw: unknown): void {
    const step = translator.push(raw);
    if (step.childSessionId) scrubChild(step.childSessionId);
    for (const event of step.events) {
      emit(event);
      if (event.type === 'turnEnd') endTurn();
    }
  }

  const unsubscribe = server.subscribe(
    (raw) => {
      if (raw !== null && typeof raw === 'object' && (raw as { type?: unknown }).type === 'server.connected') connected();
      if (early) early.push(raw);
      else handleRaw(raw);
    },
    () => {
      if (closing || server.child.exitCode !== null) return;
      // Without the stream no turn can be seen to end, so fail the open one rather than hang it.
      streamLost = true;
      const message = LOST_STREAM;
      emit({ type: 'error', message });
      for (const event of translator.abort(turn ? message : null)) emit(event);
      endTurn();
    },
  );

  void server.exited.then((code) => {
    for (const event of translator.abort(turn ? server.stderrTail() || `The model engine stopped (exit code ${code}).` : null)) emit(event);
    endTurn();
    emit({ type: 'exit', code });
    exitedCode = code;
  });

  // Kept on every mode switch too: `PATCH` replaces the session's rules.
  const rulesFor = (next: PermissionMode) => modeRules(next, options.noSubagents ? [...agentDenies, NO_SUBAGENTS] : agentDenies);

  try {
    await Promise.race([isConnected, new Promise((_, reject) => setTimeout(() => reject(new Error('The model engine\'s event stream didn\'t open in time.')), CONNECT_TIMEOUT_MS))]);
    const location = { 'location[directory]': options.cwd };
    agentDenies = denies(await buildAgentRules(server, location));

    const modelId = options.model ?? connectedDefault(await server.request('GET', '/api/model/default', { query: location }), context.providers.connected);
    const split = modelId ? splitModelId(modelId) : null;
    if (!split) throw new Error(options.model ? `"${options.model}" isn't a model of your model providers.` : 'No model to run: connect a model provider first.');
    // The variant is the model's thinking level; none leaves the model's own default.
    const model = options.effort ? { ...split, variant: options.effort } : split;

    if (options.resumeId) {
      SessionInfo.parse(await server.request('GET', `/api/session/${options.resumeId}`));
      sessionId = options.resumeId;
      await server.request('PATCH', `/api/session/${sessionId}`, { body: { permissions: rulesFor(mode) } });
      await server.request('POST', `/api/session/${sessionId}/model`, { body: { model } });
    } else {
      const created = SessionInfo.parse(
        await server.request('POST', '/api/session', {
          // A title spares OpenCode a model call to write one.
          body: { location: { directory: options.cwd }, model, title: 'Halfdesk session', permissions: rulesFor(mode) },
        }),
      );
      sessionId = created.data.id;
    }
    if (scrubbed) await server.request('PUT', `/api/session/${sessionId}/environment`, { body: { variables: scrubbed } });

    translator.setRoot(sessionId, model.providerID);
    emit({ type: 'started', sessionId, model: `${model.providerID}/${model.id}` });
    const held = early;
    early = null;
    for (const raw of held) handleRaw(raw);
  } catch (error) {
    unsubscribe();
    await stop();
    throw error;
  }

  async function interrupt(): Promise<void> {
    const current = turn;
    if (!current || exitedCode !== undefined) return;
    await server.request('POST', `/api/session/${sessionId}/interrupt`);
    await Promise.race([
      current.ended,
      new Promise((_, reject) => setTimeout(() => reject(new Error('The model engine didn\'t stop the turn in time.')), TURN_STOP_TIMEOUT_MS)),
    ]);
  }

  return {
    agentId: 'opencode',
    get sessionId() {
      return sessionId;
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
      if (images.length) await checkImages(images);
      if (exitedCode !== undefined || closing) throw new Error('The model engine has exited.');
      if (streamLost) throw new Error(LOST_STREAM);
      if (turn) throw new Error('The model is still working on the last message.');
      let end!: () => void;
      const ended = new Promise<void>((resolve) => (end = resolve));
      turn = { ended, end };
      try {
        await server.request('POST', `/api/session/${sessionId}/prompt`, { body: promptBody(text, images) });
      } catch (error) {
        endTurn();
        throw error;
      }
      return ended;
    },

    async answer(requestId, answer: RequestAnswer) {
      const request = translator.pending(requestId);
      if (!request) throw new Error('That request is no longer open.');
      if (request.kind === 'permission') {
        const body = permissionReply(answer);
        translator.settle(requestId, body.decision === 'reject');
        await server.request('POST', `/api/session/${request.sessionId}/permission/${requestId}/reply`, { body });
      } else {
        const body = formReply(request.fields, answer);
        translator.settle(requestId);
        await server.request('POST', `/api/session/${request.sessionId}/form/${requestId}/reply`, { body });
      }
    },

    async setMode(next) {
      // PATCH replaces the session's rules.
      await server.request('PATCH', `/api/session/${sessionId}`, { body: { permissions: rulesFor(next) } });
      mode = next;
    },

    interrupt,

    close() {
      closing ??= (async () => {
        await interrupt().catch(() => {});
        unsubscribe();
        // A throwaway session we created is removed from the engine's history.
        if (options.persist === false && !options.resumeId && sessionId) {
          await server.request('DELETE', `/api/session/${sessionId}`).catch(() => {});
        }
        await stop();
      })();
      return closing;
    },
  };
}
