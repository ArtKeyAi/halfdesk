/** Smart model choosing (M6b): pure functions, no I/O. The orchestrator's routing facade feeds them live state. */
export { estimateCost, type CostEstimate, type CostInput } from './cost';
export { cueStrength, effortRank, familyFromId, nameKey, splitEffort } from './families';
export {
  autoEffort,
  automatic,
  billingOf,
  effortFor,
  hintMatches,
  keysAllowed,
  unmetered,
  pickHinted,
  pickModel,
  resolveModel,
  roleDefaults,
  strengthOf,
} from './pick';
export { FAMILY_PRICES, familyPrice, modelPriceScore, priceScore } from './prices';
export { ROLE_TARGET, ROLE_WORDS, guessReason, guessRole, inferRole, type RoleGuess } from './roles';
export { nudgesFor, route, SLOT_OF, targetStrength, type NudgeInput, type RouteAgent, type RouteRequest, type RouteResult } from './route';
export { catalogStrengths, clampStrength, tierStrengths, type CatalogEntry, type Strength, type TieredEntry } from './strength';
export {
  agentWords,
  LIMIT_WITHOUT_RESET_MS,
  NUDGE_PERCENT,
  exhausted,
  limitedAgents,
  usedPercent,
  windowKind,
  windowWords,
  windowsFor,
  type UsageByAgent,
  type UsageError,
} from './usage';
