import {
  BROWSER_NEED,
  BUNDLED_CATALOG,
  catalogService,
  type DeclaredKey,
  type FirstWin,
  type InputField,
  type SetupQuestion,
  type SuiteOnboarding,
  type SuiteProblem,
} from '@halfdesk/types';
import { isSetupPlan, type Manifest } from './manifest';

/**
 * M11: `profile`, `features`, `services` and `setup` as the shared setup chat runs them. The loader never depends on the
 * catalog for whether a suite loads (an older app may not know a newer service); the bundled catalog only names keys.
 * `halfdesk validate` checks against the catalog.
 */

type LineOf = (path: Array<string | number>) => number | null;
const MANIFEST_FILE = 'suite.yaml';

/** A service's key names, as a list. */
export const serviceKeyNames = (key: string | string[] | undefined): string[] => (key === undefined ? [] : Array.isArray(key) ? key : [key]);

/** Every key a service lists, by name, with the service that lists it (the first, when two do). */
export function serviceKeyOwners(manifest: Pick<Manifest, 'services'>): Map<string, string> {
  const owners = new Map<string, string>();
  for (const [id, service] of Object.entries(manifest.services ?? {})) {
    for (const name of serviceKeyNames(service.key)) if (!owners.has(name)) owners.set(name, id);
  }
  return owners;
}

/** Every key name the suite declares: `keys:` and the services' keys. */
export const declaredKeyNames = (manifest: Pick<Manifest, 'keys' | 'services'>): Set<string> =>
  new Set([...Object.keys(manifest.keys ?? {}), ...serviceKeyOwners(manifest).keys()]);

/**
 * The declared keys: `keys:` entries, then the services' keys that aren't under `keys:`. A service's key gets its title
 * and secrecy from the bundled catalog; the app shows the catalog's current copy.
 */
export function declaredKeys(manifest: Pick<Manifest, 'keys' | 'services'>): DeclaredKey[] {
  const owners = serviceKeyOwners(manifest);
  const keys: DeclaredKey[] = Object.entries(manifest.keys ?? {}).map(([name, key]) => ({
    name,
    title: key.title ?? name,
    description: key.description ?? null,
    required: key.required ?? !owners.has(name),
    ...(key.secret === false ? { secret: false } : {}),
    ...(owners.has(name) ? { service: owners.get(name)! } : {}),
  }));
  for (const [name, id] of owners) {
    if (manifest.keys?.[name]) continue;
    const entry = catalogService(BUNDLED_CATALOG, id);
    const field = entry?.key?.fields.find((candidate) => candidate.env === name);
    const service = manifest.services?.[id]?.title ?? entry?.title ?? null;
    keys.push({
      name,
      title: field ? (service ? `${service} ${lowerFirst(field.title)}` : field.title) : name,
      description: null,
      required: false,
      ...(field?.secret === false ? { secret: false } : {}),
      service: id,
    });
  }
  return keys;
}

const lowerFirst = (words: string) => (/^[A-Z][a-z]/.test(words) ? words.charAt(0).toLowerCase() + words.slice(1) : words);

/** The setup fields agents see under "Setup": the older map of fields, or the questions that don't save into a parameter. */
export function setupFields(manifest: Pick<Manifest, 'setup' | 'parameters'>, toFields: (entries: Manifest['inputs']) => InputField[]): InputField[] {
  if (!isSetupPlan(manifest.setup)) return toFields(manifest.setup);
  return questionsOf(manifest)
    .filter((question) => question.into === 'answer')
    .map((question) => ({
      id: question.saves,
      type: question.choices.length > 0 ? ('choice' as const) : ('text' as const),
      title: question.ask,
      description: null,
      required: false,
      default: question.default === null ? null : question.choices.length > 0 ? String(question.default) : question.default,
      options: question.choices.map(String),
    }));
}

function questionsOf(manifest: Pick<Manifest, 'setup' | 'parameters'>): SetupQuestion[] {
  if (!isSetupPlan(manifest.setup)) return [];
  return (manifest.setup.questions ?? []).map((question) => ({
    ask: question.ask,
    choices: question.choices ?? [],
    default: question.default ?? null,
    saves: question.saves,
    into: manifest.parameters?.[question.saves] ? 'parameter' : 'answer',
  }));
}

