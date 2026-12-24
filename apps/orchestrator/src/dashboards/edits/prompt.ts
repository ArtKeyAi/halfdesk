import type { DeclaredCollection, EditKind, InputField, InputValue, InputValues } from '@halfdesk/types';
import type { StaleLine } from './stale';

/** What an edit job's agent is told (M5 "Edit jobs"; M6d: AI Suites, skills coverage, no agent-file wiring). Pure. */

export interface EditFacts {
  name: string;
  description: string | null;
  inputs: InputField[];
  /** Setup field ids: parameters can't reuse them. */
  setup: string[];
  parameters: InputField[];
  values: InputValues;
  /** Files under `data/`, the dashboard's data by convention. */
  data: string[];
  /** False for a suite without `suite.yaml`: it can't have parameters, workflows or collections. */
  hasManifest: boolean;
  /** The workflows (saved tasks), `default` (the SOP) first, with their inputs, subagents and the skills they name. */
  workflows: Array<{ id: string; title: string; description: string | null; inputs: InputField[]; agents: string[]; skills: string[] }>;
  /** The subagents (`agents/*.md`); a task may use any of them. */
  subagents: string[];
  collections: DeclaredCollection[];
  /** `actions:` entries: what each does, its inputs, quick or tracked, its gate and reserved keys. */
  actions: Array<{ name: string; title: string; description: string | null; inputs: InputField[]; quick: boolean; gate: string | null; keys: string[] }>;
  /** `bundles:`: one folder per item. */
  bundles: Array<{ name: string; title: string; path: string; primary: string | null; collection: string | null }>;
  /** `outputs:`: where documents outside any bundle go. */
  outputs: string[];
  /** `agents:` policies. */
  policies: Array<{ agent: string; gate: string | null; keys: string[]; mcp: string[] }>;
  domains: string[];
  /** The skills (`skills/<name>/SKILL.md`) with their whole descriptions: what the suite can do, and each needs a home. */
  skills: Array<{ name: string; description: string | null }>;
}

const show = (value: InputValue | undefined) => (value === undefined ? 'not set' : JSON.stringify(value));
const list = (items: string[], none = 'none') => (items.length > 0 ? items.join(', ') : none);
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
/** A description as the end of a line: "", or " Its text." */
const said = (text: string | null) => (text?.trim() ? ` ${flat(text).replace(/([^.!?])$/, '$1.')}` : '');
const quoted = (id: string, title: string) => `${id}${title !== id ? ` "${title}"` : ''}`;
const reserved = (keys: string[], mcp: string[] = []) => (keys.length + mcp.length > 0 ? `, reserves ${[...keys, ...mcp.map((name) => `MCP ${name}`)].join(', ')}` : '');
const field = (item: InputField) => `${item.id} (${item.type}${item.options.length > 0 ? `: ${item.options.join(' | ')}` : ''}${item.required ? ', required' : ''})`;
const fields = (items: InputField[]) => list(items.map(field));

