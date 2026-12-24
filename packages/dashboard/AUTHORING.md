# Writing an AI Suite's dashboard

A dashboard is the suite's own app: a **real SaaS product for its field**, with the agents underneath. An SEO suite's
dashboard is an SEO tool (topics, posts, backlinks, rankings); a sales suite's is a sales desk (deals, accounts,
reports); a contract-review suite's is a contract-review tool (contracts, a playbook, redlines). You write it in React
(TSX) in the suite's `dashboard/` folder. The app compiles it and shows it in a sandboxed frame that talks to the app
only through `@halfdesk/dashboard`.

## How an AI Suite works

- **The SOP.** `AGENTS.md` says how the work is done. An orchestrator agent runs it: it follows the SOP, hands stages
  to the subagents in `agents/` (when there are any) and uses the skills in `skills/`. A suite with no subagents, such
  as a skills plugin, is worked by the orchestrator itself with its skills.
- **There are no steps.** Nothing runs a fixed list of steps, and there is no `runScript` or `ScriptButton`. A suite's
  verbs are:
  - **workflows**: saved tasks in `suite.yaml` (a title, a description, inputs, instructions, the subagents they may
    use). The default workflow, `default`, is the SOP itself. A run of a workflow is a run of the orchestrator;
  - **actions**: typed commands in `suite.yaml` that run a file in the suite folder or one MCP tool, with no LLM.
    `quick: true` ones answer inline and leave no trace; the others (tracked) are runs with History and undo.
- **The data:** record collections (`collections:`, rows with their history), bundles (`bundles:`, one folder per
  item, such as `posts/<slug>/`) and outputs (`outputs:`, documents outside any bundle, such as `reports/**`).
- **AGENTS.md's generated section**, between `<!-- halfdesk:generated -->` and `<!-- /halfdesk:generated -->`, lists
  where files go, the collections, the actions and the workflows. The app writes it from `suite.yaml` after Create and
  every edit, so every agent knows them. Never edit it, and never edit `agents/*.md` or skills to wire a collection or a
  workflow in: every session already has the `records_*` tools and reads that section.

## Real SaaS, invisible agents

Advice, not a rule: nothing checks it, and a dashboard may break it when the field needs to.

- **Name the field first.** From the suite's name, description, skills and collections, say in a few words what
  product this is ("an SEO tool", "a sales desk"), then build the dashboard that product would have.
- **A home first, then the field's own pages.** The first page is the field's home, named for it ("Studio", "Desk",
  "Today"): its KPIs and its main verbs (The home, below). Then the sidebar lists what people in the field work in:
  Topics, Posts, Backlinks, Rankings; Deals, Accounts, Reports; Contracts, Playbook, Redlines. No generic Overview,
  Outputs, Runs or History.
- **Actions are the field's verbs.** "Write post", "Research account", "Review contract"; not "Run", "Start workflow"
  or an id.
- **Tables, documents, charts and detail sheets carry the page.** A row opens in a `Sheet`; a document reads in place
  in `DocumentView`; a number that changes gets a chart.
- **No prompt boxes.** No "Ask anything" field, chat box or `NewTask` on a home or a field page: the app's bar above
  the frame already has Describe a change and Chat. A verb is a button.
- **Approvals read as domain decisions, with their cost,** on the page where the decision is: "Ready to publish" on
  Posts, "Emails to send" on Accounts, with the waiting dot on that page in the sidebar.
- **Agent plumbing** (runs, subagents, message threads, `RunFacts`, `Stages`, `History`) only if it helps someone,
  and then somewhere secondary: an Activity page in the sidebar's `secondary` group, or a sheet. The `RunPanel` already
  shows what runs, and the app's chat shows every run as a card.
- **The bar above the frame is the app's** (the suite's name and mode, Describe a change, Approvals, History, Chat,
  More, and the app's own buttons). Don't rebuild it inside the frame, and don't add a second bar over your pages that
  repeats the suite's name. Everything under it is yours.

## Files

```
dashboard/
  App.tsx            # default export: the root component (the pages and the RunPanel)
  pages/*.tsx        # one file per page
  components/*.tsx   # pieces shared by pages
```

- `App.tsx` must `export default` a component that renders `<Pages>` and `<RunPanel />`.
- **Imports:** only `react`, `@halfdesk/dashboard` and relative files under `dashboard/`. Anything else fails the
  build. No npm packages, no Node APIs, no `@halfdesk/types` (every data type is exported by `@halfdesk/dashboard`).
- **Workflow ids, action names, collection, bundle and field names** may be written in a page: they're the suite's own
  names, from `suite.yaml`. The kit's blocks show a notice, not a crash, when one is missing.
- **Files nothing imports are deleted** after Create builds, so don't leave drafts or spare pages behind.
- **The template** (what Create starts from, and what a Create that fails falls back to) is `App.tsx` and
  `pages/Home.tsx`: a home with the suite's figures, every workflow and action as a button, and each collection as a
  table; Settings at the sidebar's foot; the `RunPanel`. It fits every suite and is nobody's product: replace it.

## The page pattern

```tsx
// App.tsx (SEO studio's): the home, the field's pages with icons, the product's name on top, and the run panel.
import { ActivityIcon, HomeIcon, LightbulbIcon, LinkIcon, NewspaperIcon, Pages, RunPanel, StatusDot, TrendingUpIcon, useApprovals, useSuite } from '@halfdesk/dashboard';
import { Activity } from './pages/Activity';
import { Backlinks } from './pages/Backlinks';
import { Home } from './pages/Home';
import { Posts } from './pages/Posts';
import { Rankings } from './pages/Rankings';
import { Topics } from './pages/Topics';

export default function App() {
  const name = useSuite().data?.name ?? '';
  const approvals = useApprovals().data ?? [];
  // The waiting dot sits on the page where the decision is: a publish on Posts.
  const publish = approvals.some((item) => item.type === 'gate' && item.gate.spec.kind === 'publish');
  return (
    <>
      <Pages
        layout="sidebar"
        header={{ title: name }}
        pages={[
          { id: 'home', title: 'Home', icon: <HomeIcon />, content: <Home /> },
          { id: 'topics', title: 'Topics', icon: <LightbulbIcon />, content: <Topics /> },
          { id: 'posts', title: 'Posts', icon: <NewspaperIcon />, content: <Posts />, badge: publish ? <StatusDot tone="waiting" /> : undefined },
          { id: 'backlinks', title: 'Backlinks', icon: <LinkIcon />, content: <Backlinks /> },
          { id: 'rankings', title: 'Rankings', icon: <TrendingUpIcon />, content: <Rankings /> },
          { id: 'activity', title: 'Activity', icon: <ActivityIcon />, group: 'secondary', content: <Activity /> },
        ]}
      />
      <RunPanel labels={{ writer: 'Writing the draft', editor: 'Editing' }} />
    </>
  );
}
```

- `Pages` switches pages in place. `layout="sidebar"` (the SaaS layout) is a 184px list on the left that folds to a
  48px rail of its icons in frames under 1100px (each name in a tooltip, the badge on the icon's corner), so give
  every page an `icon`: a page without one turns the narrow frame's sidebar into a tab row across the top instead. The
  default `layout` is a tab row. `header={{ title, subtitle? }}` names the product atop the wide sidebar (the rail
  leaves it out). Each page takes `icon` (a kit icon as an element), `badge` (state beside the title, such as the
  waiting dot), `hidden`, and `group: 'secondary'` to sit at the sidebar's foot (settings, the agents' activity).
  `usePages().go(id)` shows another page. Pages never change the frame's address.
- The frame reloads when the dashboard rebuilds (a change kept, a preview, Reload), and it opens where the user was:
  the page, the tab of each `Tabs`, the choice of each `Segmented`, and a `Sheet` with a text title. Use these from
  the kit rather than your own tab buttons, so the user never lands back on the first page. A record's sheet, whose
  title comes with the record, opens closed.
- Each page is one `<Page title description actions>`: at most one primary action, in `actions`. Group content in
  `<Section title>`; `card` draws a bordered panel (cards never nest).

## Runs in progress: the RunPanel

