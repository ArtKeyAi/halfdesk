<!-- Generated from packages/suite/src/manifest.ts by `pnpm --filter @halfdesk/cli run docs`. Edit the source, not this file. -->

# suite.yaml reference

An AI Suite's manifest: its name, inputs, keys, actions, workflows, data and safety settings. It sits at the top of the suite folder. Unknown keys are errors, so a typo shows up with its line.

- **Where it sits:** beside `AGENTS.md` (the SOP), `agents/` (the subagents) and `dashboard/` (the suite's own app). In a project with the developer's files at the top, that's `suite/suite.yaml`.
- **Checked as you type:** editors complete and check it with `suite.schema.json` (JSON Schema draft-07), generated from the same source as this page.
- **Rules** under a key are checks JSON Schema can't express. The app checks them when it loads the suite, and so does the CLI's `validate`.
- **Files from the user's computer** land in `inbox/`, copied there when the user picks them in the app's Open dialog or drops them on the dashboard (AUTHORING.md, Files from outside the suite). No key declares it: actions, workflows and the dashboard read it like any folder.

Rules for the whole file:

- The suite has something to run: an `AGENTS.md` beside `suite.yaml`, or at least one workflow.
- Every path is relative to the suite folder, with forward slashes; an absolute path or one with `..` is an error.
- A parameter can't have the id of a setup field.
- M11: every name in a feature's `needs` is a service, an MCP server under `mcp:`, or `browser`; a setup question that saves into a parameter fits its type; `setup.firstWin` names an action or workflow.
- An MCP server in `.mcp.json` that uses a reserved key (as `${NAME}`) is reserved by the key's owner too.

## A minimal suite.yaml

```yaml
name: Tea notes
description: Writes short notes about a topic.
inputs:
  topic: { type: text, title: Topic, required: true }
```

With an `AGENTS.md` beside it, that is a whole suite: a run asks for a topic, and the orchestrator follows the SOP.

## A fuller one

The worked example `examples/blog/suite.yaml`:

```yaml
name: Blog studio
description: Researches a keyword, writes and checks a post with its cover, and publishes only when you approve. Synthetic; it talks only to local fixtures and a fake sink.
inputs:
  keyword: { type: text, title: Keyword, description: The post's main keyword; its slug names the post folder., required: true }
  article_type: { type: choice, title: Article type, default: how-to, options: [how-to, guide, comparison] }
features:
  - id: write
    title: Write posts
    unlocks: A researched, checked post with its cover, from one keyword.
  - id: publish
    title: Publish posts
    unlocks: Finished posts go to the blog when you approve them.
    needs: [sink]
services:
  sink:
    title: Fake sink
    key: [SINK_URL, PUBLISH_TOKEN]
    link: '{{SINK_URL}}/'
    steps:
      - 'Start the fake sink: node test-sink/sink.mjs sink.jsonl --tokens publish=any-value.'
      - Paste the address it prints, and the tokens you chose.
keys:
  SINK_URL:
    title: Sink address
    description: Where the fake sink listens, such as http://127.0.0.1:47800. Not secret.
    required: false
    secret: false
  PUBLISH_TOKEN:
    title: Publish token
    description: The fake sink's token for publishing. Only the publish action gets it, after its gate.
    required: false
actions:
  check-post:
    title: Check post
    description: Runs the sanity check on one post (no dashes, no H1, meta lengths, images, prose kept by visuals).
    run: helpers/blog-check.mjs
    args: ['posts/{{inputs.slug}}']
    inputs:
      slug: { type: text, title: Post, required: true }
    quick: true
    timeout: 60
  render-cover:
    title: Render cover
    description: Renders the post's cover HTML to images/cover.jpg.
    run: helpers/html-render.mjs
    args: ['posts/{{inputs.slug}}/visuals/cover.html', 'posts/{{inputs.slug}}/images/cover.jpg']
    inputs:
      slug: { type: text, title: Post, required: true }
    timeout: 120
  publish:
    title: Publish post
    description: Publishes a finished post on the blog (the fake sink) as a draft or live.
    run: helpers/publish.mjs
    args: ['{{inputs.slug}}', '--status', '{{inputs.status}}']
    inputs:
      slug: { type: text, title: Post, required: true }
      status: { type: choice, title: Status, default: draft, options: [draft, published] }
    gate: { kind: publish, label: Publish the post on the blog }
    keys: [PUBLISH_TOKEN]
    timeout: 60
workflows:
  refresh-post:
    title: Refresh a post
    description: Polishes an existing post again and re-renders its cover, keeping its research.
    inputs:
      slug: { type: text, title: Post, required: true }
    instructions: >-
      Refresh the post whose slug is in the inputs (posts/<slug>/): have polish edit post.md again against the brief, then have visuals
      rebuild the cover. Keep the research, brief and draft as they are.
    agents: [polish, visuals]
bundles:
  posts:
    title: Posts
    path: posts/{slug}
    primary: post.md
    meta: meta.json
    collection: posts
    parts:
      - request.json
      - { file: 01-serp.json, title: Research, by: research }
      - { file: 02-brief.json, title: Brief, by: brief }
      - { file: 03-draft.md, title: Draft, by: write }
      - { file: post.md, title: Post, by: polish }
      - { file: images/cover.jpg, title: Cover, by: visuals }
      - { file: images/fig-*.webp, title: Figures, optional: true }
outputs: [tracking.md]
collections:
  topics:
    title: Topics
    key: slug
    fields:
      slug: { type: text, title: Slug, required: true }
      title: { type: text, title: Title }
      keyword: { type: text, title: Keyword }
      volume: { type: number, title: Searches a month }
      status: { type: choice, title: Status, options: [idea, writing, written], default: idea }
  posts:
    title: Posts
    key: slug
    fields:
      slug: { type: text, title: Slug, required: true }
      keyword: { type: text, title: Keyword }
      title: { type: text, title: Title }
      status: { type: choice, title: Status, options: [researching, drafting, ready, published], default: researching }
      words: { type: number, title: Words }
      url: { type: text, title: Address }
parameters:
  tone:
    type: choice
    title: Tone
    default: practical
    options: [practical, conversational, authoritative]
```

## Top-level keys

[`name`](#name) · [`description`](#description) · [`version`](#version) · [`author`](#author) · [`license`](#license) · [`minTier`](#mintier) · [`inputs`](#inputs) · [`keys`](#keys) · [`domains`](#domains) · [`requirements`](#requirements) · [`browser`](#browser) · [`profile`](#profile) · [`features`](#features) · [`services`](#services) · [`setup`](#setup) · [`parameters`](#parameters) · [`workflows`](#workflows) · [`agents`](#agents) · [`actions`](#actions) · [`collections`](#collections) · [`outcomes`](#outcomes) · [`mcp`](#mcp) · [`bundles`](#bundles) · [`outputs`](#outputs)

### `name`

Required · text, 1–100 characters

The suite's name, as people read it in the app.

Example:

```yaml
name: SEO studio
```

### `description`

Optional · text, up to 500 characters

One sentence on what the suite does, shown under its name.

### `version`

Optional · text, up to 40 characters

The suite's own version.

Example:

```yaml
version: 1.2.0
```

### `author`

Optional · text, up to 200 characters

Who made it: a person, a company or a handle.

### `license`

Optional · text, up to 100 characters

The suite's licence, as an SPDX id.

Example:

```yaml
license: MIT
```

### `minTier`

Optional · one of `strong`, `standard` or `fast`

The lowest model tier the suite was checked on.

### `inputs`

Optional · map of [Input field](#input-field)  
Names: start with a letter; then letters, digits and _.

The default run's form: what people fill in before a run of the SOP (`AGENTS.md`). Without inputs, that run asks for a free-text request. Workflows and actions have their own `inputs`.

Example:

```yaml
inputs:
  topic:
    type: text
    title: Topic
    default: Green tea
    required: true
```

### `keys`

Optional · map of [Key](#key)  
Names: use letters, digits and _, not starting with a digit.

The keys the suite needs, by environment variable name. Agents and actions get each one as that variable, unless a gated action or subagent reserves it; then only its owner gets it, after its gate. A dashboard never reads a key: `netFetch` sends it as a header to a declared domain.

Rules:

- A key can't take a name the system sets (in any case): PATH, PATHEXT, HOME, USERPROFILE, APPDATA, LOCALAPPDATA, PROGRAMDATA, SYSTEMROOT, WINDIR, COMSPEC, TEMP, TMP, TMPDIR, SHELL, PWD, USER, USERNAME, LANG, NODE_OPTIONS, NODE_PATH.
- A key named like an agent's own setting (starting with ANTHROPIC_, CLAUDE_, CLAUDECODE_, CODEX_, OPENCODE_, GEMINI_, AGY_, HALFDESK_, OPENAI_, OPENROUTER_, ZHIPU_, GOOGLE_GENAI_, GOOGLE_CLOUD_ or XDG_, or GOOGLE_API_KEY) reaches the suite's MCP servers, never an agent's process.

Example:

```yaml
keys:
  PUBLISH_TOKEN:
    title: Publish token
    description: The blog's API token.
  SITE_URL:
    title: Site address
    secret: false
```

### `domains`

Optional · list of [Domain](#domain)

The hosts the suite talks to. A dashboard's `netFetch` sends key headers only to these, and reaches a private or loopback address only when it's listed. A domain added later gets no key headers until the person confirms it in the app.

### `requirements`

Optional · [Run requirements](#run-requirements)

### `browser`

Optional · [Browser access](#browser-access)

### `profile`

Optional · list of one of `business`, `voice`, `audience` or `brand`, up to 4

The parts of the shared "About you" profile the suite uses. The setup chat starts from the person's website to fill them in once, and every suite reuses them; agents see them under "About you".

Example:

```yaml
profile:
  - business
  - voice
  - audience
  - brand
```

### `features`

Optional · list of [Feature](#feature), up to 20

What the suite does, as chips people pick in the setup chat, each with the services it needs.

### `services`

Optional · map of [Service](#service)  
Names: use lowercase letters, digits and -, starting with a letter (up to 40).

The services the suite connects to, by id: a catalog id inherits everything (MCP sign-in, key page, steps, key check). Each is connected in one click or with "Get your key", in the setup chat or when it's first needed.

Example:

```yaml
services:
  elevenlabs:
    mcp: official
    key: ELEVENLABS_API_KEY
  wordpress:
    key:
      - WORDPRESS_URL
      - WORDPRESS_USER
      - WORDPRESS_APP_PASSWORD
```

### `setup`

Optional · [Setup chat](#setup-chat) or map of [Input field](#input-field)

The setup chat's questions and optional first win. The older form, a map of fields asked once (such as `site: { type: text }`), still loads.

### `parameters`

Optional · map of [Input field](#input-field)  
Names: start with a letter; then letters, digits and _.

Taste settings people change from the dashboard, such as a tone or a length. Their values live in `preferences.md`, which every agent follows.

Example:

```yaml
parameters:
  tone:
    type: choice
    title: Tone
    options:
      - practical
      - conversational
    default: practical
```

### `workflows`

Optional · map of [Workflow](#workflow)  
Names: use lowercase letters, digits and -, starting with a letter.

Saved tasks, by id. The default run, the SOP in `AGENTS.md`, needs no entry here.

### `agents`

Optional · map of [Agent policy](#agent-policy)  
Names: use letters, digits, - and _ (up to 64).

Policies for the subagents in `agents/`, by file name: a gate, a tier, locks, the keys and MCP servers only one gets, and model hints.

### `actions`

Optional · map of [Action](#action)  
Names: use lowercase letters, digits and -, starting with a letter.

Typed commands, by name: a file or one MCP tool each, with their inputs, gates and reserved keys.

### `collections`

Optional · map of [Collection](#collection)  
Names: use lowercase letters, digits and -, starting with a letter.

Record collections, by name: the data the suite tracks, shared by the agents, actions, the chat and the dashboard.

### `outcomes`

Optional · map of [Input field](#input-field)  
Names: start with a letter; then letters, digits and _.

What people record on a run themselves, such as a reply or a signature. They're kept in the reserved collection `outcomes`, one row per run. Numbers that are measured, such as views, belong on a collection's fields instead.

Example:

```yaml
outcomes:
  replied:
    type: toggle
    title: Got a reply
```

### `mcp`

Optional · map of [MCP need](#mcp-need)  
Names: use lowercase letters, digits, - and _, starting with a letter or digit.

The MCP servers the suite uses, by the name agents see, with per-tool overrides.

Rules:

- The name `halfdesk` is reserved for the app's own tools.

### `bundles`

Optional · map of [Bundle](#bundle)  
Names: use lowercase letters, digits and - (up to 40).

Folder bundles, by name: one folder per item, such as `posts/{slug}/`.

### `outputs`

Optional · list of text, up to 100

Documents the suite writes outside any bundle, as paths that may hold `*` and `**`. Agents learn where files go from it, and the dashboard reads them.

Example:

```yaml
outputs:
  - reports/**
  - notes/**
```

## Objects

[Input field](#input-field) · [Key](#key) · [Domain](#domain) · [Run requirements](#run-requirements) · [Browser access](#browser-access) · [Feature](#feature) · [Service](#service) · [Setup chat](#setup-chat) · [Workflow](#workflow) · [Agent policy](#agent-policy) · [Action](#action) · [Collection](#collection) · [MCP need](#mcp-need) · [Bundle](#bundle) · [Setup question](#setup-question) · [First win](#first-win) · [Gate](#gate) · [MCP tool call](#mcp-tool-call) · [Tool override](#tool-override) · [Bundle part](#bundle-part) · [Price](#price)

### Input field

Used in [`inputs.<name>`](#inputs), [`setup.<name>`](#setup), [`parameters.<name>`](#parameters), [`workflows.<name>.inputs.<name>`](#workflows), [`actions.<name>.inputs.<name>`](#actions), [`collections.<name>.fields.<name>`](#collections) and [`outcomes.<name>`](#outcomes).

A typed field. The same shape serves a run's inputs, setup fields, parameters, outcomes, and a collection's fields.

- **`type`** · required · one of `text`, `longText`, `number`, `toggle` or `choice`  
  A field's type: `text` (one line), `longText` (several lines), `number`, `toggle` (on or off) or `choice` (one of its options).
- **`title`** · optional · text, 1–100 characters  
  The label people see. Default: the id.
- **`description`** · optional · text, up to 500 characters  
  A line of help under the field.
- **`default`** · optional · text, number or true/false  
  The value it starts with: a run uses it when no value is given, and a new row gets it.
- **`required`** · optional · true or false · default `false`  
  Whether it needs a value: a run doesn't start, and a new row isn't saved, without one.
- **`options`** · optional · list of text, at least 1  
  A choice's options, in the order people see them.

Rules:

- A `choice` needs `options`; no other type has them.
- `default` matches `type`: a number for `number`, true or false for `toggle`, text otherwise. A choice's default is one of its options.

Example:

```yaml
type: choice
title: Status
options:
  - draft
  - published
default: draft
```

### Key

Used in [`keys.<name>`](#keys).

A value the suite needs from the person: a secret such as an API key, or a setting such as an address. People set it up in the app, which keeps it in its keychain, never in the suite folder.

- **`title`** · optional · text, 1–100 characters  
  The label people see when they set it up. Default: its name.
- **`description`** · optional · text, up to 500 characters  
  What it's for and where to get one.
- **`required`** · optional · true or false · default `true`  
  Whether a run needs it: a run doesn't start while a required key isn't set up.
- **`secret`** · optional · true or false · default `true`  
  `false` for a value that isn't secret, such as an address: runs and dashboards then show it unmasked.

Rules:

- A key that a gated action or subagent reserves stays secret: leave out `secret: false`.

Example:

```yaml
title: Publish token
description: The blog's API token, from its settings page.
required: false
```

### Domain

Used in [`domains`](#domains).

A host the suite talks to: its name, or `{ host, why }` to say why. `*.example.com` covers the subdomains, and `:port` limits it to one port.

One of:

- text, 1–253 characters. Format: use a host name, such as api.example.com.
- an object with:
  - **`host`** · required · text, 1–253 characters  
    The host name.  
    Format: use a host name, such as api.example.com.
  - **`why`** · optional · text, up to 300 characters  
    Why the suite talks to it.

Examples:

```yaml
api.example.com
```

```yaml
host: api.dataforseo.com
why: Keyword volumes and rankings.
```

### Run requirements

Used in [`requirements`](#requirements).

What a run needs on this computer and in the suite folder. The import review and setup show it.

- **`tools`** · optional · list of text  
  Command-line tools that must be installed, such as `ffmpeg` or `chrome`.
- **`gpu`** · optional · one of `none`, `helps` or `required` · default `none`  
  Whether it needs a GPU: `none`, `helps` (it runs faster with one) or `required`.
- **`notes`** · optional · text, up to 1000 characters  
  Anything else people should know before a run, in a sentence or two.
- **`files`** · optional · list of text, up to 200  
  Files the agents read that must be in the suite folder before a run, such as a style guide people add.

Example:

```yaml
tools:
  - ffmpeg
gpu: helps
notes: Renders video locally.
```

### Browser access

Used in [`browser`](#browser).

Optional; most suites don't need it. Lets the agents drive the person's own browser (Chrome, Edge or Brave), signed in as them, with their cookies and extensions: open pages, click, type, fill forms, upload files and use tabs. Halfdesk runs Playwright MCP with Halfdesk's own browser extension, and the agents reach it as the MCP server `browser` (`mcp__browser__browser_navigate`…). The person installs the extension and connects it once; after that nothing asks per click. The agents work in one tab group named after the suite. `true` turns it on; `{ why, vision }` says why and adds clicks by position.

One of:

- true or false
- an object with:
  - **`why`** · optional · text, up to 300 characters  
    What the agents do in the browser, shown in the import review and on the Marketplace.
  - **`vision`** · optional · true or false · default `false`  
    Also give the agents the tools that click, drag and scroll at a position on the page, for what the page's structure doesn't show (a canvas, a map, a custom control).

Rules:

- A suite with `browser:` can't name an MCP server `browser`: that name is the browser's.
- Sending, buying, publishing and deleting in the browser still go through the suite's gated actions or `ask_approval`: the agents are told so.
- Adding `browser:` or `vision:` after the suite was reviewed waits for the person to confirm it in the app.

Examples:

```yaml
true
```

```yaml
why: Posts your listings on the marketplaces you are signed in to.
vision: true
```

### Feature

Used in [`features`](#features).

Something the suite does that people pick in the setup chat, with one line on what it unlocks and what it needs connected. The chat connects only what the picked features need; anything else is asked when it is first needed.

- **`id`** · required · text  
  The feature's id.  
  Format: use lowercase letters, digits and -, starting with a letter.
- **`title`** · required · text, 1–60 characters  
  The chip people pick, such as "Publish to WordPress".
- **`unlocks`** · optional · text, 1–200 characters  
  One line on what it unlocks, such as "Posts go live on your site when you approve them."
- **`needs`** · optional · list of text or list of text, up to 10  
  What it needs connected: service ids from `services:`, MCP servers from `mcp:`, or `browser`. A list inside the list means any one of them, such as `[[wordpress, ghost]]`.
- **`recommended`** · optional · true or false · default `true`  
  Whether its chip starts on in the setup chat.

Rules:

- Feature ids are unique.
- Every name in `needs` is a service under `services:`, an MCP server under `mcp:`, or `browser` (with `browser:` on).

Example:

```yaml
id: publish
title: Publish to your blog
unlocks: Posts go live on your site when you approve them.
needs:
  - - wordpress
    - ghost
```

### Service

Used in [`services.<name>`](#services).

A service the suite connects to, by id. With the id of a catalog service (`elevenlabs`, `wordpress`, `stripe`…), it inherits the catalog's name, MCP sign-in, key page, steps and key check: `elevenlabs: { mcp: official, key: ELEVENLABS_API_KEY }` is enough. Any other id is the suite's own service, with its own `title`, `link` and `steps`. People connect it in one click (MCP sign-in) or with "Get your key"; scripts reach it either way through the connection helper (`HALFDESK_SERVICES_URL`).

- **`mcp`** · optional · `official`  
  `official`: offer the catalog's official MCP server first, with a sign-in in the browser. Agents reach it as `mcp__<id>__<tool>`; give per-tool gates under `mcp:` with the same id.
- **`cli`** · optional · `official`  
  `official`: the agents run the catalog's official command-line tool for it (such as `gh` or `gcloud`). Setup installs it with its official installer and starts its own sign-in in the browser; it's connected once the tool says it's signed in.
- **`key`** · optional · text or list of text, at least 1, up to 10  
  The key fallback: the environment variable(s) your scripts read. For a catalog service, use the catalog's names (`halfdesk docs services` lists them); a name outside the catalog is declared under `keys:`.
- **`title`** · optional · text, 1–60 characters  
  The service's name, as people read it. Default: the catalog's.
- **`link`** · optional · text, up to 500 characters  
  The exact page where people make the key, opened by "Get your key". Required for a service outside the catalog. It may start with `{{NAME}}` of a site address key, such as `{{SHOP_URL}}/admin/settings/apps`.  
  Format: use an https address, or start with {{NAME}} of a site address key.
- **`steps`** · optional · list of text, at least 1, up to 10  
  Short steps from the page to the key, one line each. Required for a service outside the catalog.

Rules:

- A service has `mcp: official`, `cli: official`, a `key`, or more than one.
- `mcp: official` needs a catalog service with an official MCP server.
- `cli: official` needs a catalog service with an official command-line tool (`halfdesk docs services` lists them).
- A service outside the catalog has a `title`, and with a `key` it has a `link` and `steps` (`halfdesk validate`).
- A key name outside the service's catalog entry is declared under `keys:`.
- A feature needs the service: `halfdesk validate` reports a service no feature uses.
- A key-only service whose catalog entry has an official MCP server gets a warning: offer `mcp: official` first.

Examples:

```yaml
mcp: official
key: ELEVENLABS_API_KEY
```

```yaml
key:
  - WORDPRESS_URL
  - WORDPRESS_USER
  - WORDPRESS_APP_PASSWORD
```

```yaml
cli: official
```

### Setup chat

Used in [`setup`](#setup).

What the shared setup chat asks after the profile and the features: a few preferences, then an optional first result. The app runs it; a suite never writes its own onboarding screen. (The older form, a map of fields such as `site: { type: text }`, still loads, and every agent sees those answers under "Setup".)

- **`questions`** · optional · list of [Setup question](#setup-question), up to 10  
  Preferences asked once, in order.
- **`firstWin`** · optional · [First win](#first-win)

Example:

```yaml
questions:
  - ask: How often should I post?
    choices:
      - 1
      - 2
      - 3
      - 5
    default: 2
    saves: postsPerWeek
firstWin: check-site
```

### Workflow

Used in [`workflows.<name>`](#workflows).

A saved task: the orchestrator runs its instructions and hands parts of the work to the subagents it may use (without subagents, it works alone with the suite's skills). People start it from the dashboard (`WorkflowButton`) or the chat, and a schedule can run it. A stopped run resumes where it stopped.

- **`title`** · optional · text, 1–100 characters  
  The button's label, in the field's words, such as "Write a post". Default: the id.
- **`description`** · optional · text, up to 500 characters  
  A line on what a run of it does.
- **`inputs`** · optional · map of [Input field](#input-field)  
  Its form, by input id. Started from a row, the row's fields fill the inputs with the same ids.  
  Names: start with a letter; then letters, digits and _.
- **`instructions`** · required · text, 1–20000 characters  
  What the orchestrator does, in plain words: which subagents and actions it uses, in what order.
- **`agents`** · optional · list of text  
  The subagents it may use, by file name (`agents/<name>.md`). Default: every subagent.  
  Format: use letters, digits, - and _ (up to 64).
- **`tier`** · optional · one of `strong`, `standard` or `fast`  
  The orchestrator's model tier.
- **`model`** · optional · text, 1–200 characters  
  A model the orchestrator would like: a hint, used when the agent running it offers that model.
- **`maxTurns`** · optional · whole number, 1–100  
  The most subagent turns a run may take. Default: two per subagent, at least 20 and at most 100.

Rules:

- The id `default` is reserved: it is the SOP (`AGENTS.md`).
- Every name in `agents` is a subagent file: `agents/<name>.md` exists.

Example:

```yaml
title: Write a post
description: The writer drafts a post for a topic, the editor tightens it, then the publish action posts it.
inputs:
  slug:
    type: text
    title: Topic slug
    required: true
instructions: Have the writer draft posts/<slug>.md, then the editor tighten it. Then publish it with the publish action.
agents:
  - writer
  - editor
```

### Agent policy

Used in [`agents.<name>`](#agents).

The policy for one subagent (`agents/<name>.md`) wherever it runs: in the SOP, a workflow or a task. With a `gate`, a run waits for a person's decision before the subagent's first turn.

- **`gate`** · optional · [Gate](#gate)
- **`tier`** · optional · one of `strong`, `standard` or `fast`  
  The model tier it runs on, over its file's own `tier` or `model`.
- **`locks`** · optional · list of text  
  Named locks, such as `gpu`. Across the app, one holder of a lock works at a time; the others wait.  
  Format: use lowercase letters, digits and -.
- **`keys`** · optional · list of text  
  Keys only this subagent gets, after its gate is approved. Every other process goes without them.  
  Format: use letters, digits and _, not starting with a digit.
- **`mcp`** · optional · list of text  
  MCP servers only this subagent gets, after its gate is approved: servers from `.mcp.json` or `mcp`.
- **`role`** · optional · one of `code`, `writing`, `extraction`, `summary` or `general`  
  The kind of work it does, for choosing a model.
- **`model`** · optional · text, 1–200 characters  
  A model it would like: a hint, used when the agent running it offers that model.

Rules:

- The name is a subagent file: `agents/<name>.md` exists.
- Its `keys` are declared under the top-level `keys`, and its `mcp` servers are in `.mcp.json` or under the top-level `mcp`.
- Only a subagent with a `money`, `publish`, `send` or `delete` gate can reserve keys or MCP servers.
- A key or MCP server has one owner: two actions or subagents can't reserve the same one.

Example:

```yaml
gate:
  kind: publish
  label: Publish a post with the blog server
tier: fast
keys:
  - BLOG_TOKEN
mcp:
  - blog
```

### Action

Used in [`actions.<name>`](#actions).

A typed command that runs without a model: a file from the suite folder (`run`) or one MCP tool (`mcp`). The dashboard runs it (`ActionButton`, `runAction`), agents call it as the tool `action_<name>`, and a schedule can run it. A person's click runs an ungated action at once; with a `gate`, it waits for their decision. Every action but a quick one is a run, with a checkpoint, History and undo.

- **`title`** · optional · text, 1–100 characters  
  The button's label, in the field's words, such as "Check rankings". Default: the name.
- **`description`** · optional · text, up to 500 characters  
  A line on what it does.
- **`run`** · optional · text, not empty  
  The file it runs, in any language, relative to the suite folder. It gets `args` and, as environment variables, the keys it may use. It reads the collections' rows from the JSON file `HALFDESK_RECORDS_IN` names, and appends its changes, one JSON line each, to the file `HALFDESK_RECORDS_OUT` names.
- **`args`** · optional · list of text, up to 50  
  The file's arguments, in order. `{{inputs.<id>}}` stands for an input's value, and `{{record.<field>}}` for a field of the row it runs on.
- **`mcp`** · optional · [MCP tool call](#mcp-tool-call)
- **`inputs`** · optional · map of [Input field](#input-field)  
  Its form, by input id. Run from a row, the row's fields fill the inputs with the same ids.  
  Names: start with a letter; then letters, digits and _.
- **`quick`** · optional · true or false · default `false`  
  `true` for an action that answers inline, such as a lookup: no checkpoint, no History entry and no trace.
- **`gate`** · optional · [Gate](#gate)
- **`keys`** · optional · list of text  
  Keys only this action gets, after its gate is approved. Every other process goes without them.  
  Format: use letters, digits and _, not starting with a digit.
- **`needs`** · optional · list of text  
  Keys it can't run without. While one isn't set up, it doesn't run: the app asks for that key in place, with its title and description, and Connect opens on it.  
  Format: use letters, digits and _, not starting with a digit.
- **`timeout`** · optional · whole number, 1–86400 · default `600`  
  How long it may run, in seconds.

Rules:

- An action has exactly one of `run` (a file) or `mcp` (an MCP tool).
- A quick action can't be gated.
- `args` is only for an action that runs a file; an MCP action takes `mcp.args`.
- `run` is a file in the suite folder, outside `.git`, `.halfdesk`, `.claude`, `.codex`, `.opencode`, `.agents`, `node_modules`.
- Every `{{inputs.<id>}}` in `args` or `mcp.args` names one of the action's inputs.
- `mcp.server` is a server in `.mcp.json` or under the top-level `mcp`.
- Its `keys` and `needs` are declared under the top-level `keys`.
- Only an action with a `money`, `publish`, `send` or `delete` gate can reserve keys.
- A key has one owner: two actions or subagents can't reserve the same one.

Example:

```yaml
title: Publish post
run: scripts/publish.mjs
args:
  - "{{inputs.slug}}"
inputs:
  slug:
    type: text
    title: Post
    required: true
gate:
  kind: publish
  label: Publish the post on the blog
keys:
  - PUBLISH_TOKEN
timeout: 60
```

### Collection

Used in [`collections.<name>`](#collections).

Rows of typed fields that the agents (their `records_*` tools), actions (`HALFDESK_RECORDS_IN` and `HALFDESK_RECORDS_OUT`), the chat and the dashboard (`useCollection`, `upsertRecord`) all read and change. Every change is kept: who made it, in which run, from what to what.

- **`title`** · optional · text, 1–100 characters  
  The label people see, such as "Backlinks". Default: the name.
- **`description`** · optional · text, up to 500 characters  
  A line on what a row is.
- **`key`** · optional · text  
  The field whose value names a row, such as `slug` or `url`. Without it, the app makes ids.  
  Format: start with a letter; then letters, digits and _.
- **`fields`** · required · map of [Input field](#input-field)  
  The columns, by id. Writes are checked against their types; a new row gets the defaults and must have the required fields.  
  Names: start with a letter; then letters, digits and _.

Rules:

- The name `outcomes` is reserved for run outcomes.
- `key` is one of `fields`.
- A collection has at least one field.

Example:

```yaml
title: Backlinks
key: url
fields:
  url:
    type: text
    title: Page
    required: true
  status:
    type: choice
    title: Status
    options:
      - found
      - pitched
      - live
    default: found
  rating:
    type: number
    title: Rating
```

### MCP need

Used in [`mcp.<name>`](#mcp).

An MCP server the suite uses. The suite's own `.mcp.json` server of the same name meets it, or a shared server people link at setup. Either way agents reach its tools as `mcp__<name>__<tool>`.

- **`title`** · optional · text, 1–100 characters  
  The label people see.
- **`why`** · optional · text, up to 300 characters  
  What the agents use it for, shown at setup.
- **`required`** · optional · true or false · default `true`  
  Whether a run needs it. A missing server that isn't required only warns.
- **`tools`** · optional · map of [Tool override](#tool-override)  
  Overrides of the server's own hints, by tool name (without the `mcp__<name>__` prefix). Without one, a tool the server marks read-only never asks, and any other tool waits for a person's approval.

Example:

```yaml
title: Mail
why: Reading threads and sending email.
tools:
  send_email:
    gate:
      kind: send
      label: Send an email
```

### Bundle

Used in [`bundles.<name>`](#bundles).

One folder per item, such as a post with its research, draft and images. The dashboard lists the items with how many parts are done (`useBundles`, `BundleView`), and a run on an item starts at its first missing part.

- **`title`** · optional · text, 1–100 characters  
  The label people see, such as "Posts". Default: the name.
- **`description`** · optional · text, up to 500 characters  
  A line on what an item is.
- **`path`** · required · text, not empty  
  The item folders, inside the suite folder, with one `{key}` segment that names the item, such as `posts/{slug}`.
- **`primary`** · optional · text, not empty  
  The item's main document, shown first, relative to the item folder, such as `post.md`.
- **`meta`** · optional · text, not empty  
  A JSON file merged over the main document's frontmatter, relative to the item folder. Default: `meta.json`, when there is one.
- **`collection`** · optional · text  
  A collection whose key matches the items': an item's row is the one whose key is its `{key}` value.  
  Format: use a collection name.
- **`parts`** · optional · list of [Bundle part](#bundle-part), up to 100  
  The files an item is made of, in order: hints for its progress and for resuming, never a list of steps.

Rules:

- `path` has exactly one `{key}` segment, and no other `{`, `}` or `*`.
- `collection` is a declared collection.
- A part's `by` is a subagent file: `agents/<by>.md` exists.

Example:

```yaml
title: Posts
path: posts/{slug}
primary: post.md
collection: posts
parts:
  - file: 01-brief.json
    title: Brief
    by: brief
  - file: post.md
    title: Post
    by: write
  - file: images/cover.jpg
    title: Cover
```

### Setup question

Used in [`setup.questions`](#setup).

A preference the setup chat asks once, as quick-reply buttons with the recommended answer selected. Every question can be skipped, and the answer can be changed later.

- **`ask`** · required · text, 1–200 characters  
  The question, in a short line, such as "How often should I post?".
- **`choices`** · optional · list of text, number or true/false, at least 2, up to 8  
  The quick-reply buttons, in order. Without choices, people type a short answer.
- **`default`** · optional · text, number or true/false  
  The recommended answer, already selected: one of the choices.
- **`saves`** · required · text  
  Where the answer is saved: the id of a parameter (it sets that parameter, which people change later from the dashboard), or a name of your own (it joins the setup answers every agent sees under "Setup").  
  Format: start with a letter; then letters, digits and _.

Rules:

- `default` is one of `choices`.
- `saves` is unique across the questions.
- Saving into a parameter, the choices fit its type: numbers for a `number`, true or false for a `toggle`, and its options for a `choice`.

Example:

```yaml
ask: How often should I post?
choices:
  - 1
  - 2
  - 3
  - 5
default: 2
saves: postsPerWeek
```

### First win

Used in [`setup.firstWin`](#setup).

An optional first result the setup chat offers at the end: an action or a workflow, by name, or `{ run, title }` to label the button. Nothing requires one.

One of:

- text. Format: use lowercase letters, digits and -, starting with a letter.
- an object with:
  - **`run`** · required · text  
    The action or workflow it runs.  
    Format: use lowercase letters, digits and -, starting with a letter.
  - **`title`** · required · text, 1–60 characters  
    The button's label, such as "Check your site now".

Rules:

- `run` names an action under `actions:` or a workflow under `workflows:`.

Examples:

```yaml
check-site
```

```yaml
run: check-site
title: Check your site now
```

### Gate

Used in [`agents.<name>.gate`](#agents), [`actions.<name>.gate`](#actions) and [`mcp.<name>.tools.<name>.gate`](#mcp).

A point where a run stops for a person's decision before the gated work runs. People approve or reject it in the app, or on the dashboard where the decision is. Only a suite set to approve all future runs passes a gate by itself.

- **`kind`** · required · one of `approval`, `money`, `publish`, `send` or `delete`  
  What a gate guards: `approval` (a plain check), `money` (it spends money), `publish`, `send` or `delete`.
- **`label`** · optional · text, 1–200 characters  
  What waits, in the field's words, such as "Publish the post on the blog". The approval card shows it.
- **`cost`** · optional · [Price](#price)

Example:

```yaml
kind: publish
label: Publish the post on the blog
cost:
  amount: 0.1
  currency: USD
  per: post
```

### MCP tool call

Used in [`actions.<name>.mcp`](#actions).

The one MCP tool an action calls, with its arguments.

- **`server`** · required · text  
  The server, by the name agents see: one in `.mcp.json` or under `mcp`.  
  Format: use lowercase letters, digits, - and _, starting with a letter or digit.
- **`tool`** · required · text, 1–100 characters  
  The tool, without the `mcp__<server>__` prefix.
- **`args`** · optional · map of any values  
  The tool's arguments. String values may hold `{{inputs.<id>}}` and `{{record.<field>}}`.

Example:

```yaml
server: crm
tool: search_accounts
args:
  query: "{{inputs.name}}"
```

### Tool override

Used in [`mcp.<name>.tools.<name>`](#mcp).

`read` for a tool that never asks, or `{ gate }` for a tool that waits at that gate on every call.

One of:

- `read`
- an object with:
  - **`gate`** · required · [Gate](#gate)

Examples:

```yaml
read
```

```yaml
gate:
  kind: send
  label: Send an email
```

### Bundle part

Used in [`bundles.<name>.parts`](#bundles).

One file of an item: its path relative to the item folder (it may hold `*` and `**`), or `{ file, title, optional, by }` to say more.

One of:

- text, not empty
- an object with:
  - **`file`** · required · text, not empty  
    The path, relative to the item folder; it may hold `*` and `**`.
  - **`title`** · optional · text, up to 100 characters  
    Its label in the parts checklist. Default: the path.
  - **`optional`** · optional · true or false · default `false`  
    `true` when an item is complete without it.
  - **`by`** · optional · text  
    The subagent that writes it (`agents/<name>.md`).  
    Format: use letters, digits, - and _ (up to 64).

Examples:

```yaml
request.json
```

```yaml
file: images/cover.jpg
title: Cover
by: visuals
```

```yaml
file: images/fig-*.webp
title: Figures
optional: true
```

### Price

Used in [`agents.<name>.gate.cost`](#agents), [`actions.<name>.gate.cost`](#actions) and [`mcp.<name>.tools.<name>.gate.cost`](#mcp).

What the gated work costs, as the suite declares it. The approval card shows it, such as "$0.10 per run".

- **`amount`** · required · number, 0 or more  
  The amount, in the currency below.
- **`currency`** · required · text  
  The currency, such as `USD` or `EUR`.  
  Format: use a three-letter currency code, such as USD.
- **`per`** · optional · text, 1–60 characters  
  What one price is for, such as `post` or `run`.

Example:

```yaml
amount: 0.1
currency: USD
per: run
```
