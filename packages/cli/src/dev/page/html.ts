import type { BuildProblem } from '@halfdesk/types';
import type { PendingGate } from '../runs';
import type { DataChoice } from '../scratch';

/**
 * The dev page's HTML (served by `server.ts`; its script is `page/index.ts`, bundled to `dist/dev-page.js`). A thin
 * bar above the frame: the data choice, width presets, Reload, the build's state and the last problems, and a
 * non-modal approval card for gates. Calm and flat, with the app's tokens from kit.css, light and dark.
 */

export interface PageConfig {
  /** The per-session token every POST and the event stream carry. Only this page holds it. */
  token: string;
  frameUrl: string;
  name: string;
  data: DataChoice;
  build: { ok: boolean; problems: BuildProblem[]; warnings: BuildProblem[] } | null;
  gates: PendingGate[];
}

const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
/** JSON inside a script element: `<` escaped, so no `</script>` can end it early. */
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

const STYLE = `
:root { color-scheme: light dark; }
html, body { height: 100%; margin: 0; }
body { display: flex; flex-direction: column; background: var(--bg-subtle); color: var(--fg); font-size: 14px; line-height: 20px; }
::selection { background: var(--selection); }
button, select { font: inherit; color: inherit; }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.bar { flex: none; display: flex; align-items: center; gap: 12px; height: 48px; padding: 0 16px; border-bottom: 1px solid var(--border); background: var(--bg); min-width: 0; }
.name { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 28ch; }
.sep { width: 1px; height: 16px; background: var(--border); flex: none; }
.field { display: flex; align-items: center; gap: 6px; color: var(--fg-secondary); }
select { height: 28px; padding: 0 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); cursor: pointer; }
.group { display: flex; border: 1px solid var(--border); border-radius: 6px; overflow: hidden; }
.group button { height: 26px; padding: 0 8px; border: 0; border-left: 1px solid var(--border); background: var(--bg); color: var(--fg-secondary); cursor: pointer; font-variant-numeric: tabular-nums; }
.group button:first-child { border-left: 0; }
.group button[aria-pressed='true'] { background: var(--bg-emphasis); color: var(--fg); font-weight: 500; }
.ghost { height: 28px; padding: 0 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); cursor: pointer; white-space: nowrap; }
.ghost:hover, .group button:hover, select:hover { background: var(--bg-muted); }
a.ghost { display: inline-flex; align-items: center; box-sizing: border-box; color: inherit; text-decoration: none; }
.status { display: flex; align-items: center; gap: 6px; margin-left: auto; color: var(--fg-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.dot { width: 8px; height: 8px; border-radius: 9999px; background: var(--status-idle); flex: none; }
.status[data-tone='running'] .dot { background: var(--status-running); }
.status[data-tone='waiting'] .dot { background: var(--status-waiting); }
.status[data-tone='failed'] .dot { background: var(--status-failed); }
#problems-toggle[data-count='0'] { color: var(--fg-tertiary); }
.problems { flex: none; max-height: 30vh; overflow: auto; margin: 0; padding: 8px 16px; list-style: none; border-bottom: 1px solid var(--border); background: var(--bg); font-size: 13px; }
.problems li { padding: 4px 0; display: flex; gap: 12px; overflow-wrap: anywhere; }
.problems time { color: var(--fg-tertiary); font-variant-numeric: tabular-nums; flex: none; }
.problems .empty { color: var(--fg-tertiary); }
.stage { flex: 1; position: relative; min-height: 0; overflow: auto; }
.viewport { position: relative; height: 100%; margin: 0 auto; background: var(--bg); }
.viewport.framed { border-left: 1px solid var(--border); border-right: 1px solid var(--border); }
.viewport iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: var(--bg); opacity: 0; transition: opacity 180ms cubic-bezier(0.16, 1, 0.3, 1); }
.viewport iframe.shown { opacity: 1; }
.overlay { position: absolute; left: 16px; right: 16px; top: 16px; max-width: 720px; margin: 0 auto; padding: 16px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); box-shadow: var(--shadow-layer); }
.overlay h2 { margin: 0 0 4px; font-size: 16px; line-height: 24px; font-weight: 600; }
.overlay p { margin: 0 0 12px; color: var(--fg-secondary); }
.overlay ul { margin: 0; padding: 0; list-style: none; font-size: 13px; }
.overlay li { padding: 6px 0; border-top: 1px solid var(--border); overflow-wrap: anywhere; }
.overlay code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; color: var(--fg-secondary); }
.approval { position: fixed; left: 16px; bottom: 16px; width: min(360px, calc(100vw - 32px)); padding: 16px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); box-shadow: var(--shadow-dialog); transition: opacity 180ms cubic-bezier(0.16, 1, 0.3, 1), transform 180ms cubic-bezier(0.16, 1, 0.3, 1); }
.approval[hidden] { display: block; opacity: 0; transform: translateY(8px); pointer-events: none; visibility: hidden; }
.approval.flash { outline: 2px solid var(--focus); outline-offset: 2px; }
.approval-head { display: flex; align-items: center; gap: 8px; color: var(--fg-secondary); font-size: 13px; }
.approval-head .dot { background: var(--status-waiting); }
.approval-title { margin: 8px 0 4px; font-weight: 600; font-size: 16px; line-height: 24px; overflow-wrap: anywhere; }
.approval-detail { margin: 0 0 16px; color: var(--fg-secondary); overflow-wrap: anywhere; }
.approval-actions { display: flex; justify-content: flex-end; gap: 8px; }
.approval-actions button { height: 32px; padding: 0 12px; border-radius: 6px; cursor: pointer; font-weight: 500; }
.secondary { border: 1px solid var(--border); background: var(--bg); }
.secondary:hover { background: var(--bg-muted); }
.primary { border: 1px solid var(--inverse-bg); background: var(--inverse-bg); color: var(--inverse-fg); }
.primary:hover { background: var(--inverse-bg-hover); }
body.bare .bar, body.bare .problems, body.bare .approval, body.bare .overlay { display: none !important; }
body.bare { background: var(--bg); }
@media (max-width: 760px) { .field span, .name { display: none; } }
@media (prefers-reduced-motion: reduce) { .viewport iframe, .approval { transition: none; } }
`;

