import type {
  AgentId,
  BuildProblem,
  CollectionInfo,
  ChangedPath,
  DashboardInfo,
  DashboardSuite,
  EditJob,
  EditKind,
  ImportInfo,
  InputField,
  InputValues,
  SuiteChange,
  SuiteDetail,
  SuiteSummary,
  RunInfo,
  Tier,
} from '@halfdesk/types';
import type { DemoContext, Handler } from './backend';

/**
 * Development only: Created suites, their dashboards, edit jobs and change history, in memory (M5).
 * - Demo: Weekly newsletter is Created and ready; Social posts is Created but needs setup first. The rest are Imported,
 *   so they offer "Create dashboard". Create on the fast tier falls back to the template.
 * - A change request with "fail" or "break" in it leaves a failed build (the last good one stays); "error" fails the job.
 * - Worst case: a Created suite that needs setup first (60 changes); a failed build over an older one with 40
 *   problems and a Create that fell back; a long-running job with long progress lines; a first build that failed.
 * Wraps the handlers registered before it, so it sees suites and imports as the other demo modules built them.
 */

const minute = 60_000;
/** How long a finished job stays on `DashboardInfo.job` in the demo. */
const JOB_FRESH_MS = 30_000;
const hour = 60 * minute;
const day = 24 * hour;

interface Dash {
  created: boolean;
  status: DashboardInfo['status'];
  buildId: string | null;
  builtAt: number | null;
  problems: BuildProblem[];
  job: EditJob | null;
  changes: SuiteChange[];
  fields: InputField[];
  values: InputValues;
  stopped: boolean;
}

class Stopped extends Error {}

