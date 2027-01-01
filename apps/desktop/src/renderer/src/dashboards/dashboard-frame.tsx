import { HOST_SDK_METHODS, RpcError, type DevFrameLog, type EditJob, type HostSdkMethod, type SuiteId, type RunId } from '@halfdesk/types';
import { isBenignError, parseCall, type FrameView as FrameViewState, type SdkMethod, type SdkParams } from '@halfdesk/dashboard/protocol';
import { useEffect, useRef, useState } from 'react';
import { Button, cn, LoadingButton, Spinner } from '@halfdesk/ui';
import { pathForFile, platform } from '@/lib/api';
import { call, errorMessage, listen } from '@/lib/data';
import type { FrameDraft } from './suggestion-state';
import { frameEventFor, hello, keyEventFor, parseFrameMessage, type HostMessage } from './wire';

/** An error the dashboard's code reported: its message, and where it happened when the frame knows. */
export interface FrameError {
  message: string;
  stack: string | null;
  componentStack: string | null;
}

/** Which frame an error came from: a suggestion's draft, a waiting change's preview (`loaded` false: it didn't mount), or neither. */
export interface FrameOrigin {
  draft: FrameDraft | null;
  reviewId: string | null;
  loaded: boolean;
}

/** What the host lends the relay: its approval sheet (M5b D11). */
export interface FrameHost {
  openApprovals: (target: { runId: RunId; stepId: string }) => void;
  /**
   * A run the dashboard started was refused until something is connected, or the frame asked (`connect.show`): the host
   * opens Connect (Setup), on that key when one is named.
   */
  openConnect?: (key?: string) => void;
  /** M11: the frame asked for the setup chat (`setup.open`), at one thing left when `item` names it. */
  openSetup?: (item?: string) => void;
}

/** How long a frame may take to say it rendered before the host shows it anyway. */
const READY_TIMEOUT = 2500;
/** The cross-fade between an old build and a new one (DESIGN.md: state changes, 180ms). */
const FADE = 180;
/** The app's calls give up after two minutes (main's `FORWARD_TIMEOUT_MS`). */
const CALLS_GIVE_UP = 110_000;

/** A frame on screen or on its way: the mounted URL it loads, and the draft (M6b) or change preview it runs, if any. */
interface Frame {
  key: number;
  src: string;
  url: string;
  draft: FrameDraft | null;
  reviewId: string | null;
  shown: boolean;
}

/**
 * A suite's dashboard in a sandboxed iframe: scripts, and pop-ups that main sends to the user's browser (https only);
 * no same-origin, forms, downloads or top navigation. Main
 * mints the `dashboard://<token>/` URL; the frame talks to the app only over the MessageChannel port it gets on each
 * load. The renderer only carries messages: calls go to the orchestrator with this suite's id added (a frame never
 * names a suite), results and this suite's events come back.
 *
 * A new build (or Reload) loads a second frame underneath; once it says it rendered, it fades in over the old one and
 * the old one goes, so the dashboard never flashes empty or shifts. A suggested update's draft (M6b) is the same move:
 * main mounts the draft under its own token, the draft's frame fades in over the dashboard, and back again on Discard.
 * Each frame keeps its token until it has faded out. Mount it with `key={suiteId}`: it doesn't follow a new suite.
 * A waiting chat change's preview is the same move again, under its own token, and wins over a draft.
 *
 * Every new frame opens where the user was in the one before (its page, tabs and open sheet): the newest frame reports
 * its view, and the next frame's hello carries it back.
 */
