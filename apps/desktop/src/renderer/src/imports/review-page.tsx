import { AGENT_NAMES, type AgentId, type AgentInfo, type ImportId, type ImportInfo, type ImportReview, type PermissionMode, type SuiteDetail } from '@halfdesk/types';
import { BookOpenText, Check, ChevronLeft, Copy, RotateCcw, ShieldCheck, TriangleAlert } from 'lucide-react';
import { RadioGroup } from 'radix-ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger, Badge, Button, cn, EmptyState, formatCount, formatUsd, Kbd, LoadingButton, Notice, Popover, PopoverContent, PopoverTrigger, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Skeleton, StatusDot, Tooltip, TooltipContent, TooltipTrigger, useInstant } from '@halfdesk/ui';
import { platform } from '@/lib/api';
import { call, errorMessage, listen } from '@/lib/data';
import { formatDuration } from '@/lib/format';
import { useTopBarTitle } from '@/lib/top-bar';
import { useHotkey } from '@/lib/use-hotkey';
import { modeLabel } from '@/suites/describe';
import { importMark, risksOf, shortLabel, sourceKindLabel } from './describe';
import { EffortPicker } from '@/agents/effort-picker';
import { ModelPicker } from '@/agents/model-picker';
import { modelOf, modelOn } from '@/agents/models';
import { FileViewer } from './file-viewer';
import { useImportFlow } from './import-flow';
import { ConnectScreen } from '@/onboarding/connect-screen';
import { isMissing } from '@/onboarding/describe';
import {
  ChangesSection,
  DashboardSection,
  BrowserSection,
  DomainsSection,
  FilesSection,
  InputsSection,
  KeysSection,
  LeftOutSection,
  McpNeedsSection,
  McpSection,
  NotesSection,
  OutsideSection,
  ActionsSection,
  RequirementsSection,
  ScriptsSection,
  SetupSection,
  SkillsSection,
  WorkflowsSection,
} from './review-sections';

const ACCEPT_KEY = platform === 'darwin' ? '⌘ Enter' : 'Ctrl Enter';

/** The modes, with hints short enough for three tiles side by side at the window's smallest size. */
const choices: Array<{ value: PermissionMode; hint: string }> = [
  { value: 'manual', hint: 'Asks before every change and command.' },
  {
    value: 'acceptEdits',
    hint: 'Edits its folder freely; asks before commands.',
  },
  { value: 'auto', hint: 'Runs without asking. Gates still wait.' },
];

/**
 * The review (M4 "the safety screen"): everything a ready import declares, before it joins the app. Anything that
 * runs a program or reads a key is announced at the top and marked where it's listed. The footer holds the decision:
 * the mode (Manual unless the user picks another), Discard, and Add (Ctrl+Enter). Escape goes back and keeps the import.
 */