export function dashboardsDemo(context: DemoContext, previous: Record<string, Handler>): Record<string, Handler> {
  const { emit, sleep, fixture } = context;
  const worst = fixture === 'worst';
  const now = Date.now();
  const dashes = new Map<string, Dash>(fixture === 'demo' ? demoSeeds(now) : worst ? worstSeeds(now) : []);
  let builds = 100;
  let jobs = 0;

  const base = <T>(method: string, params: unknown) => (previous[method] as (params: unknown) => Promise<T>)(params);
  const detail = (suiteId: string) => base<SuiteDetail>('suites.get', { suiteId });

  const dashOf = (suiteId: string): Dash => {
    let dash = dashes.get(suiteId);
    if (!dash) {
      dash = blank();
      dashes.set(suiteId, dash);
    }
    return dash;
  };

  const infoOf = (suiteId: string): DashboardInfo => {
    const dash = dashOf(suiteId);
    return structuredClone({
      suiteId,
      status: dash.created ? dash.status : 'none',
      buildId: dash.created ? dash.buildId : null,
      builtAt: dash.created ? dash.builtAt : null,
      problems: dash.created ? dash.problems : [],
      warnings: [],
      job: dash.job,
    });
  };

  const changesOf = (dash: Dash): SuiteChange[] => {
    const next = dash.changes.find((change) => !change.undone);
    return structuredClone(dash.changes.map((change) => ({ ...change, canUndo: change === next })));
  };

  const publish = (suiteId: string) => {
    const info = infoOf(suiteId);
    emit({ name: 'dashboards.changed', payload: info });
    emit({ name: 'dashboards.frame', payload: { suiteId, event: { type: 'job', job: info.job } } });
  };

  // A summary's `hasDashboard` follows `created`: the suites below this layer don't know about dashboards. Their
  // `suites.changed` is sent again corrected (in the same task, so the page renders only the corrected one), and a
  // Create or its undo sends the list, as the orchestrator does.
  const marked = <T extends SuiteSummary>(summary: T): T => ({ ...summary, hasDashboard: dashes.get(summary.id)?.created ?? false });
  context.tap((event) => {
    if (event.name !== 'suites.changed' || event.payload.every((summary) => marked(summary).hasDashboard === summary.hasDashboard)) return;
    emit({ name: 'suites.changed', payload: event.payload.map(marked) });
  });
  const listChanged = () => void base<SuiteSummary[]>('suites.list', {}).then((list) => emit({ name: 'suites.changed', payload: list.map(marked) }));

  // ---- Edit jobs ----

  async function startJob(suiteId: string, kind: EditKind, request: string | null, agentId: AgentId | null | undefined, tier: Tier | undefined) {
    const dash = dashOf(suiteId);
    if (dash.job?.status === 'working') throw new Error('An edit is already running on this suite. Wait for it, or stop it.');
    const suite = await detail(suiteId);
    await sleep(250);
    jobs += 1;
    dash.stopped = false;
    dash.job = {
      id: `job${String(jobs).padStart(5, '0')}`,
      suiteId,
      kind,
      status: 'working',
      request,
      agentId: agentId ?? suite.settings.agentId ?? 'claude',
      tier: tier ?? (kind === 'parameters' ? 'fast' : 'standard'),
      progress: [],
      startedAt: Date.now(),
      endedAt: null,
      error: null,
      changeId: null,
      fellBack: false,
      usage: null,
    };
    publish(suiteId);
    void drive(suiteId, dash, suite).catch((error: unknown) => {
      if (!(error instanceof Stopped)) throw error;
    });
    return structuredClone(dash.job);
  }

  async function drive(suiteId: string, dash: Dash, suite: SuiteDetail) {
    const job = dash.job!;
    const slow = worst ? 1.6 : 1;
    const say = async (line: string, ms = 900) => {
      await sleep(ms * slow);
      if (dash.stopped || dash.job !== job) throw new Stopped();
      job.progress = [...job.progress, line].slice(-40);
      publish(suiteId);
    };
    const fellBack = job.kind === 'create' && job.tier === 'fast';
    const fails = job.kind === 'dashboard' && /\b(fail|break)/i.test(job.request ?? '');
    const errors = /\berror\b/i.test(job.request ?? '');

    if (job.kind === 'create') {
      await say('Copied the dashboard template into a staging folder.');
      await say(`Reading suite.yaml, AGENTS.md and ${suite.agents.length} agent files.`);
      await say(`Tailoring the Overview page to ${suite.name}.`);
      await say('Proposing parameters: tone and issue length.');
      await say('Writing the “Your preferences” text in preferences.md.');
      if (fellBack) {
        await say('The build failed: dashboard/pages/overview.tsx:18: “Stages” is not exported by @halfdesk/dashboard.');
        await say('Tried twice more; the build still fails. Keeping the working template.');
      } else {
        await say('Checking the build: no problems.');
      }
      await say('Committed “Create dashboard”.', 600);
    } else if (job.kind === 'dashboard') {
      await say('Staged the suite and its dashboard.');
      await say('Reading dashboard/App.tsx and 4 pages.');
      if (errors) {
        await sleep(700);
        finish(suiteId, dash, {
          status: 'failed',
          error:
            'Claude subscription stopped: the usage limit for this window was reached. Try again after it resets, or pick another agent for this suite.',
        });
        return;
      }
      await say('Writing dashboard/pages/backlinks.tsx and data/backlinks.json.');
      await say(fails ? 'Checking the build: 2 problems. Fixing them.' : 'Checking the build: no problems.');
      await say('Submitted the change.', 600);
    } else {
      await say('Comparing the old and new values.');
      await say('Updating preferences.md and agents/draft.md.');
      await say('Submitted the change.', 600);
    }

    const files = filesFor(job.kind, fails);
    const change: SuiteChange = {
      id: `new${String(jobs).padStart(5, '0')}`,
      kind: job.kind,
      summary: summaryFor(job, fellBack),
      request: job.kind === 'dashboard' ? job.request : null,
      files,
      at: Date.now(),
      agentId: job.agentId,
      tier: job.tier,
      usage: { inputTokens: 182_400, outputTokens: 14_210, costUsd: job.tier === 'strong' ? 1.84 : 0.42, durationMs: Date.now() - job.startedAt },
      undone: false,
      canUndo: false,
    };
    dash.changes = [change, ...dash.changes];
    if (job.kind === 'create') {
      dash.created = true;
      dash.fields = newsletterParameters();
      dash.values = { tone: 'Friendly', length: 300, signOff: 'Until next week' };
      listChanged();
    }
    if (job.kind === 'parameters') {
      finish(suiteId, dash, { status: 'done', changeId: change.id, usage: change.usage });
      emitFrame(suiteId, 'parameters');
      return;
    }

    // A new build: the frame keeps the last good one meanwhile.
    dash.status = 'building';
    finish(suiteId, dash, { status: 'done', changeId: change.id, usage: change.usage, fellBack });
    await sleep(1100 * slow);
    if (fails) {
      dash.status = 'failed';
      dash.problems = [
        { file: 'dashboard/pages/backlinks.tsx', line: 27, message: 'Could not resolve "recharts": only react, @halfdesk/dashboard and files under dashboard/ can be imported.' },
        { file: 'dashboard/pages/backlinks.tsx', line: 41, message: 'Expected ")" but found "}".' },
      ];
    } else {
      dash.status = 'ready';
      dash.buildId = `b${++builds}`;
      dash.builtAt = Date.now();
      dash.problems = [];
    }
    publish(suiteId);
    emitFrame(suiteId, 'changes');
  }

  function finish(suiteId: string, dash: Dash, change: Partial<EditJob>) {
    if (!dash.job) return;
    const ended = { ...dash.job, endedAt: Date.now(), ...change };
    dash.job = ended;
    publish(suiteId);
    // Like the orchestrator, a finished job is kept only while it's fresh.
    setTimeout(() => {
      if (dash.job !== ended) return;
      dash.job = null;
      publish(suiteId);
    }, JOB_FRESH_MS);
  }

  function emitFrame(suiteId: string, what: 'suite' | 'parameters' | 'changes' | 'files') {
    emit({ name: 'dashboards.frame', payload: { suiteId, event: { type: 'changed', what } } });
  }

  async function undo(suiteId: string): Promise<SuiteChange> {
    const dash = dashOf(suiteId);
    await sleep(600);
    if (dash.job?.status === 'working') throw new Error('An edit is running on this suite. Wait for it to finish, then undo.');
    const target = dash.changes.find((change) => !change.undone);
    if (!target) throw new Error('There’s no change left to undo.');
    if (worst) {
      throw new Error(
        'Couldn’t undo it: dashboard/App.tsx and preferences.md changed after it, outside Halfdesk. The folder is unchanged. Undo those edits first, or keep this change.',
      );
    }
    target.undone = true;
    if (target.kind === 'create') {
      Object.assign(dash, { created: false, status: 'none', buildId: null, builtAt: null, problems: [], fields: [], values: {} });
      listChanged();
    } else if (target.kind !== 'parameters') {
      dash.status = 'ready';
      dash.buildId = `b${++builds}`;
      dash.builtAt = Date.now();
      dash.problems = [];
    }
    publish(suiteId);
    emitFrame(suiteId, 'changes');
    return changesOf(dash).find((change) => change.id === target.id)!;
  }

  // ---- What a dashboard frame may ask (the SDK) ----

  async function frameCall(suiteId: string, method: string, params: Record<string, unknown>): Promise<unknown> {
    const dash = dashOf(suiteId);
    const ask = <T>(name: string, extra: Record<string, unknown> = {}) => context.request(name, { suiteId, ...extra }) as Promise<T>;
    switch (method) {
      case 'suite.get': {
        const p = await detail(suiteId);
        const shaped: DashboardSuite = {
          id: p.id,
          name: p.name,
          description: p.description,
          state: p.state,
          mode: p.settings.mode,
          needsSetup: p.needsSetup,
          inputs: p.inputs,
          parameters: dash.fields,
          keys: p.declares.keys.map((key) => key.name),
          workflows: p.workflows,
          agents: p.agents,
          collections: await ask<CollectionInfo[]>('records.collections'),
        };
        return shaped;
      }
      case 'runs.list': {
        const runs = await ask<RunInfo[]>('runs.list');
        return runs.slice(0, typeof params['limit'] === 'number' ? params['limit'] : 50);
      }
      // A frame's runs say they came from the dashboard (M5b `startedBy`).
      case 'runs.start':
        return ask('runs.start', { inputs: params['inputs'], workflow: params['workflow'], record: params['record'], startedBy: 'dashboard' });
      case 'runs.task':
        return ask('runs.task', { ...params, startedBy: 'dashboard' });
      case 'records.collections':
      case 'records.list':
      case 'records.get':
      case 'records.upsert':
      case 'records.delete':
      case 'records.history':
        return ask(method, params);
      case 'approvals.show':
      case 'connect.show':
      case 'setup.open':
        throw new Error(`${method} is answered by the app, not the orchestrator.`);
      // M11: the demo suites declare no setup, so the checklist has nothing to show.
      case 'setup.get':
        return { suiteId, has: false, steps: [], features: [], next: null, progress: { done: 0, total: 0, minutesLeft: 0 }, skipped: false, fresh: false, left: [], dismissed: false };
      case 'setup.dismiss':
      case 'setup.expand':
        return {};
      case 'runs.estimate':
        return ask('runs.estimate');
      case 'runs.undo':
        return ask('runs.undo');
      // As the orchestrator does: a dashboard decides any of its gates, money, publish, send and delete included (2026-11-30).
      case 'runs.decide':
      case 'runs.get':
      case 'runs.stop':
      case 'runs.resume':
      case 'runs.answer':
      case 'runs.feedback':
        return context.request(method, params);
      case 'parameters.get':
        return { fields: structuredClone(dash.fields), values: { ...dash.values } };
      case 'parameters.save':
        dash.values = { ...(params['values'] as InputValues) };
        return startJob(suiteId, 'parameters', 'Saved new parameter values.', null, 'fast');
      case 'changes.list':
        return changesOf(dash);
      case 'changes.undo':
        return undo(suiteId);
      case 'chat.send':
        return context.request('chat.send', { chatId: suiteId, text: `From the dashboard: ${String(params['text'])}` });
      default:
        throw new Error(`${method} isn’t in the demo dashboard.`);
    }
  }

  const handlers: Record<string, Handler> = {
    'suites.get': async ({ suiteId }: { suiteId: string }) => {
      const p = await detail(suiteId);
      const dash = dashOf(suiteId);
      return { ...p, hasDashboard: dash.created, declares: { ...p.declares, hasDashboard: dash.created, parameters: structuredClone(dash.fields) } };
    },
    'suites.list': async (params: unknown) => (await base<SuiteSummary[]>('suites.list', params)).map(marked),
    'imports.get': async (params: { importId: string }) => {
      const info = await base<ImportInfo>('imports.get', params);
      // A folder that already holds a suite, and the seeded ready import, carry their own dashboard/.
      if (info.review && (info.review.kind === 'suite' || info.label.includes('video-producer'))) {
        return { ...info, review: { ...info.review, hasDashboard: true } };
      }
      return info;
    },

    'dashboards.mount': async ({ suiteId }: { suiteId: string }) => {
      await sleep(120);
      return { url: `${window.location.origin}/src/dashboards/demo-frame.htm?suite=${encodeURIComponent(suiteId)}${worst ? '#worst' : ''}` };
    },
    'dashboards.unmount': async () => ({}),

    'dashboards.get': async ({ suiteId }: { suiteId: string }) => {
      await sleep(180);
      await detail(suiteId);
      return infoOf(suiteId);
    },
    'suites.create': async ({ suiteId, agentId, tier }: { suiteId: string; agentId?: AgentId | null; tier?: Tier }) =>
      startJob(suiteId, 'create', null, agentId, tier),
    'dashboards.change': async ({ suiteId, request, agentId, tier }: { suiteId: string; request: string; agentId?: AgentId | null; tier?: Tier }) => {
      if (!dashOf(suiteId).created) throw new Error('Create the suite first: it has no dashboard to change.');
      return startJob(suiteId, 'dashboard', request, agentId, tier);
    },
    'dashboards.stop': async ({ suiteId }: { suiteId: string }) => {
      const dash = dashOf(suiteId);
      await sleep(300);
      if (dash.job?.status !== 'working') return {};
      dash.stopped = true;
      finish(suiteId, dash, { status: 'stopped' });
      return {};
    },
    'dashboards.bundle': async () => ({ buildId: 'demo', script: '' }),
    'dashboards.filePath': async ({ suiteId, path }: { suiteId: string; path: string }) => {
      const p = await detail(suiteId);
      if (path.includes('..') || /^([a-z]:|[\\/])/i.test(path)) throw new Error('Only files inside the suite folder can be opened.');
      return { path: `${p.folder}\\${path.replace(/\//g, '\\')}` };
    },
    'dashboards.call': async ({ suiteId, method, params }: { suiteId: string; method: string; params: unknown }) => {
      await sleep(80);
      return frameCall(suiteId, method, (params ?? {}) as Record<string, unknown>);
    },

    'suites.parameters': async ({ suiteId }: { suiteId: string }) => {
      const dash = dashOf(suiteId);
      return { fields: structuredClone(dash.fields), values: { ...dash.values } };
    },
    'suites.setParameters': async ({ suiteId, values, agentId, tier }: { suiteId: string; values: InputValues; agentId?: AgentId | null; tier?: Tier }) => {
      dashOf(suiteId).values = { ...values };
      return startJob(suiteId, 'parameters', 'Saved new parameter values.', agentId, tier ?? 'fast');
    },
    'suites.changes': async ({ suiteId }: { suiteId: string }) => {
      await sleep(worst ? 700 : 250);
      return changesOf(dashOf(suiteId));
    },
    'suites.undoChange': async ({ suiteId }: { suiteId: string }) => undo(suiteId),
  };
  return handlers;
}