export function DashboardFrame({
  suiteId,
  draft: suggested,
  reviewId,
  version,
  job,
  title,
  host,
  onError,
  dev = false,
  waiting = false,
}: {
  suiteId: SuiteId;
  /** M6b: the suggestion whose draft to run instead of the dashboard's own build, or null. */
  draft: FrameDraft | null;
  /** A waiting chat change whose proposed version to run instead (its preview), or null. It wins over a draft. */
  reviewId: string | null;
  /** M8b: the suite is in developer mode: frames get `hello.dev`, and their console, errors and own calls go to its log. */
  dev?: boolean;
  /** What the dashboard asks for waits until the keyring is unlocked (`waitingForKeyring`). */
  waiting?: boolean;
  /** Changes when the frame should load again: a new build id (the draft's, while one shows), or Reload. */
  version: string;
  /** The suite's edit job, handed to each frame with its port. */
  job: EditJob | null;
  title: string;
  host: FrameHost;
  /** An error the frame reported, with what it was running. */
  onError: (error: FrameError, origin: FrameOrigin) => void;
}) {
  const draft = reviewId ? null : suggested;
  const [target, setTarget] = useState<{ url: string; draft: FrameDraft | null; reviewId: string | null } | null>(null);
  const [mountError, setMountError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [frames, setFrames] = useState<Frame[]>([]);
  const [broken, setBroken] = useState(false);
  const [retries, setRetries] = useState(0);
  // A frame that broke is remounted once on its own; if the new one breaks too, the host says so and offers Reload.
  const remounted = useRef<string | null>(null);
  const counter = useRef(0);
  const ports = useRef(new Set<MessagePort>());
  // Every URL main minted for this page and not yet forgotten.
  const mounted = useRef(new Set<string>());
  const jobRef = useRef(job);
  jobRef.current = job;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const reviewRef = useRef(reviewId);
  reviewRef.current = reviewId;
  // Where the user is in the newest frame, for the next one's hello.
  const viewRef = useRef<FrameViewState | undefined>(undefined);
  // Read through a ref by each call, so a new host object never reconnects a frame's port.
  const hostRef = useRef(host);
  hostRef.current = host;
  const devRef = useRef(dev);
  devRef.current = dev;
  const suggestionId = draft?.suggestionId ?? null;

  // Until the first answer the dashboard has only placeholders, so the wait takes their place. A wait longer than the
  // app's calls leaves them failed: the frame loads again after it.
  const [answered, setAnswered] = useState(false);
  const covered = waiting && !answered;
  useEffect(() => {
    if (!covered) return;
    const since = Date.now();
    return () => {
      if (Date.now() - since > CALLS_GIVE_UP) setRetries((n) => n + 1);
    };
  }, [covered]);

  // Main mints a token per mount: one for the dashboard's own build, one per draft shown. A mount that answers after
  // we moved on is let go.
  useEffect(() => {
    let live = true;
    setMountError(null);
    call('dashboards.mount', { suiteId, ...(suggestionId ? { suggestionId } : {}), ...(reviewId ? { reviewId } : {}) }).then(
      (result) => {
        if (!live) {
          void call('dashboards.unmount', { url: result.url }).catch(() => {});
          return;
        }
        mounted.current.add(result.url);
        setTarget({ url: result.url, draft: draftRef.current, reviewId: reviewRef.current });
      },
      (cause: unknown) => {
        if (!live) return;
        // A draft or a preview that can't be mounted counts as one that broke, and the shown frame stays; the
        // dashboard's own build says so in place.
        const error = { message: errorMessage(cause), stack: null, componentStack: null };
        if (reviewRef.current) onErrorRef.current(error, { draft: null, reviewId: reviewRef.current, loaded: false });
        else if (draftRef.current) onErrorRef.current(error, { draft: draftRef.current, reviewId: null, loaded: false });
        else setMountError(errorMessage(cause));
      },
    );
    return () => {
      live = false;
    };
  }, [suiteId, suggestionId, reviewId, attempt]);

  // Each new version is a new frame on top, hidden until it's ready. The shown frame stays under it; one still on its
  // way is dropped, so stepping quickly never leaves the area empty.
  useEffect(() => {
    if (!target || (target.draft?.suggestionId ?? null) !== suggestionId || target.reviewId !== reviewId) return;
    counter.current += 1;
    const key = counter.current;
    setBroken(false);
    setFrames((current) => [
      ...current.filter((frame) => frame.shown).slice(-1),
      { key, src: versioned(target.url, key), url: target.url, draft: target.draft, reviewId: target.reviewId, shown: false },
    ]);
  }, [target, suggestionId, reviewId, version, retries]);

  // A token is forgotten once no frame uses it and it isn't the one to show; all of them when the page goes.
  useEffect(() => {
    for (const url of mounted.current) {
      if (url === target?.url || frames.some((frame) => frame.url === url)) continue;
      mounted.current.delete(url);
      void call('dashboards.unmount', { url }).catch(() => {});
    }
  }, [frames, target]);
  useEffect(() => {
    const urls = mounted.current;
    return () => {
      for (const url of urls) void call('dashboards.unmount', { url }).catch(() => {});
      urls.clear();
    };
  }, []);

  // This suite's events go to every connected frame.
  useEffect(
    () =>
      listen((event) => {
        if (event.name !== 'dashboards.frame') return;
        const forFrame = frameEventFor(suiteId, event.payload);
        if (!forFrame) return;
        const message: HostMessage = { type: 'event', event: forFrame };
        for (const port of ports.current) port.postMessage(message);
      }),
    [suiteId],
  );

  const show = (key: number) => {
    setFrames((current) => current.map((frame) => (frame.key === key ? { ...frame, shown: true } : frame)));
    // The older frame goes once the new one has faded in over it.
    window.setTimeout(() => setFrames((current) => current.filter((frame) => frame.key >= key)), FADE + 40);
  };

  const failed = (frame: Frame, error: FrameError) => {
    // A draft that breaks before it showed never fades in: the page moves on, and this frame goes.
    if (frame.draft && !frame.shown) setFrames((current) => current.filter((other) => other.key !== frame.key));
    onErrorRef.current(error, { draft: frame.draft, reviewId: frame.reviewId, loaded: true });
  };

  if (mountError) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <p className="max-w-[400px] text-center text-body text-fg-secondary [overflow-wrap:anywhere]">
          Couldn’t open the dashboard: {mountError}{' '}
          <button type="button" className="text-fg underline underline-offset-2" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </p>
      </div>
    );
  }

  const anyShown = frames.some((frame) => frame.shown);
  return (
    <div className="relative h-full w-full">
      {!anyShown && <FrameLoading />}
      {frames.map((frame, index) => (
        <FrameView
          key={frame.key}
          src={frame.src}
          title={frame.reviewId ? `${title}, previewing a change` : frame.draft ? `${title}, running the suggested update “${frame.draft.title}”` : title}
          suiteId={suiteId}
          draft={frame.draft}
          shown={frame.shown}
          // Only the newest frame takes input; an outgoing one is inert while it fades.
          current={index === frames.length - 1}
          jobRef={jobRef}
          hostRef={hostRef}
          devRef={devRef}
          viewRef={viewRef}
          ports={ports.current}
          onReady={() => show(frame.key)}
          onAnswer={() => setAnswered(true)}
          onError={(error) => failed(frame, error)}
          onBroken={() => {
            if (remounted.current !== version) {
              remounted.current = version;
              setRetries((n) => n + 1);
            } else {
              setBroken(true);
            }
          }}
        />
      ))}
      {waiting && <KeyringWait covering={covered} />}
      {broken && (
        <div className="absolute inset-0 flex items-center justify-center bg-bg px-6 transition-opacity duration-180 ease-out starting:opacity-0">
          <div className="flex max-w-[400px] flex-col items-center text-center">
            <h2 className="text-title-sm text-fg">The dashboard left its page</h2>
            <p className="mt-1 text-body text-fg-secondary">Dashboards can’t navigate, so it was stopped. Reload it to start it again.</p>
            <Button className="mt-6" onClick={() => setRetries((n) => n + 1)}>
              Reload dashboard
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function versioned(url: string, version: number): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set('v', String(version));
    return parsed.toString();
  } catch {
    return url;
  }
}

/** Shown only if the first frame takes a moment, so a quick load doesn't flash a spinner. */
function FrameLoading() {
  return (
    <div
      aria-busy
      className="absolute inset-0 flex items-center justify-center gap-2 text-caption text-fg-tertiary transition-opacity delay-400 duration-180 ease-out starting:opacity-0"
    >
      <Spinner />
      Loading the dashboard
    </div>
  );
}

/**
 * Linux: the dashboard waits for the keyring's unlock prompt, in one line, over its placeholders (`covering`) or above
 * what it shows already. Try again brings the prompt back when it's gone.
 */
function KeyringWait({ covering }: { covering: boolean }) {
  const [trying, setTrying] = useState(false);
  const again = () => {
    setTrying(true);
    void call('keys.keychain', { tryAgain: true })
      .catch(() => {})
      .finally(() => setTrying(false));
  };
  return (
    <div
      role="status"
      className={cn(
        'absolute z-1 flex gap-3 bg-bg px-6 text-caption text-fg-secondary transition-opacity duration-180 ease-out starting:opacity-0',
        // At the top either way: the system's prompt opens over the middle.
        covering ? 'inset-0 items-start justify-center pt-12' : 'inset-x-0 top-0 items-center border-b border-border py-2',
      )}
    >
      <p className="min-w-0 py-1">Waiting for this computer’s password store (keyring) to be unlocked.</p>
      <LoadingButton size="sm" className="shrink-0" loading={trying} onClick={again}>
        Try again
      </LoadingButton>
    </div>
  );
}

function FrameView({
  src,
  title,
  suiteId,
  draft,
  shown,
  current,
  jobRef,
  hostRef,
  devRef,
  viewRef,
  ports,
  onReady,
  onAnswer,
  onError,
  onBroken,
}: {
  src: string;
  title: string;
  suiteId: SuiteId;
  /** The draft this frame runs, told to it in the hello. Fixed for the frame's life. */
  draft: FrameDraft | null;
  shown: boolean;
  current: boolean;
  jobRef: { current: EditJob | null };
  hostRef: { current: FrameHost };
  devRef: { current: boolean };
  /** Where the user is: the newest frame keeps it current, and each frame's hello carries it. */
  viewRef: { current: FrameViewState | undefined };
  ports: Set<MessagePort>;
  onReady: () => void;
  /** A call was answered: the dashboard has something to show. */
  onAnswer: () => void;
  onError: (error: FrameError) => void;
  onBroken: () => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const latest = useRef({ onReady, onAnswer, onError, onBroken, current });
  latest.current = { onReady, onAnswer, onError, onBroken, current };
  const draftRef = useRef(draft);

  useEffect(() => {
    const iframe = ref.current;
    if (!iframe) return;
    let port: MessagePort | null = null;
    let readyTimer = 0;
    let ready = false;
    const markReady = () => {
      if (ready) return;
      ready = true;
      window.clearTimeout(readyTimer);
      latest.current.onReady();
    };

    const reply = (target: MessagePort, message: HostMessage) => {
      if (port === target) target.postMessage(message);
    };

    const onMessage = (target: MessagePort) => (event: MessageEvent) => {
      const message = parseFrameMessage(event.data);
      if (!message) return;
      switch (message.type) {
        case 'call': {
          const checked = parseCall(message);
          if (!checked.ok) {
            reply(target, { type: 'result', id: message.id, ok: false, error: { message: checked.message } });
            return;
          }
          relay(suiteId, checked.method, checked.params, hostRef.current, devRef.current).then(
            (result) => {
              latest.current.onAnswer();
              reply(target, { type: 'result', id: message.id, ok: true, result });
            },
            (cause: unknown) => {
              // A run refused for something missing opens Connect in the app, and the dashboard says nothing was spent.
              const missing = cause instanceof RpcError && cause.code === 'requirements_missing';
              if (missing) hostRef.current.openConnect?.();
              const text = missing ? `${errorMessage(cause)} Nothing was spent; Connect is open in the app.` : errorMessage(cause);
              reply(target, { type: 'result', id: message.id, ok: false, error: { message: text } });
            },
          );
          return;
        }
        case 'key': {
          const init = keyEventFor(message.key, platform === 'darwin');
          if (init) window.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
          return;
        }
        case 'ready':
          markReady();
          return;
        case 'error':
          // A dashboard built with an older kit still forwards ResizeObserver's notices; they never reach the user.
          if (isBenignError(message.message)) return;
          latest.current.onError({ message: message.message, stack: message.stack, componentStack: message.componentStack ?? null });
          if (devRef.current) devLog(suiteId, { type: 'error', message: message.message, stack: message.stack });
          return;
        case 'console':
          if (devRef.current) devLog(suiteId, { type: 'console', level: message.level, message: message.message });
          return;
        case 'view':
          // Only the newest frame takes input, so only its view counts.
          if (latest.current.current) viewRef.current = message.view;
          return;
      }
    };

    // A frame loads once. A second load means it navigated (main blocks that, and Chromium shows an error page): it
    // gets no port, and the host says the dashboard stopped.
    let loads = 0;
    const onLoad = () => {
      loads += 1;
      if (port) {
        ports.delete(port);
        port.close();
        port = null;
      }
      if (loads > 1) {
        window.clearTimeout(readyTimer);
        latest.current.onBroken();
        return;
      }
      const channel = new MessageChannel();
      port = channel.port1;
      port.onmessage = onMessage(port);
      ports.add(port);
      // The frame's origin is opaque (sandboxed without same-origin), so '*' is the only target that reaches it.
      iframe.contentWindow?.postMessage(hello(jobRef.current, draftRef.current, devRef.current, viewRef.current), '*', [channel.port2]);
      window.clearTimeout(readyTimer);
      readyTimer = window.setTimeout(markReady, READY_TIMEOUT);
    };

    iframe.addEventListener('load', onLoad);
    return () => {
      iframe.removeEventListener('load', onLoad);
      window.clearTimeout(readyTimer);
      if (port) {
        ports.delete(port);
        port.close();
      }
    };
  }, [suiteId, ports, jobRef, hostRef, devRef, viewRef]);

  return (
    <iframe
      ref={ref}
      src={src}
      title={title}
      // No allow-same-origin, so the frame can't reach the app's storage, DOM or bridge. Pop-ups reach main's window-open
      // handler, which sends https to the user's browser and denies the rest (spike: frame.md).
      sandbox="allow-scripts allow-popups allow-forms"
      // The kit's Copy buttons write to the clipboard; main grants dashboards that one permission and nothing else.
      allow="clipboard-write"
      referrerPolicy="no-referrer"
      inert={!current || undefined}
      className={cn(
        'absolute inset-0 size-full border-0 bg-bg transition-opacity duration-180 ease-out motion-reduce:duration-120',
        shown ? 'opacity-100' : 'pointer-events-none opacity-0',
      )}
    />
  );
}

/**
 * Carries one checked SDK call. Opening or revealing a file is the host's job: the orchestrator resolves the path
 * inside the suite folder, then the app opens it. `approvals.show` opens the host's approval sheet on a gate and
 * answers `{}`. Files from outside the suite go to main, which shows its Open or Save dialog. Everything else goes to
 * the orchestrator as it is, `runs.decide` on any of the suite's gates included (the user's decision of 2026-11-30):
 * the orchestrator checks the gate and records it as decided from the dashboard.
 */
async function relay(suiteId: SuiteId, method: SdkMethod, params: unknown, host: FrameHost, dev: boolean): Promise<unknown> {
  if (isHostMethod(method)) {
    const started = performance.now();
    // A drop's File objects can't cross to main for the log: their names stand in.
    const logged = method === 'files.importDropped' ? { ...(params as object), files: (params as SdkParams<'files.importDropped'>).files.map((file) => file.name) } : params;
    try {
      const result = await answerHere(suiteId, method, params, host);
      if (dev) devLog(suiteId, { type: 'call', method, params: logged, ok: true, error: null, ms: Math.round(performance.now() - started) });
      return result;
    } catch (cause) {
      if (dev) devLog(suiteId, { type: 'call', method, params: logged, ok: false, error: errorMessage(cause).slice(0, 4000), ms: Math.round(performance.now() - started) });
      throw cause;
    }
  }
  return call('dashboards.call', { suiteId, method, params });
}

const isHostMethod = (method: SdkMethod): method is HostSdkMethod => (HOST_SDK_METHODS as readonly string[]).includes(method);

/** The calls the app answers itself, never the orchestrator (which logs every other call in developer mode). */
async function answerHere(suiteId: SuiteId, method: HostSdkMethod, params: unknown, host: FrameHost): Promise<unknown> {
  switch (method) {
    case 'approvals.show': {
      const { runId, stepId } = params as SdkParams<'approvals.show'>;
      host.openApprovals({ runId: runId as RunId, stepId });
      return {};
    }
    case 'connect.show': {
      const { key } = params as SdkParams<'connect.show'>;
      // Only a key the suite declares opens its row; anything else opens Connect at the first missing row.
      host.openConnect?.(key);
      return {};
    }
    case 'setup.open': {
      const { item } = params as SdkParams<'setup.open'>;
      host.openSetup?.(item);
      return {};
    }
    case 'files.open':
    case 'files.reveal': {
      const { path } = params as { path: string };
      const resolved = await call('dashboards.filePath', { suiteId, path });
      await call(method, { path: resolved.path });
      return {};
    }
    // Files from outside the suite: main's dialogs, so the user picks every location.
    case 'files.import':
      return call('files.import', { ...(params as SdkParams<'files.import'>), suiteId });
    case 'files.importDropped': {
      // Each dropped file's place on disk, from the drop itself; a File made in code has none.
      const { files, accept } = params as SdkParams<'files.importDropped'>;
      const paths = files.map((file) => pathForFile(file));
      if (paths.some((path) => !path)) throw new Error('Only files dropped from your computer can be imported.');
      return call('files.importPaths', { suiteId, paths, ...(accept ? { accept } : {}) });
    }
    case 'files.export':
      return call('files.export', { ...(params as SdkParams<'files.export'>), suiteId });
    case 'files.openExported':
    case 'files.revealExported':
      await call(method, { ...(params as SdkParams<'files.openExported'>), suiteId });
      return {};
  }
}

/** M8b: one line for the suite's developer log. A log line never breaks the dashboard. */
function devLog(suiteId: SuiteId, entry: DevFrameLog): void {
  void call('dev.frameLog', { suiteId, entry }).catch(() => {});
}
