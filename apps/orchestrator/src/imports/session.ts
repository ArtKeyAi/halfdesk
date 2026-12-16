import type { AgentSession, Detection } from '@halfdesk/agents';
import {
  draftJsonSchema,
  finishImport,
  importPrompt,
  listSource,
  projectMcpEntries,
  readSourceFile,
  type CopyReport,
  type Draft,
  type FinishResult,
  type SourceMcpEntry,
  type SourceSummary,
} from '@halfdesk/importer';
import type { AgentEvent, AgentId, RequestAnswer, Usage } from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, isBridgeTool, type BridgeTool } from '../bridge';
import type { ServiceContext } from '../context';

/**
 * The import session (M4 "The import agent never works in the source"): the user's agent in an empty folder, in
 * Manual mode, with no history, no hooks, no keys and no MCP servers but the bridge. It reads the safe copy through
 * `source_list` and `source_read` and submits a draft through `import_submit`; code builds the suite. Every
 * permission the agent asks for its own tools is denied by code.
 */

const MAX_FAILED_SUBMITS = 3;
/** After a draft is accepted, how long the agent may take to end its turn before its session is closed. */
const ACCEPTED_GRACE_MS = 20_000;
const NUDGE = "You haven't submitted a draft that was accepted. Call import_submit now with your draft. When it is accepted, reply DONE.";
const DENIED = 'Import sessions only read the source through the source_list and source_read tools, and submit with import_submit.';

export interface ImportSessionOptions {
  context: ServiceContext;
  /** The import's id, for the bridge. */
  label: string;
  /** The source in words, for the Agents panel: "Import · seo". */
  activityLabel: string;
  agentId: AgentId;
  detection: Detection;
  model: string | null;
  /** M6f: the route's thinking level; null runs the model's default. */
  effort?: string | null;
  /** M6b: the model's name, for the top bar's activity. */
  modelLabel?: string | null;
  /** An empty folder the agent runs in. */
  cwd: string;
  /** The folder the summary was read from. */
  root: string;
  summary: SourceSummary;
  copy: CopyReport;
  /** An empty folder for the build. */
  stage: string;
  storedKeys: string[];
  /** Shared servers already in the app, for the review's MCP needs. */
  sharedServers: Array<{ id: string; name: string }>;
  /** The project `.mcp.json` above the source folder, read at each submit. */
  projectMcp: ProjectMcp | null;
  /** On an update: the draft the suite was built from, so step ids and agent names stay. */
  previous?: Draft;
  signal: AbortSignal;
  timeoutMs: number;
  say(line: string): void;
  onUsage(usage: Usage): void;
}

const ReadArgs = z.object({
  path: z.string().min(1).describe('A path from source_list.'),
  offset: z.number().int().nonnegative().optional().describe('Where to start reading, in characters (from nextOffset).'),
});

class ImportFailure extends Error {}

/** The build of the accepted draft, and that draft as the agent submitted it (a rebuild at accept starts from it). */
export type Accepted = Extract<FinishResult, { ok: true }> & { submitted: unknown };

/** A project `.mcp.json` above the source: its name relative to the source folder (`../.mcp.json`) and a reader. */
export interface ProjectMcp {
  file: string;
  read(): string | null;
}

/**
 * The project `.mcp.json` entries for the servers the steps use: the names code saw plus the draft's needs. Only those
 * entries are parsed, and none keeps a value (`projectMcpEntries`).
 */
export function projectEntries(project: ProjectMcp | null, summary: SourceSummary, draft: unknown): SourceMcpEntry[] {
  const text = project?.read() ?? null;
  if (!project || text === null) return [];
  const requirements = (draft as { requirements?: { mcp?: unknown } } | null)?.requirements;
  const declared = Array.isArray(requirements?.mcp) ? requirements.mcp.map((need: { name?: unknown }) => need?.name).filter((name): name is string => typeof name === 'string') : [];
  return projectMcpEntries(text, project.file, [...summary.mcpUses.map((use) => use.name), ...declared]);
}