export function ReviewPage({
  importId,
  onBack,
  onAccepted,
}: {
  importId: ImportId;
  onBack: (instant: boolean) => void;
  onAccepted: (detail: SuiteDetail) => void;
}) {
  const [info, setInfo] = useState<ImportInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Accepted with something missing: Connect takes the page before the suite opens.
  const [connecting, setConnecting] = useState<{ detail: SuiteDetail; instant: boolean } | null>(null);
  const review = info?.status === 'ready' ? info.review : null;

  useEffect(() => {
    let live = true;
    setError(null);
    call('imports.get', { importId }).then(
      (next) => live && setInfo(next),
      (cause: unknown) => live && setError(errorMessage(cause)),
    );
    return () => {
      live = false;
    };
  }, [importId, attempt]);
  // While this page accepts the import, its own "accepted" event mustn't swap the review out before the suite opens.
  const accepting = useRef(false);
  const follow = useCallback((next: ImportInfo) => {
    if (!(accepting.current && next.status === 'accepted')) setInfo(next);
  }, []);
  useFollow(importId, follow);

  const name = info?.review?.name ?? (info ? shortLabel(info) : '');
  // Connect's way back opens the suite, and remembers whether Connect should open in its Setup tab.
  const leaveConnect = useRef<() => void>(() => {});
  const accepted = useCallback(
    async (detail: SuiteDetail, instant: boolean) => {
      const items = await call('suites.requirements', { suiteId: detail.id }).catch(() => null);
      if (items?.some(isMissing)) setConnecting({ detail, instant });
      else onAccepted(detail);
    },
    [onAccepted],
  );
  const title = useMemo(
    () =>
      connecting ? (
        <div className="flex min-w-0 items-center gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="sm" aria-label="Open the suite" className="-ml-2 w-7 shrink-0 px-0" onClick={() => leaveConnect.current()}>
                <ChevronLeft strokeWidth={1.75} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" align="start" className="flex items-center gap-2">
              Open the suite, and finish this later <Kbd variant="inverse">Esc</Kbd>
            </TooltipContent>
          </Tooltip>
          <h1 className="min-w-0 truncate text-body font-medium text-fg" title={connecting.detail.name}>
            {connecting.detail.name}
          </h1>
          <Badge>Connect</Badge>
        </div>
      ) : (
      <div className="flex min-w-0 items-center gap-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Back"
              className="-ml-2 w-7 shrink-0 px-0"
              onClick={(event) => onBack(event.detail === 0)}
            >
              <ChevronLeft strokeWidth={1.75} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start" className="flex items-center gap-2">
            Back, and keep it to review later <Kbd variant="inverse">Esc</Kbd>
          </TooltipContent>
        </Tooltip>
        <h1 className="min-w-0 truncate text-body font-medium text-fg" title={name}>
          {name}
        </h1>
        {info && <Badge>{info.updateOf ? 'Update to review' : 'Import to review'}</Badge>}
      </div>
    ),
    [name, info?.updateOf, onBack, connecting],
  );
  useTopBarTitle(title);
  const escape = useCallback((instant: boolean) => (connecting ? leaveConnect.current() : onBack(instant)), [connecting, onBack]);
  useEscapeBack(escape);

  if (connecting) {
    return (
      <ConnectScreen
        suite={connecting.detail}
        instant={connecting.instant}
        update={info?.updateOf != null}
        leaveRef={leaveConnect}
        onOpen={onAccepted}
      />
    );
  }

  if (!info) {
    return error ? (
      <EmptyState
        icon={TriangleAlert}
        title="Couldn’t open this import"
        action={<Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>}
      >
        {error}
      </EmptyState>
    ) : (
      <ReviewSkeleton />
    );
  }

  if (!review) {
    const mark = importMark(info.status);
    return (
      <div className="flex min-h-full items-center justify-center pb-16">
        <EmptyState
          icon={TriangleAlert}
          title={info.status === 'accepted' ? 'Already added' : 'Nothing to review'}
          action={<Button onClick={() => onBack(false)}>Back</Button>}
        >
          {info.status === 'accepted'
            ? 'This import was accepted, so it’s on your AI Suites list.'
            : info.status === 'discarded'
              ? 'This import was thrown away.'
              : `This import is ${mark.label.toLowerCase()}.`}
        </EmptyState>
      </div>
    );
  }

  return (
    <Review
      info={info}
      review={review}
      onBack={onBack}
      onAccepting={(value) => {
        accepting.current = value;
      }}
      onAccepted={(detail, instant) => void accepted(detail, instant)}
    />
  );
}

/** True when one of your suites already has this name (case aside); false for null or while the list loads. */
function useNameTaken(name: string | null): boolean {
  const [taken, setTaken] = useState(false);
  useEffect(() => {
    setTaken(false);
    if (name === null) return;
    let live = true;
    const wanted = name.trim().toLowerCase();
    call('suites.list', {}).then(
      (suites) => live && setTaken(suites.some((suite) => suite.name.trim().toLowerCase() === wanted)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [name]);
  return taken;
}

/** Keeps the shown import current: a discard from the chat, or a newer review. */
function useFollow(importId: ImportId, onInfo: (info: ImportInfo) => void) {
  useEffect(
    () =>
      listen((event) => {
        if (event.name === 'imports.changed' && event.payload.id === importId) onInfo(event.payload);
      }),
    [importId, onInfo],
  );
}

/** Escape goes back, unless a dialog, menu or field has it. */
function useEscapeBack(onBack: (instant: boolean) => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]')) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) {
        target.blur();
        return;
      }
      onBack(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onBack]);
}

