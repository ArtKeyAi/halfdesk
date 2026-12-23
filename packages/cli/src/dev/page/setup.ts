import { BUNDLED_CATALOG, catalogService, type CatalogService, type DeclaredService, type ServiceCatalog, type SetupState, type SuiteOnboarding } from '@halfdesk/types';
import type { Problem } from '../../problems';

/**
 * `halfdesk dev`'s setup preview (`/setup`): the shared setup chat as the app runs it for this suite, drawn from
 * `suite.yaml` and the bundled catalog, still and read-only. The app's chat is the real one; this shows what people
 * will be asked, in order, and the setup findings `validate` would report. What the connect step holds comes from the
 * app's own `setupState`, so the two can't disagree: the picked features' services, and the browser when one needs it.
 */

export interface SetupPreview {
  name: string;
  /** Null when the suite doesn't load (then `problems` says why). */
  onboarding: SuiteOnboarding | null;
  /** The setup as it opens, with nothing connected yet. Null with `onboarding`. */
  setup: SetupState | null;
  /** The suite has `browser:` (optional: most suites don't). */
  browser: boolean;
  problems: Array<Pick<Problem, 'severity' | 'line' | 'message' | 'fix'>>;
  catalog?: ServiceCatalog;
  platform?: NodeJS.Platform;
}

const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const PROFILE_WORDS: Record<string, string> = { business: 'Business', voice: 'Voice', audience: 'Audience', brand: 'Brand' };

const STYLE = `
:root { color-scheme: light dark; }
body { margin: 0; background: var(--bg-subtle); color: var(--fg); font-size: 14px; line-height: 20px; }
.page { max-width: 680px; margin: 0 auto; padding: 24px 16px 64px; }
header { display: flex; align-items: baseline; gap: 12px; margin-bottom: 4px; }
h1 { margin: 0; font-size: 20px; line-height: 28px; font-weight: 600; }
.lede { margin: 0 0 24px; color: var(--fg-secondary); }
.findings { margin: 0 0 24px; padding: 12px 16px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); list-style: none; }
.findings li { padding: 4px 0; overflow-wrap: anywhere; }
.findings .sev { font-weight: 500; margin-right: 6px; }
.findings .error .sev { color: var(--status-failed); }
.findings .warning .sev { color: var(--status-waiting); }
.findings .fix { display: block; color: var(--fg-secondary); font-size: 13px; }
.step { margin: 0 0 20px; }
.ask { display: inline-block; max-width: 90%; margin: 0 0 8px; padding: 8px 12px; border-radius: 8px; background: var(--bg); border: 1px solid var(--border); }
.meta { color: var(--fg-tertiary); font-size: 12px; margin: 0 0 6px; font-variant-numeric: tabular-nums; }
.row { display: flex; flex-wrap: wrap; gap: 8px; }
.chip { display: inline-flex; flex-direction: column; gap: 2px; padding: 8px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); min-width: 0; max-width: 100%; }
.chip.on { border-color: var(--fg); }
.chip .t { font-weight: 500; }
.chip .u { color: var(--fg-secondary); font-size: 13px; overflow-wrap: anywhere; }
.chip .tag { color: var(--fg-tertiary); font-size: 12px; }
.reply { height: 32px; padding: 0 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); display: inline-flex; align-items: center; }
.reply.on { background: var(--inverse-bg); color: var(--inverse-fg); border-color: var(--inverse-bg); }
.card { padding: 16px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); margin: 0 0 8px; }
.card h3 { margin: 0; font-size: 14px; font-weight: 600; }
.card .about { margin: 2px 0 12px; color: var(--fg-secondary); }
.card ol { margin: 8px 0 12px; padding-left: 20px; list-style: decimal; color: var(--fg-secondary); }
.card .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.btn { height: 32px; padding: 0 12px; border-radius: 6px; display: inline-flex; align-items: center; font-weight: 500; border: 1px solid var(--border); background: var(--bg); }
.btn.primary { background: var(--inverse-bg); color: var(--inverse-fg); border-color: var(--inverse-bg); }
.link { color: var(--fg-secondary); text-decoration: underline; text-underline-offset: 2px; }
.paste { flex: 1; min-width: 160px; height: 32px; padding: 0 10px; border: 1px solid var(--border); border-radius: 6px; color: var(--fg-tertiary); display: flex; align-items: center; font-family: var(--font-mono, ui-monospace, monospace); font-size: 12px; }
.badge { font-size: 12px; color: var(--fg-secondary); border: 1px solid var(--border); border-radius: 4px; padding: 0 6px; }
.missing { color: var(--status-failed); }
.later { margin-left: auto; color: var(--fg-tertiary); }
.empty { color: var(--fg-secondary); padding: 16px; border: 1px dashed var(--border); border-radius: 8px; }
code { font-family: var(--font-mono, ui-monospace, monospace); font-size: 12px; }
`;

