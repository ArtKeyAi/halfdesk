import { GateKind, InputType, InputValue, ProfilePart, Role, ServiceId, Tier } from '@halfdesk/types';
import { z } from 'zod';

/**
 * The files a suite folder holds, as they are on disk (M6d `suite.yaml` v2): an optional `suite.yaml`, `AGENTS.md`
 * (the SOP), and subagents in the Claude subagent format (`agents/<name>.md`).
 * Unknown keys in `suite.yaml` are errors, so typos show up; agent files keep unknown keys (they're Claude's).
 *
 * What each key means lives here, in `.meta()`: a description, a default, examples, and `x-rules` for the checks JSON
 * Schema can't express (the loader's cross-checks: keep them in step with `load.ts`, `declares.ts` and
 * `safety/reserve.ts`). `suite.schema.json` and `REFERENCE.md` are generated from it
 * (`pnpm --filter @halfdesk/cli run docs`), so it's written for a suite's developer and their coding agent.
 * - A regex's message is its pattern in words.
 * - An object with a `title` is a section of the reference: describe it on the object, never where it's used (a
 *   description at the use site would replace the object's own).
 * - The `.meta()` here also reaches the import agent's draft schema, which reuses `actions`, `bundles` and `outputs`.
 */

/** An agent file's name: `agents/<name>.md`. */
export const AgentName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'Use letters, digits, - and _ (up to 64).');
const InputId = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/, 'Start with a letter; then letters, digits and _.');
const LockName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, 'Use lowercase letters, digits and -.');

/** A path inside the suite folder, written with forward slashes. */
export const RelativePath = z
  .string()
  .min(1)
  .refine((path) => !/^([A-Za-z]:|[\\/])/.test(path), 'Use a path inside the suite folder, not an absolute one.')
  .refine((path) => !path.split(/[\\/]/).includes('..'), 'The path must stay inside the suite folder.');

const ManifestInput = z
  .strictObject({
    type: InputType,
    title: z.string().min(1).max(100).optional().meta({ description: 'The label people see. Default: the id.' }),
    description: z.string().max(500).optional().meta({ description: 'A line of help under the field.' }),
    default: InputValue.optional().meta({
      description: 'The value it starts with: a run uses it when no value is given, and a new row gets it.',
    }),
    required: z.boolean().optional().meta({
      description: "Whether it needs a value: a run doesn't start, and a new row isn't saved, without one.",
      default: false,
    }),
    options: z.array(z.string().min(1)).min(1).optional().meta({ description: "A choice's options, in the order people see them." }),
  })
  .superRefine((input, context) => {
    if (input.type === 'choice' && !input.options) {
      context.addIssue({ code: 'custom', path: ['options'], message: 'A choice needs its options.' });
    }
    if (input.type !== 'choice' && input.options) {
      context.addIssue({ code: 'custom', path: ['options'], message: 'Only a choice has options.' });
    }
    if (input.default === undefined) return;
    const expected = input.type === 'number' ? 'number' : input.type === 'toggle' ? 'boolean' : 'string';
    if (typeof input.default !== expected) {
      context.addIssue({ code: 'custom', path: ['default'], message: `The default must be a ${expected}.` });
    } else if (input.type === 'choice' && !input.options?.includes(input.default as string)) {
      context.addIssue({ code: 'custom', path: ['default'], message: 'The default must be one of the options.' });
    }
  })
  .meta({
    title: 'Input field',
    description:
      "A typed field. The same shape serves a run's inputs, setup fields, parameters, outcomes, and a collection's fields.",
    'x-rules': [
      'A `choice` needs `options`; no other type has them.',
      "`default` matches `type`: a number for `number`, true or false for `toggle`, text otherwise. A choice's default is one of its options.",
    ],
    examples: [{ type: 'choice', title: 'Status', options: ['draft', 'published'], default: 'draft' }],
  });

const ManifestPrice = z
  .strictObject({
    amount: z.number().nonnegative().meta({ description: 'The amount, in the currency below.' }),
    currency: z.string().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code, such as USD.').meta({ description: 'The currency, such as `USD` or `EUR`.' }),
    per: z.string().min(1).max(60).optional().meta({ description: 'What one price is for, such as `post` or `run`.' }),
  })
  .meta({
    title: 'Price',
    description: 'What the gated work costs, as the suite declares it. The approval card shows it, such as "$0.10 per run".',
    examples: [{ amount: 0.1, currency: 'USD', per: 'run' }],
  });

const ManifestGate = z
  .strictObject({
    kind: GateKind,
    label: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .meta({ description: 'What waits, in the field\'s words, such as "Publish the post on the blog". The approval card shows it.' }),
    cost: ManifestPrice.optional(),
  })
  .meta({
    title: 'Gate',
    description:
      "A point where a run stops for a person's decision before the gated work runs. People approve or reject it in the app, or on the dashboard where the decision is. Only a suite set to approve all future runs passes a gate by itself.",
    examples: [{ kind: 'publish', label: 'Publish the post on the blog', cost: { amount: 0.1, currency: 'USD', per: 'post' } }],
  });

/** M6b: a model the suite would like (`model:`): a hint, used when the routed agent offers it. */
export const ModelHint = z.string().min(1).max(200);

/** Variables the system and the app set themselves. A key can't take their name. */
const SYSTEM_ENV = new Set([
  'PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
  'TEMP', 'TMP', 'TMPDIR', 'SHELL', 'PWD', 'USER', 'USERNAME', 'LANG', 'NODE_OPTIONS', 'NODE_PATH',
]);