`<RunPanel />` goes in `App.tsx`, beside `<Pages>`, once. It's a floating panel at the bottom right of the frame that
shows only while runs go and for a minute after they end (nothing shows while nothing runs): each run with its title
(the workflow or action, and the row it came from), its stages (the subagents' turns), a waiting approval with Review,
and at the end a link to its output. It keeps its runs across page switches and reloads, and while it shows, every
the page area of `<Pages>` keeps room under it, so it never covers a page's end: the last table row, or an onboarding
footer. `<RunPanel />` with no props works; its props only
put things in the field's words:

- `labels`: stage names by subagent or action, `{ writer: 'Writing the draft', 'check-post': 'Checking the post' }`,
  when their descriptions don't say it well;
- `outputs`: by bundle name, the word for one item, `{ posts: 'post' }`, so the end link reads "Open post";
- `onOpen(item, run)`: what that link does. By default the bundle item opens in a sheet with `BundleView`; pass it to
  show the item on your own page instead (`usePages().go('posts')` and select the row).

`useActiveRuns()` gives the same runs (`Resource<RunInfo[]>`: the ones going and those that ended in the last
minute), for a page that shows its own progress.

## The home: KPIs and quick actions

Advice, not a rule. The first page is where someone in the field starts their day.

- **3 to 5 KPIs that matter in the field,** in one `Metrics` row of `Metric`s, each with a real formatter and a `hint`
  that says what the number covers:
  - money in its currency: `formatMoney(amount, 'USD')` ("$48,000"; cents only when there are some);
  - what runs cost: `formatUsd(cost)` (small amounts keep four decimals). `run.usage.costUsd` is null when the agent
    doesn't report it: show `–`, never `$0`;
  - counts: `formatCount`, big numbers: `formatNumber` ("12.9K"), durations: `formatDuration`, times: `formatAgo`.
  - A count without reading every row: `useCollection('deals', { where: { stage: 'proposal' }, limit: 1 }).total`.
  - A sum over rows: `useCollection('deals', { limit: 1000 }).data`, then add the field up.
  - Documents: `useFiles('reports/*.md', { fields: true }).data?.length`, or the newest one's date.
  - What waits: `useApprovals().data`, with a `StatusDot tone="waiting"` beside a count above zero.
  - Not runs, steps or tokens for their own sake.
- **Then the quick actions:** the field's main verbs as `WorkflowButton`s and `ActionButton`s named with its words, in
  a row (`<div className="flex flex-wrap items-start gap-2">`), at most one `variant="primary"`.
- **Then, if it helps, what's next:** a short list with its row action, such as the deals to review or the topic ideas
  to write (`RecordTable where={{ status: 'idea' }} pageSize={5}`).
- **No prompt box, chat box or `NewTask`.** Leave out run tables and "Recent runs" too.

## Skills: every user-facing skill gets a home

A suite's skills are what it can do. Each skill a user would ask for gets a home on the dashboard, on the page where its
work is: a section that shows what it makes, an `ActionButton`, or a `WorkflowButton`. A skill only other skills call
needs none.

- **A skill with a workflow** that uses it ("Use the account-research skill for the account in the inputs") gets that
  workflow's button, named with the field's verb ("Research account"), and on each row whose fields fill its inputs.
- **A skill with no workflow yet** gets one: add it to `suite.yaml` with a title in the field's words, a description,
  the inputs it needs and instructions that name the skill. Then give it its button.

  ```yaml
  workflows:
    review-deal:
      title: Review deal
      description: Stage, health, risks and the next step for one deal, as a report.
      inputs:
        deal: { type: text, title: Deal, required: true }
      instructions: Use the deal-review skill for the deal in the inputs. Save the review as a report.
  ```
- **Add workflows, not actions.** An action runs code with no LLM, and a new or changed action is a safety change that
  waits for the user's confirmation. Give buttons to the actions the suite already declares.
- **A skill that makes documents** (briefs, reviews, call preps) also gets the place they're read: a Reports page or
  section with `DocumentView` (below).

## Documents and bundles

- **A document's fields** come with no declaration: YAML frontmatter, then a sibling `meta.json` (or
  `<name>.meta.json`) merged over it. `useFiles(glob, { fields: true })` lists files with their `fields`;
  `useDocument(path)` reads one (`fields`, `body`, `truncated`, `modifiedAt`).
- **`<DocumentView path="reports/acme-brief.md" />`** shows one document: its fields as a quiet key-value list, then
  its body as reading text (Markdown rendered, JSON formatted). Use it wherever a document is read: a report's sheet, a
  playbook page, a redline.
- **A list of documents** is a table of their fields, newest first, whose row opens a `Sheet` with `DocumentView`:

  ```tsx
  const reports = useFiles('reports/*.md', { fields: true });
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<DashboardFile | null>(null);
  const field = (file: DashboardFile, name: string) => (file.fields?.[name] === undefined ? '–' : String(file.fields[name]));

  <Table<DashboardFile>
    rows={reports.data}
    loading={reports.loading}
    rowKey={(file) => file.path}
    initialSort={{ key: 'date', direction: 'desc' }}
    selectedKey={open ? (shown?.path ?? null) : null}
    onRowClick={(file) => {
      setShown(file);
      setOpen(true);
    }}
    columns={[
      { key: 'title', title: 'Report', value: (file) => field(file, 'title'), render: (file) => field(file, 'title') },
      { key: 'account', title: 'Account', value: (file) => field(file, 'account'), render: (file) => field(file, 'account') },
      { key: 'date', title: 'Date', width: '120px', value: (file) => field(file, 'date'), render: (file) => field(file, 'date') },
    ]}
    empty="No reports yet. Research account writes the first brief."
  />
  <Sheet open={open && shown !== null} onOpenChange={setOpen} title={shown ? field(shown, 'title') : ''} size="lg">
    {shown && <DocumentView path={shown.path} />}
  </Sheet>
  ```
  The kit's `Documents glob render?` is the quick version: files under a glob as a searchable table, and
  `render={(file) => <DocumentView path={file.path} />}` makes its sheet a `DocumentView`.
- **Bundles** (`bundles:` in `suite.yaml`) are one folder per item: `useBundles('posts')` lists the items (`key`,
  `title`, `fields`, `done` of `total` parts, `next`, the first missing part), and `<BundleView bundle="posts"
  item={slug} />` shows one as a page: its primary document, its fields, its media, its parts checklist and its other
  files. A list of items is a table (title, a few fields, "5 of 7 parts") whose row opens its `BundleView` in a `Sheet`.
- **They stay live:** the app watches the folder, so these hooks refresh while a run writes, with no polling.

## Actions

- **`ActionButton name inputs? collection? record? variant? size?`** runs a declared action, labelled with the
  field's verb. A row's fields fill the inputs with the same names (`collection` and `record`); `inputs` fixes values
  and maps a field named differently. When something is still missing, a click opens the action's form in a popover.
  A quick action's result shows under the button; a tracked one turns the button into its run ("Running", "Waiting for
  you") until it ends.
- **`ActionForm name inputs? collection? record? onDone?`** is the same form inline, for a page about one action.
- **`runAction(name, inputs?, { record? })`** from your own handlers resolves with `{ kind: 'quick', ok, summary,
  output, error }` or `{ kind: 'run', run }`. `useActions()` lists them (`name`, `title`, `description`, `inputs`,
  `quick`, `gate`).
- **Your clicks never ask:** an ungated action runs at once, in any mode. A gated one waits at its gate, decided on the
  page (`GateCard`, `decide`) or in the app's approval sheet. The kit never adds "Are you sure?".

## Connected workflows

Inside one suite, one workflow's results start the next with a click: Find keywords fills a keywords collection, and
each keyword has Write blog.

- **When the rows one workflow fills can fill another workflow's required inputs,** each row gets that verb:
  `WorkflowButton workflow collection record`. The row's fields fill the inputs with the same ids, the run is linked to
  the row (its history shows it), and the button asks only for what the row doesn't give. An action a row can fill gets
  an `ActionButton` with the same `collection` and `record`.
- **A field named differently** fills an input through `inputs`, which wins over the row's own:
  `inputs={{ keyword: row.fields.term }}`. An empty field fills nothing, so the button asks for it.
- **When a workflow produces a list another workflow could take** (related keywords from research, clauses to
  negotiate, leads from a search), give the list a collection, so each item is a row with its verb:
  1. declare the collection in `suite.yaml`, with a `status` that says where each row stands;
  2. say in the first workflow's instructions to add each item to it ("add each keyword to the keywords collection
     with status new"), and in the next one's to set the row's status when it's done. The generated section of
     AGENTS.md lists the collection for every agent: don't edit `agents/*.md`;
  3. put the verb on its rows, and hide it once the row is done.