// ---- Seeds ----

function blank(): Dash {
  return { created: false, status: 'none', buildId: null, builtAt: null, problems: [], job: null, changes: [], fields: [], values: {}, stopped: false };
}

function field(id: string, type: InputField['type'], title: string, extra: Partial<InputField> = {}): InputField {
  return { id, type, title, description: null, required: false, default: null, options: [], ...extra };
}

function newsletterParameters(): InputField[] {
  return [
    field('tone', 'choice', 'Tone', { default: 'Friendly', options: ['Formal', 'Friendly', 'Warm'] }),
    field('length', 'number', 'Issue length in words', { default: 300 }),
    field('signOff', 'text', 'Sign-off', { default: 'Until next week' }),
  ];
}

const p = (path: string, change: ChangedPath['change'] = 'modified'): ChangedPath => ({ path, change });

function filesFor(kind: EditKind, failed: boolean): ChangedPath[] {
  if (kind === 'create') {
    return [
      p('dashboard/App.tsx', 'added'),
      p('dashboard/pages/overview.tsx', 'added'),
      p('dashboard/pages/outputs.tsx', 'added'),
      p('dashboard/pages/history.tsx', 'added'),
      p('dashboard/pages/parameters.tsx', 'added'),
      p('rules.md', 'added'),
      p('preferences.md', 'added'),
      p('suite.yaml'),
      p('AGENTS.md'),
    ];
  }
  if (kind === 'parameters') return [p('preferences.md'), p('agents/draft.md')];
  return [p('dashboard/pages/backlinks.tsx', 'added'), p('dashboard/App.tsx'), p('data/backlinks.json', 'added'), ...(failed ? [] : [p('scripts/check-backlinks.py', 'added')])];
}