/** Prefixes of the variables agent CLIs read for their sign-in, provider or behaviour (`agentControlled`). */
const AGENT_PREFIXES = ['ANTHROPIC', 'CLAUDE', 'CLAUDECODE', 'CODEX', 'OPENCODE', 'GEMINI', 'AGY', 'HALFDESK', 'OPENAI', 'OPENROUTER', 'ZHIPU', 'GOOGLE_GENAI', 'GOOGLE_CLOUD'];
const AGENT_PREFIX = new RegExp(`^(${AGENT_PREFIXES.join('|')})(_|$)`);

/**
 * Variables an agent CLI reads for its own sign-in, provider or behaviour. A key with such a name still reaches the
 * suite's MCP servers, but never the agent's process, where it would change how the agent signs in.
 */
export function agentControlled(name: string): boolean {
  const upper = name.toUpperCase();
  return AGENT_PREFIX.test(upper) || upper === 'GOOGLE_API_KEY' || upper.startsWith('XDG_');
}

/** An environment variable name, as agents and actions receive the key. */
export const EnvName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'Use letters, digits and _, not starting with a digit.')
  .refine((name) => !SYSTEM_ENV.has(name.toUpperCase()), 'The system uses this name; give the key another one.');

const ManifestKey = z
  .strictObject({
    title: z.string().min(1).max(100).optional().meta({ description: 'The label people see when they set it up. Default: its name.' }),
    description: z.string().max(500).optional().meta({ description: "What it's for and where to get one." }),
    required: z.boolean().optional().meta({ description: "Whether a run needs it: a run doesn't start while a required key isn't set up.", default: true }),
    secret: z.boolean().optional().meta({
      description: '`false` for a value that isn\'t secret, such as an address: runs and dashboards then show it unmasked.',
      default: true,
    }),
  })
  .meta({
    title: 'Key',
    description:
      'A value the suite needs from the person: a secret such as an API key, or a setting such as an address. People set it up in the app, which keeps it in its keychain, never in the suite folder.',
    'x-rules': ['A key that a gated action or subagent reserves stays secret: leave out `secret: false`.'],
    examples: [{ title: 'Publish token', description: "The blog's API token, from its settings page.", required: false }],
  });