/** What the setup chat runs, or null when the suite declares none of it. */
export function onboardingOf(manifest: Manifest): SuiteOnboarding | null {
  const plan = isSetupPlan(manifest.setup) ? manifest.setup : null;
  if (!manifest.profile && !manifest.features && !manifest.services && !plan) return null;
  return {
    profile: manifest.profile ?? [],
    features: (manifest.features ?? []).map((feature) => ({
      id: feature.id,
      title: feature.title,
      unlocks: feature.unlocks ?? null,
      needs: (feature.needs ?? []).map((need) => (Array.isArray(need) ? need : [need])),
      recommended: feature.recommended ?? true,
    })),
    services: Object.entries(manifest.services ?? {}).map(([id, service]) => ({
      id,
      title: service.title ?? null,
      mcp: service.mcp === 'official',
      cli: service.cli === 'official',
      keys: serviceKeyNames(service.key),
      link: service.link ?? null,
      steps: service.steps ?? [],
    })),
    questions: questionsOf(manifest),
    firstWin: firstWinOf(manifest),
  };
}

function firstWinOf(manifest: Manifest): FirstWin | null {
  if (!isSetupPlan(manifest.setup) || !manifest.setup.firstWin) return null;
  const win = manifest.setup.firstWin;
  const id = typeof win === 'string' ? win : win.run;
  const action = manifest.actions?.[id];
  const workflow = manifest.workflows?.[id];
  const own = typeof win === 'string' ? null : win.title;
  if (action) return { kind: 'action', id, title: own ?? action.title ?? id };
  return { kind: 'workflow', id, title: own ?? workflow?.title ?? id };
}

/** The loader's M11 cross-checks: names that resolve, answers that fit, and one meaning per name. */
export function onboardingProblems(manifest: Manifest, servers: Set<string>, lineOf: LineOf): SuiteProblem[] {
  const problems: SuiteProblem[] = [];
  const add = (path: Array<string | number>, message: string) => problems.push({ file: MANIFEST_FILE, line: lineOf(path), message });
  const services = manifest.services ?? {};
  const owners = serviceKeyOwners(manifest);

  for (const [id, service] of Object.entries(services)) {
    if (service.mcp !== 'official' && manifest.mcp?.[id]) {
      add(['services', id], `"${id}" is both a service and an MCP server under mcp:. Give the service mcp: official, or rename one of them.`);
    }
    for (const name of serviceKeyNames(service.key)) {
      const other = owners.get(name);
      if (other && other !== id) add(['services', id, 'key'], `${name} is already the key of the service ${other}.`);
    }
  }

  const seen = new Set<string>();
  (manifest.features ?? []).forEach((feature, index) => {
    const at = ['features', index];
    if (seen.has(feature.id)) add([...at, 'id'], `There is already a feature "${feature.id}".`);
    seen.add(feature.id);
    for (const name of (feature.needs ?? []).flat()) {
      const known = Object.hasOwn(services, name) || servers.has(name) || (name === BROWSER_NEED && !!manifest.browser);
      if (!known) add([...at, 'needs'], `There is no service "${name}" under services:, MCP server "${name}" under mcp:, or browser: for it.`);
    }
  });

  if (isSetupPlan(manifest.setup)) {
    const saved = new Set<string>();
    (manifest.setup.questions ?? []).forEach((question, index) => {
      const at = ['setup', 'questions', index];
      if (saved.has(question.saves)) add([...at, 'saves'], `Another question already saves "${question.saves}".`);
      saved.add(question.saves);
      const parameter = manifest.parameters?.[question.saves];
      if (!parameter) return;
      const values = [...(question.choices ?? []), ...(question.default === undefined ? [] : [question.default])];
      const fits = (value: unknown) =>
        parameter.type === 'number'
          ? typeof value === 'number'
          : parameter.type === 'toggle'
            ? typeof value === 'boolean'
            : parameter.type === 'choice'
              ? parameter.options?.includes(String(value)) === true
              : typeof value === 'string';
      const wrong = values.find((value) => !fits(value));
      if (wrong !== undefined) {
        const want = parameter.type === 'choice' ? `one of its options (${parameter.options?.join(', ')})` : parameter.type === 'number' ? 'a number' : parameter.type === 'toggle' ? 'true or false' : 'text';
        add([...at, 'choices'], `The parameter ${question.saves} takes ${want}, so ${JSON.stringify(wrong)} doesn't fit.`);
      }
    });
    const win = manifest.setup.firstWin;
    const id = typeof win === 'string' ? win : win?.run;
    if (id && !manifest.actions?.[id] && !manifest.workflows?.[id]) add(['setup', 'firstWin'], `There is no action or workflow "${id}" for the first win.`);
  }
  return problems;
}
