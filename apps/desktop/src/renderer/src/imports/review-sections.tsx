import type { ActionInfo, ImportReview, InputField, KeyInfo, KeyUse, ReviewFile, ReviewMcpNeed, ReviewOutsideFile, ReviewScript } from '@halfdesk/types';
import { ArrowRight, Check, ChevronRight, FileText, Link2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Badge, cn, formatBytes, formatCount, StatusDot, Switch } from '@halfdesk/ui';
import { allNames, suiteNames, usesOf } from '@/environment/key-uses';
import { call } from '@/lib/data';
import { formatPrice, gateKindLabel } from '@/suites/describe';
import { addByHand, fieldTypeLabel, scriptKindLabel } from './describe';

/**
 * The review's sections, each shown only when it has something to say. Rows, not cards: a quiet list per section,
 * with the risky lines (hooks, programs that run on this computer, clashes) marked by the waiting dot.
 */

const FILES_SHOWN = 8;
/** A long list folds to its first few, unless that would hide only one or two. */
const folds = (count: number) => count > FILES_SHOWN + 2;

export function Section({ id, title, count, hint, children }: { id: string; title: string; count?: number; hint?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={`review-${id}`} className="mt-10 min-w-0">
      <h2 id={`review-${id}`} tabIndex={-1} className="flex scroll-mt-5 items-baseline gap-2 text-title-sm text-fg outline-none">
        {title}
        {count !== undefined && <span className="text-caption font-normal text-fg-tertiary tabular-nums">{formatCount(count)}</span>}
      </h2>
      {hint && <p className="mt-0.5 max-w-[640px] text-caption text-fg-secondary">{hint}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Rows({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="border-t border-border">
      {children}
    </ul>
  );
}

function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <li className={cn('min-w-0 border-b border-border py-3', className)}>{children}</li>;
}

function Mono({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('font-mono text-mono text-fg [overflow-wrap:anywhere]', className)}>{children}</span>;
}

/** A line that needs the reviewer's eye: the waiting dot, then the words. */
function Attention({ children }: { children: ReactNode }) {
  return (
    <p className="mt-1 flex items-center gap-2 text-caption text-fg">
      <StatusDot tone="waiting" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </p>
  );
}

function FoundIn({ files }: { files: string[] }) {
  if (files.length === 0) return null;
  return (
    <p className="mt-1 text-caption text-fg-tertiary [overflow-wrap:anywhere]">
      Found in <span className="font-mono">{files.join(', ')}</span>
    </p>
  );
}

/**
 * The exact command, as code. Long ones fold to six lines with a way to read them whole; nothing is cut from the
 * text itself, so selecting and copying always gets all of it.
 */
export function Command({ text, muted }: { text: string; muted?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const el = box.current;
    if (el && !open) setOverflows(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);

  return (
    <div className="mt-2 min-w-0">
      <pre
        className={cn(
          'rounded-sm border border-border bg-bg-subtle px-2.5 py-1.5 font-mono text-mono whitespace-pre-wrap select-text [overflow-wrap:anywhere]',
          muted ? 'text-fg-secondary' : 'text-fg',
        )}
      >
        {/* Folded to exactly six 20px lines inside the padding, so no half line peeks out. */}
        <div ref={box} className={cn(!open && 'max-h-30 overflow-hidden')}>
          {text || <span className="font-sans text-caption text-fg-tertiary">No command given</span>}
        </div>
      </pre>
      {(overflows || open) && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="mt-1 text-caption text-fg-secondary underline underline-offset-2 hover:text-fg"
        >
          {open ? 'Show less' : 'Show the whole command'}
        </button>
      )}
    </div>
  );
}

// ---- Sections ----

export function ChangesSection({ merge }: { merge: NonNullable<ImportReview['merge']> }) {
  const groups: Array<{ label: string; paths: string[] }> = [
    { label: 'Changed in the source, applied', paths: merge.updated },
    { label: 'Added', paths: merge.added },
    { label: 'Removed', paths: merge.removed },
  ];
  return (
    <Section id="changes" title="What changed" hint="Your edits since the last import stay. The source’s changes land where you didn’t edit.">
      <Rows label="Changes">
        {merge.clashes.map((path) => (
          <Row key={`clash-${path}`}>
            <Mono>{path}</Mono>
            <Attention>Changed here and in the source. Your version is kept.</Attention>
          </Row>
        ))}
        {groups.map(
          (group) =>
            group.paths.length > 0 && (
              <Row key={group.label}>
                <p className="text-caption text-fg-secondary">
                  {group.label} <span className="text-fg-tertiary tabular-nums">{formatCount(group.paths.length)}</span>
                </p>
                <PathList paths={group.paths} />
              </Row>
            ),
        )}
      </Rows>
    </Section>
  );
}

function PathList({ paths }: { paths: string[] }) {
  const [all, setAll] = useState(false);
  const shown = all || !folds(paths.length) ? paths : paths.slice(0, FILES_SHOWN);
  return (
    <>
      <ul className="mt-1 flex flex-col gap-0.5">
        {shown.map((path) => (
          <li key={path} className="font-mono text-mono text-fg [overflow-wrap:anywhere]">
            {path}
          </li>
        ))}
      </ul>
      {folds(paths.length) && (
        <button type="button" onClick={() => setAll(!all)} className="mt-1 text-caption text-fg-secondary underline underline-offset-2 hover:text-fg">
          {all ? 'Show fewer' : `Show all ${formatCount(paths.length)}`}
        </button>
      )}
    </>
  );
}

/** Which of the source's files the default workflow follows: the suite keeps its text in AGENTS.md. Nothing without one. */
function sopHint(file: string | null | undefined): string {
  if (!file) return '';
  return file === 'AGENTS.md' ? ' The default one follows AGENTS.md.' : ` The default one follows the instructions from ${file}, kept in AGENTS.md.`;
}

/** The workflows (saved tasks), each with the subagents it may use. Without any, the agents an orchestrator would lead. */
export function WorkflowsSection({ review }: { review: ImportReview }) {
  if (review.workflows.length === 0) {
    return (
      <Section id="workflows" title="Agents" hint="An orchestrator leads these agents as it sees fit, through the app.">
        {review.agents.length > 0 && (
          <Rows label="Agents">
            {review.agents.map((agent) => (
              <Row key={agent.name}>
                <Mono>{agent.name}</Mono>
                {agent.description && <p className="text-caption text-fg-secondary [overflow-wrap:anywhere]">{agent.description}</p>}
              </Row>
            ))}
          </Rows>
        )}
      </Section>
    );
  }
  return (
    <Section id="workflows" title="Workflows" count={review.workflows.length} hint={`Each runs with an orchestrator that hands work to the subagents it may use.${sopHint(review.sopFrom)}`}>
      <Rows label="Workflows">
        {review.workflows.map((workflow) => (
          <Row key={workflow.id}>
            <div className="flex min-w-0 items-baseline justify-between gap-4">
              <span dir="auto" className="min-w-0 text-body font-medium text-fg [overflow-wrap:anywhere]">
                {workflow.title}
              </span>
              <span className="shrink-0 font-mono text-caption text-fg-tertiary">{workflow.id}</span>
            </div>
            <p className="mt-0.5 text-caption text-fg-tertiary [overflow-wrap:anywhere]">
              {workflow.agents.length > 0 ? <span className="font-mono">{workflow.agents.join(', ')}</span> : 'Every subagent'}
            </p>
          </Row>
        ))}
      </Rows>
    </Section>
  );
}

function scriptLine(script: ReviewScript): ReactNode {
  if (script.kind === 'hook') {
    // Hooks run on Claude Code and Codex at run time; OpenCode and Antigravity don't run them (M4 runtime spike).
    return <Attention>Runs on {script.when ?? 'an agent event'} without asking, in every mode · Claude Code and Codex only</Attention>;
  }
  if (script.kind === 'mcpCommand') return <Attention>Starts on this computer when an agent uses the server</Attention>;
  if (script.kind === 'plugin') return <Attention>The agent loads and runs it without asking, in every mode</Attention>;
  if (script.kind === 'inlineShell') {
    return <p className="mt-1 text-caption text-fg-secondary">Runs when an agent uses the command or skill it’s in.</p>;
  }
  if (script.action) {
    return (
      <p className="mt-1 text-caption text-fg-secondary">
        Runs as the <Mono>{script.action}</Mono> action, with the suite’s keys and gates.
      </p>
    );
  }
  if (script.kind === 'bin') return <p className="mt-1 text-caption text-fg-secondary">On every agent’s PATH. An agent can run it; in Manual it asks first.</p>;
  if (script.kind === 'shellStep') return <p className="mt-1 text-caption text-fg-secondary">A shell command the source workflow runs.</p>;
  return <p className="mt-1 text-caption text-fg-secondary">An agent can run it; in Manual it asks first.</p>;
}

export function ScriptsSection({ scripts, made, onMake }: { scripts: ReviewScript[]; made: Set<string>; onMake: (path: string, on: boolean) => void }) {
  const hooks = scripts.filter((s) => s.kind === 'hook').length;
  const offers = scripts.filter((s) => s.newAction).length;
  return (
    <Section
      id="scripts"
      title="Scripts and hooks"
      count={scripts.length}
      hint={`Everything in it that runs a program, found by reading the files. None of it ran during the import.${hooks > 0 ? ' Hooks run on their own, whatever the mode.' : ''}${offers > 0 ? ' A script made into an action runs with the suite’s keys and gates.' : ''}`}
    >
      <Rows label="Scripts and hooks">
        {scripts.map((script, index) => {
          const offer = script.kept ? (script.newAction ?? null) : null;
          const on = offer !== null && made.has(script.path);
          return (
            <Row key={`${script.path}-${index}`}>
              <div className="flex min-w-0 items-start gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                    <Mono className="min-w-0">{script.path}</Mono>
                    <span className="text-caption text-fg-tertiary">{scriptKindLabel(script.kind)}</span>
                    {(!script.declared || !script.kept || (offer && !on)) && (
                      <span className="ml-auto flex shrink-0 gap-1.5">
                        {offer && !on && <Badge>No action</Badge>}
                        {!script.declared && <Badge>Found, not declared</Badge>}
                        {!script.kept && <Badge>Left out</Badge>}
                      </span>
                    )}
                  </div>
                  {!script.kept ? (
                    <p className="mt-1 text-caption text-fg-secondary">Not copied into the suite, so it can’t run.</p>
                  ) : offer ? (
                    <p className="mt-1 text-caption text-fg-secondary [overflow-wrap:anywhere]">
                      {on ? (
                        <>
                          Becomes the <Mono>{offer.name}</Mono> action · {offer.gate ? `${gateKindLabel(offer.gate)}, so it waits for your approval` : 'Runs without asking'}
                        </>
                      ) : (
                        'A script without an action: an agent runs it directly, without the suite’s keys or gates.'
                      )}
                    </p>
                  ) : (
                    scriptLine(script)
                  )}
                  <Command text={script.runs} muted={!script.kept} />
                </div>
                {offer && <MakeAction label={`Make an action of ${script.path}`} on={on} onChange={(next) => onMake(script.path, next)} />}
              </div>
            </Row>
          );
        })}
      </Rows>
    </Section>
  );
}

/** "Make an action": a switch with its state in words beside it, like the review's other switches. */
function MakeAction({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <span className="flex shrink-0 items-center gap-2">
      <span aria-hidden className="text-caption text-fg-tertiary">
        {on ? 'Action' : 'Make an action'}
      </span>
      <Switch aria-label={label} checked={on} onCheckedChange={onChange} />
    </span>
  );
}

/** `updateOf`: the suite an update changes, which doesn't count as another user of its own keys. */
export function KeysSection({ keys, updateOf }: { keys: ImportReview['keys']; updateOf: string | null }) {
  // The keychain as it is now, for which suites already use each key. Without it the rows just say less.
  const [saved, setSaved] = useState<KeyInfo[]>([]);
  useEffect(() => {
    let live = true;
    call('keys.list', {}).then(
      (list) => live && setSaved(list),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);

  return (
    <Section id="keys" title="Keys" count={keys.length} hint="Each agent gets these as environment variables, from your keychain. Values are never written to the suite.">
      <Rows label="Keys">
        {keys.map((key) => (
          <Row key={key.name}>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
              <Mono>{key.name}</Mono>
              {key.title !== key.name && <span className="text-body text-fg-secondary [overflow-wrap:anywhere]">{key.title}</span>}
              <span className="ml-auto flex shrink-0 items-baseline gap-2">
                {!key.declared && <Badge>Found, not declared</Badge>}
                <span className="text-caption text-fg-tertiary">{key.required ? 'Required' : 'Optional'}</span>
              </span>
            </div>
            {key.description && (
              <p dir="auto" className="mt-0.5 text-caption text-fg-secondary [overflow-wrap:anywhere]">
                {key.description}
              </p>
            )}
            <KeyState stored={key.stored} uses={usesOf(saved.find((item) => item.name === key.name), updateOf)} anySaved={saved.length > 0} />
            <FoundIn files={key.foundIn} />
          </Row>
        ))}
      </Rows>
    </Section>
  );
}

function KeyState({ stored, uses, anySaved }: { stored: boolean; uses: KeyUse[]; anySaved: boolean }) {
  if (!stored) {
    return (
      <p className="mt-1 text-caption text-fg-secondary">
        {anySaved ? 'Not in your keychain under this name. In Setup, link one of your saved keys or add a new one.' : 'Not in your keychain yet. You’ll add it in Setup.'}
      </p>
    );
  }
  return (
    <p className="mt-1 flex items-start gap-1.5 text-caption text-fg-secondary">
      <Check className="mt-px size-3.5 shrink-0 text-status-running" strokeWidth={2} aria-hidden />
      <span className="min-w-0 [overflow-wrap:anywhere]" title={uses.length > 0 ? allNames(uses) : undefined}>
        In your keychain{uses.length > 0 && `, also used by ${suiteNames(uses)}`}. You’ll confirm it in Setup.
      </span>
    </p>
  );
}

export function DomainsSection({ domains }: { domains: ImportReview['domains'] }) {
  return (
    <Section id="domains" title="Domains" count={domains.length} hint="Where it says it connects. Shown for your review; the agents’ own network rules still apply.">
      <Rows label="Domains">
        {domains.map((domain) => (
          <Row key={domain.host}>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
              <Mono>{domain.host}</Mono>
              {domain.why && <span className="text-caption text-fg-secondary [overflow-wrap:anywhere]">{domain.why}</span>}
            </div>
            <FoundIn files={domain.foundIn} />
          </Row>
        ))}
      </Rows>
    </Section>
  );
}

/** M10: `browser:`: the agents drive the person's own browser (Chrome, Edge or Brave), signed in as them. */
export function BrowserSection({ browser }: { browser: NonNullable<ImportReview['browser']> }) {
  return (
    <Section id="browser" title="Your browser" hint="It works in your own browser (Chrome, Edge or Brave), with your logins, cookies and extensions. You connect the browser once, after adding it.">
      <Rows label="Browser">
        <Row>
          <p className="text-body text-fg">Uses your browser, with your logins</p>
          {browser.why && <p className="mt-0.5 text-caption text-fg-secondary [overflow-wrap:anywhere]">{browser.why}</p>}
          <Attention>
            Agents open pages, click, type, fill forms and upload files in their own tab group{browser.vision ? ', and click at a position on the page' : ''}. Nothing asks per
            click: sending, buying, publishing and deleting go through its gates.
          </Attention>
        </Row>
      </Rows>
    </Section>
  );
}

export function ActionsSection({ actions }: { actions: ActionInfo[] }) {
  return (
    <Section id="actions" title="Actions" count={actions.length} hint="Declared work that runs without a model. A gated one waits for your approval before it runs.">
      <Rows label="Actions">
        {actions.map((action) => (
          <Row key={action.name}>
            <div className="flex min-w-0 items-baseline justify-between gap-4">
              <Mono>{action.name}</Mono>
              {action.gate?.cost && <span className="shrink-0 text-body text-fg tabular-nums">{formatPrice(action.gate.cost)}</span>}
            </div>
            <p className="mt-0.5 text-caption text-fg-secondary [overflow-wrap:anywhere]">
              {action.gate ? gateKindLabel(action.gate.kind) : 'Runs without asking'}
              {action.gate?.label?.trim() && (
                <>
                  {' '}
                  · “<bdi>{action.gate.label.trim()}</bdi>”
                </>
              )}
            </p>
          </Row>
        ))}
      </Rows>
    </Section>
  );
}

/**
 * The suite's own servers (its `.mcp.json`). One that no MCP need covers has its keep switch here; one a need covers
 * is kept or left out from that need's row, so each server has one switch on the page.
 */
export function McpSection({
  servers,
  needs = [],
  leftOut,
  onKeep,
}: {
  servers: ImportReview['mcpServers'];
  needs?: ReviewMcpNeed[];
  leftOut: Set<string>;
  onKeep: (name: string, keep: boolean) => void;
}) {
  const covered = new Set(needs.filter((need) => need.metBy === 'bundled').map((need) => need.name));
  return (
    <Section id="mcp" title="Its own MCP servers" count={servers.length} hint="Servers in the suite’s own .mcp.json. A server that runs on this computer starts when an agent uses it.">
      <Rows label="Its own MCP servers">
        {servers.map((server) => (
          <Row key={server.name}>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <Mono className={cn('transition-opacity duration-180 ease-out', leftOut.has(server.name) && 'opacity-60')}>{server.name}</Mono>
              <span className="text-caption text-fg-tertiary">{server.type === 'http' ? 'Remote' : 'Local program'}</span>
              {covered.has(server.name) ? (
                leftOut.has(server.name) && <Badge className="ml-auto">Left out</Badge>
              ) : (
                <Keep className="ml-auto" label={`Keep the server ${server.name}`} on={!leftOut.has(server.name)} onChange={(keep) => onKeep(server.name, keep)} />
              )}
            </div>
            {server.type === 'http' ? (
              <p className="mt-1 text-caption text-fg-secondary [overflow-wrap:anywhere]">
                Connects to <span className="font-mono text-fg">{server.target}</span>
              </p>
            ) : (
              <>
                <Attention>Runs on this computer:</Attention>
                <Command text={server.target} />
              </>
            )}
            {server.keys.length > 0 && (
              <p className="mt-1 text-caption text-fg-tertiary [overflow-wrap:anywhere]">
                Uses <span className="font-mono">{server.keys.join(', ')}</span>
              </p>
            )}
          </Row>
        ))}
      </Rows>
    </Section>
  );
}

export function RequirementsSection({ requirements }: { requirements: ImportReview['requirements'] }) {
  const gpu = requirements.gpu === 'required' ? 'Needs a GPU.' : requirements.gpu === 'helps' ? 'Runs faster with a GPU.' : null;
  return (
    <Section id="requirements" title="Requirements">
      <dl className="flex flex-col gap-2 text-body">
        {requirements.tools.length > 0 && (
          <div className="flex min-w-0 gap-3">
            <dt className="w-24 shrink-0 text-fg-secondary">Tools</dt>
            <dd className="min-w-0 font-mono text-mono text-fg [overflow-wrap:anywhere]">{requirements.tools.join(', ')}</dd>
          </div>
        )}
        {gpu && (
          <div className="flex min-w-0 gap-3">
            <dt className="w-24 shrink-0 text-fg-secondary">GPU</dt>
            <dd className="min-w-0 text-fg">{gpu}</dd>
          </div>
        )}
        {requirements.notes && (
          <div className="flex min-w-0 gap-3">
            <dt className="w-24 shrink-0 text-fg-secondary">Notes</dt>
            <dd className="min-w-0 text-fg [overflow-wrap:anywhere]">{requirements.notes}</dd>
          </div>
        )}
      </dl>
    </Section>
  );
}

export function SkillsSection({ skills }: { skills: ImportReview['skills'] }) {
  return (
    <Section id="skills" title="Skills" count={skills.length} hint="Listed in every agent’s prompt, so any agent can read them.">
      <Rows label="Skills">
        {skills.map((skill) => (
          <Row key={skill.path}>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
              <span className="text-body font-medium text-fg [overflow-wrap:anywhere]">{skill.name}</span>
              <span className="font-mono text-caption text-fg-tertiary [overflow-wrap:anywhere]">{skill.path}</span>
            </div>
            {skill.description && (
              <p dir="auto" className="mt-0.5 text-caption text-fg-secondary [overflow-wrap:anywhere]">
                {skill.description}
              </p>
            )}
          </Row>
        ))}
      </Rows>
    </Section>
  );
}

function FieldRows({ label, fields }: { label: string; fields: InputField[] }) {
  return (
    <Rows label={label}>
      {fields.map((field) => (
        <Row key={field.id}>
          <div className="flex min-w-0 items-baseline justify-between gap-4">
            <span dir="auto" className="min-w-0 text-body text-fg [overflow-wrap:anywhere]">
              {field.title}
            </span>
            <span className="shrink-0 text-caption text-fg-tertiary">{field.required ? 'Required' : 'Optional'}</span>
          </div>
          <p className="mt-0.5 text-caption text-fg-secondary [overflow-wrap:anywhere]">
            {fieldTypeLabel(field)}
            {field.default !== null && field.default !== '' && (
              <>
                {' '}
                · starts as {typeof field.default === 'boolean' ? (field.default ? 'on' : 'off') : String(field.default)}
              </>
            )}
          </p>
          {field.description && (
            <p dir="auto" className="mt-0.5 text-caption text-fg-tertiary [overflow-wrap:anywhere]">
              {field.description}
            </p>
          )}
        </Row>
      ))}
    </Rows>
  );
}

export function SetupSection({ review }: { review: ImportReview }) {
  return (
    <Section id="setup" title="Setup" count={review.setup.length} hint="Asked once, after you add it. Every agent sees the answers.">
      <FieldRows label="Setup fields" fields={review.setup} />
    </Section>
  );
}

export function InputsSection({ inputs }: { inputs: InputField[] }) {
  return (
    <Section id="inputs" title="Asked on each run" count={inputs.length}>
      <FieldRows label="Run inputs" fields={inputs} />
    </Section>
  );
}

const fileGroups: Array<{ kind: ReviewFile['kind']; label: string }> = [
  { kind: 'suite', label: 'Suite' },
  { kind: 'agent', label: 'Agents' },
  { kind: 'copied', label: 'Copied from the source' },
  { kind: 'generated', label: 'Made for each agent' },
];

export function FilesSection({ files, onOpen }: { files: ReviewFile[]; onOpen: (path: string, instant: boolean) => void }) {
  return (
    <Section id="files" title="Files" count={files.length} hint="What the suite folder will hold. Open any of them to read it.">
      <div className="flex flex-col gap-5">
        {fileGroups.map(({ kind, label }) => {
          const group = files.filter((file) => file.kind === kind);
          return group.length > 0 && <FileGroup key={kind} label={label} files={group} onOpen={onOpen} />;
        })}
      </div>
    </Section>
  );
}

function FileGroup({ label, files, onOpen }: { label: string; files: ReviewFile[]; onOpen: (path: string, instant: boolean) => void }) {
  const [all, setAll] = useState(false);
  const shown = all || !folds(files.length) ? files : files.slice(0, FILES_SHOWN);
  return (
    <div className="min-w-0">
      <h3 className="mb-1 text-label text-fg-secondary">
        {label} <span className="font-normal text-fg-tertiary tabular-nums">{formatCount(files.length)}</span>
      </h3>
      <ul aria-label={label} className="flex flex-col">
        {shown.map((file) => (
          <li key={file.path}>
            <button
              type="button"
              onClick={(event) => onOpen(file.path, event.detail === 0)}
              className="-mx-2 flex h-8 w-[calc(100%+16px)] min-w-0 items-center gap-2 rounded-sm px-2 text-left transition-colors duration-120 ease-out hover:bg-bg-muted"
            >
              <FileText className="size-4 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
              <span className="min-w-0 flex-1 truncate font-mono text-mono text-fg" title={file.path}>
                {file.path}
              </span>
              <span className="shrink-0 text-caption text-fg-tertiary tabular-nums">{formatBytes(file.bytes)}</span>
              <ChevronRight className="size-4 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {folds(files.length) && (
        <button type="button" onClick={() => setAll(!all)} className="mt-1 text-caption text-fg-secondary underline underline-offset-2 hover:text-fg">
          {all ? 'Show fewer' : `Show all ${formatCount(files.length)}`}
        </button>
      )}
    </div>
  );
}

/**
 * Everything that didn't come into the suite, grouped by why: secrets replaced by a reference, then each reason the
 * importer gave (ignored by .gitignore, the safety filter, replaced by the suite's own file, agent config that's
 * regenerated), and outside files switched off above.
 */
export function LeftOutSection({ review, switchedOff = [] }: { review: ImportReview; switchedOff?: ReviewOutsideFile[] }) {
  const byReason = new Map<string, string[]>();
  for (const file of review.skipped) byReason.set(file.reason, [...(byReason.get(file.reason) ?? []), file.path]);
  if (switchedOff.length > 0) byReason.set('From outside the folder, switched off above', switchedOff.map((file) => file.from));
  const count = review.secretsRemoved.length + review.skipped.length + switchedOff.length;
  return (
    <Section id="left-out" title="Left out" count={count} hint="What didn’t come into the suite, and why. Secrets are never copied.">
      <Rows label="Left out">
        {review.secretsRemoved.length > 0 && (
          <Row>
            <p className="text-body text-fg">
              A secret replaced by a reference <span className="text-caption text-fg-tertiary tabular-nums">{formatCount(review.secretsRemoved.length)}</span>
            </p>
            <p className="mt-0.5 text-caption text-fg-secondary">The file is in the suite; the value isn’t. Agents get the key from your keychain instead.</p>
            <SecretList secrets={review.secretsRemoved} />
          </Row>
        )}
        {[...byReason.entries()].map(([reason, paths]) => (
          <Row key={reason}>
            <p className="text-body text-fg [overflow-wrap:anywhere]">
              {reason} <span className="text-caption text-fg-tertiary tabular-nums">{formatCount(paths.length)}</span>
            </p>
            <PathList paths={paths} />
          </Row>
        ))}
      </Rows>
    </Section>
  );
}

function SecretList({ secrets }: { secrets: ImportReview['secretsRemoved'] }) {
  const [all, setAll] = useState(false);
  const shown = all || !folds(secrets.length) ? secrets : secrets.slice(0, FILES_SHOWN);
  return (
    <>
      <ul className="mt-1 flex flex-col gap-0.5">
        {shown.map((secret, index) => (
          <li key={`${secret.path}-${index}`} className="text-caption text-fg-secondary [overflow-wrap:anywhere]">
            <span className="font-mono text-mono text-fg">{secret.path}</span> now reads <span className="font-mono text-fg">{`\${${secret.name}}`}</span>
          </li>
        ))}
      </ul>
      {folds(secrets.length) && (
        <button type="button" onClick={() => setAll(!all)} className="mt-1 text-caption text-fg-secondary underline underline-offset-2 hover:text-fg">
          {all ? 'Show fewer' : `Show all ${formatCount(secrets.length)}`}
        </button>
      )}
    </>
  );
}

/** A switch with its state in words beside it, so the row reads without looking at the thumb. */
function Keep({ label, on, onChange, className }: { label: string; on: boolean; onChange: (on: boolean) => void; className?: string }) {
  return (
    <span className={cn('flex shrink-0 items-center gap-2', className)}>
      <span aria-hidden className="text-caption text-fg-tertiary">
        {on ? 'Included' : 'Left out'}
      </span>
      <Switch aria-label={label} checked={on} onCheckedChange={onChange} />
    </span>
  );
}

const outsideKinds: Record<ReviewOutsideFile['kind'], string> = {
  file: 'File',
  skill: 'Skill folder',
  package: 'Package file',
};

/**
 * Files the steps use from outside the imported folder (decision 2): each lands at `to`, and the instructions point
 * there. Each has a switch, on by default; Accept sends the ones still on. A file that builds paths from its own
 * location carries a note with the waiting dot, as risky rows do.
 */
export function OutsideSection({
  files,
  included,
  onInclude,
}: {
  files: ReviewOutsideFile[];
  included: Set<string>;
  onInclude: (to: string, include: boolean) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all || !folds(files.length) ? files : files.slice(0, FILES_SHOWN);
  const bytes = files.filter((file) => included.has(file.to)).reduce((sum, file) => sum + file.bytes, 0);
  return (
    <Section
      id="outside"
      title="From outside the folder"
      count={files.length}
      hint={`The agents use these, and they sit above the folder you picked. Each is copied in at the path shown, and the instructions are changed to use it: ${formatBytes(bytes)} in all.`}
    >
      <Rows label="From outside the folder">
        {shown.map((file) => {
          const on = included.has(file.to);
          return (
            <Row key={file.to}>
              <div className="flex min-w-0 items-start gap-4">
                <div className={cn('min-w-0 flex-1 transition-opacity duration-180 ease-out', !on && 'opacity-60')}>
                  {/* The arrow stays with where the file lands, so a long path never leaves it alone on a line. */}
                  <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                    <Mono className="text-fg-secondary">{file.from}</Mono>
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <ArrowRight className="mr-1.5 inline size-3.5 -translate-y-px text-fg-tertiary" strokeWidth={1.75} aria-label="lands at" />
                      <Mono>{file.to}</Mono>
                    </span>
                  </p>
                  <p className="mt-0.5 text-caption text-fg-tertiary tabular-nums">
                    {outsideKinds[file.kind]} · {formatBytes(file.bytes)}
                  </p>
                </div>
                <Keep label={`Include ${file.to}`} on={on} onChange={(next) => onInclude(file.to, next)} />
              </div>
              {file.referencedIn.length > 0 ? (
                <p className="mt-1 text-caption text-fg-secondary [overflow-wrap:anywhere]" title={file.referencedIn.length > 3 ? file.referencedIn.join('\n') : undefined}>
                  Used by <span className="font-mono">{file.referencedIn.slice(0, 3).join(', ')}</span>
                  {file.referencedIn.length > 3 && ` and ${formatCount(file.referencedIn.length - 3)} more`}
                </p>
              ) : (
                file.kind === 'package' && <p className="mt-1 text-caption text-fg-secondary">Comes with the script beside it, so its imports resolve.</p>
              )}
              {file.note && <Attention>{file.note}</Attention>}
              {!on && <p className="appear mt-1 text-caption text-fg-secondary">Left out. If an agent needs it, Connect offers Include from source.</p>}
            </Row>
          );
        })}
      </Rows>
      {folds(files.length) && (
        <button type="button" onClick={() => setAll(!all)} className="mt-2 text-caption text-fg-secondary underline underline-offset-2 hover:text-fg">
          {all ? 'Show fewer' : `Show all ${formatCount(files.length)}`}
        </button>
      )}
    </Section>
  );
}

/**
 * The MCP servers the steps use, and how each will be met: the suite's own server, one already in Halfdesk, an
 * entry in the project above the folder (added to Halfdesk on accept, names and slots only), or connected after it's
 * added. Never a value. A need met by the suite's own server has its keep switch here.
 */
export function McpNeedsSection({
  needs,
  servers,
  leftOut,
  onKeep,
}: {
  needs: ReviewMcpNeed[];
  servers: ImportReview['mcpServers'];
  leftOut: Set<string>;
  onKeep: (name: string, keep: boolean) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all || !folds(needs.length) ? needs : needs.slice(0, FILES_SHOWN);
  return (
    <Section
      id="mcp-needs"
      title="MCP servers it uses"
      count={needs.length}
      hint="Found in its agents. Once it’s added, Connect links, signs in to or adds each one before the first run. No values are shown here."
    >
      <Rows label="MCP servers it uses">
        {shown.map((need) => (
          <Row key={need.name}>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
              <span dir="auto" className="min-w-0 text-body font-medium text-fg [overflow-wrap:anywhere]">
                {need.title ?? need.name}
              </span>
              {need.title && need.title.toLowerCase() !== need.name.toLowerCase() && <Mono className="text-caption text-fg-tertiary">{need.name}</Mono>}
              <span className="ml-auto flex shrink-0 items-baseline gap-2">
                {!need.declared && <Badge>Found, not declared</Badge>}
                <span className="text-caption text-fg-tertiary">{need.required ? 'Required' : 'Optional'}</span>
              </span>
            </div>
            {need.why && (
              <p dir="auto" className="mt-0.5 text-caption text-fg-secondary [overflow-wrap:anywhere]">
                {need.why}
              </p>
            )}
            {need.tools.length > 0 && (
              <p className="mt-0.5 text-caption text-fg-tertiary [overflow-wrap:anywhere]">
                Calls <span className="font-mono">{need.tools.join(', ')}</span>
              </p>
            )}
            <MetBy need={need} server={servers.find((server) => server.name === need.name) ?? null} leftOut={leftOut.has(need.name)} onKeep={(keep) => onKeep(need.name, keep)} />
          </Row>
        ))}
      </Rows>
      {folds(needs.length) && (
        <button type="button" onClick={() => setAll(!all)} className="mt-2 text-caption text-fg-secondary underline underline-offset-2 hover:text-fg">
          {all ? 'Show fewer' : `Show all ${formatCount(needs.length)}`}
        </button>
      )}
    </Section>
  );
}

function MetBy({
  need,
  server,
  leftOut,
  onKeep,
}: {
  need: ReviewMcpNeed;
  server: ImportReview['mcpServers'][number] | null;
  leftOut: boolean;
  onKeep: (keep: boolean) => void;
}) {
  if (need.metBy === 'bundled') {
    return (
      <div className="mt-2 flex min-w-0 items-start justify-between gap-4">
        {leftOut ? (
          <p className="min-w-0 text-caption text-fg-secondary [overflow-wrap:anywhere]">
            Left out. {need.required ? 'You’ll connect another server for it in Connect before it can run.' : 'Its agents go without these tools.'}
          </p>
        ) : (
          <p className="flex min-w-0 items-start gap-1.5 text-caption text-fg-secondary [overflow-wrap:anywhere]">
            <Check className="mt-px size-3.5 shrink-0 text-status-running" strokeWidth={2} aria-hidden />
            <span className="min-w-0">
              Met by its own server <span className="font-mono text-fg">{need.name}</span>
              {server && (server.type === 'http' ? ', remote' : ', a program on this computer')}
            </span>
          </p>
        )}
        <Keep label={`Keep the server ${need.name}`} on={!leftOut} onChange={onKeep} />
      </div>
    );
  }
  if (need.metBy === 'shared') {
    return (
      <p className="mt-2 flex min-w-0 items-start gap-1.5 text-caption text-fg-secondary [overflow-wrap:anywhere]">
        <Link2 className="mt-px size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
        <span className="min-w-0">Halfdesk already has a server named {need.name}. You link it in one click once this is added.</span>
      </p>
    );
  }
  const entry = need.sourceEntry;
  if (need.metBy === 'source' && entry) {
    return (
      <div className="mt-2 min-w-0">
        <p className="text-caption text-fg-secondary [overflow-wrap:anywhere]">
          In the project’s <span className="font-mono text-fg">{entry.file}</span>. Added to Halfdesk when you add this, as{' '}
          {entry.type === 'http' ? 'a remote server:' : 'a program on this computer:'}
        </p>
        {entry.type === 'http' ? <p className="mt-1 font-mono text-mono text-fg [overflow-wrap:anywhere]">{entry.target}</p> : <Command text={entry.target} />}
        {entry.slots.length > 0 && (
          <p className="mt-1 text-caption text-fg-tertiary [overflow-wrap:anywhere]">
            Needs <span className="font-mono">{entry.slots.join(', ')}</span>. Their values stay in the project until you import them in Connect.
          </p>
        )}
      </div>
    );
  }
  if (entry && addByHand(need)) {
    return (
      <div className="mt-2 min-w-0">
        <Attention>{entry.reason ? `${entry.reason}, so it isn’t added for you` : 'Add by hand: the project’s entry carries a key in its URL or arguments, so it isn’t added for you'}</Attention>
        <p className="mt-1 text-caption text-fg-tertiary [overflow-wrap:anywhere]">
          In <span className="font-mono">{entry.file}</span>, key hidden: <span className="font-mono text-fg-secondary">{entry.target}</span>. Add it on the Environment
          page, or pick the MCP Registry’s version in Connect.
        </p>
      </div>
    );
  }
  return (
    <p className="mt-2 text-caption text-fg-secondary">
      Not connected yet. In Connect you sign in, paste a key or pick it from the MCP Registry{need.required ? ', before the first run' : ''}.
    </p>
  );
}

/** What a source's own dashboard can do, stated whole (M5). It's a risky row: the waiting dot. */
export const DASHBOARD_RISK =
  'Has a dashboard: code that runs in a sandbox, can use the network, can change any file in this suite (including hooks and scripts that run without asking), and can start runs and approve any of its gates, including paying, publishing, sending and deleting.';

export function DashboardSection() {
  return (
    <Section id="dashboard" title="Dashboard" hint="Once it’s added, the suite opens on this dashboard instead of its chat. The code is in dashboard/, listed under Files.">
      <Rows label="Dashboard">
        <Row>
          <Mono>dashboard/</Mono>
          <p className="mt-1 flex max-w-[640px] items-start gap-2 text-body text-fg">
            <StatusDot tone="waiting" className="mt-1.5" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{DASHBOARD_RISK}</span>
          </p>
        </Row>
      </Rows>
    </Section>
  );
}

export function NotesSection({ notes }: { notes: string[] }) {
  return (
    <Section id="notes" title="Notes" count={notes.length}>
      <Rows label="Notes">
        {notes.map((note, index) => (
          <Row key={index}>
            <p dir="auto" className="max-w-[640px] text-body text-fg [overflow-wrap:anywhere]">
              {note}
            </p>
          </Row>
        ))}
      </Rows>
    </Section>
  );
}