const Host = z
  .string()
  .min(1)
  .max(253)
  .regex(/^(\*\.)?[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*(:\d{1,5})?$/, 'Use a host name, such as api.example.com.');

const ManifestDomain = z
  .union([Host, z.strictObject({ host: Host.meta({ description: 'The host name.' }), why: z.string().max(300).optional().meta({ description: 'Why the suite talks to it.' }) })])
  .meta({
    title: 'Domain',
    description:
      'A host the suite talks to: its name, or `{ host, why }` to say why. `*.example.com` covers the subdomains, and `:port` limits it to one port.',
    examples: ['api.example.com', { host: 'api.dataforseo.com', why: 'Keyword volumes and rankings.' }],
  });

/** An MCP server name, as agents see it (the shared servers' rule). `halfdesk` is the app's own. */
export const McpNeedName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Use lowercase letters, digits, - and _, starting with a letter or digit.')
  .refine((name) => name !== 'halfdesk', `The name "halfdesk" is reserved for the app's own tools.`);

const ManifestToolOverride = z.union([z.literal('read'), z.strictObject({ gate: ManifestGate })]).meta({
  title: 'Tool override',
  description: '`read` for a tool that never asks, or `{ gate }` for a tool that waits at that gate on every call.',
  examples: ['read', { gate: { kind: 'send', label: 'Send an email' } }],
});

/**
 * An MCP server the suite uses (M6d `mcp:`): met by its own `.mcp.json` server of this name, or a shared server linked
 * in setup. `tools` overrides the server's own hints for a tool: `read` is never gated; otherwise its gate.
 */
const ManifestMcpNeed = z
  .strictObject({
    title: z.string().min(1).max(100).optional().meta({ description: 'The label people see.' }),
    why: z.string().max(300).optional().meta({ description: 'What the agents use it for, shown at setup.' }),
    required: z.boolean().optional().meta({ description: "Whether a run needs it. A missing server that isn't required only warns.", default: true }),
    tools: z
      .record(z.string().min(1).max(100), ManifestToolOverride)
      .optional()
      .meta({
        description:
          "Overrides of the server's own hints, by tool name (without the `mcp__<name>__` prefix). Without one, a tool the server marks read-only never asks, and any other tool waits for a person's approval.",
      }),
  })
  .meta({
    title: 'MCP need',
    description:
      "An MCP server the suite uses. The suite's own `.mcp.json` server of the same name meets it, or a shared server people link at setup. Either way agents reach its tools as `mcp__<name>__<tool>`.",
    examples: [{ title: 'Mail', why: 'Reading threads and sending email.', tools: { send_email: { gate: { kind: 'send', label: 'Send an email' } } } }],
  });

/** M10: the person's own browser, driven through Halfdesk's extension, a fork of Playwright MCP's (`browser:`). */
export const BROWSER_SERVER = 'browser';

const ManifestBrowser = z
  .union([
    z.boolean(),
    z.strictObject({
      why: z.string().max(300).optional().meta({ description: 'What the agents do in the browser, shown in the import review and on the Marketplace.' }),
      vision: z
        .boolean()
        .optional()
        .meta({
          description:
            "Also give the agents the tools that click, drag and scroll at a position on the page, for what the page's structure doesn't show (a canvas, a map, a custom control).",
          default: false,
        }),
    }),
  ])
  .meta({
    title: 'Browser access',
    description:
      "Optional; most suites don't need it. Lets the agents drive the person's own browser (Chrome, Edge or Brave), signed in as them, with their cookies and extensions: open pages, click, type, fill forms, upload files and use tabs. Halfdesk runs Playwright MCP with Halfdesk's own browser extension, and the agents reach it as the MCP server `browser` (`mcp__browser__browser_navigate`…). The person installs the extension and connects it once; after that nothing asks per click. The agents work in one tab group named after the suite. `true` turns it on; `{ why, vision }` says why and adds clicks by position.",
    'x-rules': [
      'A suite with `browser:` can\'t name an MCP server `browser`: that name is the browser\'s.',
      'Sending, buying, publishing and deleting in the browser still go through the suite\'s gated actions or `ask_approval`: the agents are told so.',
      'Adding `browser:` or `vision:` after the suite was reviewed waits for the person to confirm it in the app.',
    ],
    examples: [true, { why: 'Posts your listings on the marketplaces you are signed in to.', vision: true }],
  });

const ManifestRequirements = z
  .strictObject({
    tools: z.array(z.string().min(1).max(60)).optional().meta({ description: 'Command-line tools that must be installed, such as `ffmpeg` or `chrome`.' }),
    gpu: z
      .enum(['none', 'helps', 'required'])
      .optional()
      .meta({ description: 'Whether it needs a GPU: `none`, `helps` (it runs faster with one) or `required`.', default: 'none' }),
    notes: z.string().max(1000).optional().meta({ description: 'Anything else people should know before a run, in a sentence or two.' }),
    files: z
      .array(RelativePath)
      .max(200)
      .optional()
      .meta({ description: 'Files the agents read that must be in the suite folder before a run, such as a style guide people add.' }),
  })
  .meta({
    title: 'Run requirements',
    description: 'What a run needs on this computer and in the suite folder. The import review and setup show it.',
    examples: [{ tools: ['ffmpeg'], gpu: 'helps', notes: 'Renders video locally.' }],
  });

/** A subagent's policy wherever it runs (M5b `agents:`). */
const ManifestAgentPolicy = z
  .strictObject({
    gate: ManifestGate.optional(),
    tier: Tier.optional().meta({ description: "The model tier it runs on, over its file's own `tier` or `model`." }),
    locks: z
      .array(LockName)
      .optional()
      .meta({ description: 'Named locks, such as `gpu`. Across the app, one holder of a lock works at a time; the others wait.' }),
    keys: z
      .array(EnvName)
      .optional()
      .meta({ description: 'Keys only this subagent gets, after its gate is approved. Every other process goes without them.' }),
    mcp: z
      .array(z.string().min(1).max(100))
      .optional()
      .meta({ description: 'MCP servers only this subagent gets, after its gate is approved: servers from `.mcp.json` or `mcp`.' }),
    role: Role.optional().meta({ description: 'The kind of work it does, for choosing a model.' }),
    model: ModelHint.optional().meta({ description: 'A model it would like: a hint, used when the agent running it offers that model.' }),
  })
  .meta({
    title: 'Agent policy',
    description:
      "The policy for one subagent (`agents/<name>.md`) wherever it runs: in the SOP, a workflow or a task. With a `gate`, a run waits for a person's decision before the subagent's first turn.",
    'x-rules': [
      'The name is a subagent file: `agents/<name>.md` exists.',
      'Its `keys` are declared under the top-level `keys`, and its `mcp` servers are in `.mcp.json` or under the top-level `mcp`.',
      'Only a subagent with a `money`, `publish`, `send` or `delete` gate can reserve keys or MCP servers.',
      'A key or MCP server has one owner: two actions or subagents can\'t reserve the same one.',
    ],
    examples: [{ gate: { kind: 'publish', label: 'Publish a post with the blog server' }, tier: 'fast', keys: ['BLOG_TOKEN'], mcp: ['blog'] }],
  });

/** An action's name (M6d `actions:`): its bridge tool is `action_<name>`. */
export const ActionName = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'Use lowercase letters, digits and -, starting with a letter.');

export const QUICK_GATED = "A quick action can't be gated.";

/** Folders an action can't run a file from: the app's own data, git, and the agents' native config. */
export const NOT_ACTION_DIRS = new Set(['.git', '.halfdesk', '.claude', '.codex', '.opencode', '.agents', 'node_modules']);

const ManifestMcpCall = z
  .strictObject({
    server: McpNeedName.meta({ description: 'The server, by the name agents see: one in `.mcp.json` or under `mcp`.' }),
    tool: z.string().min(1).max(100).meta({ description: 'The tool, without the `mcp__<server>__` prefix.' }),
    args: z
      .record(z.string(), z.unknown())
      .optional()
      .meta({ description: "The tool's arguments. String values may hold `{{inputs.<id>}}` and `{{record.<field>}}`." }),
  })
  .meta({
    title: 'MCP tool call',
    description: 'The one MCP tool an action calls, with its arguments.',
    examples: [{ server: 'crm', tool: 'search_accounts', args: { query: '{{inputs.name}}' } }],
  });

