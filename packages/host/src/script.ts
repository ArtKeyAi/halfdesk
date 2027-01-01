import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, extname, join } from 'node:path';
import { finished, type Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { childEnv, findOnPath, killTree } from '@halfdesk/agents';
import { actionPathProblem, BIN_DIR, parseActionOutput, parseRecordsOut, parseResultLine, type CollectionSpec, type RecordChange, type UnknownField } from '@halfdesk/suite';
import { findBash } from './bash';
import { isInside } from './files';
import { argsProblem, tooLong, withArgsFile } from './long-args';
import { scrub, scrubStream, type Secrets } from './scrub';

/**
 * The script executor (M5; M6d: every script action's): runs one file from the suite folder with no agent and no
 * shell. The interpreter comes from the extension, the cwd is the folder, the environment carries the allowed system
 * variables, the action's keys and `bin/` on PATH, and output goes to a capped log.
 */

/** The most of a script's output the log keeps. */
export const SCRIPT_LOG_LIMIT = 2_000_000;
const SUMMARY_LIMIT = 500;
const RESULT_LINE = /^\s*\**RESULT\**\s*:/i;
/** The most stdout kept to read as JSON (less than the log keeps, so a cut log always counts as cut here). */
const STDOUT_LIMIT = 1_000_000;
/** The most of a `HALFDESK_OUTPUT` file read. */
const OUTPUT_FILE_LIMIT = 5_000_000;
const RECORDS_TOO_BIG = 'The script wrote more than 5 MB of record changes, so none were saved. Save fewer at a time.';

/** An action's file (its real path), after checking that it's a file of the suite that stays inside the folder. */
export function actionFile(folder: string, path: string): string {
  const problem = actionPathProblem(folder, path);
  if (problem) throw new Error(problem);
  const root = realpathSync.native(folder);
  const real = realpathSync.native(join(root, ...path.split('/')));
  if (!isInside(root, real)) throw new Error(`${path} leads outside the suite folder.`);
  return real;
}

/** What runs a file: its interpreter by extension, else the file itself. */
export interface ScriptCommand {
  file: string;
  args: string[];
  /** Variables this interpreter needs on top of the script's environment. */
  env: Record<string, string>;
  /** `cmd /c` gets its command line exactly as written (see `cmdLine`). */
  verbatim: boolean;
}

/** Python: a real install before the Microsoft Store's stand-in, then the `py` launcher. */
function python(env: Record<string, string>): string {
  if (process.platform !== 'win32') {
    const found = [...findOnPath('python3', env), ...findOnPath('python', env)][0];
    if (!found) throw new Error("Python isn't installed (python3 isn't on PATH).");
    return found;
  }
  const candidates = findOnPath('python', env);
  const real = candidates.find((path) => !/[\\/]WindowsApps[\\/]/i.test(path));
  const found = real ?? findOnPath('py', env)[0] ?? candidates[0];
  if (!found) throw new Error("Python isn't installed (neither python nor py is on PATH).");
  return found;
}

function onPath(name: string, env: Record<string, string>, fallback?: string): string {
  const found = findOnPath(name, env)[0] ?? (fallback && existsSync(fallback) ? fallback : undefined);
  if (!found) throw new Error(`${name} isn't installed (it isn't on PATH).`);
  return found;
}

/** `cmd` expands `%` and ends a quoted argument at `"`, so a batch file's arguments may contain neither. */
const CMD_UNSAFE = /["%\r\n]/;

/** The command line for `cmd /d /s /c`: /s drops the outer quotes, and every part stays quoted. */
function cmdLine(file: string, args: string[]): string {
  const bad = [file, ...args].find((part) => CMD_UNSAFE.test(part));
  if (bad !== undefined) throw new Error(`A batch file's arguments can't contain ", % or line breaks: ${JSON.stringify(bad.slice(0, 80))}.`);
  return `/d /s /c ""${[file, ...args].join('" "')}""`;
}

/**
 * The uv project a Python script belongs to (a `uv.lock` beside it or in the suite folder), `''` for a script with its
 * own inline metadata (`# /// script`), or null when uv doesn't manage it.
 */
function uvProject(file: string, folder: string | undefined): string | null {
  for (const dir of [dirname(file), folder]) if (dir && existsSync(join(dir, 'uv.lock'))) return dir;
  try {
    return /^# \/\/\/ script\s*$/m.test(readFileSync(file, 'utf8').slice(0, 8192)) ? '' : null;
  } catch {
    return null;
  }
}

export function scriptCommand(file: string, args: string[], env: Record<string, string>, folder?: string): ScriptCommand {
  const ext = extname(file).toLowerCase();
  const plain = { env: {}, verbatim: false };
  switch (ext) {
    case '.py': {
      // A uv-managed script runs with its own packages, as `uv run` runs it.
      const project = uvProject(file, folder);
      const uv = project === null ? undefined : findOnPath('uv', env)[0];
      if (uv) return { ...plain, file: uv, args: ['run', ...(project ? ['--project', project] : []), file, ...args] };
      return { ...plain, file: python(env), args: [file, ...args] };
    }
    // Node 24 runs TypeScript as it is (types stripped).
    case '.ts':
    case '.mts':
    case '.cts':
    case '.js':
    case '.mjs':
    case '.cjs':
      // The app's own Node: in the installed app, process.execPath is Electron, which runs as Node with this variable.
      return { file: process.execPath, args: [file, ...args], env: { ELECTRON_RUN_AS_NODE: '1' }, verbatim: false };
    case '.ps1':
      return process.platform === 'win32'
        ? {
            ...plain,
            file: onPath('powershell', env, join(env['SystemRoot'] ?? env['SYSTEMROOT'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')),
            args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, ...args],
          }
        : { ...plain, file: onPath('pwsh', env), args: ['-NoProfile', '-NonInteractive', '-File', file, ...args] };
    case '.sh': {
      const bash = findBash({ env });
      if (!bash) throw new Error(process.platform === 'win32' ? "bash isn't installed (Git for Windows brings it)." : "bash isn't installed (it isn't on PATH).");
      return { ...plain, file: bash, args: [file, ...args] };
    }
    case '.cmd':
    case '.bat':
      if (process.platform !== 'win32') throw new Error(`${ext} files run on Windows only.`);
      return { file: env['ComSpec'] ?? env['COMSPEC'] ?? 'cmd.exe', args: [cmdLine(file, args)], env: {}, verbatim: true };
    default:
      return { ...plain, file, args };
  }
}

/** PATH with the suite's `bin/` first. Windows may spell the inherited variable `Path`; every adapter replaces any spelling. */
export function binPath(folder: string, base: NodeJS.ProcessEnv = process.env): string {
  const inherited = Object.entries(base).find(([name]) => name.toUpperCase() === 'PATH')?.[1];
  const bin = join(folder, BIN_DIR);
  return inherited ? `${bin}${delimiter}${inherited}` : bin;
}

/** A script's environment: the allowed system variables, the suite's keys, UTF-8 for Python, and `bin/` first on PATH. */
export function scriptEnv({ folder, keys, hasBin }: { folder: string; keys: Record<string, string>; hasBin: boolean }): Record<string, string> {
  return childEnv({
    set: { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', ...keys, ...(hasBin ? { PATH: binPath(folder) } : {}) },
  });
}

export interface ScriptRun {
  /** The suite folder (a real path): the script's cwd. */
  folder: string;
  /** The script's real path, from `scriptFile`. */
  file: string;
  args: string[];
  env: Record<string, string>;
  /** Where stdout and stderr go, capped at `SCRIPT_LOG_LIMIT`, with no key value in them. */
  logFile: string;
  /** Stops the script and everything it started. */
  signal: AbortSignal;
  /** The stored key values, hidden before anything is written or passed on while it runs. */
  secrets: () => Secrets;
  /** Each chunk of stdout, as text, while it runs. */
  onOutput?: (text: string) => void;
}

export interface ScriptResult {
  ok: boolean;
  /** The exit code; null when it was stopped or couldn't start. */
  code: number | null;
  stopped: boolean;
  /** The last `RESULT:` line's summary, else the last non-empty line of stdout. */
  summary: string | null;
  error: string | null;
  /** All of stdout as the script wrote it, key values included, to be read as JSON; empty when it's too long for that. */
  stdout: string;
}

const bytesOf = (text: string) => Buffer.from(text, 'utf8').toString('latin1');

/** `scrubStream` for raw output: everything but the values keeps its bytes, whatever its encoding or where it was cut. */
function scrubBytes(secrets: () => Secrets) {
  const clean = scrubStream(() => secrets().map(({ value, label }) => ({ value: bytesOf(value), label: bytesOf(label) })));
  return {
    push: (chunk: Buffer) => Buffer.from(clean.push(chunk.toString('latin1')), 'latin1'),
    rest: () => Buffer.from(clean.rest(), 'latin1'),
  };
}

export function runScript(run: ScriptRun): Promise<ScriptResult> {
  const { folder, file, args, env, logFile, signal, secrets, onOutput } = run;
  if (signal.aborted) return Promise.resolve({ ok: false, code: null, stopped: true, summary: null, error: null, stdout: '' });
  mkdirSync(dirname(logFile), { recursive: true });
  const log = createWriteStream(logFile);
  // A log that can't be written (its folder is gone, the disk is full) costs the log, never the script or the app.
  log.on('error', (error) => console.error(`Couldn't write the log of ${file}: ${error.message}`));
  let logged = 0;
  const write = (chunk: Buffer) => {
    if (chunk.length === 0 || logged >= SCRIPT_LOG_LIMIT) return;
    const room = SCRIPT_LOG_LIMIT - logged;
    log.write(chunk.length > room ? chunk.subarray(0, room) : chunk);
    logged += Math.min(chunk.length, room);
    if (logged >= SCRIPT_LOG_LIMIT) log.write('\n[The log was cut here.]\n');
  };
  const lastLine = (decoder: StringDecoder) => {
    let tail = '';
    let last: string | null = null;
    let result: string | null = null;
    return {
      add(chunk: Buffer) {
        const text = decoder.write(chunk);
        const lines = (tail + text).split('\n');
        tail = (lines.pop() ?? '').slice(-SUMMARY_LIMIT * 4);
        for (const line of lines) {
          if (!line.trim()) continue;
          last = line.trim();
          if (RESULT_LINE.test(line)) result = last;
        }
        return text;
      },
      /** The last `RESULT:` line's summary (M5b D6), else the last line. */
      last: () => {
        const final = tail.trim() || null;
        const resultLine = final && RESULT_LINE.test(final) ? final : result;
        const summary = resultLine ? parseResultLine(resultLine)?.summary : null;
        return (summary || final || last)?.slice(0, SUMMARY_LIMIT) ?? null;
      },
    };
  };
  const out = lastLine(new StringDecoder('utf8'));
  const err = lastLine(new StringDecoder('utf8'));
  // Hidden before the first write, so a value never reaches the disk, however the script ends.
  const cleanOut = scrubBytes(secrets);
  const cleanErr = scrubBytes(secrets);
  const addOut = (chunk: Buffer) => {
    // Streamed while the log has room, so a chatty script can't flood the app's events.
    const streaming = logged < SCRIPT_LOG_LIMIT;
    write(chunk);
    const text = out.add(chunk);
    if (text && streaming) onOutput?.(text);
  };
  const addErr = (chunk: Buffer) => {
    write(chunk);
    err.add(chunk);
  };
  const raw = new StringDecoder('utf8');
  let stdout = '';
  let tooLongForJson = false;
  const keep = (chunk: Buffer) => {
    if (tooLongForJson) return;
    stdout += raw.write(chunk);
    if (stdout.length <= STDOUT_LIMIT) return;
    stdout = '';
    tooLongForJson = true;
  };

  return new Promise<ScriptResult>((resolve) => {
    let settled = false;
    /** The long arguments' file and launcher, when the call has them. */
    let argsDir: string | null = null;
    // A failed spawn emits `error` and then `close`: the first one settles.
    const done = (result: Omit<ScriptResult, 'stdout'>) => {
      if (settled) return;
      settled = true;
      if (argsDir) void rm(argsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
      log.end();
      finished(log, () => resolve({ ...result, stdout }));
    };
    const failed = (error: string) => done({ ok: false, code: null, stopped: false, summary: null, error });
    let command: ScriptCommand;
    try {
      const problem = argsProblem(file, args);
      if (problem) return failed(problem);
      command = scriptCommand(file, args, env, folder);
      if (!command.verbatim && tooLong([command.file, ...command.args])) {
        // Its real path: a launcher knows its call by the file's path, and Node and Python resolve links.
        argsDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'dash-args-')));
        command = withArgsFile(scriptCommand(file, [], env, folder), file, args, env, argsDir);
      }
    } catch (error) {
      return failed((error as Error).message);
    }
    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = spawn(command.file, command.args, {
        cwd: folder,
        env: { ...env, ...command.env },
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: command.verbatim,
        // Its own process group on POSIX, so Stop ends everything it started.
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      // Some failures are thrown rather than emitted: a command line that's still too long, or a bad argument.
      return failed(`Couldn't start ${command.file}: ${(error as Error).message}`);
    }
    const stop = () => {
      if (child.pid !== undefined) void killTree(child.pid);
    };
    signal.addEventListener('abort', stop, { once: true });
    child.stdout.on('data', (chunk: Buffer) => {
      keep(chunk);
      addOut(cleanOut.push(chunk));
    });
    child.stderr.on('data', (chunk: Buffer) => addErr(cleanErr.push(chunk)));
    child.on('error', (error) => {
      signal.removeEventListener('abort', stop);
      failed(`Couldn't start ${command.file}: ${error.message}`);
    });
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop);
      addOut(cleanOut.rest());
      addErr(cleanErr.rest());
      if (signal.aborted) return done({ ok: false, code: null, stopped: true, summary: out.last(), error: null });
      const ok = code === 0;
      const reason = err.last();
      // Its own last words, as they are; the exit code only when it said nothing (it's in `code` for the log).
      done({ ok, code, stopped: false, summary: out.last(), error: ok ? null : reason || `It stopped with exit code ${code ?? 'none'} and didn't say why.` });
    });
  });
}

/** One script action's run, as `callAction` (quick) and `driveAction` (tracked) start it. */
export interface ActionExec {
  /** The suite folder (a real path). */
  folder: string;
  /** The action's real file, from `actionFile`. */
  file: string;
  args: string[];
  /** Its keys' values and any other variables it gets, before the records and output files. */
  env: Record<string, string>;
  hasBin: boolean;
  /** `HALFDESK_RECORDS_IN`'s text and the collections it may change; null when the suite has none. */
  records: { text: string; specs: CollectionSpec[] } | null;
  /** Where its records and output files go while it runs. */
  dir: string;
  logFile: string;
  timeoutSeconds: number;
  signal: AbortSignal;
  /** Stored key values, scrubbed from its log, its live output and everything it gives back. Read as it goes. */
  secrets: () => Secrets;
  onOutput?: (text: string) => void;
  /**
   * M11: gets the timeout's clock, so a wait the script doesn't control (a service it asked for that the person is
   * connecting) doesn't count: `pause` until the matching `resume`. Waits may overlap.
   */
  clock?: (clock: { pause(): void; resume(): void }) => void;
}

export interface ActionExecResult {
  status: 'ok' | 'failed' | 'stopped';
  summary: string | null;
  output: unknown;
  error: string | null;
  /** Its exit code once it ended by itself; null when it was stopped, timed out or couldn't start. */
  code?: number | null;
  /** Its record changes (`HALFDESK_RECORDS_OUT`), for the caller to apply when it succeeded. */
  changes: RecordChange[];
  /** Records lines it wrote that couldn't be read. */
  problems: string[];
  /** Fields it gave that its collections don't declare: left out of the changes. */
  unknown: UnknownField[];
}

function readCapped(file: string, limit: number): string | null {
  try {
    return statSync(file).size > limit ? null : readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Runs a script action: the records files (`HALFDESK_RECORDS_IN` and `_OUT`), the output file (`HALFDESK_OUTPUT`),
 * the timeout, and the scrub of stored key values from the log and from everything it returns.
 */
export async function executeScript(exec: ActionExec): Promise<ActionExecResult> {
  const { folder, file, args, records, dir, logFile, timeoutSeconds, signal } = exec;
  mkdirSync(dir, { recursive: true });
  const prefix = join(dir, randomUUID().slice(0, 8));
  const files = records ? { in: `${prefix}-in.json`, out: `${prefix}-out.jsonl` } : null;
  const outputFile = `${prefix}-output.json`;
  if (files && records) {
    writeFileSync(files.in, records.text, 'utf8');
    writeFileSync(files.out, '', 'utf8');
  }
  writeFileSync(outputFile, '', 'utf8');

  const control = new AbortController();
  let timedOut = false;
  const stop = () => control.abort();
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) control.abort();
  const fire = () => {
    timedOut = true;
    control.abort();
  };
  let remaining = timeoutSeconds * 1000;
  let since = Date.now();
  let paused = 0;
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(fire, remaining);
  exec.clock?.({
    pause() {
      if (paused++ > 0) return;
      clearTimeout(timer);
      remaining -= Date.now() - since;
    },
    resume() {
      if (paused === 0 || --paused > 0) return;
      since = Date.now();
      timer = setTimeout(fire, Math.max(0, remaining));
    },
  });
  try {
    const result = await runScript({
      folder,
      file,
      args,
      env: scriptEnv({
        folder,
        keys: { ...exec.env, ...(files ? { HALFDESK_RECORDS_IN: files.in, HALFDESK_RECORDS_OUT: files.out } : {}), HALFDESK_OUTPUT: outputFile },
        hasBin: exec.hasBin,
      }),
      logFile,
      signal: control.signal,
      secrets: exec.secrets,
      ...(exec.onOutput ? { onOutput: exec.onOutput } : {}),
    });
    const secrets = exec.secrets();
    const parsed = parseActionOutput(result.stdout, readCapped(outputFile, OUTPUT_FILE_LIMIT));
    const summary = scrub(result.stdout ? parsed.summary : result.summary, secrets);
    const output = scrub(parsed.output, secrets);
    const none = { changes: [], problems: [], unknown: [] };
    if (timedOut) return { status: 'failed', summary, output, error: `The action took longer than ${timeoutSeconds} s and was stopped.`, ...none };
    if (result.stopped || signal.aborted) return { status: 'stopped', summary, output, error: null, ...none };
    if (!result.ok) {
      // A script that said why it failed in its RESULT line is clearer than its exit code.
      const error = parsed.ok === false && summary ? summary : result.error === null ? null : scrub(result.error, secrets);
      return { status: 'failed', summary, output, error, code: result.code, ...none };
    }
    if (parsed.ok === false) return { status: 'failed', summary, output, error: summary ?? 'The action reported that it failed.', ...none };
    if (!files || !records) return { status: 'ok', summary, output, error: null, ...none };
    const text = readCapped(files.out, OUTPUT_FILE_LIMIT);
    if (text === null && existsSync(files.out)) return { status: 'failed', summary, output, error: RECORDS_TOO_BIG, ...none };
    const { changes, problems, unknown } = parseRecordsOut(text ?? '', records.specs);
    return { status: 'ok', summary, output, error: null, changes, problems: problems.map((problem) => `line ${problem.line}: ${problem.message}`), unknown };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    for (const path of [outputFile, files?.in, files?.out]) if (path) rmSync(path, { force: true });
  }
}