function Review({
  info,
  review,
  onBack,
  onAccepting,
  onAccepted,
}: {
  info: ImportInfo;
  review: ImportReview;
  onBack: (instant: boolean) => void;
  onAccepting: (accepting: boolean) => void;
  onAccepted: (detail: SuiteDetail, instant: boolean) => void;
}) {
  const [viewing, setViewing] = useState<{
    path: string;
    instant: boolean;
  } | null>(null);
  // The page's switches, shared by the sections, the banner and Accept: outside files on, bundled servers left out.
  const [included, setIncluded] = useState<Set<string>>(() => new Set((review.outside ?? []).map((file) => file.to)));
  const [leftOut, setLeftOut] = useState<Set<string>>(() => new Set());
  const include = (to: string, on: boolean) => setIncluded((current) => toggled(current, to, on));
  const keep = (name: string, on: boolean) => setLeftOut((current) => toggled(current, name, !on));
  // Scripts to make into actions at accept ("Make an action").
  const [made, setMade] = useState<Set<string>>(() => new Set());
  const make = (path: string, on: boolean) => setMade((current) => toggled(current, path, on));
  const switchedOff = (review.outside ?? []).filter((file) => !included.has(file.to));
  // An update keeps its suite; a new import with a name already taken adds a second suite of that name.
  const nameTaken = useNameTaken(info.updateOf ? null : review.name);

  return (
    <div className="flex h-full min-h-0 flex-col transition-opacity duration-180 ease-out starting:opacity-0 motion-reduce:duration-120">
      <div className="min-h-0 flex-1 overflow-y-auto" id="review-scroller">
        <article aria-label={`Review of ${review.name}`} className="px-6 pt-5 pb-16">
          <div className="max-w-[760px]">
            <Header info={info} review={review} onBack={onBack} />
            {nameTaken && (
              <Notice icon={Copy} className="mt-4">
                You already have a suite named <span dir="auto">{review.name}</span>. This adds a second one: rename it after adding, or use Update
                from source on the one you have.
              </Notice>
            )}
            {isDsuite(info) && <DsuiteCheck review={review} />}
            <Risks review={review} update={info.updateOf !== null} included={included} leftOut={leftOut} made={made} />

            {review.merge && <ChangesSection merge={review.merge} />}
            <WorkflowsSection review={review} />
            {review.outside && review.outside.length > 0 && <OutsideSection files={review.outside} included={included} onInclude={include} />}
            {review.scripts.length > 0 && <ScriptsSection scripts={review.scripts} made={made} onMake={make} />}
            {review.hasDashboard && <DashboardSection />}
            {review.keys.length > 0 && <KeysSection keys={review.keys} updateOf={info.updateOf} />}
            {review.domains.length > 0 && <DomainsSection domains={review.domains} />}
            {review.browser && <BrowserSection browser={review.browser} />}
            {review.actions.length > 0 && <ActionsSection actions={review.actions} />}
            {review.mcpNeeds && review.mcpNeeds.length > 0 && (
              <McpNeedsSection needs={review.mcpNeeds} servers={review.mcpServers} leftOut={leftOut} onKeep={keep} />
            )}
            {review.mcpServers.length > 0 && <McpSection servers={review.mcpServers} needs={review.mcpNeeds} leftOut={leftOut} onKeep={keep} />}
            {(review.requirements.tools.length > 0 || review.requirements.gpu !== 'none' || review.requirements.notes) && (
              <RequirementsSection requirements={review.requirements} />
            )}
            {review.skills.length > 0 && <SkillsSection skills={review.skills} />}
            {review.setup.length > 0 && <SetupSection review={review} />}
            {review.inputs.length > 0 && <InputsSection inputs={review.inputs} />}
            {review.files.length > 0 && <FilesSection files={review.files} onOpen={(path, instant) => setViewing({ path, instant })} />}
            {(review.skipped.length > 0 || review.secretsRemoved.length > 0 || switchedOff.length > 0) && (
              <LeftOutSection review={review} switchedOff={switchedOff} />
            )}
            {review.notes.length > 0 && <NotesSection notes={review.notes} />}
          </div>
        </article>
      </div>
      <AcceptBar
        info={info}
        include={review.outside ? review.outside.filter((file) => included.has(file.to)).map((file) => file.to) : undefined}
        leaveOut={[...leftOut]}
        makeActions={[...made]}
        onAccepting={onAccepting}
        onAccepted={onAccepted}
        onDiscarded={() => onBack(false)}
      />
      <FileViewer importId={info.id} path={viewing?.path ?? null} instant={viewing?.instant ?? false} onClose={() => setViewing(null)} />
    </div>
  );
}