/** M6d: a typed action: a file from the suite folder (`run`), or one MCP tool (`mcp`). */
const ManifestAction = z
  .strictObject({
    title: z.string().min(1).max(100).optional().meta({ description: 'The button\'s label, in the field\'s words, such as "Check rankings". Default: the name.' }),
    description: z.string().max(500).optional().meta({ description: 'A line on what it does.' }),
    run: RelativePath.optional().meta({
      description:
        "The file it runs, in any language, relative to the suite folder. It gets `args` and, as environment variables, the keys it may use. It reads the collections' rows from the JSON file `HALFDESK_RECORDS_IN` names, and appends its changes, one JSON line each, to the file `HALFDESK_RECORDS_OUT` names.",
    }),
    args: z
      .array(z.string().max(2000))
      .max(50)
      .optional()
      .meta({ description: "The file's arguments, in order. `{{inputs.<id>}}` stands for an input's value, and `{{record.<field>}}` for a field of the row it runs on." }),
    mcp: ManifestMcpCall.optional(),
    inputs: z
      .record(InputId, ManifestInput)
      .optional()
      .meta({ description: "Its form, by input id. Run from a row, the row's fields fill the inputs with the same ids." }),
    quick: z
      .boolean()
      .optional()
      .meta({ description: '`true` for an action that answers inline, such as a lookup: no checkpoint, no History entry and no trace.', default: false }),
    gate: ManifestGate.optional(),
    keys: z
      .array(EnvName)
      .optional()
      .meta({ description: 'Keys only this action gets, after its gate is approved. Every other process goes without them.' }),
    needs: z
      .array(EnvName)
      .optional()
      .meta({
        description:
          "Keys it can't run without. While one isn't set up, it doesn't run: the app asks for that key in place, with its title and description, and Connect opens on it.",
      }),
    timeout: z.number().int().min(1).max(86_400).optional().meta({ description: 'How long it may run, in seconds.', default: 600 }),
  })
  .superRefine((action, context) => {
    if (!action.run === !action.mcp) context.addIssue({ code: 'custom', path: [], message: 'An action runs either a file (run) or an MCP tool (mcp).' });
    if (action.quick && action.gate) context.addIssue({ code: 'custom', path: ['quick'], message: QUICK_GATED });
    if (action.args && !action.run) context.addIssue({ code: 'custom', path: ['args'], message: 'Only an action that runs a file takes args; give an MCP action mcp.args.' });
  })
  .meta({
    title: 'Action',
    description:
      "A typed command that runs without a model: a file from the suite folder (`run`) or one MCP tool (`mcp`). The dashboard runs it (`ActionButton`, `runAction`), agents call it as the tool `action_<name>`, and a schedule can run it. A person's click runs an ungated action at once; with a `gate`, it waits for their decision. Every action but a quick one is a run, with a checkpoint, History and undo.",
    'x-rules': [
      'An action has exactly one of `run` (a file) or `mcp` (an MCP tool).',
      QUICK_GATED,
      '`args` is only for an action that runs a file; an MCP action takes `mcp.args`.',
      `\`run\` is a file in the suite folder, outside ${[...NOT_ACTION_DIRS].map((dir) => `\`${dir}\``).join(', ')}.`,
      "Every `{{inputs.<id>}}` in `args` or `mcp.args` names one of the action's inputs.",
      "`mcp.server` is a server in `.mcp.json` or under the top-level `mcp`.",
      'Its `keys` and `needs` are declared under the top-level `keys`.',
      'Only an action with a `money`, `publish`, `send` or `delete` gate can reserve keys.',
      'A key has one owner: two actions or subagents can\'t reserve the same one.',
    ],
    examples: [
      {
        title: 'Publish post',
        run: 'scripts/publish.mjs',
        args: ['{{inputs.slug}}'],
        inputs: { slug: { type: 'text', title: 'Post', required: true } },
        gate: { kind: 'publish', label: 'Publish the post on the blog' },
        keys: ['PUBLISH_TOKEN'],
        timeout: 60,
      },
    ],
  });

/** M6d: a bundle's name. */
export const BundleName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'Use lowercase letters, digits and - (up to 40).');

/** The `{key}` segment of a bundle's path. */
export const BUNDLE_KEY = /^\{([A-Za-z][A-Za-z0-9_]{0,39})\}$/;
export const BUNDLE_PATTERN_PROBLEM = 'Use a folder pattern with exactly one {key} segment, such as posts/{slug}.';

/** A bundle's folder pattern: a path inside the suite folder with exactly one `{key}` segment, such as `posts/{slug}`. */
export const BundlePattern = RelativePath.refine((path) => {
  const parts = path.split(/[\\/]/);
  return parts.filter((part) => BUNDLE_KEY.test(part)).length === 1 && parts.every((part) => BUNDLE_KEY.test(part) || !/[{}*]/.test(part));
}, BUNDLE_PATTERN_PROBLEM);

/** A path that may hold `*` and `**`, inside the suite folder (or a bundle item's folder). */
const GlobPath = RelativePath;

const ManifestBundlePart = z
  .union([
    GlobPath,
    z.strictObject({
      file: GlobPath.meta({ description: 'The path, relative to the item folder; it may hold `*` and `**`.' }),
      title: z.string().max(100).optional().meta({ description: 'Its label in the parts checklist. Default: the path.' }),
      optional: z.boolean().optional().meta({ description: '`true` when an item is complete without it.', default: false }),
      by: AgentName.optional().meta({ description: 'The subagent that writes it (`agents/<name>.md`).' }),
    }),
  ])
  .meta({
    title: 'Bundle part',
    description: "One file of an item: its path relative to the item folder (it may hold `*` and `**`), or `{ file, title, optional, by }` to say more.",
    examples: ['request.json', { file: 'images/cover.jpg', title: 'Cover', by: 'visuals' }, { file: 'images/fig-*.webp', title: 'Figures', optional: true }],
  });

const ManifestBundle = z
  .strictObject({
    title: z.string().min(1).max(100).optional().meta({ description: 'The label people see, such as "Posts". Default: the name.' }),
    description: z.string().max(500).optional().meta({ description: 'A line on what an item is.' }),
    path: BundlePattern.meta({
      description: "The item folders, inside the suite folder, with one `{key}` segment that names the item, such as `posts/{slug}`.",
    }),
    primary: RelativePath.optional().meta({ description: "The item's main document, shown first, relative to the item folder, such as `post.md`." }),
    meta: RelativePath.optional().meta({
      description: "A JSON file merged over the main document's frontmatter, relative to the item folder. Default: `meta.json`, when there is one.",
    }),
    collection: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,39}$/, 'Use a collection name.')
      .optional()
      .meta({ description: "A collection whose key matches the items': an item's row is the one whose key is its `{key}` value." }),
    parts: z
      .array(ManifestBundlePart)
      .max(100)
      .optional()
      .meta({ description: 'The files an item is made of, in order: hints for its progress and for resuming, never a list of steps.' }),
  })
  .meta({
    title: 'Bundle',
    description:
      "One folder per item, such as a post with its research, draft and images. The dashboard lists the items with how many parts are done (`useBundles`, `BundleView`), and a run on an item starts at its first missing part.",
    'x-rules': [
      '`path` has exactly one `{key}` segment, and no other `{`, `}` or `*`.',
      '`collection` is a declared collection.',
      "A part's `by` is a subagent file: `agents/<by>.md` exists.",
    ],
    examples: [
      {
        title: 'Posts',
        path: 'posts/{slug}',
        primary: 'post.md',
        collection: 'posts',
        parts: [{ file: '01-brief.json', title: 'Brief', by: 'brief' }, { file: 'post.md', title: 'Post', by: 'write' }, { file: 'images/cover.jpg', title: 'Cover' }],
      },
    ],
  });

/** M6: the reserved collection that holds the outcomes you record on runs (one row per run). */
export const OUTCOMES_COLLECTION = 'outcomes';

/** A record collection (M5b `collections:`). */
export const CollectionNameText = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'Use lowercase letters, digits and -, starting with a letter.');
const ManifestCollection = z
  .strictObject({
    title: z.string().min(1).max(100).optional().meta({ description: 'The label people see, such as "Backlinks". Default: the name.' }),
    description: z.string().max(500).optional().meta({ description: 'A line on what a row is.' }),
    key: InputId.optional().meta({ description: 'The field whose value names a row, such as `slug` or `url`. Without it, the app makes ids.' }),
    fields: z
      .record(InputId, ManifestInput)
      .refine((fields) => Object.keys(fields).length > 0, 'A collection needs at least one field.')
      .meta({ description: 'The columns, by id. Writes are checked against their types; a new row gets the defaults and must have the required fields.' }),
  })
  .meta({
    title: 'Collection',
    description:
      'Rows of typed fields that the agents (their `records_*` tools), actions (`HALFDESK_RECORDS_IN` and `HALFDESK_RECORDS_OUT`), the chat and the dashboard (`useCollection`, `upsertRecord`) all read and change. Every change is kept: who made it, in which run, from what to what.',
    'x-rules': [`The name \`${OUTCOMES_COLLECTION}\` is reserved for run outcomes.`, '`key` is one of `fields`.', 'A collection has at least one field.'],
    examples: [
      {
        title: 'Backlinks',
        key: 'url',
        fields: {
          url: { type: 'text', title: 'Page', required: true },
          status: { type: 'choice', title: 'Status', options: ['found', 'pitched', 'live'], default: 'found' },
          rating: { type: 'number', title: 'Rating' },
        },
      },
    ],
  });

