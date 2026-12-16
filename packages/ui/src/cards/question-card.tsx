import { Check, Minus } from 'lucide-react';
import { Checkbox, RadioGroup } from 'radix-ui';
import { useId, useState } from 'react';
import { Textarea } from '../components/input';
import { StatusDot } from '../components/status-dot';
import { LoadingButton } from '../components/spinner';
import { cn } from '../lib/utils';

export interface Question {
  question: string;
  header: string | null;
  options: Array<{ label: string; description: string | null }>;
  multiSelect: boolean;
}

export type QuestionState = 'pending' | 'sending' | 'answered' | 'cancelled';

type QuestionCardProps = {
  questions: Question[];
  /** Who is asking, for example "Claude Code". */
  agentName?: string;
  state: QuestionState;
  /** What was sent, shown once answered: question text to the chosen labels. */
  answers?: Record<string, string>;
  error?: string | null;
  /**
   * Question text to the answer: the chosen label, or the person's own words (Other); several are joined with ", "
   * for multi-select.
   */
  onSubmit: (answers: Record<string, string>) => void;
  className?: string;
};

// Options are full-width rows: the selected one fills with `bg-emphasis` and shows a check. No radio circles,
// because status dots are the only round shapes (DESIGN.md).
const optionClass =
  'flex w-full min-w-0 items-start gap-3 rounded-sm border border-border px-3 py-2 text-left transition-colors duration-120 ease-out hover:bg-bg-muted disabled:text-fg-disabled data-[state=checked]:border-border-strong data-[state=checked]:bg-bg-emphasis';

/** The Other row's value: never an agent's label. */
const OTHER = 'halfdesk:other-answer';

/** One question's answer as sent: the labels picked, then the person's own words when Other is picked. */
function answerOf(chosen: string[], typed: string): string {
  const own = chosen.includes(OTHER) || chosen.length === 0 ? typed.trim() : '';
  return [...chosen.filter((label) => label !== OTHER), ...(own ? [own] : [])].join(', ');
}

/**
 * An agent asking the user: one or several questions, each with options, single or multi-select. Every question can
 * also be answered in the person's own words (Other…), as Claude Code's own question tool allows; a question with no
 * options is just a text field. Standalone, so the chat (M3) shows the same card. Once answered it folds to one line
 * per question.
 */
export function QuestionCard({ questions, agentName, state, answers, error, onSubmit, className }: QuestionCardProps) {
  const titleId = useId();
  const [picked, setPicked] = useState<Record<number, string[]>>({});
  const [typed, setTyped] = useState<Record<number, string>>({});

  if (state === 'answered' || state === 'cancelled') {
    const Icon = state === 'answered' ? Check : Minus;
    return (
      <div className={cn('flex flex-col gap-0.5 py-0.5', className)}>
        {questions.map((question) => (
          <div key={question.question} className="flex min-w-0 items-start gap-2 text-caption text-fg-secondary">
            <Icon className="mt-px size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
            <p className="min-w-0 [overflow-wrap:anywhere]">
              <span className="text-fg">{state === 'answered' ? 'Answered' : 'Withdrawn'}</span> · {question.question}
              {answers?.[question.question] && <span className="text-fg"> {answers[question.question]}</span>}
            </p>
          </div>
        ))}
      </div>
    );
  }

  const busy = state === 'sending';
  // Other picked with nothing typed isn't an answer yet.
  const complete = questions.every((_, index) => {
    const chosen = picked[index] ?? [];
    return answerOf(chosen, typed[index] ?? '') !== '' && (!chosen.includes(OTHER) || (typed[index] ?? '').trim() !== '');
  });
  const submit = () => {
    if (!complete || busy) return;
    onSubmit(Object.fromEntries(questions.map((question, index) => [question.question, answerOf(picked[index] ?? [], typed[index] ?? '')])));
  };

  return (
    <section
      role="group"
      aria-labelledby={titleId}
      className={cn('appear min-w-0 rounded-md border border-border bg-bg p-4 select-text', className)}
    >
      <p id={titleId} className="flex items-center gap-2 text-caption text-fg-secondary">
        <StatusDot tone="waiting" />
        {agentName ? `${agentName} has a question` : 'Waiting for your answer'}
      </p>

      <div className="mt-3 flex flex-col gap-5">
        {questions.map((question, index) => {
          const chosen = picked[index] ?? [];
          const set = (labels: string[]) => setPicked((current) => ({ ...current, [index]: labels }));
          return (
            <QuestionField
              key={`${index}-${question.question}`}
              question={question}
              chosen={chosen}
              typed={typed[index] ?? ''}
              disabled={busy}
              onChange={set}
              onType={(text) => setTyped((current) => ({ ...current, [index]: text }))}
              onSubmit={submit}
            />
          );
        })}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        {error && (
          <p role="alert" className="mr-auto min-w-0 flex-1 text-caption text-fg-secondary [overflow-wrap:anywhere]">
            <StatusDot tone="failed" className="mr-2 inline-block align-middle" />
            {error}
          </p>
        )}
        <LoadingButton variant="primary" loading={busy} disabled={!complete} onClick={submit}>
          {questions.length === 1 ? 'Send answer' : 'Send answers'}
        </LoadingButton>
      </div>
    </section>
  );
}

