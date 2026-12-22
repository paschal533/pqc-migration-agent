// A rough dollar figure for a run, so the eval can report cost per case.
//
// Prices are US dollars per million tokens, copied from Anthropic's pricing
// page in December 2026. Check https://platform.claude.com/docs/en/about-claude/pricing
// before trusting them. An unknown model gives null instead of a guess.

import type { Usage } from "./agent.js";

interface Price {
  input: number;
  output: number;
  cacheRead: number;
  /** Writing to the 5-minute cache costs 1.25 times the input price. */
  cacheWrite: number;
}

const PRICES: Record<string, Price> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

export function estimateCost(model: string, usage: Usage): number | null {
  const price = PRICES[model];
  if (!price) return null;
  const perToken = (dollarsPerMillion: number, tokens: number) => (dollarsPerMillion * tokens) / 1_000_000;
  return (
    perToken(price.input, usage.inputTokens) +
    perToken(price.output, usage.outputTokens) +
    perToken(price.cacheRead, usage.cacheReadTokens) +
    perToken(price.cacheWrite, usage.cacheWriteTokens)
  );
}

export function formatDollars(amount: number | null): string {
  return amount === null ? "unknown" : `$${amount.toFixed(2)}`;
}