/** M6d: a saved task. The default run is the SOP itself (`AGENTS.md`), with no entry here. */
export const WorkflowId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'Use lowercase letters, digits and -, starting with a letter.');
const ManifestWorkflow = z
  .strictObject({
    title: z.string().min(1).max(100).optional().meta({ description: 'The button\'s label, in the field\'s words, such as "Write a post". Default: the id.' }),
    description: z.string().max(500).optional().meta({ description: 'A line on what a run of it does.' }),
    inputs: z
      .record(InputId, ManifestInput)
      .optional()
      .meta({ description: "Its form, by input id. Started from a row, the row's fields fill the inputs with the same ids." }),
    instructions: z
      .string()
      .min(1)
      .max(20_000)
      .meta({ description: 'What the orchestrator does, in plain words: which subagents and actions it uses, in what order.' }),
    agents: z.array(AgentName).optional().meta({ description: 'The subagents it may use, by file name (`agents/<name>.md`). Default: every subagent.' }),
    tier: Tier.optional().meta({ description: "The orchestrator's model tier." }),
    model: ModelHint.optional().meta({ description: 'A model the orchestrator would like: a hint, used when the agent running it offers that model.' }),
    maxTurns: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .meta({ description: 'The most subagent turns a run may take. Default: two per subagent, at least 20 and at most 100.' }),
  })
  .meta({
    title: 'Workflow',
    description:
      'A saved task: the orchestrator runs its instructions and hands parts of the work to the subagents it may use (without subagents, it works alone with the suite\'s skills). People start it from the dashboard (`WorkflowButton`) or the chat, and a schedule can run it. A stopped run resumes where it stopped.',
    'x-rules': ['The id `default` is reserved: it is the SOP (`AGENTS.md`).', 'Every name in `agents` is a subagent file: `agents/<name>.md` exists.'],
    examples: [
      {
        title: 'Write a post',
        description: 'The writer drafts a post for a topic, the editor tightens it, then the publish action posts it.',
        inputs: { slug: { type: 'text', title: 'Topic slug', required: true } },
        instructions: 'Have the writer draft posts/<slug>.md, then the editor tighten it. Then publish it with the publish action.',
        agents: ['writer', 'editor'],
      },
    ],
  });


// ---- M11: setup without a wall of text --------------------------------------------------------------------------

/** A link a person opens: https, or a template that starts with `{{NAME}}` of a non-secret key (a site address). */
const KeyLink = z
  .string()
  .max(500)
  .regex(/^(https:\/\/|\{\{\s*[A-Za-z_][A-Za-z0-9_]*\s*\}\})\S*$/, 'Use an https address, or start with {{NAME}} of a site address key.');