const WIDTHS = [
  ['full', 'Full'],
  ['1280', '1280'],
  ['1024', '1024'],
  ['768', '768'],
  ['390', '390'],
] as const;

export function pageHtml(config: PageConfig): string {
  const options = (['demo', 'empty', 'worst'] as const).map((data) => `<option value="${data}"${data === config.data ? ' selected' : ''}>${data}</option>`).join('');
  const widths = WIDTHS.map(([value, label]) => `<button type="button" data-width="${value}" aria-pressed="${value === 'full'}">${label}</button>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(config.name)} · halfdesk dev</title>
<link rel="stylesheet" href="/kit.css"><style>${STYLE}</style></head>
<body>
<header class="bar">
<span class="name" title="${escape(config.name)}">${escape(config.name)}</span>
<span class="sep" aria-hidden="true"></span>
<label class="field"><span>Data</span><select id="data" aria-label="Data">${options}</select></label>
<div class="group" role="group" aria-label="Page width">${widths}</div>
<span class="status" id="status" role="status" data-tone="idle"><span class="dot" aria-hidden="true"></span><span id="status-text">Starting</span></span>
<button type="button" class="ghost" id="problems-toggle" aria-expanded="false" aria-controls="problems" data-count="0">No problems</button>
<a class="ghost" href="/setup" target="_blank" rel="noopener" title="The setup chat people get, from suite.yaml">Setup</a>
<button type="button" class="ghost" id="reload" title="Reload the dashboard (Ctrl+R reloads the page too)">Reload</button>
</header>
<ul class="problems" id="problems" hidden><li class="empty">Errors from the dashboard, its calls and its build show here, newest first. The full log is .halfdesk-dev/dev-log.jsonl.</li></ul>
<main class="stage"><div class="viewport" id="viewport"></div>
<div class="overlay" id="overlay" hidden><h2>The dashboard didn't build</h2><p>The last good build stays on screen. Fix these and save; it rebuilds on its own.</p><ul id="overlay-list"></ul></div></main>
<aside class="approval" id="approval" hidden aria-label="Waiting for approval">
<div class="approval-head"><span class="dot" aria-hidden="true"></span><span id="approval-count">Waiting for you</span></div>
<p class="approval-title" id="approval-title"></p>
<p class="approval-detail" id="approval-detail"></p>
<div class="approval-actions"><button type="button" class="secondary" id="reject">Reject</button><button type="button" class="primary" id="approve">Approve</button></div>
</aside>
<script type="application/json" id="dev-config">${scriptJson(config)}</script>
<script src="/page.js"></script>
</body></html>`;
}

/** The frame's shell, as the app's main process serves it: the kit's CSS, the runtime, then the compiled dashboard. */
export function frameHtml(buildId: string): string {
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">',
    '<link rel="stylesheet" href="_app/kit.css"></head>',
    '<body><div id="root"></div>',
    '<script crossorigin src="_app/runtime.js"></script>',
    `<script crossorigin src="_app/app.js?b=${encodeURIComponent(buildId)}"></script>`,
    '</body></html>',
  ].join('');
}