export function setupHtml({ name, onboarding, setup, browser, problems, catalog = BUNDLED_CATALOG, platform = process.platform }: SetupPreview): string {
  const findings =
    problems.length === 0
      ? ''
      : `<ul class="findings" aria-label="Setup findings">${problems
          .map(
            (problem) =>
              `<li class="${problem.severity}"><span class="sev">${problem.severity === 'error' ? 'Error' : 'Warning'}</span>${problem.line ? `<code>suite.yaml:${problem.line}</code> ` : ''}${escape(problem.message)}<span class="fix">${escape(problem.fix)}</span></li>`,
          )
          .join('')}</ul>`;
  const body = onboarding && setup ? steps(name, onboarding, setup, browser, catalog, platform) : '';
  const empty = onboarding
    ? ''
    : `<p class="empty">This suite declares no setup yet. Add <code>profile</code>, <code>features</code>, <code>services</code> and <code>setup.questions</code> to suite.yaml: "halfdesk docs services" shows how.${browser ? ' People connect their browser when a run first needs it.' : ''}</p>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Setup · ${escape(name)} · halfdesk dev</title>
<link rel="stylesheet" href="/kit.css"><style>${STYLE}</style></head>
<body><main class="page">
<header><h1>Setting up ${escape(name)}</h1></header>
<p class="lede">The setup chat as the app runs it, from suite.yaml and the service catalog. Recommended answers are already selected; every step has Skip or Later. Save suite.yaml and reload to see a change.</p>
${findings}${body}${empty}
</main></body></html>`;
}

function steps(name: string, onboarding: SuiteOnboarding, setup: SetupState, browser: boolean, catalog: ServiceCatalog, platform: NodeJS.Platform): string {
  const parts: string[] = [];
  if (onboarding.profile.length > 0) {
    parts.push(
      step(
        'Drop your website link, or tell me about your business.',
        `<div class="row"><span class="paste">https://yourbusiness.com</span></div><p class="meta">Fills in: ${onboarding.profile.map((part) => PROFILE_WORDS[part] ?? part).join(', ')}. Kept once in About you; other suites reuse it.</p>`,
      ),
    );
  }
  if (onboarding.features.length > 0) {
    const chips = setup.features
      .map(
        (feature) =>
          `<span class="chip${feature.on ? ' on' : ''}"><span class="t">${escape(feature.title)}</span>${feature.unlocks ? `<span class="u">${escape(feature.unlocks)}</span>` : ''}${feature.browser ? '<span class="tag">In your browser, optional</span>' : ''}</span>`,
      )
      .join('');
    parts.push(step('What do you want me to do?', `<div class="row">${chips}</div>`));
  }
  const connect = setup.steps.find((item) => item.kind === 'connect');
  const wanted = new Set(connect?.services ?? []);
  const services = onboarding.services.filter((service) => wanted.has(service.id));
  if (connect) {
    const cards = [...services.map((service) => card(service, catalogService(catalog, service.id), platform)), ...(connect.browser ? [browserCard(name)] : [])];
    parts.push(step(services.length === 0 ? 'Connect your browser.' : 'Connect what you picked.', cards.join('')));
  }
  const later = [
    ...onboarding.services.filter((service) => !wanted.has(service.id)).map((service) => service.title ?? catalogService(catalog, service.id)?.title ?? service.id),
    ...(browser && !connect?.browser ? ['your browser'] : []),
  ];
  if (later.length > 0) parts.push(`<p class="meta">Asked when first needed (features that start off): ${later.map(escape).join(', ')}.</p>`);
  onboarding.questions.forEach((question) => {
    const replies =
      question.choices.length > 0
        ? question.choices.map((choice) => `<span class="reply${choice === question.default ? ' on' : ''}">${escape(String(choice))}</span>`).join('')
        : `<span class="paste">${question.default === null ? 'Type a short answer' : escape(String(question.default))}</span>`;
    parts.push(step(question.ask, `<div class="row">${replies}</div><p class="meta">Saves ${question.into === 'parameter' ? 'the parameter' : 'the setup answer'} <code>${escape(question.saves)}</code>.</p>`));
  });
  if (onboarding.firstWin) {
    parts.push(step("You're set. Want a first result?", `<div class="row"><span class="btn primary">${escape(onboarding.firstWin.title)}</span><span class="btn">Not now</span></div>`));
  }
  const total = parts.filter((part) => part.startsWith('<section')).length;
  let index = 0;
  return parts.map((part) => (part.startsWith('<section') ? part.replace('<p class="meta" data-step></p>', `<p class="meta">${++index} of ${total}</p>`) : part)).join('');
}