/** One line people read: it must not turn into a paragraph (`halfdesk validate` warns past a sentence). */
const Line = (max: number) => z.string().min(1).max(max);

const ManifestService = z
  .strictObject({
    mcp: z
      .literal('official')
      .optional()
      .meta({
        description:
          "`official`: offer the catalog's official MCP server first, with a sign-in in the browser. Agents reach it as `mcp__<id>__<tool>`; give per-tool gates under `mcp:` with the same id.",
      }),
    cli: z
      .literal('official')
      .optional()
      .meta({
        description:
          "`official`: the agents run the catalog's official command-line tool for it (such as `gh` or `gcloud`). Setup installs it with its official installer and starts its own sign-in in the browser; it's connected once the tool says it's signed in.",
      }),
    key: z
      .union([EnvName, z.array(EnvName).min(1).max(10)])
      .optional()
      .meta({
        description:
          "The key fallback: the environment variable(s) your scripts read. For a catalog service, use the catalog's names (`halfdesk docs services` lists them); a name outside the catalog is declared under `keys:`.",
      }),
    title: Line(60).optional().meta({ description: "The service's name, as people read it. Default: the catalog's." }),
    link: KeyLink.optional().meta({
      description:
        'The exact page where people make the key, opened by "Get your key". Required for a service outside the catalog. It may start with `{{NAME}}` of a site address key, such as `{{SHOP_URL}}/admin/settings/apps`.',
    }),
    steps: z
      .array(Line(160))
      .min(1)
      .max(10)
      .optional()
      .meta({ description: 'Short steps from the page to the key, one line each. Required for a service outside the catalog.' }),
  })
  .superRefine((service, context) => {
    if (!service.mcp && !service.key && !service.cli) context.addIssue({ code: 'custom', path: [], message: 'A service connects with mcp: official, cli: official, a key, or more than one.' });
  })
  .meta({
    title: 'Service',
    description:
      'A service the suite connects to, by id. With the id of a catalog service (`elevenlabs`, `wordpress`, `stripe`…), it inherits the catalog\'s name, MCP sign-in, key page, steps and key check: `elevenlabs: { mcp: official, key: ELEVENLABS_API_KEY }` is enough. Any other id is the suite\'s own service, with its own `title`, `link` and `steps`. People connect it in one click (MCP sign-in) or with "Get your key"; scripts reach it either way through the connection helper (`HALFDESK_SERVICES_URL`).',
    'x-rules': [
      'A service has `mcp: official`, `cli: official`, a `key`, or more than one.',
      '`mcp: official` needs a catalog service with an official MCP server.',
      '`cli: official` needs a catalog service with an official command-line tool (`halfdesk docs services` lists them).',
      'A service outside the catalog has a `title`, and with a `key` it has a `link` and `steps` (`halfdesk validate`).',
      "A key name outside the service's catalog entry is declared under `keys:`.",
      'A feature needs the service: `halfdesk validate` reports a service no feature uses.',
      "A key-only service whose catalog entry has an official MCP server gets a warning: offer `mcp: official` first.",
    ],
    examples: [{ mcp: 'official', key: 'ELEVENLABS_API_KEY' }, { key: ['WORDPRESS_URL', 'WORDPRESS_USER', 'WORDPRESS_APP_PASSWORD'] }, { cli: 'official' }],
  });

/** A name in a feature's `needs`: a service, an MCP server (whose names may hold _) or `browser`. */
const NeedName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Use a service id, an MCP server name or browser.');

const FeatureNeed = z.union([NeedName, z.array(NeedName).min(2).max(5)]).meta({
  description: 'A service id, an MCP server under `mcp:`, or `browser`; or a list of them, any one of which is enough.',
});

/** A feature's id. */
export const FeatureId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'Use lowercase letters, digits and -, starting with a letter.');

const ManifestFeature = z
  .strictObject({
    id: FeatureId.meta({ description: "The feature's id." }),
    title: Line(60).meta({ description: 'The chip people pick, such as "Publish to WordPress".' }),
    unlocks: Line(200)
      .optional()
      .meta({ description: 'One line on what it unlocks, such as "Posts go live on your site when you approve them."' }),
    needs: z
      .array(FeatureNeed)
      .max(10)
      .optional()
      .meta({
        description:
          'What it needs connected: service ids from `services:`, MCP servers from `mcp:`, or `browser`. A list inside the list means any one of them, such as `[[wordpress, ghost]]`.',
      }),
    recommended: z.boolean().optional().meta({ description: 'Whether its chip starts on in the setup chat.', default: true }),
  })
  .meta({
    title: 'Feature',
    description:
      'Something the suite does that people pick in the setup chat, with one line on what it unlocks and what it needs connected. The chat connects only what the picked features need; anything else is asked when it is first needed.',
    'x-rules': [
      'Feature ids are unique.',
      'Every name in `needs` is a service under `services:`, an MCP server under `mcp:`, or `browser` (with `browser:` on).',
    ],
    examples: [{ id: 'publish', title: 'Publish to your blog', unlocks: 'Posts go live on your site when you approve them.', needs: [['wordpress', 'ghost']] }],
  });