function summaryFor(job: EditJob, fellBack: boolean): string {
  if (job.kind === 'create') {
    return fellBack
      ? 'Added the dashboard template, the parameters, rules.md and preferences.md. The tailored dashboard didn’t build, so the template is in use.'
      : 'Created the dashboard and tailored its Overview to this suite. Proposed 3 parameters and wrote your preferences.';
  }
  if (job.kind === 'parameters') return 'Applied the new parameter values: updated preferences.md and the draft agent’s instructions.';
  return 'Added a Backlinks page with a weekly chart, fed by data/backlinks.json.';
}

function change(id: string, kind: EditKind, at: number, summary: string, files: ChangedPath[], extra: Partial<SuiteChange> = {}): SuiteChange {
  return {
    id,
    kind,
    summary,
    request: null,
    files,
    at,
    agentId: 'claude',
    tier: kind === 'parameters' ? 'fast' : 'standard',
    usage: { inputTokens: 120_400, outputTokens: 9_300, costUsd: kind === 'parameters' ? 0.06 : 0.38, durationMs: 3 * minute + 12_000 },
    undone: false,
    canUndo: false,
    ...extra,
  };
}

function created(changes: SuiteChange[], extra: Partial<Dash> = {}): Dash {
  return {
    ...blank(),
    created: true,
    status: 'ready',
    buildId: 'b1',
    builtAt: Date.now() - day,
    changes,
    fields: newsletterParameters(),
    values: { tone: 'Warm', length: 250, signOff: 'Until next week' },
    ...extra,
  };
}

