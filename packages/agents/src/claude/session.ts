import { randomUUID } from 'node:crypto';
import type { AgentEvent, PermissionMode, RequestAnswer } from '@halfdesk/types';
import type { AgentSession, SessionOptions } from '../adapter';
import { createEmitter } from '../emitter';
import { readImages } from '../images';
import { readLines, spawnAgent, startTimeout, stopChild } from '../process';
import { initModels, type InitModel } from './account';
import { claudeEnv, launch } from './launch';
import { cliMode, modeProblem } from './modes';
import { answerResponse, controlRequest, controlSuccess, userMessage } from './protocol';
import { createTranslator, type Step } from './translate';

const INIT_TIMEOUT_MS = 30_000;
const CONTROL_TIMEOUT_MS = 15_000;
const TURN_STOP_TIMEOUT_MS = 20_000;
const CLOSE_GRACE_MS = 3_000;

export interface ClaudeSession extends AgentSession {
  /** The models from the `initialize` reply. */
  readonly models: InitModel[];
  /** Sends a control request (such as `get_usage`) and resolves with the CLI's reply. */
  control(request: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>;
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

/** Starts `claude` over stream-json and sends `initialize`. Rejects if either fails. */
export async function startClaudeSession(file: string, options: SessionOptions): Promise<ClaudeSession> {
  const { args, env } = launch(options);
  const child = spawnAgent(file, args, { cwd: options.cwd, env: claudeEnv({ ...options.env, ...env }) });
  const translator = createTranslator();
  const emitter = createEmitter<AgentEvent>();
  const controls = new Map<string, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  // Events wait here until the caller has subscribed, so nothing is emitted before `start` resolves.
  let queue: AgentEvent[] | null = [];
  let turn: { ended: Promise<void>; end: () => void } | null = null;
  let mode = options.mode;
  let models: InitModel[] = [];
  let stderrTail = '';
  let closing: Promise<void> | null = null;

  const emit = (event: AgentEvent) => (queue ? queue.push(event) : emitter.emit(event));
  // A write racing the process's exit fails with EPIPE; the exit itself is reported by `close`.
  child.stdin.on('error', () => {});

  function write(message: object): void {
    if (!child.stdin.writable) throw new Error('Claude Code has exited.');
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  function endTurn(): void {
    const current = turn;
    turn = null;
    current?.end();
  }

  function control(request: Record<string, unknown>, timeoutMs = CONTROL_TIMEOUT_MS): Promise<Record<string, unknown>> {
    const requestId = `dash_${randomUUID()}`;
    const reply = new Promise<Record<string, unknown>>((resolve, reject) => {
      controls.set(requestId, { resolve, reject });
      write(controlRequest(requestId, request));
    });
    return withTimeout(reply, timeoutMs, `Claude Code didn't answer "${String(request['subtype'])}" in time.`).finally(() =>
      controls.delete(requestId),
    );
  }

  readLines(child.stdout, (line) => {
    let step: Step;
    try {
      step = translator.push(line, Date.now());
    } catch (error) {
      emit({ type: 'error', message: `Claude Code sent a message the app couldn't handle: ${(error as Error).message}` });
      return;
    }
    if (step.reply && child.stdin.writable) write(step.reply);
    if (step.control) {
      const waiting = controls.get(step.control.requestId);
      if (step.control.ok) waiting?.resolve(step.control.response);
      else waiting?.reject(new Error(step.control.error ?? 'Claude Code refused the request.'));
    }
    for (const event of step.events) {
      emit(event);
      if (event.type === 'turnEnd') endTurn();
    }
  });
  readLines(child.stderr, (line) => {
    stderrTail = `${stderrTail}\n${line}`.slice(-1_000);
  });

  const exited = new Promise<number | null>((resolve) => {
    child.once('close', (code) => {
      for (const waiting of controls.values()) waiting.reject(new Error('Claude Code has exited.'));
      for (const requestId of translator.pendingIds()) {
        translator.settle(requestId);
        emit({ type: 'requestCancelled', requestId });
      }
      if (turn) {
        emit({ type: 'turnEnd', status: 'failed', error: stderrTail.trim() || `Claude Code stopped (exit code ${code}).` });
        endTurn();
      }
      emit({ type: 'exit', code });
      resolve(code);
    });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    // The start's limit fires first, in plain words; `initialize`'s own (a protocol message) is longer.
    const init = await withTimeout(
      Promise.race([
        control({ subtype: 'initialize', hooks: null }, INIT_TIMEOUT_MS + CONTROL_TIMEOUT_MS),
        exited.then((code) => Promise.reject(new Error(stderrTail.trim() || `Claude Code exited at start (exit code ${code}).`))),
      ]),
      INIT_TIMEOUT_MS,
      startTimeout('Claude Code', INIT_TIMEOUT_MS, 'claude').message,
    );
    models = initModels(init);
  } catch (error) {
    await stopChild(child, 0);
    throw error;
  }

  const problemAtStart = modeProblem(mode, options.model, models);
  if (problemAtStart) emit({ type: 'error', message: problemAtStart });

  async function interrupt(): Promise<void> {
    const current = turn;
    if (!current || child.exitCode !== null) return;
    translator.interrupting();
    await control({ subtype: 'interrupt' });
    await withTimeout(current.ended, TURN_STOP_TIMEOUT_MS, 'Claude Code didn\'t stop the turn in time.');
  }

  function startTurn(message: object): Promise<void> {
    if (child.exitCode !== null || closing) return Promise.reject(new Error('Claude Code has exited.'));
    if (turn) return Promise.reject(new Error('Claude Code is still working on the last message.'));
    // Never run a turn in some other mode than the one asked for.
    const problem = modeProblem(mode, options.model, models);
    if (problem) {
      emit({ type: 'turnEnd', status: 'failed', error: problem });
      return Promise.resolve();
    }
    let end!: () => void;
    const ended = new Promise<void>((resolve) => (end = resolve));
    turn = { ended, end };
    write(message);
    return ended;
  }

  const session: ClaudeSession = {
    agentId: 'claude',
    get sessionId() {
      return translator.sessionId ?? options.resumeId ?? null;
    },
    get models() {
      return models;
    },
    control,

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
      // Images are read before `startTurn`, so its checks and the turn's start happen in one step.
      if (!images.length) return startTurn(userMessage(text));
      return readImages(images).then((read) => startTurn(userMessage(text, read)));
    },

    async answer(requestId, answer: RequestAnswer) {
      const pending = translator.pending(requestId);
      if (!pending) throw new Error('That request is no longer open.');
      write(controlSuccess(requestId, answerResponse(pending, answer)));
      translator.settle(requestId);
    },

    async setMode(next: PermissionMode) {
      const problem = modeProblem(next, options.model, models);
      if (problem) throw new Error(problem);
      await control({ subtype: 'set_permission_mode', mode: cliMode(next) });
      mode = next;
    },

    interrupt,

    close() {
      closing ??= (async () => {
        await interrupt().catch(() => {});
        await stopChild(child, CLOSE_GRACE_MS);
        await exited;
      })();
      return closing;
    },
  };
  return session;
}