const ManifestQuestion = z
  .strictObject({
    ask: Line(200).meta({ description: 'The question, in a short line, such as "How often should I post?".' }),
    choices: z
      .array(InputValue)
      .min(2)
      .max(8)
      .optional()
      .meta({ description: 'The quick-reply buttons, in order. Without choices, people type a short answer.' }),
    default: InputValue.optional().meta({ description: 'The recommended answer, already selected: one of the choices.' }),
    saves: z
      .string()
      .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/, 'Start with a letter; then letters, digits and _.')
      .meta({
        description:
          'Where the answer is saved: the id of a parameter (it sets that parameter, which people change later from the dashboard), or a name of your own (it joins the setup answers every agent sees under "Setup").',
      }),
  })
  .superRefine((question, context) => {
    if (question.default !== undefined && question.choices && !question.choices.includes(question.default)) {
      context.addIssue({ code: 'custom', path: ['default'], message: 'The default must be one of the choices.' });
    }
  })
  .meta({
    title: 'Setup question',
    description:
      'A preference the setup chat asks once, as quick-reply buttons with the recommended answer selected. Every question can be skipped, and the answer can be changed later.',
    'x-rules': [
      '`default` is one of `choices`.',
      '`saves` is unique across the questions.',
      'Saving into a parameter, the choices fit its type: numbers for a `number`, true or false for a `toggle`, and its options for a `choice`.',
    ],
    examples: [{ ask: 'How often should I post?', choices: [1, 2, 3, 5], default: 2, saves: 'postsPerWeek' }],
  });

const ManifestFirstWin = z
  .union([
    ActionName,
    z.strictObject({
      run: ActionName.meta({ description: 'The action or workflow it runs.' }),
      title: Line(60).meta({ description: 'The button\'s label, such as "Check your site now".' }),
    }),
  ])
  .meta({
    title: 'First win',
    description:
      'An optional first result the setup chat offers at the end: an action or a workflow, by name, or `{ run, title }` to label the button. Nothing requires one.',
    'x-rules': ['`run` names an action under `actions:` or a workflow under `workflows:`.'],
    examples: ['check-site', { run: 'check-site', title: 'Check your site now' }],
  });

const ManifestSetupPlan = z
  .strictObject({
    questions: z.array(ManifestQuestion).max(10).optional().meta({ description: 'Preferences asked once, in order.' }),
    firstWin: ManifestFirstWin.optional(),
  })
  .meta({
    title: 'Setup chat',
    description:
      "What the shared setup chat asks after the profile and the features: a few preferences, then an optional first result. The app runs it; a suite never writes its own onboarding screen. (The older form, a map of fields such as `site: { type: text }`, still loads, and every agent sees those answers under \"Setup\".)",
    examples: [{ questions: [{ ask: 'How often should I post?', choices: [1, 2, 3, 5], default: 2, saves: 'postsPerWeek' }], firstWin: 'check-site' }],
  });

/** The older `setup:`: a map of fields asked once. */
export const LegacySetupFields = z.record(InputId, ManifestInput);

/** Whether a raw `setup:` value is the older map of fields: no `questions` or `firstWin`, and some field object. */
export function looksLikeSetupFields(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return !entries.some(([key]) => key === 'questions' || key === 'firstWin') && entries.some(([, field]) => !!field && typeof field === 'object' && !Array.isArray(field));
}

/** M11: `setup:` as questions and a first win, or the older map of fields. */
export const isSetupPlan = (setup: Manifest['setup']): setup is z.infer<typeof ManifestSetupPlan> =>
  !!setup && (Array.isArray((setup as Record<string, unknown>)['questions']) || 'firstWin' in setup || Object.keys(setup).length === 0);