function demoSeeds(now: number): Array<[string, Dash]> {
  return [
    [
      'nwslttr1',
      created([
        change('chg00003', 'parameters', now - 2 * hour, 'Made the tone warmer and the issues shorter: updated preferences.md and the draft agent’s instructions.', [
          p('preferences.md'),
          p('agents/draft.md'),
        ]),
        change(
          'chg00002',
          'dashboard',
          now - 1 * day,
          'Added an Open rates page with a weekly chart, fed by data/open-rates.json, and a script that fetches the numbers.',
          [p('dashboard/pages/open-rates.tsx', 'added'), p('dashboard/App.tsx'), p('scripts/fetch-open-rates.py', 'added'), p('data/open-rates.json', 'added')],
          { request: 'Add a page that tracks open rates per issue' },
        ),
        change('chg00001', 'create', now - 3 * day, 'Created the dashboard and tailored its Overview to this suite. Proposed 3 parameters and wrote your preferences.', filesFor('create', false)),
      ]),
    ],
    ['socials1', created([change('chg00004', 'create', now - 5 * day, 'Created the dashboard from the template. Proposed 2 parameters.', filesFor('create', false))])],
  ];
}

const longPath = 'dashboard/components/wisniewska-kowalczyk/quarterly-investor-update/board-approved-figures/reconciliation-table.tsx';