function QuestionField({
  question,
  chosen,
  typed,
  disabled,
  onChange,
  onType,
  onSubmit,
}: {
  question: Question;
  chosen: string[];
  typed: string;
  disabled: boolean;
  onChange: (labels: string[]) => void;
  onType: (text: string) => void;
  onSubmit: () => void;
}) {
  const labelId = useId();
  const hintId = useId();
  const options = question.options.filter((option) => option.label !== OTHER);
  const other = chosen.includes(OTHER);

  const legend = (
    <div className="mb-2">
      <p id={labelId} className="text-body font-medium text-fg [overflow-wrap:anywhere]">
        {question.question}
      </p>
      {question.multiSelect && options.length > 0 && (
        <p id={hintId} className="text-caption text-fg-tertiary">
          Choose any that apply.
        </p>
      )}
    </div>
  );

  // Enter sends once every question has an answer; Shift+Enter starts a new line.
  const field = (focus: boolean) => (
    <Textarea
      aria-labelledby={labelId}
      value={typed}
      disabled={disabled}
      maxLength={2000}
      rows={2}
      autoFocus={focus}
      placeholder="Type your answer"
      onChange={(event) => onType(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onSubmit();
        }
      }}
      // It grows with the answer (a business idea runs to a few lines), up to a scroll.
      className="field-sizing-content min-h-16 max-h-48 resize-none"
    />
  );

  // No options: the agent wants words, so the field is the whole answer (never focused on its own: a card can
  // arrive while the person types elsewhere).
  if (options.length === 0) {
    return (
      <div>
        {legend}
        {field(false)}
      </div>
    );
  }

  const content = (option: Question['options'][number], checked: boolean) => (
    <>
      <span className="min-w-0 flex-1">
        <span className="block text-body text-fg [overflow-wrap:anywhere]">{option.label}</span>
        {option.description && (
          <span className="block text-caption text-fg-secondary [overflow-wrap:anywhere]">{option.description}</span>
        )}
      </span>
      <Check
        className={cn('mt-0.5 size-4 shrink-0 text-fg transition-opacity duration-120 ease-out', !checked && 'opacity-0')}
        strokeWidth={1.75}
        aria-hidden
      />
    </>
  );
  const otherRow = { label: 'Other…', description: 'Answer in your own words' };

  if (question.multiSelect) {
    return (
      <div role="group" aria-labelledby={labelId} aria-describedby={hintId}>
        {legend}
        <div className="flex flex-col gap-1.5">
          {[...options.map((option) => ({ ...option, value: option.label })), { ...otherRow, value: OTHER }].map((option) => {
            const checked = chosen.includes(option.value);
            return (
              <Checkbox.Root
                key={option.value}
                checked={checked}
                disabled={disabled}
                onCheckedChange={(next) =>
                  onChange(next ? [...chosen, option.value] : chosen.filter((label) => label !== option.value))
                }
                className={optionClass}
              >
                {content(option, checked)}
              </Checkbox.Root>
            );
          })}
          {/* Picking Other is the person's own move, so its field takes the focus. */}
          {other && <div className="appear">{field(true)}</div>}
        </div>
      </div>
    );
  }

  return (
    <div>
      {legend}
      <RadioGroup.Root
        aria-labelledby={labelId}
        value={chosen[0] ?? ''}
        disabled={disabled}
        onValueChange={(value) => onChange([value])}
        className="flex flex-col gap-1.5"
      >
        {options.map((option) => (
          <RadioGroup.Item key={option.label} value={option.label} className={optionClass}>
            {content(option, chosen[0] === option.label)}
          </RadioGroup.Item>
        ))}
        <RadioGroup.Item value={OTHER} className={optionClass}>
          {content(otherRow, other)}
        </RadioGroup.Item>
      </RadioGroup.Root>
      {other && <div className="appear mt-1.5">{field(true)}</div>}
    </div>
  );
}
