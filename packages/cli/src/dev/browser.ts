import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

/**
 * Edge or Chrome, already on the machine, driven headless over the DevTools protocol with Node's own WebSocket: no
 * new dependency. The browser gets its own temporary profile, which goes with it.
 */

const SEND_TIMEOUT_MS = 30_000;
const START_TIMEOUT_MS = 20_000;

/** The installed Edge or Chrome, or null. Edge comes with every Windows. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env): string | null {
  if (process.platform === 'win32') {
    const roots = [env['ProgramFiles(x86)'], env['ProgramFiles'], env['LOCALAPPDATA']].filter((root): root is string => !!root);
    const candidates = roots.flatMap((root) => [join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')]);
    return candidates.find((path) => existsSync(path)) ?? null;
  }
  if (process.platform === 'darwin') {
    const apps = ['Google Chrome.app/Contents/MacOS/Google Chrome', 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'Chromium.app/Contents/MacOS/Chromium'];
    const homes = ['/Applications', join(env['HOME'] ?? '', 'Applications')];
    return homes.flatMap((home) => apps.map((app) => join(home, app))).find((path) => existsSync(path)) ?? null;
  }
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable'];
  const dirs = (env['PATH'] ?? '').split(delimiter).filter(Boolean);
  for (const name of names) for (const dir of dirs) if (existsSync(join(dir, name))) return join(dir, name);
  return null;
}

type Listener = (params: Record<string, unknown>, sessionId: string | undefined) => void;

export interface Cdp {
  send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T>;
  on(method: string, listener: Listener): void;
}

function connect(url: string): Promise<{ cdp: Cdp; socket: WebSocket }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    let next = 1;
    const pending = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
    const listeners = new Map<string, Listener[]>();
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };
      if (message.id !== undefined) {
        const waiting = pending.get(message.id);
        if (!waiting) return;
        pending.delete(message.id);
        clearTimeout(waiting.timer);
        if (message.error) waiting.reject(new Error(message.error.message));
        else waiting.resolve(message.result as never);
      } else if (message.method) {
        for (const listener of listeners.get(message.method) ?? []) listener(message.params ?? {}, message.sessionId);
      }
    });
    socket.addEventListener('close', () => {
      for (const waiting of pending.values()) {
        clearTimeout(waiting.timer);
        waiting.reject(new Error('The browser closed.'));
      }
      pending.clear();
    });
    socket.addEventListener('error', () => reject(new Error("Couldn't connect to the browser's DevTools.")), { once: true });
    socket.addEventListener(
      'open',
      () =>
        resolve({
          socket,
          cdp: {
            send: (method, params = {}, sessionId) =>
              new Promise((done, fail) => {
                const id = next++;
                const timer = setTimeout(() => {
                  pending.delete(id);
                  fail(new Error(`The browser didn't answer ${method}.`));
                }, SEND_TIMEOUT_MS);
                pending.set(id, { resolve: done, reject: fail, timer });
                socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
              }),
            on: (method, listener) => listeners.set(method, [...(listeners.get(method) ?? []), listener]),
          },
        }),
      { once: true },
    );
  });
}

export interface Browser {
  cdp: Cdp;
  /** Closes the browser and removes its profile, whatever happened before. */
  close(): Promise<void>;
}

const exited = (child: ChildProcess, ms: number) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const timer = setTimeout(resolve, ms);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });

/**
 * Removes the temporary profile. The browser's helper processes let go of their files a moment after it exits, so this
 * tries for a few seconds; a profile still locked after that is left in the temp folder rather than failing the shot.
 */
async function removeProfile(profile: string): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      rmSync(profile, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((done) => setTimeout(done, 250));
    }
  }
}

export async function launchBrowser(executable: string): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), 'dash-shot-'));
  const child = spawn(
    executable,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--disable-background-networking',
      '--disable-component-update',
      // Edge signs a new profile in to the Windows account, even with sync off: never for a screenshot.
      '--disable-features=msForceBrowserSignIn,msImplicitSignin',
      // Edge starts itself again when Windows gave it a compatibility layer, which a terminal inside another app inherits.
      '--edge-skip-compat-layer-relaunch',
      '--hide-scrollbars',
      '--mute-audio',
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  );
  child.on('error', () => {});
  let socket: WebSocket | null = null;
  const close = async () => {
    try {
      socket?.close();
    } catch {
      // Closed already.
    }
    // A child that handed over has ended already: Browser.close ends the real browser, and removeProfile waits for it.
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited(child, 5000);
    await removeProfile(profile);
  };
  try {
    const port = await new Promise<string>((resolve, reject) => {
      const end = Date.now() + START_TIMEOUT_MS;
      const poll = () => {
        // Edge may still start itself again and end with code 0, before the real browser writes its port.
        if (child.exitCode || child.signalCode) return reject(new Error(`The browser stopped as it started (${child.signalCode ?? `exit code ${child.exitCode}`}).`));
        try {
          const text = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/);
          if (text[0] && text[1]) return resolve(`${text[0]}${text[1]}`);
        } catch {
          // Not written yet.
        }
        if (Date.now() > end) return reject(new Error("The browser didn't open its DevTools port."));
        setTimeout(poll, 100);
      };
      poll();
    });
    const [number, ...path] = port.split('/');
    const connected = await connect(`ws://127.0.0.1:${number}/${path.join('/')}`);
    socket = connected.socket;
    return {
      cdp: connected.cdp,
      async close() {
        await connected.cdp.send('Browser.close').catch(() => {});
        await close();
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