/** Runs the import agent until a draft is accepted, and returns the build with the draft as submitted. Throws with a reason otherwise. */
export async function runImportSession(options: ImportSessionOptions): Promise<Accepted> {
  const { context, agentId, summary, copy, root, say } = options;
  let accepted: Accepted | null = null;
  let failed = 0;
  let settle!: { resolve: () => void; reject: (error: Error) => void };
  const outcome = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
  outcome.catch(() => {});
  let submitting: Promise<unknown> = Promise.resolve();

  const sourceList: BridgeTool = {
    name: 'source_list',
    description: 'Lists every file in the source (a safe copy), with sizes, and the files left out of the copy with why.',
    inputSchema: inputSchema(z.object({})),
    async run() {
      say('Listed the source files.');
      return { files: await listSource(root, summary.outside ?? undefined), leftOut: [...copy.skipped, ...summary.leftOut] };
    },
  };
  const sourceRead: BridgeTool = {
    name: 'source_read',
    description: "Reads a source file's text. Long files come in parts: call again with offset = nextOffset.",
    inputSchema: inputSchema(ReadArgs),
    async run(args) {
      const { path, offset } = ReadArgs.parse(args);
      const read = await readSourceFile(root, path, offset ?? 0, undefined, summary.outside ?? undefined);
      if (!read.ok) throw new Error(read.error);
      say(`Read ${read.path}${read.offset > 0 ? ` from ${read.offset}` : ''}.`);
      if (read.binary) return { path: read.path, binary: true, total: read.total };
      return { path: read.path, text: read.text, offset: read.offset, nextOffset: read.nextOffset, total: read.total };
    },
  };
  const { $schema: _, ...draftSchema } = draftJsonSchema();
  const importSubmit: BridgeTool = {
    name: 'import_submit',
    description:
      'Submits the draft suite. It answers with problems to fix (call it again with the fixed draft), or that the draft was accepted.',
    inputSchema: draftSchema,
    run(args) {
      // One submit at a time: the build needs an empty stage.
      const run = submitting.then(() => submit(args));
      submitting = run.catch(() => {});
      return run;
    },
  };
  const tools = [sourceList, sourceRead, importSubmit];

  async function submit(draft: Record<string, unknown>): Promise<string> {
    if (accepted) return 'The draft was already accepted. Reply DONE.';
    const result = await finishImport({
      summary,
      draft,
      copy,
      source: root,
      stage: options.stage,
      storedKeys: options.storedKeys,
      sharedServers: options.sharedServers,
      sourceMcp: projectEntries(options.projectMcp, summary, draft),
    });
    if (result.ok) {
      accepted = { ...result, submitted: draft };
      say('The draft was accepted, and the suite is built.');
      settle.resolve();
      return 'Accepted: the suite is built and waits for the user to review it. Reply DONE.';
    }
    if (result.stage === 'build') {
      // The importer's own fault: the agent can't fix it.
      settle.reject(new ImportFailure(`The suite couldn't be built: ${result.problems.join(' ')}`));
      return 'The import failed for a reason you can\'t fix. Reply DONE.';
    }
    failed += 1;
    say(`The draft had ${result.problems.length} problem${result.problems.length === 1 ? '' : 's'} to fix.`);
    if (failed >= MAX_FAILED_SUBMITS) {
      settle.reject(new ImportFailure(`The import agent's draft still had problems after ${MAX_FAILED_SUBMITS} tries: ${result.problems.join(' ')}`));
      return 'Too many tries: the import failed. Reply DONE.';
    }
    return `The draft has problems. Fix them and call import_submit again (${MAX_FAILED_SUBMITS - failed} ${MAX_FAILED_SUBMITS - failed === 1 ? 'try' : 'tries'} left):\n${result.problems.map((problem) => `- ${problem}`).join('\n')}`;
  }

  const access = (await context.bridge()).open({ label: `import:${options.label}`, tools });
  let session: AgentSession | null = null;
  let working = () => {};
  const timer = setTimeout(
    () => settle.reject(new ImportFailure(`The import took longer than ${Math.round(options.timeoutMs / 60_000)} minutes.`)),
    options.timeoutMs,
  );
  const onAbort = () => settle.reject(new ImportFailure('The import was stopped.'));
  options.signal.addEventListener('abort', onAbort, { once: true });
  try {
    if (options.signal.aborted) throw new ImportFailure('The import was stopped.');
    session = await context.registry.adapter(agentId).start(options.detection, {
      cwd: options.cwd,
      mode: 'manual',
      model: options.model,
      effort: options.effort ?? null,
      persist: false,
      shell: false,
      mcpServers: [access.launch],
    });
    const live = session;
    working = context.activity.start({ kind: 'import', agentId, suiteId: null, label: `Import · ${options.activityLabel}`, modelLabel: options.modelLabel ?? null, model: options.model });
    let exited!: () => void;
    const exit = new Promise<void>((resolve) => (exited = resolve));
    const usage: Usage = { inputTokens: null, outputTokens: null, costUsd: null, durationMs: 0 };
    const startedAt = Date.now();
    // Ours first: the first listener gets the events the session queued at start.
    live.onEvent((event) => {
      const answer = policy(agentId, event, tools);
      if (answer) {
        // The agent probing a path or a tool it doesn't have: said as the rule it met, not as an error.
        if (event.type === 'permission' && answer.type === 'permission' && answer.decision === 'deny') {
          const what = event.title.replace(/\s+/g, ' ');
          say(`Skipped “${what.length > 120 ? `${what.slice(0, 119)}…` : what}”: the import only reads the safe copy.`);
        }
        live.answer((event as { requestId: string }).requestId, answer).catch(() => {});
      }
      if (event.type === 'usage') {
        usage.inputTokens = add(usage.inputTokens, event.inputTokens);
        usage.outputTokens = add(usage.outputTokens, event.outputTokens);
        usage.costUsd = add(usage.costUsd, event.costUsd);
        options.onUsage({ ...usage, durationMs: Date.now() - startedAt });
      }
      if (event.type === 'exit') exited();
    });

    const turn = async (text: string) => {
      const prompted = live.prompt(text).then(
        () => null,
        (error: unknown) => error as Error,
      );
      const first = await Promise.race([prompted, exit.then(() => null), outcome.then(() => 'accepted' as const)]);
      if (first === 'accepted') {
        // Let the agent finish its turn (its usage comes at the end), but not for long.
        await Promise.race([prompted, exit, new Promise((resolve) => setTimeout(resolve, ACCEPTED_GRACE_MS).unref())]);
      } else if (first instanceof Error && !accepted) {
        throw new ImportFailure(`The import agent stopped: ${first.message}`);
      }
    };
    say('The import agent is reading the source.');
    await turn(await importPrompt(root, summary, { copy, ...(options.previous ? { previous: options.previous } : {}) }));
    if (!accepted) {
      say('Asked the agent to submit its draft.');
      await turn(NUDGE);
    }
    await submitting;
    if (!accepted) throw new ImportFailure('The import agent ended without a draft that was accepted.');
    options.onUsage({ ...usage, durationMs: Date.now() - startedAt });
    return accepted;
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener('abort', onAbort);
    access.close();
    await session?.close().catch(() => {});
    working();
  }
}

/** The deny policy: the bridge's own tools are allowed; everything else the agent asks for is denied. Questions get a stock answer. */
export function policy(agentId: AgentId, event: AgentEvent, tools: readonly { name: string }[]): RequestAnswer | null {
  if (event.type === 'permission') {
    return isBridgeTool(agentId, event.toolName, tools)
      ? { type: 'permission', decision: 'allow' }
      : { type: 'permission', decision: 'deny', message: DENIED };
  }
  if (event.type === 'question') {
    const answers = Object.fromEntries(event.questions.map((question) => [question.question, question.options[0]?.label ?? 'Decide yourself.']));
    return { type: 'question', answers };
  }
  return null;
}

const add = (total: number | null, value: number | null) => (value === null ? total : (total ?? 0) + value);
