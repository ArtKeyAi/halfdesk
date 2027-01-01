import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  createRpcClient,
  orchestratorApi,
  orchestratorEvents,
  parseEvent,
  RpcError,
  type EventOf,
  type MethodName,
  type OrchestratorApi,
  type OrchestratorEvents,
  type OrchestratorStatus,
  type Params,
  type Result,
  type RpcClient,
} from '@halfdesk/types';
import { app, utilityProcess, type UtilityProcess } from 'electron';
import { countsTowardRestartLimit, createRestartLimit, startTimeoutMs } from './background';
import { suitesDir } from './files';
import { allowsTestServer, serverUrl } from './launch-env';
import { launchArgs } from './login';

const STOP_TIMEOUT_MS = 2_000;
const REQUEST_TIMEOUT_MS = 5_000;
// The first answer waits for settings and, on macOS and Linux, the login shell's PATH (up to 3 s): 15 s, or a minute on
// the first start of a new version (startTimeoutMs).
const LAST_VERSION_FILE = 'last-started-version';
// Forwarded calls can start agents, scan the machine or test an MCP server.
const FORWARD_TIMEOUT_MS = 120_000;
const RESTART_DELAY_MS = 1_000;
const RESTARTS_PER_HOUR = 3;

/** The app's own binary: the AppImage on Linux, so it stays right when the AppImage is updated in place. */
const appExe = () => process.env['APPIMAGE'] || app.getPath('exe');

/** The settings a development run or a test instance was started with, which a restart of it needs too. */
const RELAUNCH_ENV = ['HALFDESK_USER_DATA', 'HALFDESK_TEST_INSTANCE', 'HALFDESK_SUITES_DIR', 'HALFDESK_AGENT_HOME', 'HALFDESK_KEYCHAIN_SERVICE', 'HALFDESK_SERVER_URL'];

/**
 * How other agents' MCP doorway starts this app when it's closed (it adds `--hidden`, so it opens in the tray). A
 * development run needs Electron with the app's folder.
 */
function appLaunch(): { command: string; args: string[]; env: Record<string, string> } {
  const env: Record<string, string> = {};
  for (const name of RELAUNCH_ENV) if (process.env[name]) env[name] = process.env[name]!;
  return { command: appExe(), args: app.isPackaged ? launchArgs() : [app.getAppPath()], env };
}

function entryPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'orchestrator', 'index.mjs')
    : join(app.getAppPath(), '..', 'orchestrator', 'dist', 'index.mjs');
}

/**
 * Ends the orchestrator and every agent it started. On POSIX `kill` sends SIGTERM, and the orchestrator ends its agents
 * on the way out. On Windows `kill` would end it alone, leaving its agents running, so its whole tree goes.
 */
function kill(proc: UtilityProcess): void {
  if (process.platform !== 'win32' || proc.pid === undefined) {
    proc.kill();
    return;
  }
  const killer = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  // Whatever happened to its tree, the orchestrator itself must end: a quit waits for it.
  killer.once('exit', (code) => code !== 0 && proc.kill());
  killer.once('error', () => proc.kill());
}

/** The app version that last started the orchestrator, kept in the data folder; null before the first. */
function lastStartedVersion(): string | null {
  try {
    return readFileSync(join(app.getPath('userData'), LAST_VERSION_FILE), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

function rememberStartedVersion(version: string): void {
  try {
    writeFileSync(join(app.getPath('userData'), LAST_VERSION_FILE), version);
  } catch (error) {
    console.warn(`[main] Recording the started version failed: ${(error as Error).message}`);
  }
}

function forwardOutput(stream: NodeJS.ReadableStream | null, log: (line: string) => void): void {
  stream?.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString().split(/\r?\n/)) if (line) log(line);
  });
}