```yaml
collections:
  keywords:
    title: Keywords
    key: term
    fields:
      term: { type: text, title: Keyword, required: true }
      volume: { type: number, title: Searches a month }
      status: { type: choice, title: Status, options: [new, written], default: new }
workflows:
  find-keywords:
    title: Find keywords
    description: Researches keywords for a topic and adds each one to the keywords collection.
    inputs:
      topic: { type: text, title: Topic, required: true }
    instructions: Have the researcher find keywords for the topic and add each one to the keywords collection with status new.
    agents: [researcher]
  write-blog:
    title: Write blog
    description: Writes a blog post for one keyword and sets its row's status to written.
    inputs:
      keyword: { type: text, title: Keyword, required: true }
    instructions: Have the writer write a post for the keyword, then set the keyword's row to written.
    agents: [writer]
```

```tsx
<RecordTable
  collection="keywords"
  fields={['term', 'volume', 'status']}
  rowActions={(row) =>
    row.fields.status === 'written' ? null : (
      // The collection calls it `term`; the workflow's input is `keyword`.
      <WorkflowButton workflow="write-blog" collection="keywords" record={row} inputs={{ keyword: row.fields.term }} size="sm">
        Write blog
      </WorkflowButton>
    )
  }
  empty="No keywords yet. Find keywords adds the ones worth writing about."
/>
```

## Data hooks

Every data hook returns `{ data, error, loading, refresh }`. `data` is `undefined` until loaded and stays while it
refetches; the app pushes changes, so data stays current without polling. `error` is a **string** (the reason) or
`null`, never an `Error`: show it as `{error}`. Handle all three states: a `Skeleton` (or the block's own) while
loading, a `Notice tone="failed"` on error, and a useful empty state.

| Hook | Data |
|---|---|
| `useSuite()` | `name`, `description`, `inputs` (the SOP's), `parameters`, `keys` (names only), `needsSetup`, `state`, and always (empty when none): `workflows` (`id`, `title`, `description`, `inputs`, `instructions`, `agents`), `agents` (`name`, `description`) and `collections` (`name`, `title`, `key`, `fields`, `count`, `updatedAt`; the reserved `outcomes` is among them when the suite records outcomes) |
| `useActions()` | `ActionInfo[]`: `name`, `title`, `description`, `inputs`, `quick`, `gate` |
| `useCollection(name, { where?, limit?, cursor? })` | `data` is the rows, **an array of `RecordRow`** (`row.id`, `row.fields.status`, `row.updatedAt`, `row.by`), newest change first; `total` and `next` (the next page's cursor) sit beside it. `limit` is 100 by default, at most 1,000. Live |
| `useRecordHistory(name, { id?, field? })` | `RecordHistoryEntry[]`, oldest first: `at`, `id`, `op` (`create`, `update`, `delete`), `changes` (`field`, `from`, `to`), `by`. Live |
| `useFiles(glob?, { fields? })` | `DashboardFile[]` (`path`, `size`, `modifiedAt`, and `fields` with `{ fields: true }`). Live |
| `useDocument(path)` | `DocumentInfo`: `path`, `fields`, `body`, `truncated`, `modifiedAt`. Live |
| `useBundles(name)`, `useBundle(name, key)` | `BundleItem[]` (`key`, `path`, `title`, `fields`, `parts`, `done`, `total`, `next`, `modifiedAt`), and one item with its `primary` document and `files`. Live |
| `useFile(path)` | `data` **is the text itself, a string** (up to 5 MB), with `truncated` beside it. Prefer `useDocument` for documents |
| `useJsonFile<T>(path)` | A plain data file parsed as JSON (prefer collections) |
| `useRuns({ limit? })` | `RunInfo[]`, newest first, live: `run.kind` is `suite` (a workflow, `run.workflow`), `task` or `action`; `run.usage.costUsd`, `run.status`, `run.record` (the row it came from) |
| `useRun(runId)` | One run, live: its stages are its subagents' turns and actions |
| `useActiveRuns()` | `RunInfo[]`: the runs going now and those that ended in the last minute, kept across page switches and reloads (what the `RunPanel` shows) |
| `useApprovals()` | `Approval[]`: pending gates (`type: 'gate'`, with `gate.spec.kind` and `gate.spec.label`) and the agents' permission and question requests |
| `useParameters()` | `{ fields, values }` |
| `useSetup()` | The suite's setup (M11), live: `progress` (`done`, `total`, `minutesLeft`), `left` (each thing still to do: `kind` `service`, `question`, `profile` or, M12, `browser` for a suite with `browser:`, its `title`, `later`), `dismissed`, `expanded`; plus `open(item?)` (the app's setup chat, at that item), `dismiss()` and `expand(open)` (the checklist open or folded, kept per suite). `<SetupChecklist/>` shows it |
| `useSchedules()` | `Schedule[]`: `title`, `target` (a workflow, or `{ kind: 'action', name }`), `cron`, `on`, `nextFireAt`, `createdBy`, `proposal`, `problem`, `events`. Live |
| `useOutcomes(runId)` | `{ fields, values }`: the suite's `outcomes:` fields and what's recorded on that run. Live |
| `useChanges()` | `SuiteChange[]`: the app's edits, each with `canUndo` |
| `useRules()` | `string[]`: the rules the suite learned from your words |
| `useDraft()` | The suggested update this frame runs as a draft, or `null` (Suggested updates, below) |
| `useNow(active)` | The time, ticking each second while `active`, for elapsed times |

## SDK functions

Plain async functions; call them from event handlers. They reject with a readable reason when the app refuses (show it
with `Notice tone="failed"`). Runs they start appear in `useRuns` and the `RunPanel` at once.

| Function | Does |
|---|---|
| `startRun({ inputs, workflow?, record? })` | Runs a workflow (`default`, the SOP, when left out). `record: { collection, id }` links the run to a row |
| `runAction(name, inputs?, { record? })` | Runs a declared action (Actions, above) |
| `runTask({ title, prompt, tier?, agents?, inputs?, maxTurns?, record? })` | A one-off task for the orchestrator, with the subagents it may use (`TaskButton` in the kit). Prefer a workflow for anything the user starts often |
| `stopRun({ runId })`, `resumeRun({ runId })` | A resumed run continues where it stopped (a bundle item from its first missing part) |
| `undoLastRun()` | Undoes the run with `canUndo`, the last one that changed files: puts its files back (not what it sent or published) |
| `showApproval({ runId, stepId })` | Opens the app's approval sheet on a gate; the user's click there decides it |
| `showConnect({ key? })` | Opens the suite's Connect in the app, on that declared key (a run's `needsKey.name`): the user pastes it in the app's own field, never in the dashboard. `RunProblem` and `ActionButton` offer it for a run that failed for a key |
| `useSetup().open(item?)` | M11: opens the app's setup chat, at one thing left (`service:<id>`, `q:<saves>`, `profile` or `browser`): its connect card or question. Keys go in only there |
| `decide({ runId, stepId, decision, comment? })` | Decides any of the suite's waiting gates, money, publish, send and delete included; the run records it as the dashboard's |
| `upsertRecord({ collection, id?, fields })`, `deleteRecord({ collection, id })` | Changes rows; kept in each row's history, by the dashboard |
| `answer({ runId, requestId, answer })` | Answers an agent's permission or question request |
| `feedback({ runId, verdict, comment? })`, `recordOutcome({ runId, values })` | The user's verdict on a run; how it turned out (`outcomes:` fields) |
| `proposeSchedule({ target, cron, title? })` | Proposes a schedule for a workflow (`{ workflow, inputs? }`) or an action (`{ kind: 'action', name, inputs? }`); it stays off until the user turns it on in the app |
| `pauseSchedule({ scheduleId })`, `removeSchedule({ scheduleId })` | Switches one off; removes one this dashboard proposed |
| `readFile`, `writeFile`, `writeJsonFile`, `deleteFile`, `openFile`, `revealFile` (`{ path }`) | Files in the suite folder; open uses the system's app. `readFile({ path, as: 'bytes' })` returns `data` (a `Uint8Array`); `writeFile({ path, data })` takes a `Uint8Array` or an `ArrayBuffer` |
| `importFiles({ accept?, multiple?, title? })`, `importDropped(files, { accept? })` | Files from the user's computer, through the app's Open dialog or a drop, copied into `inbox/` (Files from outside the suite, below) |
| `exportFile({ name, data } \| { name, from })`, `openExported({ path })`, `revealExported({ path })` | Saves a file where the user picks in the app's Save dialog; opens or shows what it saved |
| `netFetch({ url, method?, headers?, body?, keyHeaders?, timeoutMs? })` | An HTTP request made by the app (Network, below) |
| `saveParameters({ values })`, `undoChange({ changeId? })` | Saves parameters (an agent rewords a line only when one still states an old value); undoes a change |

`fileUrl(path)` gives a URL for `<img>`, `<video>` and `<audio>` previews of a file in the folder.

## Files from outside the suite

A dashboard reaches no path outside its suite folder. Files come in and go out only through the app's own Open and
Save dialogs, where the user picks every location, and through drag and drop.

- **Import:** `importFiles({ accept: ['csv', 'pdf'], multiple: true, title: 'Add bank exports' })` shows the Open
  dialog. What the user picks is copied into the suite's `inbox/` folder, with a safe name that never overwrites (a
  second `statement.csv` arrives as `statement (2).csv`). It returns each file as `{ path, name, size, type }`: `path`
  is the file in the folder (`inbox/statement.csv`), `name` the name it had, `type` such as `text/csv`. Cancel returns
  `[]`. A file over 200 MB, a folder, or a type outside `accept` refuses the whole import with the reason, and nothing
  is copied. Then work on the `path`s: read them, or hand them to an action or a workflow.
