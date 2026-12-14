import { describe, expect, it } from 'vitest';
import { usageParts } from './describe';

const usage = (costUsd: number | null) => ({ inputTokens: 1200, outputTokens: 300, costUsd, durationMs: 38_000 });

describe("a run's or change's usage line", () => {
  it('shows a dollar figure only when it is charged and known; tokens otherwise', () => {
    expect(usageParts(usage(0.79))).toEqual(['38s', '$0.79']);
    // On a subscription (useCostRule) the figure is only an API-price equivalent.
    expect(usageParts(usage(0.79), false)).toEqual(['38s', '1,500 tokens']);
    // Zero is an unknown price (a local model, "Price unknown"), never "$0.00".
    expect(usageParts(usage(0))).toEqual(['38s', '1,500 tokens']);
  });
});
