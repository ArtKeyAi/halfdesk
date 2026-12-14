import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { InputValue } from '@halfdesk/types';
import { z } from 'zod';
import { writeJsonAtomic } from '../runs/files';

/**
 * M11: a suite's setup state beyond its links (those stay in `setup.json`): `<data>/suites/<suiteId>/onboarding.json`.
 * The services set to Later, who each key is connected as, and the setup chat's progress, so it continues where it
 * stopped and never asks an answered question again.
 */
export const OnboardingFile = z.object({
  version: z.literal(1),
  /** Service ids the person chose Later for. */
  later: z.array(z.string()),
  /** "Connected as …" by service id, from its key's last check. */
  accounts: z.record(z.string(), z.string()),
  /** The setup chat: the steps answered, by id (`profile`, `features`, `connect`, `q:<saves>`, `firstWin`). */
  done: z.array(z.string()),
  /** Steps set to Later: skipped for now, left on the checklist. */
  laterSteps: z.array(z.string()),
  /** The questions' answers, by what they save. */
  answers: z.record(z.string(), InputValue),
  /** The features picked (by id); null until the features step is answered. */
  features: z.array(z.string()).nullable(),
  /** The setup chat was opened (or skipped): the suite's first open doesn't show it by itself again. */
  opened: z.boolean(),
  /** "Skip setup": straight to the dashboard; the checklist still shows what's left. */
  skipped: z.boolean(),
  /** The dashboard's checklist was dismissed. */
  dismissed: z.boolean(),
  /** The dashboard's checklist is open (it starts folded to one line). */
  expanded: z.boolean().optional(),
  /** The parameter values setup last saved into the suite, so the same ones never run a second agent edit. */
  savedParameters: z.record(z.string(), InputValue).optional(),
});
export type OnboardingFile = z.infer<typeof OnboardingFile>;

const empty = (): OnboardingFile => ({ version: 1, later: [], accounts: {}, done: [], laterSteps: [], answers: {}, features: null, opened: false, skipped: false, dismissed: false });

const fileOf = (dataDir: string, suiteId: string) => join(dataDir, 'suites', suiteId, 'onboarding.json');

export function readOnboarding(dataDir: string, suiteId: string): OnboardingFile {
  const file = fileOf(dataDir, suiteId);
  if (!existsSync(file)) return empty();
  try {
    return { ...empty(), ...OnboardingFile.partial().parse(JSON.parse(readFileSync(file, 'utf8'))), version: 1 };
  } catch (error) {
    console.error(`[orchestrator] Read a damaged onboarding file as empty, ${file} (${(error as Error).message}).`);
    return empty();
  }
}

export function updateOnboarding(dataDir: string, suiteId: string, change: (current: OnboardingFile) => OnboardingFile): OnboardingFile {
  const next = OnboardingFile.parse(change(readOnboarding(dataDir, suiteId)));
  writeJsonAtomic(fileOf(dataDir, suiteId), next);
  return next;
}