- **Drag and drop:** files dropped anywhere on the dashboard land in `inbox/` the same way, and a line at the top says
  what arrived (`useFiles('inbox/*')` lists them). To take drops yourself (a drop zone for receipts that then runs
  an action), call `event.preventDefault()` in its `onDragOver` and `onDrop`, and pass `event.dataTransfer.files` to
  `importDropped(files, { accept })`, which returns what landed. `ImportButton` takes drops on itself already.
- **Export:** `exportFile({ name: 'q3-report.csv', data })` shows the Save dialog with that name and writes `data`
  (text, a `Uint8Array` or an `ArrayBuffer`, up to 5 MB) where the user saves it. `exportFile({ name, from:
  'reports/q3.pdf' })` copies a file of the folder instead, at any size. It returns the path it saved to, or `null` when
  the user cancels; `openExported({ path })` opens it in its default app and `revealExported({ path })` shows it in
  Explorer or Finder. Both refuse any path an export of this dashboard didn't write.
- **The kit:** `ImportButton accept? multiple? title? onImport?` (multiple by default; `onImport` gets the files) and
  `ExportButton name data? from? onExport?` (`data` may be a function, so a CSV of what's on screen is made at the
  click). Each says what it did in a popover on the button, an export with Open and Show in folder, so nothing beside
  it moves.
- **Not a way out:** an import or export never sends anything anywhere. Emailing or uploading a file is still a gated
  step or action, like any send or publish. Never ask the user to paste a file's contents as base64.
- **The chat** can do the same: asked to bring in or save a file, its agent opens the same dialog, and the user picks.

## The kit

**Blocks for the field's pages** (data included; drop them in):
- `RecordTable collection fields? render? rowActions? where? pageSize? empty? search? filters? details?`: a collection
  as a table, newest change first, in pages of 25. `render` replaces a field's cell (`{ status: (row) => … }`);
  `rowActions` adds buttons at the end of each row, in a column that stays visible while the table scrolls sideways,
  and in the row's sheet. Give a row one or two actions, the ones people use most; the table puts any more in the row's
  sheet behind More. `search` adds a search field (`true`, or `{ fields, placeholder }`); `filters={[{ field:
  'status' }]}` adds a control per choice or toggle field. `details="sheet"` opens a clicked row's fields and history in
  a sheet. `RecordHistory collection id` is that history on its own.
- `DocumentView path`, `BundleView bundle item`, `Documents glob title? empty? render?` (Documents and bundles, above).
- `WorkflowButton workflow collection? record? inputs? variant? size?`: starts one workflow, labelled with your verb;
  with a row, its fields fill the inputs with the same ids. `ActionButton`, `ActionForm` (Actions, above).
- `RunPanel labels? outputs? onOpen?` (Runs in progress, above).
- `TextDiff before after mode? label?`: before and after text, word by word, for redlines and edited copy. Grey, never
  red and green.
- `GateCard run gate stepTitle`: one waiting gate as a decision card, with Approve and Reject for any gate kind.
  `Approvals` lists everything that waits.
- `ImportButton accept? multiple? title? onImport?` and `ExportButton name data? from? onExport?`: files in and out
  through the app's dialogs (Files from outside the suite, above).
- `Schedules workflow? propose?`, `ProposeScheduleButton workflow? cron? title? inputs?`, `Parameters`, `ChangeHistory`,
  `Feedback runId`, `RunProblem run` (a failed run said plainly, with Try again).
- `SetupChecklist` (M11): "Setup · N things left", one line until it's opened (each suite keeps it open or folded);
  open, Continue setup and each thing left open the app's setup chat at it, with Collapse and Dismiss below. Put it at
  the top of the home page: it renders nothing once nothing is left or the person dismissed it. A suite
  never writes its own onboarding screen: the app runs the setup chat from `suite.yaml` (`profile`, `features`,
  `services`, `setup.questions`), and asks for a service just in time when a run needs it.
- **Agent plumbing**, for an Activity page or a sheet if at all: `TaskButton title prompt agents?`, `Stages runId?`,
  `History onSelect? selectedId?`, `RunFacts runId`, `MessageThread runId`, `NewTask` (never on a home or field page).