function Header({ info, review, onBack }: { info: ImportInfo; review: ImportReview; onBack: (instant: boolean) => void }) {
  const facts = [
    sourceKindLabel(review.kind),
    review.version && `Version ${review.version}`,
    review.author && `By ${review.author}`,
    review.license && `${review.license} license`,
  ].filter((fact): fact is string => Boolean(fact));
  const usage = info.usage;
  const readBy = info.agentId
    ? `Read by ${info.route ? modelOn(info.route) : AGENT_NAMES[info.agentId]}${usage ? ` in ${formatDuration(usage.durationMs)}` : ''}${usage?.costUsd != null ? `, ${formatUsd(usage.costUsd)}` : ''}.`
    : 'It already held a Halfdesk suite, so no agent read it.';

  return (
    <header className="flex min-w-0 flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 flex-1 basis-[420px]">
        {/* Long values fold, with the whole text on hover, so the checks below stay on the first screen. */}
        <h2 dir="auto" className="line-clamp-2 text-title text-balance text-fg [overflow-wrap:anywhere]" title={review.name}>
          {review.name}
        </h2>
        {review.description && (
          <p className="mt-1 line-clamp-2 max-w-[640px] text-body text-fg-secondary [overflow-wrap:anywhere]" dir="auto" title={review.description}>{review.description}</p>
        )}
        <p className="mt-3 flex flex-wrap gap-x-3 gap-y-0.5 text-caption text-fg-secondary">
          {facts.map((fact) => (
            <span key={fact} className="max-w-full min-w-0 truncate" title={fact}>
              {fact}
            </span>
          ))}
        </p>
        <p className="mt-1 truncate text-caption text-fg-tertiary" title={info.label}>
          From <span className="font-mono">{shortLabel(info)}</span>
        </p>
        <p className="mt-1 text-caption text-fg-tertiary">{readBy}</p>
      </div>
      {info.agentId && <ImportAgain info={info} onLeave={() => onBack(false)} />}
    </header>
  );
}

/** M6d: an import of a `.dsuite` export: no agent reads it, and every file was checked against its hash first. */
export const isDsuite = (info: Pick<ImportInfo, 'label'>) => /\.dsuite$/i.test(info.label.trim());

/**
 * The hash check's line, above the banner: the import refuses any file that differs, is extra or is missing before a
 * review exists, so a review means every file matched. Then the context that comes back, with its count.
 */
function DsuiteCheck({ review }: { review: ImportReview }) {
  // The agents' own copies (CLAUDE.md, .claude/…) are written by the import, not carried in the file, so they aren't counted.
  const carried = review.files.filter((file) => file.kind !== 'generated');
  const context = carried.filter((file) => file.path.startsWith('.halfdesk/context/')).length;
  const files = carried.length;
  return (
    <section aria-label="File check" className="mt-6 flex flex-col gap-1.5">
      <p className="flex items-center gap-2 text-body text-fg-secondary">
        <Check className="size-4 shrink-0 text-fg-secondary" strokeWidth={1.75} aria-hidden />
        <span className="tabular-nums">
          {files === 1 ? 'Its one file matches its hash' : `All ${formatCount(files)} files match their hashes`}
        </span>
      </p>
      <p className="pl-6 text-caption text-fg-tertiary">Exported from Halfdesk as a .dsuite file. Keys and sign-ins never travel: add them in Connect.</p>
      {context > 0 && (
        <p className="flex items-center gap-2 text-body text-fg-secondary">
          <BookOpenText className="size-4 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
          <span className="tabular-nums">
            Its context comes back: {formatCount(context)} {context === 1 ? 'file' : 'files'} in <span className="font-mono text-[13px]">.halfdesk/context</span>
          </span>
        </p>
      )}
    </section>
  );
}