export const Manifest = z
  .strictObject({
    name: z.string().min(1).max(100).meta({ description: "The suite's name, as people read it in the app.", examples: ['SEO studio'] }),
    description: z.string().max(500).optional().meta({ description: 'One sentence on what the suite does, shown under its name.' }),
    version: z.string().max(40).optional().meta({ description: "The suite's own version.", examples: ['1.2.0'] }),
    author: z.string().max(200).optional().meta({ description: 'Who made it: a person, a company or a handle.' }),
    license: z.string().max(100).optional().meta({ description: "The suite's licence, as an SPDX id.", examples: ['MIT'] }),
    minTier: Tier.optional().meta({ description: 'The lowest model tier the suite was checked on.' }),
    inputs: z
      .record(InputId, ManifestInput)
      .optional()
      .meta({
        description:
          'The default run\'s form: what people fill in before a run of the SOP (`AGENTS.md`). Without inputs, that run asks for a free-text request. Workflows and actions have their own `inputs`.',
        examples: [{ topic: { type: 'text', title: 'Topic', default: 'Green tea', required: true } }],
      }),
    keys: z
      .record(EnvName, ManifestKey)
      .optional()
      .meta({
        description:
          "The keys the suite needs, by environment variable name. Agents and actions get each one as that variable, unless a gated action or subagent reserves it; then only its owner gets it, after its gate. A dashboard never reads a key: `netFetch` sends it as a header to a declared domain.",
        'x-rules': [
          `A key can't take a name the system sets (in any case): ${[...SYSTEM_ENV].join(', ')}.`,
          `A key named like an agent's own setting (starting with ${AGENT_PREFIXES.map((prefix) => `${prefix}_`).join(', ')} or XDG_, or GOOGLE_API_KEY) reaches the suite's MCP servers, never an agent's process.`,
        ],
        examples: [{ PUBLISH_TOKEN: { title: 'Publish token', description: "The blog's API token." }, SITE_URL: { title: 'Site address', secret: false } }],
      }),
    domains: z
      .array(ManifestDomain)
      .optional()
      .meta({
        description:
          "The hosts the suite talks to. A dashboard's `netFetch` sends key headers only to these, and reaches a private or loopback address only when it's listed. A domain added later gets no key headers until the person confirms it in the app.",
      }),
    requirements: ManifestRequirements.optional(),
    browser: ManifestBrowser.optional(),
    profile: z
      .array(ProfilePart)
      .max(4)
      .optional()
      .meta({
        description:
          'The parts of the shared "About you" profile the suite uses. The setup chat starts from the person\'s website to fill them in once, and every suite reuses them; agents see them under "About you".',
        examples: [['business', 'voice', 'audience', 'brand']],
      }),
    features: z
      .array(ManifestFeature)
      .max(20)
      .optional()
      .meta({ description: 'What the suite does, as chips people pick in the setup chat, each with the services it needs.' }),
    services: z
      .record(ServiceId, ManifestService)
      .optional()
      .meta({
        description:
          'The services the suite connects to, by id: a catalog id inherits everything (MCP sign-in, key page, steps, key check). Each is connected in one click or with "Get your key", in the setup chat or when it\'s first needed.',
        examples: [{ elevenlabs: { mcp: 'official', key: 'ELEVENLABS_API_KEY' }, wordpress: { key: ['WORDPRESS_URL', 'WORDPRESS_USER', 'WORDPRESS_APP_PASSWORD'] } }],
      }),
    setup: z
      .union([ManifestSetupPlan, LegacySetupFields])
      .optional()
      .meta({
        description:
          'The setup chat\'s questions and optional first win. The older form, a map of fields asked once (such as `site: { type: text }`), still loads.',
      }),
    parameters: z
      .record(InputId, ManifestInput)
      .optional()
      .meta({
        description: 'Taste settings people change from the dashboard, such as a tone or a length. Their values live in `preferences.md`, which every agent follows.',
        examples: [{ tone: { type: 'choice', title: 'Tone', options: ['practical', 'conversational'], default: 'practical' } }],
      }),
    workflows: z
      .record(WorkflowId, ManifestWorkflow)
      .optional()
      .meta({ description: 'Saved tasks, by id. The default run, the SOP in `AGENTS.md`, needs no entry here.' }),
    agents: z
      .record(AgentName, ManifestAgentPolicy)
      .optional()
      .meta({ description: "Policies for the subagents in `agents/`, by file name: a gate, a tier, locks, the keys and MCP servers only one gets, and model hints." }),
    actions: z
      .record(ActionName, ManifestAction)
      .optional()
      .meta({ description: 'Typed commands, by name: a file or one MCP tool each, with their inputs, gates and reserved keys.' }),
    collections: z
      .record(CollectionNameText, ManifestCollection)
      .optional()
      .meta({ description: 'Record collections, by name: the data the suite tracks, shared by the agents, actions, the chat and the dashboard.' }),
    outcomes: z
      .record(InputId, ManifestInput)
      .optional()
      .meta({
        description:
          `What people record on a run themselves, such as a reply or a signature. They're kept in the reserved collection \`${OUTCOMES_COLLECTION}\`, one row per run. Numbers that are measured, such as views, belong on a collection's fields instead.`,
        examples: [{ replied: { type: 'toggle', title: 'Got a reply' } }],
      }),
    mcp: z
      .record(McpNeedName, ManifestMcpNeed)
      .optional()
      .meta({
        description: 'The MCP servers the suite uses, by the name agents see, with per-tool overrides.',
        'x-rules': ['The name `halfdesk` is reserved for the app\'s own tools.'],
      }),
    bundles: z
      .record(BundleName, ManifestBundle)
      .optional()
      .meta({ description: 'Folder bundles, by name: one folder per item, such as `posts/{slug}/`.' }),
    outputs: z
      .array(GlobPath)
      .max(100)
      .optional()
      .meta({
        description: 'Documents the suite writes outside any bundle, as paths that may hold `*` and `**`. Agents learn where files go from it, and the dashboard reads them.',
        examples: [['reports/**', 'notes/**']],
      }),
  })
  .meta({
    title: 'suite.yaml',
    description:
      "An AI Suite's manifest: its name, inputs, keys, actions, workflows, data and safety settings. It sits at the top of the suite folder. Unknown keys are errors, so a typo shows up with its line.",
    'x-rules': [
      'The suite has something to run: an `AGENTS.md` beside `suite.yaml`, or at least one workflow.',
      'Every path is relative to the suite folder, with forward slashes; an absolute path or one with `..` is an error.',
      "A parameter can't have the id of a setup field.",
      'M11: every name in a feature\'s `needs` is a service, an MCP server under `mcp:`, or `browser`; a setup question that saves into a parameter fits its type; `setup.firstWin` names an action or workflow.',
      "An MCP server in `.mcp.json` that uses a reserved key (as `${NAME}`) is reserved by the key's owner too.",
    ],
  });
export type Manifest = z.infer<typeof Manifest>;
export type ManifestWorkflow = z.infer<typeof ManifestWorkflow>;
export type ManifestAction = z.infer<typeof ManifestAction>;
export type ManifestBundle = z.infer<typeof ManifestBundle>;
export type ManifestGate = z.infer<typeof ManifestGate>;

/** The frontmatter of an agent file. Claude's own keys (`tools`, `color`…) are kept and ignored. */
export const AgentFrontmatter = z.looseObject({
  name: z.string().optional(),
  description: z.string().optional(),
  tier: Tier.optional(),
  /** Claude's model aliases, mapped onto tiers. M6b: any value is also the agent's model hint. */
  model: z.string().optional(),
  /** M6b: the kind of work this agent does. */
  role: Role.optional(),
});
export type AgentFrontmatter = z.infer<typeof AgentFrontmatter>;

const claudeModelTiers: Record<string, Tier> = { haiku: 'fast', sonnet: 'standard', opus: 'strong' };

/** The tier an agent file asks for: our `tier` key, else Claude's `model` alias, else none. */
export function frontmatterTier(frontmatter: AgentFrontmatter): Tier | null {
  if (frontmatter.tier) return frontmatter.tier;
  const model = frontmatter.model?.toLowerCase();
  return (model && claudeModelTiers[model]) || null;
}
