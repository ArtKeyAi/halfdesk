import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, readFileSync, renameSync } from 'node:fs';
import { basename, join } from 'node:path';
import { WINDOWS_RESERVED } from '@halfdesk/suite';
import { AgentId, PermissionMode, SuiteId, SuiteSettings } from '@halfdesk/types';
import { z } from 'zod';
import { writeJsonAtomic } from '../runs/files';
import { SourceRecord } from './source';

/** The registered suites, in `<data>/suites.json`. The suites themselves live in their folders. */

export const SuiteEntry = z.object({
  id: SuiteId,
  /** The suite's folder, an absolute real path. */
  folder: z.string(),
  settings: z.object({
    mode: PermissionMode,
    /** M6d: "Approve all future runs". Off unless the user turned it on. */
    autoApprove: z.boolean().default(false),
    /** Null runs on the app's default agent. */
    agentId: AgentId.nullable(),
    /** M6b: your model picks for this suite, per role or for all its work. Absent: none. */
    models: SuiteSettings.shape.models,
    /** M9: how much Halfdesk asks for this suite. Absent: the app's level. */
    ask: SuiteSettings.shape.ask,
    /** M9: "Allowed without asking" for this suite's chat and runs. */
    allowed: SuiteSettings.shape.allowed,
  }),
  addedAt: z.number(),
  /** Set for an imported suite (M4). Optional, so registries from before M4 still load. */
  source: SourceRecord.optional(),
});
export type SuiteEntry = z.infer<typeof SuiteEntry>;

const RegistryFile = z.object({ version: z.literal(1), suites: z.array(SuiteEntry) });

export function openSuiteStore(dataDir: string) {
  const file = join(dataDir, 'suites.json');
  let entries: SuiteEntry[] = [];
  if (existsSync(file)) {
    const result = RegistryFile.safeParse(safeJson(readFileSync(file, 'utf8')));
    if (result.success) {
      entries = result.data.suites;
    } else {
      const aside = join(dataDir, `suites.invalid-${Date.now()}.json`);
      renameSync(file, aside);
      console.error(`[orchestrator] suites.json was invalid; kept it as ${aside} and started fresh.`);
    }
  }

  const save = () => writeJsonAtomic(file, { version: 1, suites: entries } satisfies z.infer<typeof RegistryFile>);

  function get(id: string): SuiteEntry {
    const entry = entries.find((item) => item.id === id);
    if (!entry) throw new Error('That suite is no longer in the app.');
    return entry;
  }

  return {
    list: () => entries,
    get,
    add(entry: SuiteEntry): void {
      entries = [...entries, SuiteEntry.parse(entry)];
      save();
    },
    remove(id: string): void {
      entries = entries.filter((item) => item.id !== id);
      save();
    },
    update(id: string, settings: Partial<SuiteEntry['settings']>): SuiteEntry {
      const next = SuiteEntry.parse({ ...get(id), settings: { ...get(id).settings, ...settings } });
      entries = entries.map((item) => (item.id === id ? next : item));
      save();
      return next;
    },
    setSource(id: string, source: SourceRecord): SuiteEntry {
      const next = SuiteEntry.parse({ ...get(id), source });
      entries = entries.map((item) => (item.id === id ? next : item));
      save();
      return next;
    },
  };
}

export type SuiteStore = ReturnType<typeof openSuiteStore>;

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** An 8-character id, as suites and runs use. */
export function shortId(taken: (id: string) => boolean = () => false): string {
  for (;;) {
    const id = [...randomBytes(8)].map((byte) => ID_CHARS[byte % ID_CHARS.length]).join('');
    if (!taken(id)) return id;
  }
}

/** A short folder name from the suite's name, made unique with -2, -3… */
export function folderSlug(name: string, taken: (slug: string) => boolean): string {
  const cleaned = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '');
  const base = cleaned && !WINDOWS_RESERVED.test(cleaned) ? cleaned : 'suite';
  if (!taken(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const slug = `${base.slice(0, 32 - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (!taken(slug)) return slug;
  }
}

/** Copies a suite folder, leaving out every `.git` (agents never see a repository in it). */
export function copySuiteFolder(from: string, to: string): void {
  cpSync(from, to, {
    recursive: true,
    errorOnExist: true,
    force: false,
    filter: (source) => basename(source) !== '.git',
  });
}
