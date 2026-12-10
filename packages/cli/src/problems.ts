/**
 * A finding of `validate` (and of `pack`, which validates first): where, what's wrong in plain words, and what to
 * change. Written for an agent to act on without guessing, so `file` is relative to the suite folder with forward
 * slashes, and `fix` is always a sentence.
 */

export const CHECKS = ['manifest', 'files', 'actions', 'setup', 'safety', 'secrets', 'types', 'build', 'styles', 'package'] as const;
export type Check = (typeof CHECKS)[number];

export interface Problem {
  severity: 'error' | 'warning';
  check: Check;
  /** Relative to the suite folder (`suite.yaml`, `dashboard/pages/Home.tsx`); `.` for the folder itself. */
  file: string;
  line: number | null;
  column: number | null;
  message: string;
  fix: string;
}

export const errors = (problems: Problem[]) => problems.filter((problem) => problem.severity === 'error');

/** `suite.yaml:12:3  error  manifest  The message.  Fix: …` */
export function problemLine(problem: Problem): string {
  const where = `${problem.file}${problem.line ? `:${problem.line}${problem.column ? `:${problem.column}` : ''}` : ''}`;
  return `${where}  ${problem.severity}  ${problem.check}  ${problem.message}${problem.fix ? `  Fix: ${problem.fix}` : ''}`;
}