/** What to look at before accepting, each a jump to its section. Calm when there's nothing to flag. */
function toggled(set: Set<string>, value: string, on: boolean): Set<string> {
  const next = new Set(set);
  if (on) next.add(value);
  else next.delete(value);
  return next;
}

function Risks({ review, update, included, leftOut, made }: { review: ImportReview; update: boolean; included: Set<string>; leftOut: Set<string>; made: Set<string> }) {
  // A source's own dashboard can change anything in the suite, hooks included, so it leads the list (M5).
  const risks = [
    ...(review.hasDashboard ? [{ section: 'dashboard', text: 'A dashboard that can change any file in it, use the network, start runs and approve any of its gates, paying, publishing, sending and deleting included' }] : []),
    ...risksOf(review, { included, leftOut, made }),
  ];
  if (risks.length === 0) {
    return (
      <p className="mt-6 flex items-center gap-2 text-body text-fg-secondary">
        <ShieldCheck className="size-4 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
        Nothing in it runs a program on this computer, and it needs no keys.
      </p>
    );
  }
  const jump = (section: string) => {
    const heading = document.getElementById(`review-${section}`);
    if (!heading) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    heading.scrollIntoView({
      block: 'start',
      behavior: reduce ? 'auto' : 'smooth',
    });
    heading.focus({ preventScroll: true });
  };
  return (
    <section aria-labelledby="review-risks" className="mt-6 rounded-md border border-border bg-status-waiting-subtle px-4 py-3">
      <h3 id="review-risks" className="flex items-center gap-2 text-body font-medium text-fg">
        <StatusDot tone="waiting" />
        {update ? 'Check these before you apply it' : 'Check these before you add it'}
      </h3>
      <ul className="mt-1.5 flex flex-col gap-0.5 pl-4">
        {risks.map((risk) => (
          <li key={risk.text}>
            <button
              type="button"
              onClick={() => jump(risk.section)}
              className="text-left text-body text-fg-secondary underline decoration-border-strong underline-offset-2 transition-colors duration-120 ease-out hover:text-fg hover:decoration-fg-tertiary"
            >
              {risk.text}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The decision: the mode it runs in (Manual by default), then Discard or Add. */
function AcceptBar({
  info,
  include,
  leaveOut,
  makeActions,
  onAccepting,
  onAccepted,
  onDiscarded,
}: {
  info: ImportInfo;
  /** Outside files to bring in, by their suite path; undefined for a review without outside files. */
  include: string[] | undefined;
  /** Bundled servers to leave out, by name. */
  leaveOut: string[];
  /** Scripts to make into actions, by their suite path. */
  makeActions: string[];
  onAccepting: (accepting: boolean) => void;
  onAccepted: (detail: SuiteDetail, instant: boolean) => void;
  onDiscarded: () => void;
}) {
  const [mode, setMode] = useState<PermissionMode>('manual');
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update = info.updateOf !== null;
  const picked = useRef(false);

  // A new import starts in Manual (build plan 2.5). An update keeps the suite's own mode unless the user picks
  // another, so applying it never changes how the suite runs behind their back.
  useEffect(() => {
    if (!info.updateOf) return;
    let live = true;
    call('suites.get', { suiteId: info.updateOf }).then(
      (detail) => live && !picked.current && setMode(detail.settings.mode),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [info.updateOf]);

  const accept = async (fromKeyboard: boolean) => {
    if (accepting) return;
    setAccepting(true);
    onAccepting(true);
    setError(null);
    try {
      // An absent `include` means every outside file, so an empty list goes as it is when all are switched off.
      const detail = await call('imports.accept', {
        importId: info.id,
        mode,
        ...(include ? { include } : {}),
        ...(leaveOut.length > 0 ? { leaveOut } : {}),
        ...(makeActions.length > 0 ? { makeActions } : {}),
      });
      onAccepted(detail, fromKeyboard);
    } catch (cause) {
      setError(errorMessage(cause));
      setAccepting(false);
      onAccepting(false);
    }
  };
  // Ctrl+Enter works from anywhere on the page, but not through an open layer (Discard's confirm, a file, a popover).
  useHotkey(
    'enter',
    () => {
      if (!document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]')) void accept(true);
    },
    { mod: true },
  );

  return (
    // Wide: the buttons sit beside the modes. Narrow: they move up beside the label, so the modes keep the full width.
    <footer aria-label="Decision" className="@container shrink-0 border-t border-border bg-bg px-6 pt-3 pb-4">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-6 gap-y-1.5 [grid-template-areas:'label_actions''modes_modes'] @min-[820px]:[grid-template-areas:'label_.''modes_actions']">
        <p id="review-mode" className="text-label text-fg [grid-area:label]">
          Mode
        </p>
        <RadioGroup.Root
          aria-labelledby="review-mode"
          value={mode}
          onValueChange={(next) => {
            picked.current = true;
            setMode(next as PermissionMode);
          }}
          className="grid grid-cols-3 gap-1.5 [grid-area:modes]"
        >
          {choices.map((option) => (
            <RadioGroup.Item
              key={option.value}
              value={option.value}
              className="flex min-w-0 items-start gap-2 rounded-sm border border-border px-2.5 py-1.5 text-left transition-colors duration-120 ease-out hover:bg-bg-muted data-[state=checked]:border-border-strong data-[state=checked]:bg-bg-emphasis"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-body text-fg">{modeLabel(option.value)}</span>
                <span className="line-clamp-2 text-caption text-fg-secondary">{option.hint}</span>
              </span>
              <Check
                className={cn(
                  'mt-0.5 size-4 shrink-0 text-fg transition-opacity duration-120 ease-out',
                  option.value !== mode && 'opacity-0',
                )}
                strokeWidth={1.75}
                aria-hidden
              />
            </RadioGroup.Item>
          ))}
        </RadioGroup.Root>
        <div className="flex items-center justify-end gap-2 [grid-area:actions]">
          <Discard info={info} onDiscarded={onDiscarded} />
          <Tooltip>
            <TooltipTrigger asChild>
              <LoadingButton variant="primary" loading={accepting} onClick={(event) => void accept(event.detail === 0)}>
                {update ? 'Apply update' : 'Add suite'}
              </LoadingButton>
            </TooltipTrigger>
            <TooltipContent side="top" align="end" className="flex items-center gap-2">
              {update ? 'Apply the update' : 'Add it to your suites'} in {modeLabel(mode)} <Kbd variant="inverse">{ACCEPT_KEY}</Kbd>
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
      {error && (
        <Notice tone="failed" className="mt-3">
          Couldn’t {update ? 'apply the update' : 'add it'}: {error}
        </Notice>
      )}
    </footer>
  );
}

function Discard({ info, onDiscarded }: { info: ImportInfo; onDiscarded: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const instant = useInstant();
  const update = info.updateOf !== null;

  const discard = async () => {
    setBusy(true);
    setError(null);
    try {
      await call('imports.discard', { importId: info.id });
      setOpen(false);
      onDiscarded();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setError(null);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button {...instant.trigger}>Discard</Button>
      </AlertDialogTrigger>
      <AlertDialogContent instant={instant.instant} onEscapeKeyDown={() => instant.setInstant(true)}>
        <AlertDialogTitle>{update ? 'Discard this update?' : 'Discard this import?'}</AlertDialogTitle>
        <AlertDialogDescription>
          {update
            ? 'The suite stays as it is. You can update from source again later.'
            : 'Nothing is added, and the safe copy is deleted. You can import it again later.'}
        </AlertDialogDescription>
        {error && (
          <Notice tone="failed" className="mt-3">
            Couldn’t discard it: {error}
          </Notice>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <AlertDialogCancel asChild>
            <Button>Keep reviewing</Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <LoadingButton
              loading={busy}
              onClick={(event) => {
                event.preventDefault();
                void discard();
              }}
            >
              Discard
            </LoadingButton>
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** "Import again with…": another agent or model reads the same source. This review is thrown away. */
function ImportAgain({ info, onLeave }: { info: ImportInfo; onLeave: () => void }) {
  const flow = useImportFlow();
  const [open, setOpen] = useState(false);
  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  const [agentId, setAgentId] = useState<AgentId | null>(info.agentId);
  // An import runs on the model picked here, or on Automatic's pick for writing on that agent (M6b).
  const [model, setModel] = useState<string | null>(null);
  const [effort, setEffort] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const instant = useInstant();
  const select = useInstant();

  useEffect(() => {
    if (!open || agents) return;
    call('agents.list', {}).then(
      (list) => setAgents(list.filter((agent) => agent.installed)),
      () => setAgents([]),
    );
  }, [open, agents]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = info.updateOf
        ? await call('imports.update', {
            suiteId: info.updateOf,
            agentId,
            ...(model ? { model } : {}),
            ...(model && effort ? { effort } : {}),
          })
        : await call('imports.start', { source: info.source, agentId, ...(model ? { model } : {}), ...(model && effort ? { effort } : {}) });
      void call('imports.discard', { importId: info.id }).catch(() => {});
      setOpen(false);
      onLeave();
      flow.follow(next);
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  };

  const same = agentId === info.agentId && model === null;
  const picked = model && agentId ? { agentId, model, ...(effort ? { effort } : {}) } : null;
  const pickedModel = modelOf(picked, agents);
  const lastRoute = info.route && info.route.agentId === agentId ? info.route : null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" {...instant.trigger}>
          <RotateCcw strokeWidth={1.75} aria-hidden />
          Import again with…
        </Button>
      </PopoverTrigger>
      <PopoverContent instant={instant.instant} align="end" className="w-80 p-4" {...instant.content}>
        <p className="text-body font-medium text-fg">Import again</p>
        <p className="mt-0.5 text-caption text-fg-secondary">Another agent or model reads the same source. This review is thrown away.</p>
        <label htmlFor="again-agent" className="mt-4 mb-1.5 block text-label text-fg">
          Agent
        </label>
        <Select
          value={agentId ?? ''}
          onValueChange={(next) => {
            setAgentId(next as AgentId);
            setModel(null);
            setEffort(null);
          }}
          disabled={!agents}
        >
          <SelectTrigger id="again-agent" {...select.trigger}>
            <SelectValue placeholder={agents ? 'Choose an agent' : 'Checking your agents'} />
          </SelectTrigger>
          <SelectContent instant={select.instant} {...select.content}>
            {(agents ?? []).map((agent) => (
              <SelectItem key={agent.id} value={agent.id}>
                {AGENT_NAMES[agent.id]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <label htmlFor="again-model" className="mt-4 mb-1.5 block text-label text-fg">
          Model
        </label>
        <ModelPicker
          id="again-model"
          value={picked}
          onChange={(pick) => {
            setModel(pick?.model ?? null);
            setEffort(pick?.effort ?? null);
          }}
          agents={agents}
          only={agentId}
          autoLabel={lastRoute ? `Automatic (${lastRoute.modelLabel})` : 'Automatic'}
          autoHint={lastRoute ? `Last time: ${modelOn(lastRoute)}, ${lastRoute.reason}` : 'The model this agent fits to writing and judgment'}
          disabled={!agents || !agentId}
        />
        {pickedModel?.efforts?.length ? (
          <div className="appear">
            <label htmlFor="again-effort" className="mt-4 mb-1.5 block text-label text-fg">
              Thinking
            </label>
            <EffortPicker id="again-effort" variant="field" model={pickedModel} value={effort} onChange={setEffort} />
          </div>
        ) : null}
        {error && (
          <Notice tone="failed" className="mt-3">
            {error}
          </Notice>
        )}
        <div className="mt-4 flex justify-end">
          <LoadingButton size="sm" loading={busy} disabled={!agentId || same} onClick={() => void start()}>
            Import again
          </LoadingButton>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function ReviewSkeleton() {
  return (
    <div aria-busy aria-label="Loading the review" className="flex h-full flex-col">
      <div className="flex-1 px-6 pt-5">
        <div className="flex max-w-[760px] flex-col gap-2">
          <Skeleton className="h-6 w-64" />
          <Skeleton className="h-4 w-full max-w-[520px]" />
          <Skeleton className="mt-2 h-3 w-72" />
          <Skeleton className="mt-6 h-20 w-full" />
          <Skeleton className="mt-8 h-5 w-24" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      </div>
      <div className="h-[92px] shrink-0 border-t border-border" />
    </div>
  );
}