function factsSection(facts: EditFacts): string {
  const workflows = facts.workflows.map((workflow) => {
    const parts = [
      workflow.inputs.length > 0 ? ` Inputs: ${fields(workflow.inputs)}.` : ' No inputs.',
      workflow.skills.length > 0 ? ` Uses the skills ${workflow.skills.join(', ')}.` : '',
      ` Subagents: ${list(workflow.agents)}.`,
    ];
    return `  - ${quoted(workflow.id, workflow.title)}:${said(workflow.description)}${parts.join('')}`;
  });
  const actions = facts.actions.map((action) => {
    const how = `${action.quick ? 'quick (answers inline, leaves no trace)' : 'tracked (a run)'}${action.gate ? `, gate ${action.gate}` : ''}${reserved(action.keys)}`;
    return `  - ${quoted(action.name, action.title)}: ${how}.${said(action.description)}${action.inputs.length > 0 ? ` Inputs: ${fields(action.inputs)}.` : ''}`;
  });
  const collections = facts.collections.map((collection) => `  - ${collection.name}${collection.key ? ` (key ${collection.key})` : ''}: ${fields(collection.fields)}`);
  const bundles = facts.bundles.map(
    (bundle) =>
      `  - ${quoted(bundle.name, bundle.title)}: one folder per item at ${bundle.path}/${bundle.primary ? `, shown first ${bundle.primary}` : ''}${bundle.collection ? `, one row per item in ${bundle.collection}` : ''}`,
  );
  const skills = facts.skills.map((skill) => `  - ${skill.name}:${said(skill.description) || ' (no description)'}`);
  const policies = facts.policies.map((policy) => `the subagent ${policy.agent}: ${policy.gate ?? 'no gate'}${reserved(policy.keys, policy.mcp)}`);
  return [
    '## The suite',
    '',
    `- Name: ${facts.name}${facts.description ? `. ${facts.description}` : ''}`,
    skills.length > 0 ? `- Skills (each one a user would ask for needs a home on the dashboard):\n${skills.join('\n')}` : '- Skills: none',
    workflows.length > 0 ? `- Workflows (saved tasks; a WorkflowButton starts one by id):\n${workflows.join('\n')}` : '- Workflows: none',
    actions.length > 0 ? `- Actions (an ActionButton runs one by name):\n${actions.join('\n')}` : '- Actions: none',
    collections.length > 0 ? `- Collections (rows with their history):\n${collections.join('\n')}` : '- Collections: none',
    bundles.length > 0 ? `- Bundles (BundleView shows an item, useBundles lists them):\n${bundles.join('\n')}` : null,
    `- Outputs (documents outside bundles; DocumentView reads one, useFiles(glob, { fields: true }) lists them): ${list(facts.outputs)}`,
    `- Run inputs (the SOP's): ${fields(facts.inputs)}`,
    `- Subagents: ${list(facts.subagents)}`,
    policies.length > 0 ? `- Subagent policies (agents:): ${policies.join('; ')}` : null,
    `- Domains: ${list(facts.domains)}`,
    `- Setup fields (asked once; a parameter can't reuse their ids): ${list(facts.setup)}`,
    `- Parameters: ${list(facts.parameters.map((item) => `${item.id} = ${show(facts.values[item.id])}`))}`,
    `- Data files: ${list(facts.data)}`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

const RULES = [
  '## Rules',
  '',
  '- Work only inside this folder. Read files with the `read_file` tool and list them with `list_files`; write and edit them with your own file-editing tool. Commands are refused, so run none: not to read a file, and not to test a script.',
  '- Do the whole job in one go, without stopping to ask or to share a plan: nobody reads your messages until you hand in with `edit_submit`.',
  '- The dashboard imports only `react`, `@halfdesk/dashboard` and its own files under `suite/dashboard/` (relative imports). No other packages.',
  '- A suite has no steps. Its verbs are workflows (saved tasks the orchestrator runs) and actions (declared in suite.yaml). There is no `runScript` or `ScriptButton`.',
  '- suite.yaml may gain or change workflows and collections (AUTHORING.md shows the format); it must still load.',
  "- Gates, actions, reserved keys and MCP servers, MCP tool overrides and domains are safety settings, and so is a gated subagent's file. Change them only when the job needs it: any change waits until the user confirms it in the app, and the change record lists it. Never remove or weaken a gate the user didn't ask you to.",
  '- Leave the section of AGENTS.md between `<!-- halfdesk:generated -->` and `<!-- /halfdesk:generated -->` alone: the app rewrites it from suite.yaml.',
  "- Don't touch CLAUDE.md, .claude/, .codex/, .opencode/, opencode.jsonc or .agents/: the app generates them.",
  '- When your edits are done, call the `dashboard_check` tool. It builds and type-checks the dashboard. Fix what it reports and call it again until it reports no problems.',
  '- Then call `edit_submit` with a one-sentence summary of what you changed. When it answers that the edit is accepted, reply DONE.',
].join('\n');

/**
 * Where the rows of one workflow start another (AUTHORING.md, "Connected workflows"). Create and a described change
 * both follow it. M6d: nothing here rewrites agent files; the generated section of AGENTS.md tells every agent.
 */
const CONNECT =
  'inside this suite, where the rows one workflow fills can fill another workflow\'s required inputs, give each row that verb ("Write blog" on each keyword) with `WorkflowButton` and its `collection` and `record`, mapping a field named differently with `inputs={{ keyword: row.fields.term }}`. An action a row can fill gets an `ActionButton` with the same `collection` and `record`. When a workflow produces a list another workflow could take (related keywords from research), give the list a collection in suite.yaml, say in that workflow\'s instructions to add each item to it, and put the next verb on its rows.';

const NO_WIRING =
  "Don't edit agents/*.md, skills/ or AGENTS.md to wire collections or workflows in: the app lists them in AGENTS.md's generated section for every agent, and every session has the `records_*` tools.";

function createJob(facts: EditFacts): string {
  const manifest = facts.hasManifest;
  const steps = [
    'Name the field. From the name, description, skills and collections below, decide in a few words what product this is for the people who use it ("an SEO tool", "a sales desk", "a contract-review tool"). Build the dashboard that product would have: a real SaaS app for its field, with the agents underneath (AUTHORING.md, "Real SaaS, invisible agents").',
    'Replace the template. suite/dashboard/ holds a minimal shell (App.tsx and pages/Home.tsx). In App.tsx, list the pages people in this field work in, with icons and the product\'s name in the header, and keep `<RunPanel />` beside `<Pages>`: it shows the runs live. Name every button with the field\'s verb ("Research account", "Review contract"). Tables, documents, charts and detail sheets carry the pages; follow AUTHORING.md\'s patterns and worked examples. Give a row one or two actions, the ones people use most; the table puts any more in the row\'s sheet behind More. Runs, subagents and message threads are plumbing: leave them out, or put them in a secondary place. Files nothing imports are deleted after the build.',
    'Open on the field\'s home (AUTHORING.md, "The home"), named for it ("Desk", "Studio", "Today"): 3 to 5 KPIs that matter in the field, from its collections, documents and runs, each with a real formatter (`formatMoney` for amounts in a currency, `formatUsd` for what runs cost, `formatCount`), then its main verbs as quick actions (`WorkflowButton`, `ActionButton`), with at most one primary. No prompt box, "Ask anything" field or `NewTask` on any page: the app\'s bar already has Describe a change and Chat.',
    'Show the documents where they belong (AUTHORING.md, "Documents and bundles"): each output folder below as a list whose rows open in `DocumentView`, and each bundle\'s items with `BundleView`.',
    manifest
      ? 'Give every skill a user would ask for a home: a page section, an `ActionButton` or a `WorkflowButton`, on the page where its work is (AUTHORING.md, "Skills"). When no workflow uses a skill yet, add one to suite.yaml: a title with the field\'s verb, a description, the inputs it needs, and instructions that say "Use the <skill> skill for …". Add workflows, not actions: a new action waits for the user\'s confirmation. A skill only other skills call needs no home.'
      : 'Give every skill a user would ask for a home: a page section or a `TaskButton` whose prompt says "Use the <skill> skill for …", on the page where its work is (AUTHORING.md, "Skills"). This suite has no suite.yaml, so it can\'t add workflows.',
    manifest ? `Connect the workflows (AUTHORING.md, "Connected workflows"): ${CONNECT}` : null,
    manifest
      ? `If the field needs tracked data the suite doesn't declare yet (deals with a stage, contracts with a status), add it under collections: in suite.yaml (AUTHORING.md, "Record collections") and say in a workflow's instructions what fills it. ${NO_WIRING} suite.yaml must still load.`
      : "This suite has no suite.yaml, so it can't declare collections: keep any data the field needs in plain data files under data/ (AUTHORING.md, \"Record collections\").",
    manifest
      ? "Propose the suite's parameters: the few taste settings the user will want to change between runs (for example tone, length or audience). Send them with edit_submit as `parameters`, in suite.yaml's format: each one has a type (text, longText, number, toggle or choice, with options for a choice), a title, a description and a default. None may reuse a setup field id. Send none if nothing fits."
      : 'This suite has no suite.yaml, so it has no parameters: send none with edit_submit.',
    'Write suite/preferences.md below its front matter: "Your preferences" in a few plain sentences, stating each parameter\'s default as a preference the work follows. The app writes the front matter, rules.md, the line in AGENTS.md and its generated section itself.',
  ].filter((step): step is string => step !== null);
  return ["## Your job: create the suite's dashboard", '', ...steps.map((step, index) => `${index + 1}. ${step}`)].join('\n');
}

/**
 * A parameters save's agent: it only rewords the lines code found still stating an old value. No dashboard guide, no
 * facts list and no context: the values themselves are saved already, and every run is told them.
 */
function parametersPrompt(facts: EditFacts, oldValues: InputValues, stale: readonly StaleLine[]): string {
  const changed = facts.parameters.filter((item) => oldValues[item.id] !== facts.values[item.id]);
  const line = (item: StaleLine) => `- suite/${item.file}:${item.line}: ${item.text.length > 300 ? `${item.text.slice(0, 299)}…` : item.text}`;
  return [
    `You are updating the Halfdesk AI Suite "${facts.name}", which is in ./suite, to new parameter values.`,
    '## Your job: make these lines fit the new values',
    ['The user changed these parameters:', ...changed.map((item) => `- ${item.title}: ${show(oldValues[item.id])} → ${show(facts.values[item.id])}`)].join('\n'),
    [
      'The new values are already saved in the front matter of suite/preferences.md, and every run is told them. These lines still state an old value:',
      ...stale.map(line),
    ].join('\n'),
    'Change only these lines, and in each only the words that state the old value, so it states the new one ("two posts a week" becomes "three posts a week"). Where a line\'s number or word isn\'t this setting (a step number, an example or a quoted clause, what to do when the setting has that value, another count), leave that line as it is. Read only the files these lines are in. Leave the front matter of preferences.md, and the parameters and their defaults in suite.yaml, as they are: a default is what a new user starts with.',
    [
      '## Rules',
      '',
      '- Work only inside this folder. Read a file with your own file-reading tool, or with `read_file` if you have none; edit it with your own file-editing tool. Commands are refused, so run none.',
      '- Do the whole job in one go, without stopping to ask or to share a plan: nobody reads your messages until you hand in with `edit_submit`.',
      '- Leave the section of AGENTS.md between `<!-- halfdesk:generated -->` and `<!-- /halfdesk:generated -->` alone: the app rewrites it from suite.yaml.',
      '- If you changed anything in suite/dashboard/, call the `dashboard_check` tool and fix what it reports. Otherwise there is nothing to check.',
      '- Then call `edit_submit` with a one-sentence summary of what you changed. When it answers that the edit is accepted, reply DONE.',
    ].join('\n'),
  ].join('\n\n');
}

/**
 * What an edit job's agent is told. `context` is the user's app-wide and suite context (`contextSections`, M6c),
 * read from the suite's own folder: the agent works on a copy. A parameters job gets `parametersPrompt`.
 */
export function editPrompt({
  kind,
  request,
  facts,
  oldValues = {},
  stale = [],
  context = [],
}: {
  kind: EditKind;
  request: string | null;
  facts: EditFacts;
  oldValues?: InputValues;
  /** A parameters job: the lines that still state an old value. */
  stale?: readonly StaleLine[];
  context?: readonly string[];
}): string {
  if (kind === 'parameters') return parametersPrompt(facts, oldValues, stale);
  const intro = `You are editing the Halfdesk AI Suite "${facts.name}", which is in ./suite. First read AUTHORING.md in this folder with \`read_file\`, to its end (a long file comes in parts): it explains how dashboards are written, the SDK and the kit.`;
  let job: string;
  if (kind === 'create') {
    job = createJob(facts);
  } else {
    job = [
      '## Your job: the change the user asked for',
      '',
      `The user asked: "${request ?? ''}"`,
      '',
      'Make that change in suite/. You may change anything there that it needs: the dashboard, suite.yaml, action files or instructions. Keep the rest as it is.',
      '',
      'Where the change touches the dashboard, follow AUTHORING.md:',
      '- If the dashboard opens on a home (AUTHORING.md, "The home"), keep its KPIs and quick actions current: a new workflow or action gets its button there, and new data its KPI if it matters in the field.',
      '- Keep `<RunPanel />` in App.tsx, and put no prompt box on any page: the app\'s bar already has Describe a change and Chat.',
      facts.hasManifest ? `- When the change adds or changes a workflow or a collection, connect them (AUTHORING.md, "Connected workflows"): ${CONNECT} ${NO_WIRING}` : null,
    ]
      .filter((line): line is string => line !== null)
      .join('\n');
  }
  return [intro, job, factsSection(facts), ...context, RULES].join('\n\n');
}
