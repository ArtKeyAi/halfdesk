import { readFileSync } from 'node:fs';
import { AGENT_NAMES, type AgentId, type ModelInfo, type PaidFallback, type Tiers, type UsageWindow } from '@halfdesk/types';
import { antigravityModels, defaultTiers as agyTiers } from '../acp/antigravity';
import { toModelInfo as acpModels } from '../acp/models';
import { replyTo, readUsageFixture } from '../acp/test-fixtures';
import { parseUsage } from '../acp/usage';
import { defaultTiers as claudeTiers, initModels, toModelInfo as claudeModels } from '../claude/account';
import { readFixture as claudeFixture } from '../claude/test-fixtures';
import { defaultTiers as codexTiers, toModelInfo as codexModels } from '../codex/account';
import { ModelListReply } from '../codex/protocol';
import { resultOf } from '../codex/test-fixtures';
import { activeProviders, defaultModelId, defaultTiers as opencodeTiers, toModels } from '../opencode/catalog';
import type { RouteAgent, RouteRequest } from './route';

/**
 * The four agents' model lists, built by each adapter's own code from its recorded fixtures (Claude's `initialize`,
 * Codex's `model/list` on a full plan and on the free plan, agy's `session/new`) and from a trimmed copy of the user's
 * OpenCode catalog (`fixtures/opencode-catalog.json`).
 */

export const NOW = 1_795_000_000_000;
export const HOUR = 3_600_000;

/** Claude's recorded `initialize` reply. */
export function claudeInit(): Record<string, unknown> | undefined {
  const lines = claudeFixture('control');
  const request = lines.find((line) => line.dir === 'in' && (line.msg['request'] as { subtype?: string } | undefined)?.subtype === 'initialize');
  const id = request?.msg['request_id'];
  const reply = lines.find((line) => line.dir === 'out' && (line.msg['response'] as { request_id?: string } | undefined)?.request_id === id);
  return (reply?.msg['response'] as { response?: Record<string, unknown> } | undefined)?.response;
}

export const opencodeCatalog = JSON.parse(readFileSync(new URL('./fixtures/opencode-catalog.json', import.meta.url), 'utf8')) as {
  providers: unknown;
  defaultModel: unknown;
  models: { data: unknown[] };
};

export const models = {
  claude: claudeModels(initModels(claudeInit()), 'plan'),
  /** A full plan's list (the signed-out fixture lists every model). */
  codex: codexModels(ModelListReply.parse(resultOf('signed-out', 'model/list')).data, 'plan'),
  codexFree: codexModels(ModelListReply.parse(resultOf('account', 'model/list')).data, 'plan'),
  antigravity: antigravityModels(acpModels(replyTo('session-new', 'session/new'))),
  opencode: toModels(
    opencodeCatalog.models,
    activeProviders(opencodeCatalog.providers),
    defaultModelId(opencodeCatalog.defaultModel),
  ),
} satisfies Record<string, ModelInfo[]>;

/** agy's recorded `/usage` reply, read with its models so each group's windows name them. */
export const agyUsage = (): UsageWindow[] => parseUsage({ stdout: readUsageFixture(), stderr: '', code: 0 }, NOW, models.antigravity).usage?.windows ?? [];

/** Each adapter's own tier mapping, as the registry gives it. */
const TIERS: Record<AgentId, (list: ModelInfo[]) => Tiers | null> = {
  claude: claudeTiers,
  codex: codexTiers,
  opencode: opencodeTiers,
  antigravity: agyTiers,
};

export function agent(id: AgentId, list: ModelInfo[] = models[id], signedIn = true): RouteAgent {
  return { id, name: AGENT_NAMES[id], signedIn, models: list, tiers: TIERS[id](list) };
}

export const PAID_OFF: PaidFallback = { on: false, capUsd: 20, spentUsd: 0, month: '2026-11' };

/** A request on all four agents with the default agent `preferred`; override anything. */
export function request(overrides: Partial<RouteRequest> = {}): RouteRequest {
  return {
    role: 'general',
    floor: 1,
    preferred: 'claude',
    movable: true,
    agents: [agent('claude'), agent('codex'), agent('opencode'), agent('antigravity')],
    usage: {},
    limited: [],
    moves: [],
    paid: PAID_OFF,
    now: NOW,
    ...overrides,
  };
}

/** A plan window at `usedPercent`, resetting in a day. */
export function window(kind: UsageWindow['kind'], usedPercent: number, extra: Partial<UsageWindow> = {}): UsageWindow {
  return {
    id: kind === 'fiveHour' ? 'five_hour' : kind === 'weekly' ? 'seven_day' : 'primary',
    label: kind === 'fiveHour' ? '5-hour limit' : kind === 'weekly' ? 'Weekly limit' : '30-day',
    usedPercent,
    resetsAt: NOW + 24 * HOUR,
    kind,
    ...extra,
  };
}