**Layout:** `Page`, `Section`, `Stack direction? gap?`, `Grid columns={1|2|3|4|'main-aside'|'aside-main'}`,
`Metrics` with `Metric label value hint? trend?` (up to five on a row), `Table`, `Markdown basePath?`, `ErrorBoundary`,
`Sheet open onOpenChange title description? actions? size?` (`md` 480px, `lg` 720px; keep what it shows in its own
state, so it doesn't empty while it slides out), `Toolbar end?` with `SearchInput value onChange placeholder?`.

**Primitives** (the app's own): `Button` (`variant="primary"` once per page, else secondary or `ghost`),
`LoadingButton loading`, `Input`, `Textarea`, `Field`, `Label`, `Select…`, `Switch`, `Segmented`, `Tabs…`, `Tooltip…`,
`Popover…`, `Dialog…`, `AlertDialog…` (confirm anything destructive you build yourself), `DropdownMenu…`, `Badge`,
`Kbd`, `Notice tone?`, `EmptyState icon title action?`, `Skeleton`, `Spinner`, `Meter`, `StatusDot tone`, `StatusMark`.

**Icons**, for pages and buttons: `HomeIcon`, `DocumentIcon`, `FileDiffIcon`, `BookIcon`, `ClipboardCheckIcon`,
`LinkIcon`, `NewspaperIcon`, `LightbulbIcon`, `TrendingUpIcon`, `EyeIcon`, `UsersIcon`, `MailIcon`, `CalendarIcon`,
`TagIcon`, `GlobeIcon`, `BriefcaseIcon`, `LayersIcon`, `ActivityIcon`, `SettingsIcon`, `SearchIcon`, `FilterIcon`,
`ChartIcon`, `TableIcon`, `InboxIcon`, `PenIcon`, `SlidersIcon`, `PlayIcon`, `StopIcon`, `CheckIcon`, `XIcon`,
`FileIcon`, `FolderIcon`, `OpenIcon`, `CopyIcon`, `UndoIcon`, `MessageIcon`, `TerminalIcon`, `ClockIcon`,
`UploadIcon`, `DownloadIcon` and more.

**Formatters:** `formatMoney(amount, currency)`, `formatUsd`, `formatCount`, `formatNumber`, `formatDuration`,
`formatAgo`, `formatBytes`, `plural`, `formatValue(value, field?)` (a record field as a cell shows it), `runTitle`,
`runMark` (use it rather than `run.status`: a held run reads "Held until 14:05" in grey). Records:
`seriesFromHistory(history, field)`, `inputsFromRecord(inputs, row.fields)`.

### Tables

```tsx
<Table<Source>
  rows={sources.data}
  loading={sources.loading}
  rowKey={(row) => row.id}
  initialSort={{ key: 'authority', direction: 'desc' }}
  empty="No linking sites yet. Check backlinks to find them."
  columns={[
    { key: 'domain', title: 'Site' },
    { key: 'authority', title: 'Authority', numeric: true, width: '110px' },
    { key: 'actions', title: '', sortable: false, sticky: true, render: (row) => <ActionButton name="pitch" inputs={{ url: row.url }} size="sm">Pitch</ActionButton> },
  ]}
/>
```
Columns sort by clicking their header (`sortable: false` to stop it); `value` sets what a rendered column sorts by and
the text its tooltip shows. Text cells wrap between words and clamp to two lines, with the whole text on hover; a long
URL or email truncates. Columns keep a minimum width (about 120px for text, 80px for numbers), and a table too wide for
the frame scrolls sideways inside its own box; `sticky: true` keeps a column of row buttons visible at its right edge.
`onRowClick` and `selectedKey` make a list that opens a `Sheet`.

### Charts

- `LineChart data x series|y`: change over time, up to 4 series. `x` is a field of ISO dates, epoch ms, numbers or labels.
- `BarChart data x series|y`: amounts per day or category, up to 3 series, stacked. Values start at zero.
- `Sparkline values label`: a small trend inside a `Metric`.
- Every chart needs `label` (what it shows, for screen readers) and should get `empty` (how it fills).
- Series are greys and dashes, never hues. Give a series a `tone` only when it means that state (failed runs in red).

## Worked example: an SEO tool

SEO studio (`packages/suite/examples/seo`) has subagents (topic-finder, writer, editor, publisher, prospector,
outreach), the collections `topics`, `posts`, `backlinks` and `rankings`, the actions `rank-check`, `check-views`
(quick), `publish` and `send` (gated), and the workflows `write-post` (inputs `slug`, `title`), `outreach` (`url`),
`find-pages` and `grow`. Its dashboard opens on Home, then Topics, Posts, Backlinks, Rankings and Performance, with
Activity at the sidebar's foot.

The home: four KPIs from the collections and the runs, the studio's verbs, and the topic ideas to write next.

```tsx
// pages/Home.tsx
import { ActionButton, formatCount, formatUsd, Metric, Metrics, Page, plural, RecordTable, Section, StatusDot, TaskButton, useApprovals, useCollection, useRuns, WorkflowButton } from '@halfdesk/dashboard';

const count = (total: number | undefined) => (total === undefined ? '–' : formatCount(total));

export function Home() {
  const posts = useCollection('posts', { limit: 1 }).total;
  const published = useCollection('posts', { where: { status: 'published' }, limit: 1 }).total;
  const waiting = useApprovals().data?.length ?? 0;
  // Cost per post: what the finished Write post runs cost, on average.
  const costs = (useRuns({ limit: 200 }).data ?? [])
    .filter((run) => run.workflow === 'write-post' && run.status === 'completed')
    .flatMap((run) => (run.usage.costUsd === null ? [] : [run.usage.costUsd]));
  return (
    <Page title="Home" description="Where the blog stands, and what to write next.">
      <Metrics>
        <Metric label="Published posts" value={count(published)} hint={posts ? `Of ${plural(posts, 'post', 'posts')}` : 'No posts yet'} />
        <Metric label="In progress" value={count(posts === undefined || published === undefined ? undefined : posts - published)} hint="Not published yet" />
        <Metric
          label="Cost per post"
          value={costs.length > 0 ? formatUsd(costs.reduce((sum, cost) => sum + cost, 0) / costs.length) : '–'}
          hint={costs.length > 0 ? `Across ${plural(costs.length, 'post', 'posts')} written` : 'Once a post is written'}
        />
        <Metric
          label="Waiting for you"
          value={<span className="inline-flex items-center gap-2">{formatCount(waiting)}{waiting > 0 && <StatusDot tone="waiting" />}</span>}
          hint={waiting > 0 ? 'Posts to publish, pitches to send' : 'Nothing to decide'}
        />
      </Metrics>
      <Section title="Quick actions">
        <div className="flex flex-wrap items-start gap-2">
          <TaskButton title="Find new topics" prompt="Find three new topics about cafés that aren't in the topics collection yet, and add them with status idea." agents={['topic-finder']} tier="fast" variant="primary">
            Find topics
          </TaskButton>
          <WorkflowButton workflow="find-pages">Find pages</WorkflowButton>
          <ActionButton name="rank-check">Check rankings</ActionButton>
          <ActionButton name="check-views">Check views</ActionButton>
          <WorkflowButton workflow="grow">Grow traffic</WorkflowButton>
        </div>
      </Section>
      <Section title="Next to write" description="Topic ideas, newest first.">
        <RecordTable
          collection="topics"
          where={{ status: 'idea' }}
          fields={['title', 'keyword', 'volume']}
          pageSize={5}
          details="sheet"
          rowActions={(row) => (
            <WorkflowButton workflow="write-post" collection="topics" record={row} size="sm">
              Write post
            </WorkflowButton>
          )}
          empty="No topic ideas yet. Find topics adds a few to start with."
        />
      </Section>
    </Page>
  );
}
```

A list page with the connected step: the field's rows, searched and filtered, a details sheet, and a verb on each row.
Each topic's Write post starts `write-post` with the topic's `slug` and `title`, which are that workflow's inputs.

```tsx
// pages/Topics.tsx
import { Page, RecordTable, TaskButton, WorkflowButton } from '@halfdesk/dashboard';
import { Status } from '../components/Status';

export function Topics() {
  return (
    <Page
      title="Topics"
      description="What people search for that the blog could answer. Write a post for one, and it's published once you approve it."
      actions={
        <TaskButton title="Find new topics" prompt="Find three new topics about cafés that aren't in the topics collection yet, and add them with status idea." agents={['topic-finder']} tier="fast" variant="primary">
          Find topics
        </TaskButton>
      }
    >
      <RecordTable
        collection="topics"
        fields={['title', 'keyword', 'volume', 'status']}
        render={{ status: (row) => <Status row={row} /> }}
        search={{ fields: ['title', 'keyword', 'slug'], placeholder: 'Search topics or keywords' }}
        filters={[{ field: 'status' }]}
        details="sheet"
        rowActions={(row) =>
          row.fields.status === 'published' ? null : (
            <WorkflowButton workflow="write-post" collection="topics" record={row} size="sm">
              Write post
            </WorkflowButton>
          )
        }
        empty="No topics yet. Find topics adds a few to start with."
      />
    </Page>
  );
}
```

`Status` (in `components/`) shows a status field in sentence case, with a `StatusDot` only where the value is a state:
`published` and `live` finished well (`running`), `lost` failed. Every other value stays grey text.

An approval as a domain decision, on the page where it belongs:

```tsx
// components/Waiting.tsx: the gates of some kinds, as decision cards ("Ready to publish" on Posts).
import { GateCard, Section, useApprovals, type GateKind } from '@halfdesk/dashboard';

export function Waiting({ kinds, title }: { kinds: GateKind[]; title: string }) {
  const gates = (useApprovals().data ?? []).flatMap((approval) => (approval.type === 'gate' && kinds.includes(approval.gate.spec.kind) ? [approval] : []));
  if (gates.length === 0) return null;
  return (
    <Section title={title} count={gates.length}>
      <div className="flex flex-col gap-3">
        {gates.map((approval) => <GateCard key={approval.key} run={approval.run} gate={approval.gate} stepTitle={approval.stepTitle} />)}
      </div>
    </Section>
  );
}
```

The rest follows the same pattern: Posts has `Waiting kinds={['publish']}`, the posts table and the post files read in
`DocumentView`; Backlinks is Topics' shape with Find pages on top and Pitch (`outreach`) on each found row; Rankings is
a table whose row opens a `LineChart` of its rank in a `Sheet` (`seriesFromHistory`); Performance has a schedule for
`check-views`; Activity, in the secondary group, holds `Approvals` and `History`.

## Worked example: a contract-review tool

A skills-only plugin (a legal one, with the skills `triage-nda`, `review-contract` and `playbook-check`, and no
subagents) tracks nothing until Create gives it the data its field needs. The orchestrator does the work itself with
its skills. Create adds a collection to `suite.yaml`, with a workflow per user-facing skill: one fills the
collection, and each of its rows starts the other. `playbook-check` is only called by `review-contract`, so it needs no
home. The redlines go under `outputs: [redlines/**]`.

```yaml
collections:
  contracts:
    title: Contracts
    key: file
    fields:
      file: { type: text, title: File, required: true }        # contracts/<name>.md, the contract as received
      counterparty: { type: text, title: Counterparty }
      kind: { type: choice, title: Type, options: [nda, msa, order form, other], default: other }
      value: { type: number, title: Value (USD) }
      status: { type: choice, title: Status, options: [received, in review, redlined, signed, declined], default: received }
      risk: { type: choice, title: Risk, options: [low, medium, high] }
workflows:
  triage:
    title: Triage contracts
    description: Adds each new file in contracts/ to the contracts collection, with its counterparty, type, value and status received.
    instructions: Use the triage-nda skill on each new file in contracts/, and add it to the contracts collection with its counterparty, type, value and status received.
  review-contract:
    title: Review contract
    description: Reviews a contract against the playbook, writes redlines/<name>.md and sets the contract's status and risk.
    inputs:
      file: { type: text, title: Contract, description: "The contract's file, under contracts/.", required: true }
    instructions: Use the review-contract skill on the contract in the inputs. Write redlines/<name>.md with frontmatter (counterparty, risk), then set the contract's status to redlined and its risk.
```

Then a desk (its home), Contracts, Playbook and Redlines are its pages, and `App.tsx` lists them beside the
`RunPanel`. Triage fills `contracts`, and each received contract has Review: the row's `file` fills `review-contract`'s
input, the connected step.

```tsx
// pages/Home.tsx: the desk: what came in, what's risky, what's at stake and what waits; then the verbs.
import { formatCount, formatMoney, formatUsd, Metric, Metrics, Page, plural, Section, StatusDot, useApprovals, useCollection, useRuns, WorkflowButton } from '@halfdesk/dashboard';

const count = (total: number | undefined) => (total === undefined ? '–' : formatCount(total));

export function Home() {
  const received = useCollection('contracts', { where: { status: 'received' }, limit: 1 }).total;
  const highRisk = useCollection('contracts', { where: { risk: 'high' }, limit: 1 }).total;
  const open = useCollection('contracts', { where: { status: 'in review' }, limit: 1000 }).data;
  const waiting = useApprovals().data?.length ?? 0;
  const atStake = open?.reduce((sum, row) => sum + (typeof row.fields.value === 'number' ? row.fields.value : 0), 0);
  const costs = (useRuns({ limit: 200 }).data ?? [])
    .filter((run) => run.workflow === 'review-contract' && run.status === 'completed')
    .flatMap((run) => (run.usage.costUsd === null ? [] : [run.usage.costUsd]));
  return (
    <Page title="Desk" description="What came in, what's risky, and what waits for you.">
      <Metrics>
        <Metric label="To review" value={count(received)} hint="Received, not reviewed yet" />
        <Metric label="High risk" value={count(highRisk)} hint="Against the playbook" />
        <Metric label="In review" value={formatMoney(atStake, 'USD')} hint={open ? `Across ${plural(open.length, 'contract', 'contracts')}` : ' '} />
        <Metric
          label="Cost per review"
          value={costs.length > 0 ? formatUsd(costs.reduce((sum, cost) => sum + cost, 0) / costs.length) : '–'}
          hint={costs.length > 0 ? `Across ${plural(costs.length, 'review', 'reviews')}` : 'Once a contract is reviewed'}
        />
        <Metric
          label="Waiting for you"
          value={<span className="inline-flex items-center gap-2">{formatCount(waiting)}{waiting > 0 && <StatusDot tone="waiting" />}</span>}
          hint={waiting > 0 ? 'Approvals and questions' : 'Nothing to decide'}
        />
      </Metrics>
      <Section title="Quick actions">
        <div className="flex flex-wrap items-start gap-2">
          <WorkflowButton workflow="triage" variant="primary">
            Triage contracts
          </WorkflowButton>
          <WorkflowButton workflow="review-contract">Review contract</WorkflowButton>
        </div>
      </Section>
    </Page>
  );
}

// pages/Contracts.tsx
import { formatMoney, Page, RecordTable, WorkflowButton } from '@halfdesk/dashboard';

export function Contracts() {
  return (
    <Page title="Contracts" description="Every contract from received to signed, with its risk against the playbook.">
      <RecordTable
        collection="contracts"
        fields={['counterparty', 'kind', 'value', 'status', 'risk']}
        render={{ value: (row) => (typeof row.fields.value === 'number' ? formatMoney(row.fields.value, 'USD') : '–') }}
        search={{ fields: ['counterparty', 'file'], placeholder: 'Search contracts or counterparties' }}
        filters={[{ field: 'status' }, { field: 'risk' }]}
        details="sheet"
        rowActions={(row) =>
          row.fields.status === 'received' ? (
            <WorkflowButton workflow="review-contract" collection="contracts" record={row} size="sm">
              Review
            </WorkflowButton>
          ) : null
        }
        empty="No contracts yet. Add one to contracts/, then Triage contracts tracks it here."
      />
    </Page>
  );
}

// pages/Playbook.tsx: the positions the review checks against, read in place.
import { Button, DocumentView, openFile, Page } from '@halfdesk/dashboard';

export function Playbook() {
  return (
    <Page title="Playbook" description="Your standard positions. Every review checks contracts against them." actions={<Button onClick={() => void openFile({ path: 'playbook.md' })}>Open to edit</Button>}>
      <DocumentView path="playbook.md" />
    </Page>
  );
}

// pages/Redlines.tsx: each redline, with its fields, opens as a document.
import { DocumentView, Page, Sheet, Table, useFiles, type DashboardFile } from '@halfdesk/dashboard';
import { useState } from 'react';

const field = (file: DashboardFile, name: string) => (file.fields?.[name] === undefined ? '–' : String(file.fields[name]));
const name = (file: DashboardFile) => file.path.replace(/^redlines\//, '').replace(/\.md$/, '');

export function Redlines() {
  const redlines = useFiles('redlines/*.md', { fields: true });
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<DashboardFile | null>(null);
  return (
    <Page title="Redlines" description="What each review would change, against the playbook.">
      <Table<DashboardFile>
        rows={redlines.data}
        loading={redlines.loading}
        rowKey={(file) => file.path}
        initialSort={{ key: 'changed', direction: 'desc' }}
        selectedKey={open ? (shown?.path ?? null) : null}
        onRowClick={(file) => {
          setShown(file);
          setOpen(true);
        }}
        columns={[
          { key: 'contract', title: 'Contract', value: name, render: name },
          { key: 'counterparty', title: 'Counterparty', value: (file) => field(file, 'counterparty'), render: (file) => field(file, 'counterparty') },
          { key: 'risk', title: 'Risk', width: '96px', value: (file) => field(file, 'risk'), render: (file) => field(file, 'risk') },
          { key: 'changed', title: 'Changed', width: '128px', value: (file) => file.modifiedAt, render: (file) => new Date(file.modifiedAt).toLocaleDateString() },
        ]}
        empty="No redlines yet. Review contract writes one for each contract it reviews."
      />
      <Sheet open={open && shown !== null} onOpenChange={setOpen} title={shown ? name(shown) : ''} size="lg">
        {shown && <DocumentView path={shown.path} />}
      </Sheet>
    </Page>
  );
}
```

`DocumentView` handles its own states: a missing `playbook.md` says so in one line with Open folder. A signature
request (a skill that sends) is a `send` gate: show it on Contracts as "Ready to send for signature" with the SEO
`Waiting` component, never with `decide`.

## Record collections

Data the suite tracks (deals with a stage, topics, posts, rankings, contracts) is a **collection**, declared in
`suite.yaml`. The orchestrator and its subagents (their `records_*` tools), actions, the chat and the dashboard all
change the same rows, and every change is kept: who made it, in which run, from what to what.

```yaml
collections:
  backlinks:
    title: Backlinks
    key: url                      # the field whose value names a row; without it the app makes ids
    fields:
      url: { type: text, required: true }
      status: { type: choice, options: [found, pitched, replied, live, lost], default: found }
      rating: { type: number }
```

- Field types are the input types: `text`, `longText`, `number`, `toggle`, `choice`. Writes are checked against them.
- **Create may declare collections** when the field needs tracked data the suite doesn't have yet, with a workflow
  whose instructions say what fills them. `suite.yaml` must still load: the check reports a problem with its file and
  line.
- **Read** with `useCollection('backlinks')`, one row's changes with `useRecordHistory('backlinks', { id })`. **Write**
  with `upsertRecord` and `deleteRecord`. Show them with `RecordTable`.
- **A chart over time** comes from the history: `seriesFromHistory(history, 'rank')` gives one point per change of each
  row, with the row's fields as they stood after it. Fetch the history once and group by `point.id`.
- **An action's script** reads rows from the JSON file named by `HALFDESK_RECORDS_IN` (`{ "keywords": [ { "id": …,
  … } ] }`) and appends changes to the JSONL file named by `HALFDESK_RECORDS_OUT`, one per line:
  `{"collection": "keywords", "op": "upsert", "id": "seo-tools", "fields": {"rank": 3}}` or `{"collection": …, "op":
  "delete", "id": …}`. It prints its result as JSON (or writes it to `HALFDESK_OUTPUT`) and a `RESULT:` line. A field
  the collection doesn't declare is left out and the row still goes in; a wrong value, or a new row without a required
  field, skips the row. The run's result names both, so declare every field a script saves.
- **Plain data files** (`useJsonFile`, `writeJsonFile`) still work for data that isn't a collection. Prefer a
  collection.

## Workflows, tasks and subagents

- A **workflow** is a saved task: `title`, `description`, `inputs`, `instructions`, the `agents` (subagents) it may use,
  `maxTurns` and `tier`. The orchestrator runs its instructions, handing stages to those subagents by message; without
  subagents it works alone, with the suite's skills.
- Start one with `WorkflowButton` (or `startRun({ workflow, inputs })`), named with the field's verb. From a row, pass
  the row: its fields fill the inputs with the same ids, and the row's history shows the run.
- A stopped or failed run resumes where it stopped; a bundle item's run starts at its first missing part.
- A **task** (`TaskButton`, `runTask`) is a one-off instruction. Prefer a workflow for anything people start often.
- Every run shows in the `RunPanel` and, as a card, in the app's chat.

## Schedules

A workflow or an action can run on a timetable, with the window closed. **Only the user switches a schedule on.** A
dashboard proposes one; the app asks the user, and it runs only after they accept.

- `proposeSchedule({ title: 'Check views every day', target: { kind: 'action', name: 'check-views', inputs: {} }, cron:
  '0 9 * * *' })`, or for a workflow `target: { workflow: 'weekly-review' }`; or the kit's `ProposeScheduleButton`
  (`action="check-views"` or `workflow="weekly-review"`). `cron` has five fields: minute, hour, day of month, month,
  day of week (`0 9 * * 1-5` is weekdays at 09:00).
- A scheduled action runs its script or tool with no agent turn; prefer one over a workflow that only runs an action.
- Read them with `useSchedules()` (or show `Schedules`, or `<Schedules action="check-views" />` for one action's).
  Check for one on the same target first, so a second click doesn't stack proposals.

## Outcomes: measured and recorded

- **Measured** (a post's views, a keyword's rank): a field on the item's collection row, kept fresh by an action or a
  workflow on a schedule. The row's history keeps every value, so `useRecordHistory` charts it.
- **Recorded** (a reply, a signed contract, anything only the user knows): `outcomes:` fields on a run, recorded in
  the kit's `Feedback` or with `recordOutcome`. They're kept in the reserved collection `outcomes` (one row per run,
  with `_workflow` and `_record`): read them with `useCollection('outcomes')`, chart them where the field reads them.

## Capabilities and gates, in the field's words

- **What asks:** an action or subagent with a `gate:` (`approval`, `money`, `publish`, `send`, `delete`), and an MCP
  tool the server doesn't mark read-only (or a `mcp: { <server>: { tools: { <tool>: … } } }` override says so). Read
  tools never ask, and the user's own clicks on ungated actions never ask.
- **Say gates in the field's words:** a gate's `label` ("Publish the post on the blog", "Send the email to the
  contact") is what the approval card and the `RunPanel` show. Show a waiting gate on the page where the decision is,
  with its cost ("Publish the post · $0.10 per post"), and the waiting dot on that page in the sidebar.
- **A dashboard may approve any of its gates** (the user's decision of 2026-11-30): money, publish, send, delete and
  approval, through `decide` or `GateCard`. The run records each decision as made from the dashboard. Approve only on
  the user's click: never call `decide` on your own. A chat turn a dashboard started still can't decide a money,
  publish, send or delete gate. `showApproval({ runId, stepId })` (and the `RunPanel`'s Review) opens the app's own
  sheet instead. "Approve all future runs" is the user's setting, in the app only: a dashboard can't turn it on.
- **Safety settings** (gates, actions, reserved keys and MCP servers, tool overrides, domains, a gated subagent's file)
  are pinned: a change waits for the user's confirmation in the app. Don't change them to build a dashboard.
- Reserved keys and MCP servers (`keys:` and `mcp:` on a gated action or subagent) reach only their owner after its
  gate; a dashboard never gets them.

## The person's own browser

Optional: most suites don't need it. Some work only happens in a browser where the person is signed in: posting a
listing, filling a supplier's portal, reading a dashboard with no API. Declare it in `suite.yaml`:

```yaml
browser: true
# or, with why (shown in the import review and on the Marketplace) and clicks by position:
browser:
  why: Posts your listings on the marketplaces you're signed in to.
  vision: true