function problems(count: number): BuildProblem[] {
  const messages = [
    'Could not resolve "recharts": only react, @halfdesk/dashboard and files under dashboard/ can be imported.',
    'Expected ")" but found "}".',
    '“Stages” is not exported by @halfdesk/dashboard. Did you mean “StageList”?',
    'Unknown style class “bg-gradient-to-r”: it isn’t in the dashboard’s class set, so it has no effect.',
    'Type error: Property “costUsd” does not exist on type “RunStep”. The usage is on step.usage.costUsd, and it can be null when the agent doesn’t report it.',
  ];
  return Array.from({ length: count }, (_, i) => ({
    file: i % 7 === 0 ? longPath : `dashboard/pages/page-${(i % 9) + 1}.tsx`,
    line: i % 5 === 4 ? null : 10 + i * 3,
    message: messages[i % messages.length]!,
  }));
}

function worstSeeds(now: number): Array<[string, Dash]> {
  const many = Array.from({ length: 60 }, (_, i) =>
    change(
      `chw${String(60 - i).padStart(5, '0')}`,
      i === 59 ? 'create' : i % 4 === 0 ? 'parameters' : 'dashboard',
      now - i * 7 * hour - 4 * minute,
      i % 3 === 0
        ? 'Reworked the reconciliation table so each of the 14 finance exports gets its own column, with differences highlighted per cell, and added a German, French and Japanese preview of the letter beside the English one, each with its own approval state.'
        : 'Renamed the Overview page to “Board pack”.',
      Array.from({ length: i % 3 === 0 ? 23 : 1 }, (_, j) => p(j % 4 === 0 ? longPath.replace('.tsx', `-${j}.tsx`) : `dashboard/pages/p${j}.tsx`, j % 5 === 0 ? 'deleted' : j % 2 ? 'added' : 'modified')),
      {
        request:
          i % 3 === 0
            ? 'Rework the reconciliation table so each finance export gets its own column and differences are highlighted cell by cell, then add previews of the German, French and Japanese letters beside the English one with their own approvals, and make sure none of it breaks on a 960 pixel window'
            : null,
        undone: i === 1 || i === 2,
        agentId: i % 2 ? 'opencode' : 'codex',
        usage: i % 5 === 0 ? null : { inputTokens: 2_184_331, outputTokens: 96_002, costUsd: 41.2871, durationMs: 47 * minute },
      },
    ),
  );
  const longJob = (suiteId: string): EditJob => ({
    id: 'job99999',
    suiteId,
    kind: 'dashboard',
    status: 'working',
    request:
      'Add a page that runs the full backlinks cycle: find pages that link to competitors but not to us, draft an outreach email for each, track replies in data/outreach.json, and chart new backlinks per week against the target of 25, with a button that asks the agent to write next week’s blog topics',
    agentId: 'opencode',
    tier: 'strong',
    progress: [
      'Staged the suite and its dashboard.',
      'Reading C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\AppData\\Roaming\\Halfdesk\\edits\\job99999\\suite\\dashboard\\components\\wisniewska-kowalczyk\\quarterly-investor-update\\board-approved-figures\\reconciliation-table.tsx',
      'Writing dashboard/pages/backlinks.tsx, dashboard/pages/outreach.tsx, dashboard/components/backlink-chart.tsx, scripts/find-backlinks.py and data/outreach.json, then checking that every page still renders at 960 × 600 in both themes.',
      'Checking the build: 14 problems. Fixing them.',
      'Checking the build: 3 problems. Fixing them.',
    ],
    startedAt: now - 38 * minute,
    endedAt: null,
    error: null,
    changeId: null,
    fellBack: false,
    usage: null,
  });
  return [
    // Needs setup first; its History is long.
    ['wrst0001', created(many, { status: 'ready', buildId: 'b7', builtAt: now - 2 * day })],
    // A failed build over an older one, a Create that fell back, and (from the frame) an error: three notices at once.
    [
      'wrst0003',
      created(many, {
        status: 'failed',
        problems: problems(40),
        buildId: 'b7',
        builtAt: now - 2 * day,
        job: {
          ...longJob('wrst0003'),
          kind: 'create',
          status: 'done',
          request: null,
          endedAt: now - 30_000,
          fellBack: true,
          progress: ['The build failed 3 times. Keeping the working template.'],
        },
      }),
    ],
    ['wrst0004', created([many[59]!], { status: 'ready', job: longJob('wrst0004') })],
    // No build has ever worked.
    ['wrst0005', created([many[59]!], { status: 'failed', problems: problems(40), buildId: null, builtAt: null })],
  ];
}