/** Starts, stops and talks to the orchestrator, which runs as an Electron utility process. */
export function createOrchestrator(
  onStatus: (status: OrchestratorStatus) => void,
  onEvent: (event: EventOf<OrchestratorEvents>) => void,
) {
  let child: UtilityProcess | null = null;
  let client: RpcClient<OrchestratorApi> | null = null;
  let status: OrchestratorStatus = { state: 'stopped', info: null, error: null, since: Date.now() };
  /** Set while the orchestrator starts, so requests made meanwhile wait for it instead of failing. */
  let starting: Promise<OrchestratorStatus> | null = null;
  /** True from start() to stop(): an unexpected exit in between restarts it. */
  let wanted = false;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  const mayRestart = createRestartLimit(RESTARTS_PER_HOUR, 60 * 60_000);
  /** The process killed because its first answer timed out: its exit restarts it without counting toward the limit. */
  let timedOut: UtilityProcess | null = null;

  function setStatus(next: Omit<OrchestratorStatus, 'since'>): void {
    status = { ...next, since: Date.now() };
    onStatus(status);
  }

  function start(): Promise<OrchestratorStatus> {
    wanted = true;
    clearTimeout(restartTimer);
    if (child) return starting ?? Promise.resolve(status);
    starting = launch().finally(() => {
      starting = null;
    });
    return starting;
  }

  async function launch(): Promise<OrchestratorStatus> {

    const path = entryPath();
    if (!existsSync(path)) {
      setStatus({ state: 'failed', info: null, error: `Orchestrator not found at ${path}.` });
      return status;
    }

    setStatus({ state: 'starting', info: null, error: null });
    const proc = utilityProcess.fork(path, [], {
      serviceName: 'Halfdesk Orchestrator',
      stdio: 'pipe',
      env: {
        ...process.env,
        HALFDESK_DATA_DIR: app.getPath('userData'),
        // M8: the installed app's version, for the marketplace's User-Agent and a `.dsuite`'s `appVersion`.
        HALFDESK_APP_VERSION: app.getVersion(),
        HALFDESK_SUITES_DIR: suitesDir(),
        // Other agents' MCP doorway runs with the app's binary as Node, and starts the app when it's closed (2026-12-10).
        HALFDESK_APP_EXE: appExe(),
        HALFDESK_APP_LAUNCH: JSON.stringify(appLaunch()),
        // An AppImage without FUSE: the doorway and the browser's messaging host start it as Node, unpacked too.
        ...(launchArgs().length > 0 ? { APPIMAGE_EXTRACT_AND_RUN: '1' } : {}),
        // Linux: a key read holds one of libuv's threads until its unlock prompt is answered, and for good when the
        // keyring restarts meanwhile. With the usual four, a few of those would stop all file access.
        ...(process.platform === 'linux' ? { UV_THREADPOOL_SIZE: '16' } : {}),
        // M12: only the installed app registers the browser extension's native messaging host for Chrome, Edge and Brave.
        HALFDESK_APP_PACKAGED: app.isPackaged ? '1' : '',
        // esbuild compiles dashboards (M5); its binary sits next to the bundle. Read when the bundle loads.
        ESBUILD_BINARY_PATH: join(dirname(path), process.platform === 'win32' ? 'esbuild.exe' : 'esbuild'),
        // M5b: the dashboard type check (native tsc plus the SDK's declarations), shipped with the dashboard runtime.
        ...(app.isPackaged ? { HALFDESK_CHECK_TYPES: join(process.resourcesPath, 'dashboard', 'check-types') } : {}),
        // M8: the server for the marketplace, as main resolved it (empty when this build has none). Set after the
        // spread, so a release build never takes a stray one from the shell.
        HALFDESK_SERVER_URL: serverUrl() ?? '',
        // Test signing keys only where another server is allowed: a release build never trusts them.
        HALFDESK_MARKET_TEST_KEYS: allowsTestServer() ? (process.env['HALFDESK_MARKET_TEST_KEYS'] ?? '') : '',
      },
    });
    const rpc = createRpcClient(orchestratorApi, (message) => proc.postMessage(message), {
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
    child = proc;
    client = rpc;

    forwardOutput(proc.stdout, (line) => console.log(line));
    forwardOutput(proc.stderr, (line) => console.error(line));
    proc.on('message', (message: unknown) => {
      if (rpc.receive(message)) return;
      const event = parseEvent(orchestratorEvents, message);
      if (event) onEvent(event);
      else console.warn('[main] Unexpected message from the orchestrator.');
    });
    proc.on('exit', (code) => {
      rpc.failAll(new RpcError('unavailable', 'The orchestrator stopped.'));
      if (child !== proc) return;
      const expected = status.state === 'stopping' || code === 0;
      const reason = timedOut === proc ? 'timeout' : 'exit';
      child = null;
      client = null;
      // A start that only timed out stays "starting" through its restart, so the window shows no failed page.
      if (!expected && reason === 'timeout' && wanted) setStatus({ state: 'starting', info: null, error: null });
      else
        setStatus(
          expected
            ? { state: 'stopped', info: null, error: null }
            : { state: 'failed', info: null, error: `The orchestrator exited with code ${code}.` },
        );
      // Schedules fire with the window closed, where nobody can click Restart: restart it, at most 3 times an hour.
      // Past that it stays failed until the user restarts it.
      if (!expected && wanted && (!countsTowardRestartLimit(reason) || mayRestart(Date.now()))) {
        console.warn('[main] The orchestrator exited unexpectedly; restarting it.');
        restartTimer = setTimeout(() => {
          if (wanted && !child) void start();
        }, RESTART_DELAY_MS);
      }
    });

    try {
      const version = app.getVersion();
      const timeoutMs = startTimeoutMs(version, lastStartedVersion());
      const info = await rpc.request('system.info', {}, { timeoutMs });
      if (child === proc) {
        setStatus({ state: 'running', info, error: null });
        rememberStartedVersion(version);
      }
    } catch (error) {
      if (child === proc) {
        if (error instanceof RpcError && error.code === 'timeout') timedOut = proc;
        else setStatus({ state: 'failed', info: null, error: (error as Error).message });
        kill(proc);
      }
    }
    return status;
  }

  /** Asks the orchestrator to shut down, and kills it if it hasn't exited after two seconds. */
  async function stop(): Promise<OrchestratorStatus> {
    wanted = false;
    clearTimeout(restartTimer);
    const proc = child;
    if (!proc) return status;

    setStatus({ state: 'stopping', info: status.info, error: null });
    const exited = new Promise<void>((resolve) => proc.once('exit', () => resolve()));
    client?.request('system.shutdown', {}, { timeoutMs: STOP_TIMEOUT_MS }).catch(() => {});

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = await Promise.race([
      exited.then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), STOP_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    if (timedOut) {
      console.warn('[main] The orchestrator did not exit in time; killing it.');
      kill(proc);
      await exited;
    }
    return status;
  }

  /** Forwards a method to the running orchestrator. Its schema is checked again on the way out and back. */
  async function request<M extends MethodName<OrchestratorApi>>(
    method: M,
    params: Params<OrchestratorApi, M>,
  ): Promise<Result<OrchestratorApi, M>> {
    if (starting) await starting;
    if (!client || status.state !== 'running') throw new RpcError('unavailable', 'The orchestrator is not running.');
    return client.request(method, params, { timeoutMs: FORWARD_TIMEOUT_MS });
  }

  async function restart(): Promise<OrchestratorStatus> {
    await stop();
    return start();
  }

  return {
    start,
    stop,
    restart,
    request,
    getStatus: () => status,
  };
}

export type Orchestrator = ReturnType<typeof createOrchestrator>;