```

- **What the agents get:** Halfdesk runs Playwright MCP with Halfdesk's own browser extension (a fork of Playwright's),
  and every agent (orchestrator, subagents, the suite's chat) reaches it as the MCP server `browser`: `browser_navigate`,
  `browser_snapshot`, `browser_click`, `browser_type`, `browser_fill_form`, `browser_file_upload` (files in the suite
  folder), `browser_tabs`, `browser_take_screenshot`, and with `vision: true` `browser_mouse_click_xy`, `_drag_xy` and
  `_wheel`. They work in one tab group named after the suite, in the person's own Chrome, Edge or Brave (their default
  browser and the profile they browse with, unless they pick others), with their logins. The group keeps its tabs
  between runs, and the agents work behind the person's windows: nothing comes to the front, and the tab `browser_tabs`
  calls current is the agent's, not the one the person sees. A link that opens a new tab opens it in the group, where
  `browser_tabs` lists it. A page's text over 30,000 characters is cut, with a note on reading a part of it.
- **Nothing to copy, nothing asks per click.** The person installs Halfdesk's extension once and it connects by itself.
  The browser's tools are there even before that, and no run or action waits for it at its start: only when an agent
  calls a browser tool while it isn't connected does the run wait ("Waiting for your browser", with a popup and a
  notification), and it goes on by itself once it is; so does a run whose browser stops answering midway. "Run without
  it" there holds for that run only: its browser calls are refused, so write the step to do without (or skip it and
  say so). Your SOP needs nothing else for this.
- **When a site needs the person** (to sign in, solve a CAPTCHA, enter a 2FA or email code, or accept a consent), the
  agent calls `browser_ask_person` with what to do. In a run, Halfdesk's popup and notification say what to do and in
  which tab group; the person does it in their browser and presses Done, and the run goes on. In the chat, the agent
  asks there, with a Done button. Write "if the site asks you to sign in, ask the person with `browser_ask_person`" at
  the step that may hit it.
- **Optional unless a picked feature needs it.** A feature that needs the browser lists `browser` in its `needs`; the
  browser counts as needed only while such a feature is on. It's usually best to leave browser features
  `recommended: false`, with an `unlocks` line that says what they add: while one is off, the setup chat and the checklist show that line as a hint,
  never as something to do first. With a setup (`setup.questions`, `features` or `services`), the setup chat's connect
  step shows the browser card next to the service cards when it's wanted, and `<SetupChecklist/>` lists "Connect your
  browser" until it's connected.
- **Sending, buying, publishing and deleting still ask.** The agents are told to use the suite's gated action or
  `ask_approval` before such a click. Say it in your `AGENTS.md` too, at the step that does it ("Before you click
  Publish, ask for approval: publish"), or make that step a gated subagent.
- **Never** have agents read cookies, passwords, saved logins or history: the prompts forbid it, and Halfdesk hides
  Playwright's tools that could (`browser_run_code_unsafe` and the network log).
- **It's a safety setting:** adding `browser:` (or `vision:`) to a suite people already use waits for their confirm.
- A dashboard doesn't drive the browser itself: start a workflow or an action whose agent does.

## Network

- Plain `fetch()` works only for APIs open to any origin (CORS `*`). The frame's origin is `null`, so most refuse it.
- `netFetch` makes the request from the app instead. To use a key the suite declares (`useSuite().data.keys`), name it
  in `keyHeaders`; the key's value never reaches the dashboard:
  ```ts
  const res = await netFetch({ url: 'https://api.example.com/v1/backlinks', keyHeaders: [{ header: 'Authorization', key: 'SEO_API_KEY', format: 'Bearer {key}' }] });
  const body = JSON.parse(res.body);
  ```
- A key header only goes to hosts the suite declares under `domains:`; private and loopback addresses are refused
  unless declared there. A domain added since the user last confirmed the safety settings gets no key headers yet. A
  reserved key is never sent. Never put key values in code or data files.

## Suggested updates

When the app suggests a change to a dashboard, an agent drafts it and the frame runs the draft while the user decides
(Accept, Discard or Adjust in chat). While you draft one, wrap each new or changed block in `<Suggested>`, on lines of
its own:

```tsx
<Suggested note="Views per post">
  <Section title="Views over time">…</Section>
