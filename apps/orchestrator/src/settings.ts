import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentId, AskState, BrowserKind, BrowserPairing, BrowserTest, CompanyBasics, EndpointModel, KeyInfo, KeyName, McpServer, ModelPick, ProviderId, Role, RouteMove, SlotModels, Tiers } from '@halfdesk/types';
import { z } from 'zod';

/** M6b: smart model choosing's own settings. Every field is optional, so a `settings.json` from before M6b loads. */
export const RoutingSettings = z.object({
  /** Your global pick per role (Settings → Models). Absent: Automatic. */
  picks: z.partialRecord(Role, ModelPick).optional(),
  /** Pay-per-token providers as a fallback: off until you switch them on, up to a monthly cap. */
  paid: z.object({ on: z.boolean(), capUsd: z.number().min(0).max(10000) }).optional(),
  /** Moves you accepted at 80%: movable work leaves `from` for `to` until the window resets. */
  moves: z.array(RouteMove).optional(),
  /** 80% suggestions answered "Not now", by nudge id (`<agentId>:<window>:<resetsAt>`). */
  dismissed: z.array(z.string()).optional(),
});
export type RoutingSettings = z.infer<typeof RoutingSettings>;

/** Paid fallback until you set it: off, with a $5 cap ready for when you switch it on. */
export const DEFAULT_PAID = { on: false, capUsd: 5 } as const;

/**
 * M6f: a model provider the user connected (a preset, by its stored key) or saved (a local server or a custom
 * OpenAI-compatible endpoint, with its models and their strengths). Names, URLs and key names only: no key value.
 */
export const SavedProvider = z.object({
  id: ProviderId,
  /** A custom provider's name; presets and local servers take theirs from the presets table. */
  name: z.string().min(1).max(60).optional(),
  /** A local or custom provider's base URL. */
  baseUrl: z.string().optional(),
  keyName: KeyName.nullable(),
  /** A local or custom provider's models. */
  models: z.array(EndpointModel).optional(),
});
export type SavedProvider = z.infer<typeof SavedProvider>;

/** Everything the app remembers between runs, except key values (those live only in the keychain). */
export const Settings = z.object({
  version: z.literal(1),
  defaultAgent: AgentId.nullable(),
  /** The model that fills each tier, per agent, once the user (or the first scan) has picked them. */
  tiers: z.partialRecord(AgentId, Tiers),
  /** Codex on an API key, linked to a stored key by name. M6f: the engine's links moved to `modelProviders`. */
  providers: z.array(z.object({ agentId: AgentId, provider: z.string(), keyName: KeyName })),
  keys: z.array(KeyInfo),
  company: CompanyBasics,
  mcpServers: z.array(McpServer),
  routing: RoutingSettings.optional(),
  /** M6f: the model providers on the app's engine. Absent before M6f. */
  modelProviders: z.array(SavedProvider).optional(),
  /**
   * The provider last Used (its Use dialog). Absent: none was Used, and routing picks among every connected provider's
   * models. `models`: its own choices as saved before they were kept per provider (read through `ownOf`).
   */
  providerUse: z.object({ providerId: ProviderId, models: SlotModels.optional() }).optional(),
  /**
   * Each provider's own choices from its Use dialog: the slots set to another model than the default (the rest follow
   * the defaults, so a newer default reaches them). Kept per provider, so Using another and coming back restores them;
   * only the provider in use drives routing.
   */
  providerChoices: z.record(ProviderId, SlotModels).optional(),
  /** "Let other agents control Halfdesk" (2026-12-10): off unless you turned it on. */
  agentAccess: z.object({ on: z.boolean() }).optional(),
  /**
   * M10: the browser and profile suites with `browser:` use (no profile: the one the person browses with), the last
   * setup test, and whether a test connected through the extension (`seen`). The token is in the keychain only.
   * M12: the extension's last hello through native messaging, per browser (`paired`); the pairing secret and a saved
   * connection code are in the keychain only.
   */
  browser: z
    .object({
      /**
       * M10–M12: the browser in use then, Chrome unless the person chose (read only for the person's old choice, see
       * `pickOf`). browser-ready: `pick`, the person's choice; neither: automatic, the system's default browser.
       */
      browser: BrowserKind.optional(),
      pick: BrowserKind.optional(),
      /** The profile folder the person picked, in the picked browser. */
      profile: z.string().min(1).max(100).optional(),
      lastTest: BrowserTest.optional(),
      seen: z.boolean().optional(),
      paired: z.partialRecord(BrowserKind, BrowserPairing).optional(),
    })
    .optional(),
  /** M9: how much Halfdesk asks, app-wide, and the app chat's "Allowed without asking". Absent: the default level, no rules. */
  ask: AskState.optional(),
});
export type Settings = z.infer<typeof Settings>;

export const defaultSettings = (): Settings => ({
  version: 1,
  defaultAgent: null,
  tiers: {},
  providers: [],
  keys: [],
  company: { name: '', website: '', description: '', country: '', currency: '', language: '' },
  mcpServers: [],
});

export interface SettingsStore {
  get(): Settings;
  /** Applies a change and saves it. Changes are saved one at a time, in order. */
  update(change: (current: Settings) => Settings): Promise<Settings>;
}

/** Loads `settings.json` from the data folder. A missing file starts fresh; an invalid one is kept aside, not lost. */
export async function openSettings(dataDir: string): Promise<SettingsStore> {
  const file = join(dataDir, 'settings.json');
  await mkdir(dataDir, { recursive: true });

  let current = defaultSettings();
  if (existsSync(file)) {
    const raw = await readFile(file, 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    const result = Settings.safeParse(parsed);
    if (result.success) {
      current = result.data;
    } else {
      const aside = join(dataDir, `settings.invalid-${Date.now()}.json`);
      await rename(file, aside);
      console.error(`[orchestrator] settings.json was invalid; kept it as ${aside} and started fresh.`);
    }
  }

  let queue: Promise<unknown> = Promise.resolve();

  return {
    get: () => current,
    update(change) {
      const run = queue.then(async () => {
        const next = Settings.parse(change(current));
        const temp = join(dataDir, `settings.${randomUUID()}.tmp`);
        await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
        await rename(temp, file);
        current = next;
        return next;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}
