import { DEFAULT_WORKFLOW, type EditOp, type SuiteProblem, type WorkflowInfo } from '@halfdesk/types';
import { Check, FileCode2, Trash2, Workflow as WorkflowIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  EmptyState,
  Field,
  formatCount,
  Input,
  Kbd,
  LoadingButton,
  Notice,
  Segmented,
  Textarea,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@halfdesk/ui';
import { useHotkey } from '@/lib/use-hotkey';
import { Term } from '@/components/term';
import { Code } from './code';
import { useDirty, useEditor } from './context';
import { InputsEditor, inputProblem } from './inputs-editor';
import { WORKFLOW_ID, workflowChanges, workflowFields, workflowId, type WorkflowFields } from './ops';
import { destructive, Detail, Group, ListHeader, ListRow, ProblemsNotice, refusalText, SaveBar, TwoPane } from './parts';
import { roleInfo, roleModelText } from '@/agents/models';
import { useAgentList, useModels } from '@/agents/use-models';

/** The suite's name and a workflow's title, as the manifest allows. */
const TITLE_MAX = 100;

interface Draft {
  id: string;
  fields: WorkflowFields;
}

type SuiteText = { name: string; description: string | null };

/**
 * A workflow's fields. The default workflow's title and description are the suite's own name and description, which is
 * what `workflow.set` writes for it; its listed title ("Run the SOP") is never one to save.
 */
function fieldsOf(workflow: WorkflowInfo, suite: SuiteText): WorkflowFields {
  const fields = workflowFields(workflow);
  return workflow.id === DEFAULT_WORKFLOW ? { ...fields, title: suite.name, description: suite.description ?? '' } : fields;
}

const draftOf = (workflow: WorkflowInfo, suite: SuiteText): Draft => ({ id: workflow.id, fields: fieldsOf(workflow, suite) });

/** What the draft would send: none when it matches what's saved. */
function opsOf(original: WorkflowInfo | null, suite: SuiteText, draft: Draft): EditOp[] {
  const changes = workflowChanges(draft.id, original ? fieldsOf(original, suite) : null, draft.fields);
  return changes ? [{ op: 'workflow.set', id: draft.id, workflow: changes }] : [];
}

const shapeOf = (workflow: WorkflowInfo) => {
  if (workflow.id === DEFAULT_WORKFLOW) return 'Follows AGENTS.md';
  return workflow.agents.length > 0 ? `${formatCount(workflow.agents.length)} ${workflow.agents.length === 1 ? 'subagent' : 'subagents'}` : 'Works alone';
};

/**
 * Workflows: the list on the left (N adds one), the picked workflow's fields on the right. A workflow is a saved task:
 * instructions for the orchestrator and the subagents it may use. The default one is the suite's SOP (AGENTS.md). A
 * new workflow stays a draft until its first save, because it needs instructions.
 */
export function WorkflowsSection() {
  const { suite, focus, confirmLeave } = useEditor();
  const workflows = suite.workflows ?? [];
  const [created, setCreated] = useState<Draft | null>(null);
  const [selected, setSelected] = useState<string | null>(focus.target ?? workflows[0]?.id ?? null);
  const [naming, setNaming] = useState<{ instant: boolean } | null>(null);

  const current = workflows.find((w) => w.id === selected) ?? null;
  const showing = created && created.id === selected ? null : current;
  useEffect(() => {
    // Saved: the new workflow is in the detail now.
    if (created && workflows.some((w) => w.id === created.id)) setCreated(null);
    if (!created && selected && !workflows.some((w) => w.id === selected)) setSelected(workflows[0]?.id ?? null);
  }, [workflows, created, selected]);

  const pick = (id: string) => {
    if (id === selected) return;
    confirmLeave(() => {
      if (created && created.id !== id) setCreated(null);
      setSelected(id);
    });
  };
  const startNew = (instant: boolean) => confirmLeave(() => setNaming({ instant }));
  useHotkey('n', () => startNew(true), { enabled: naming === null });

  const list = (
    <>
      <ListHeader label="Workflows" count={workflows.length} action="New workflow" onAdd={() => startNew(false)} />
      <div className="flex flex-col gap-0.5">
        {workflows.map((workflow) => (
          <ListRow
            key={workflow.id}
            selected={workflow.id === selected}
            onClick={() => pick(workflow.id)}
            title={workflow.title}
            caption={`${workflow.id === 'default' ? 'Default · ' : ''}${shapeOf(workflow)}`}
          />
        ))}
        {created && !workflows.some((w) => w.id === created.id) && (
          <ListRow selected={created.id === selected} onClick={() => pick(created.id)} title={created.fields.title} caption="New · not saved yet" />
        )}
      </div>
    </>
  );

  if (workflows.length === 0 && !created) {
    return (
      <>
        <EmptyState
          icon={WorkflowIcon}
          title="No workflows yet"
          className="h-full items-center"
          action={
            <Button variant="primary" onClick={() => startNew(false)}>
              New workflow
              <Kbd variant="inherit">N</Kbd>
            </Button>
          }
        >
          A workflow is a saved task: instructions for the orchestrator and the subagents it may use.
        </EmptyState>
        <NewWorkflow state={naming} taken={[]} onClose={() => setNaming(null)} onCreate={(draft) => { setCreated(draft); setSelected(draft.id); setNaming(null); }} />
      </>
    );
  }

  return (
    <>
      <TwoPane label="Workflows" list={list}>
        {created && created.id === selected ? (
          <WorkflowEditor key={`new-${created.id}`} original={null} initial={created} onDiscardNew={() => { setCreated(null); setSelected(workflows[0]?.id ?? null); }} />
        ) : showing ? (
          <WorkflowEditor key={showing.id} original={showing} initial={null} />
        ) : null}
      </TwoPane>
      <NewWorkflow
        state={naming}
        taken={[...workflows.map((w) => w.id), 'default']}
        onClose={() => setNaming(null)}
        onCreate={(draft) => {
          setCreated(draft);
          setSelected(draft.id);
          setNaming(null);
        }}
      />
    </>
  );
}

function WorkflowEditor({ original, initial, onDiscardNew }: { original: WorkflowInfo | null; initial: Draft | null; onDiscardNew?: () => void }) {
  const { suite, save, saving, go } = useEditor();
  const fresh = useMemo(
    () => (original ? draftOf(original, { name: suite.name, description: suite.description }) : initial!),
    [original, initial, suite.name, suite.description],
  );
  const [draft, setDraft] = useState<Draft>(fresh);
  const [base, setBase] = useState(fresh);
  // A save reads the suite again: the draft starts over from what was saved.
  if (base !== fresh) {
    setBase(fresh);
    setDraft(fresh);
  }
  const [problems, setProblems] = useState<SuiteProblem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const ops = useMemo(() => opsOf(original, { name: suite.name, description: suite.description }, draft), [original, suite.name, suite.description, draft]);
  const isNew = original === null;
  const dirty = isNew || ops.length > 0;
  useDirty('workflow', dirty);
  const isDefault = draft.id === DEFAULT_WORKFLOW;
  const fields = draft.fields;
  const setFields = (change: Partial<WorkflowFields>) => setDraft((current) => ({ ...current, fields: { ...current.fields, ...change } }));

  const titleProblem = !fields.title.trim() ? (isDefault ? 'The suite needs a name.' : 'Give the workflow a title.') : null;
  const instructionsProblem = !isDefault && !fields.instructions.trim() ? 'Say what the orchestrator should do.' : null;
  const inputsBroken = fields.inputs.some((field) => inputProblem(field, fields.inputs) !== null);
  const blocked = titleProblem ?? instructionsProblem ?? (inputsBroken ? 'Fix the inputs marked below.' : null);

  const submit = async () => {
    setTried(true);
    setProblems(null);
    setError(null);
    if (blocked) return;
    const result = await save(ops);
    if (result.status === 'refused') setProblems(result.problems);
    if (result.status === 'failed') setError(result.error);
  };
  const discard = () => {
    setProblems(null);
    setError(null);
    setTried(false);
    if (isNew) onDiscardNew?.();
    else setDraft(fresh);
  };

  return (
    <>
      <Detail>
        <header className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="line-clamp-2 text-title text-fg [overflow-wrap:anywhere]" title={isDefault ? original?.title : fields.title}>
              {isDefault ? original?.title : fields.title || 'Untitled workflow'}
            </h2>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-fg-tertiary">
              <span className="font-mono">{draft.id}</span>
              {isDefault && <span>The suite’s own workflow. Its name and description below are the suite’s.</span>}
              {isNew && <span>Not saved yet</span>}
            </p>
          </div>
          {!isNew && <DeleteWorkflow workflow={original!} />}
        </header>

        <ProblemsNotice problems={problems} error={error} className="mt-4" onOpen={(problem) => go({ section: 'files', target: problem.file })} />
        {tried && blocked && (
          <Notice tone="failed" className="mt-4">
            {blocked}
          </Notice>
        )}

        {isDefault && (
          <Notice icon={FileCode2} className="mt-6" action={<Button size="sm" onClick={() => go({ section: 'sop' })}>Open the SOP</Button>}>
            This is the suite’s <Term word="sop">SOP</Term>: its instructions are AGENTS.md, and its subagents are under Subagents.
          </Notice>
        )}
        {!isDefault && <TaskFields draft={draft} setFields={setFields} tried={tried} instructionsProblem={instructionsProblem} />}

        <Group title={isDefault ? 'Suite' : 'Details'} aside={isDefault ? <span className="text-caption text-fg-tertiary">Shown in AI Suites and on the suite</span> : undefined}>
          <div className="flex flex-col gap-4">
            <Field
              id="workflow-title"
              label={isDefault ? 'Suite name' : 'Title'}
              aside={fields.title.length > TITLE_MAX * 0.9 ? `${TITLE_MAX - fields.title.length} characters left` : undefined}
              error={tried ? titleProblem : null}
            >
              <Input id="workflow-title" value={fields.title} maxLength={TITLE_MAX} invalid={tried && titleProblem !== null} onChange={(event) => setFields({ title: event.target.value })} />
            </Field>
            <Field id="workflow-description" label="Description" aside="Optional">
              <Textarea id="workflow-description" value={fields.description} maxLength={500} className="min-h-16" onChange={(event) => setFields({ description: event.target.value })} />
            </Field>
          </div>
        </Group>

        <Group title="Inputs" aside={<span className="text-caption text-fg-tertiary">Asked when a run starts</span>}>
          <InputsEditor fields={fields.inputs} idPrefix={`workflow-${draft.id}`} onChange={(inputs) => setFields({ inputs })} />
        </Group>
      </Detail>
      <SaveBar dirty={dirty} saving={saving} onSave={() => void submit()} onDiscard={discard} label={isNew ? 'New workflow, not saved' : 'Unsaved changes'} />
    </>
  );
}

function TaskFields({
  draft,
  setFields,
  tried,
  instructionsProblem,
}: {
  draft: Draft;
  setFields: (change: Partial<WorkflowFields>) => void;
  tried: boolean;
  instructionsProblem: string | null;
}) {
  const { suite } = useEditor();
  const fields = draft.fields;
  // M9: null is every subagent; an empty list is a workflow the orchestrator does alone.
  const every = fields.agents === null;
  const chosen = new Set(fields.agents ?? []);
  return (
    <>
      <Group title="Instructions" className="mt-6">
        <Field id="workflow-instructions" label="What the orchestrator does" error={tried ? instructionsProblem : null}>
          <Code
            docKey={`workflow-${draft.id}`}
            value={fields.instructions}
            onChange={(instructions) => setFields({ instructions })}
            language="markdown"
            label="Instructions"
            lineNumbers={false}
            grow
            placeholder="Find a topic, have it written and edited, then publish it."
          />
        </Field>
      </Group>
      <Group title="Subagents" aside={<span className="text-caption text-fg-tertiary">Who it may hand work to</span>}>
        <Segmented
          aria-label="Subagents"
          className="self-start"
          value={every ? 'every' : 'some'}
          onValueChange={(value) => setFields({ agents: value === 'every' ? null : suite.agents.map((a) => a.name) })}
          options={[
            { value: 'every', label: 'Every subagent' },
            { value: 'some', label: 'Only these' },
          ]}
        />
        {!every && (
          <ul aria-label="Subagents it may use" className="mt-3 flex flex-col rounded-md border border-border">
            {suite.agents.map((agent) => {
              const on = chosen.has(agent.name);
              return (
                <li key={agent.name} className="border-b border-border last:border-b-0">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    onClick={() => setFields({ agents: on ? (fields.agents ?? []).filter((a) => a !== agent.name) : [...(fields.agents ?? []), agent.name] })}
                    className="flex min-h-10 w-full items-center gap-3 px-3 py-1.5 text-left transition-colors duration-120 ease-out hover:bg-bg-muted"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body text-fg">{agent.name}</span>
                      {agent.description && <span className="block truncate text-caption text-fg-tertiary">{agent.description}</span>}
                    </span>
                    <Check className={cn('size-4 shrink-0 text-fg', !on && 'opacity-0')} strokeWidth={1.75} aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {!every && chosen.size === 0 && <p className="mt-2 text-caption text-fg-tertiary">None ticked: the orchestrator works alone.</p>}
      </Group>
      <Group title="Limits">
        <div className="grid max-w-[480px] grid-cols-2 gap-4">
          <Field id="workflow-turns" label="Turn limit" hint="Subagent turns, 1 to 100." aside="Optional">
            <Input
              id="workflow-turns"
              inputMode="numeric"
              className="tabular-nums"
              value={fields.maxTurns ?? ''}
              placeholder="20"
              onChange={(event) => {
                const value = Number.parseInt(event.target.value, 10);
                setFields({ maxTurns: Number.isNaN(value) ? null : Math.min(100, Math.max(1, value)) });
              }}
            />
          </Field>
          <OrchestratorModel />
        </div>
      </Group>
    </>
  );
}

/**
 * The orchestrator does general work, so it runs on this suite's pick for general (or all) work, else yours in
 * Settings → Models, else Automatic. There's no pick per workflow (M6b's targets are subagents).
 */
function OrchestratorModel() {
  const { suite } = useEditor();
  const { models } = useModels();
  const agents = useAgentList();
  const { text, pinned } = roleModelText('general', models, agents, suite.settings);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-label text-fg">Orchestrator’s model</span>
      <p className="flex h-8 min-w-0 items-center truncate text-body text-fg" title={text}>
        {pinned || text.startsWith('Automatic') ? text : `Automatic (${text})`}
      </p>
      <p className="text-caption text-fg-tertiary">{roleInfo.general.label}. Pick it in this suite’s Settings → Models.</p>
    </div>
  );
}

function DeleteWorkflow({ workflow }: { workflow: WorkflowInfo }) {
  const { save } = useEditor();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (workflow.id === DEFAULT_WORKFLOW) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0} className="shrink-0">
            <Button variant="ghost" size="sm" disabled>
              <Trash2 strokeWidth={1.75} aria-hidden />
              Delete
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" align="end" className="max-w-64">
          The default workflow is the suite’s SOP (AGENTS.md), so it can’t be deleted.
        </TooltipContent>
      </Tooltip>
    );
  }
  const remove = async () => {
    setBusy(true);
    setError(null);
    const result = await save([{ op: 'workflow.remove', id: workflow.id }]);
    setBusy(false);
    if (result.status === 'applied' || result.status === 'cancelled') setOpen(false);
    if (result.status === 'refused') setError(refusalText(result.problems));
    if (result.status === 'failed') setError(result.error);
  };
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setError(null);
      }}
    >
      <Button variant="ghost" size="sm" className="shrink-0" onClick={() => setOpen(true)}>
        <Trash2 strokeWidth={1.75} aria-hidden />
        Delete
      </Button>
      <AlertDialogContent>
        <AlertDialogTitle>Delete “{workflow.title}”?</AlertDialogTitle>
        <AlertDialogDescription>
          It goes from suite.yaml. Schedules that run it stop until you point them at another workflow. You can undo this from Changes.
        </AlertDialogDescription>
        {error && (
          <Notice tone="failed" className="mt-3">
            {error}
          </Notice>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <AlertDialogCancel asChild>
            <Button>Keep it</Button>
          </AlertDialogCancel>
          <LoadingButton loading={busy} className={destructive} onClick={() => void remove()}>
            Delete workflow
          </LoadingButton>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Names a new workflow. It opens as a draft; nothing is written until Save. */
function NewWorkflow({ state, taken, onClose, onCreate }: { state: { instant: boolean } | null; taken: string[]; onClose: () => void; onCreate: (draft: Draft) => void }) {
  const [title, setTitle] = useState('');
  const [id, setId] = useState('');
  const [idEdited, setIdEdited] = useState(false);
  const [tried, setTried] = useState(false);
  const shownId = idEdited ? id : workflowId(title || 'workflow', taken);
  const idProblem = !WORKFLOW_ID.test(shownId) ? 'Lowercase letters, digits and -, starting with a letter.' : taken.includes(shownId) ? 'Another workflow has this id.' : null;
  const titleProblem = title.trim() ? null : 'Give it a title.';

  const create = () => {
    setTried(true);
    if (idProblem || titleProblem) return;
    onCreate({
      id: shownId,
      fields: { title: title.trim(), description: '', inputs: [], instructions: '', agents: null, maxTurns: 20, tier: null },
    });
    setTitle('');
    setId('');
    setIdEdited(false);
    setTried(false);
  };

  return (
    <Dialog open={state !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent instant={state?.instant} className="p-6">
        <DialogTitle>New workflow</DialogTitle>
        <DialogDescription className="mt-1">It opens as a draft. Write its instructions, then save.</DialogDescription>
        <form
          className="mt-5 flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            create();
          }}
        >
          <Field id="new-workflow-title" label="Title" error={tried ? titleProblem : null}>
            <Input id="new-workflow-title" autoFocus value={title} maxLength={TITLE_MAX} invalid={tried && titleProblem !== null} onChange={(event) => setTitle(event.target.value)} placeholder="Pitch a backlink" />
          </Field>
          <Field id="new-workflow-id" label="Id" hint="Schedules and the chat call it by this." error={tried ? idProblem : null}>
            <Input
              id="new-workflow-id"
              className="font-mono"
              value={shownId}
              invalid={tried && idProblem !== null}
              onChange={(event) => {
                setIdEdited(true);
                setId(event.target.value.trim());
              }}
            />
          </Field>
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Create draft
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