</Suggested>
```

Don't wrap a whole page, and don't put a hook call in the wrapper's lines. `useDraft()` says whether this frame is a
draft.

## Style (from DESIGN.md)

- **Near-monochrome.** Black, white and greys carry everything. Colour appears only for a state: `running` green
  (working, or finished well), `waiting` amber (needs the user), `failed` red, `idle` grey. Put it on a `StatusDot` or
  icon, never on a whole card, heading or button. No colour of the field's own.
- **Never:** purple, violet or indigo; gradients of any kind; glows; glassy blur; emoji or Unicode symbols as icons;
  coloured bars down one side of a box; small uppercase labels above headings; numbered sections.
- **Type:** `text-title` (page title), `text-title-sm` (sections), `text-body` (14px default), `text-label`,
  `text-caption` (metadata), `text-mono` (code, paths, logs only). Numbers that line up get `tabular-nums`. Sentence
  case everywhere; buttons name their action ("Review contract", not "OK").
- **Shape:** 1px borders (`border border-border`), small radii (`rounded-sm` controls, `rounded-md` panels), no shadows
  except floating layers. Spacing on a 4px grid: related things 4–8px apart, groups 16–24px, sections 32px.
- **Text:** long text wraps between words and clamps (`line-clamp-2` with a `title`); a long unbreakable value (a URL,
  an email, a path) truncates (`truncate` with a `title`). Never `wrap-anywhere`, which breaks words.
- **Motion:** state changes only, 120–240ms ease-out, transform and opacity. The kit already animates; add little.
- **Empty states** say what belongs there and offer the action that fills it.
- **Styling:** the kit, the classes below, and inline `style` with the token variables (`var(--fg-secondary)`,
  `var(--border)`…). The CSS is compiled ahead of time, so any other class has no effect, and the build warns about it.
  Never build class names from strings (`gap-${n}`).
  - layout: `flex inline-flex grid block hidden flex-row flex-col flex-wrap flex-1 shrink-0 items-* justify-*
    grid-cols-{1-6,12} col-span-*` (with `sm: md: lg: xl:`), `gap-* p-* px-* py-* m-* mt-* mb-* space-y-*`
    (0, 0.5, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 16), `mx-auto ml-auto`
  - size: `w-full h-full w-fit min-w-0 max-w-{xs…5xl,full} max-w-[640px] size-{3…16} aspect-square aspect-video`,
    `w-`/`h-` in {4…64} steps
  - text: `text-{display,title,title-sm,body,label,caption,mono} font-{normal,medium,semibold,mono} text-{left,center,right}
    truncate line-clamp-{1,2,3,4,6} whitespace-nowrap whitespace-pre-wrap text-balance tabular-nums underline`
  - colour: `text-{fg,fg-secondary,fg-tertiary,fg-disabled}`, `bg-{bg,bg-subtle,bg-muted,bg-emphasis}`,
    `border border-{t,b,l,r,x,y} border-{border,border-strong} divide-y divide-border`, status:
    `text-status-* bg-status-*` and `bg-status-*-subtle` (a state's row tint only)
  - other: `rounded-{xs,sm,md,lg}`, `relative absolute sticky top-0 inset-0 z-10`, `overflow-{auto,hidden,x-auto,y-auto}`,
    `object-{cover,contain}`, `select-text sr-only cursor-pointer`, `opacity-{0,50,100}`, `transition-{colors,opacity,transform}
    duration-{120,180,240} ease-out`

## The frame's limits

- No `localStorage`, `sessionStorage`, cookies or IndexedDB (they throw). Keep state in React, and anything that must
  last in a collection or a file under `data/`.
- No workers, WebAssembly, `eval` or `new Function`. Heavy work belongs in an action or a workflow.
- Only your compiled `dashboard/` code runs: no `<script>` tags, no code from the network, no embedded frames.
- PDFs and other documents show as file rows with Open (the system's viewer); they can't be embedded.
- No downloads (`<a download>`, blob links): files go out with `exportFile`. Bring files in with `importFiles` or a
  drop rather than a file input, whose bytes you'd have to copy in through `writeFile` 5 MB at a time (Files from
  outside the suite, above).
- Don't change `location` or navigate; `https://` links open in the user's browser (`<a href target="_blank">`).
- A `<form onSubmit>` works (Enter submits it), but a form never submits anywhere: call `event.preventDefault()` in
  the handler and send what it holds through the SDK.