const step = (ask: string, content: string) => `<section class="step"><p class="meta" data-step></p><div class="ask">${escape(ask)}</div>${content}</section>`;

/** The browser's card, as the app words it: one extension to add, once, and a test. */
const browserCard = (name: string) =>
  `<div class="card"><div class="actions"><h3>Your browser</h3><span class="later">Later</span></div><p class="about">${escape(name)} works in your browser, signed in as you, in its own tab group.</p><ol><li>Add the Halfdesk extension. It connects by itself.</li><li>Test it: opens one tab in the “${escape(name)}” tab group, so people see where agents work.</li></ol><div class="actions"><span class="btn primary">Add to Chrome ↗</span></div></div>`;

/** A service's command-line tool (`cli: official`): its installer, or its install page where it has none, then its own sign-in. */
function cliPart(cli: NonNullable<CatalogService['cli']>, platform: NodeJS.Platform): string {
  const install = cli.install[platform as keyof typeof cli.install] ?? null;
  const command = escape([cli.command, ...cli.signIn.args].join(' '));
  return `<ol><li>${install ? 'Install runs its official installer, with no window.' : 'It has no installer the app can run on this system, so people install it from its page.'}${cli.note ? ` ${escape(cli.note)}` : ''}</li><li>Sign in ${cli.signIn.terminal ? `opens a terminal with <code>${command}</code>` : `starts <code>${command}</code>, which opens the browser`}. The app never sees the password or token.</li></ol><div class="actions"><span class="btn primary">${install ? `Install ${escape(cli.title)}` : `How to install ${escape(cli.title)} ↗`}</span></div>`;
}

function card(service: DeclaredService, entry: CatalogService | null, platform: NodeJS.Platform): string {
  const title = service.title ?? entry?.title ?? service.id;
  const link = service.link ?? entry?.key?.link ?? null;
  const steps = service.steps.length > 0 ? service.steps : (entry?.key?.steps ?? []);
  const mcp = service.mcp && entry?.mcp;
  const key = service.keys.length > 0;
  const about = entry?.about ?? null;
  const free = entry ? `<span class="badge">${entry.free ? 'Free plan works' : 'Paid plan'}</span>` : '';
  const signIn = mcp ? `<span class="btn primary">Sign in with ${escape(title)}</span>` : '';
  const keyPart = key
    ? `${link ? `<span class="btn${mcp ? '' : ' primary'}">Open ${escape(title)} API keys ↗</span>` : entry ? '' : `<span class="missing">No key page: give link: in suite.yaml, or use a catalog id.</span>`}${
        steps.length > 0 ? `<ol>${steps.map((line) => `<li>${escape(line)}</li>`).join('')}</ol>` : ''
      }<div class="actions"><span class="paste">Paste ${escape(service.keys.join(', '))}</span></div>`
    : '';
  const other = mcp ? `<div class="actions">${signIn}</div>${key ? `<details><summary class="link">Use an API key instead</summary>${keyPart}</details>` : ''}` : keyPart;
  const cli = service.cli && entry?.cli ? cliPart(entry.cli, platform) : '';
  // The command-line tool comes first, as in the app; the other ways are one click away.
  const ways = cli && other ? `${cli}<details><summary class="link">${mcp ? `Sign in with ${escape(title)} instead` : 'Use an API key instead'}</summary>${other}</details>` : cli || other;
  return `<div class="card"><div class="actions"><h3>${escape(title)}</h3>${free}<span class="later">Later</span></div>${about ? `<p class="about">${escape(about)}</p>` : '<p class="about"></p>'}${ways}</div>`;
}