- No camera, microphone, notifications or other permission prompts.
- These keys belong to the app, and the frame passes them on when the dashboard leaves them alone: Escape (closes the
  app's side panel), E (Describe a change), F (Full window), A (Approvals), H (History), C (Chat), P (Edit the suite),
  `?` and Ctrl+/ (the keyboard shortcuts), Ctrl+1–6 (the app's pages), Ctrl+comma (Settings), Ctrl+B (the sidebar),
  Ctrl+J (the Agents panel) and Ctrl+Enter; Cmd on macOS. Escape, `?` and the letters pass only when no field has
  focus, no dialog, menu or listbox is open in the frame (Escape closes a `Sheet` first) and no other modifier is held,
  so typing an "e" in a field never leaves it. Don't give a page its own shortcut on these keys; if a page
  needs one itself (Ctrl+Enter in a form), call `event.preventDefault()` in its handler and it stays in the frame.

## Tailoring: the field's own product

The template fits every suite and is nobody's product. What makes a dashboard this suite's own is **pages for its
field**, built from its collections, documents, bundles, workflows, actions and skills:

- **A home** first: the field's KPIs, with formatters, and its main verbs as quick actions (The home, above).
- **A collection** the field tracks: its own page, named for it, with a `RecordTable` (search, the filters that
  matter, a details sheet), cells that carry state, the verb made for a row on each row, and a chart where a number
  moves.
- **Documents** the work writes (reports, posts, redlines): a page or section that lists them with their fields and
  opens each in `DocumentView`. **Bundles:** their items, each opening in `BundleView`.
- **Every user-facing skill** has a home: a section, an `ActionButton` or a `WorkflowButton` (Skills, above).
- **A workflow a row can start:** that verb on each row (Connected workflows, above).
- **Data the field needs but the suite lacks:** a collection in `suite.yaml` and a workflow that fills it.
- **The agents' side**, if anything needs it: an Activity page in the `secondary` group.

## Before you finish

- The pages are the field's own (its collections, documents and verbs), not the template's shell.
- The first page is the field's home: 3 to 5 real KPIs with formatters, and its main verbs with at most one primary.
- No prompt box, chat box or `NewTask` on the home or a field page.
- Every user-facing skill has a home; every document opens in `DocumentView`, every bundle item in `BundleView`.
- `App.tsx` renders `<RunPanel />` once, beside `<Pages>`.
- Where one workflow's rows can start another, each row has that verb.
- Every page handles loading, error and empty, with real wording.
- Long names, many rows and huge numbers still fit: `min-w-0` on flex children, `truncate` or `line-clamp-*` with a
  `title`, formatted numbers.
- One primary button per page; `decide` runs only on the user's click, never on its own.
- `suite.yaml` still loads if you changed it; you added workflows or collections, not actions, gates, keys or domains.
  `agents/*.md`, skills and AGENTS.md's generated section are as they were.
- Only `react`, `@halfdesk/dashboard` and relative imports.
