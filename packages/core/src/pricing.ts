import type { PricingTable } from '@iwork/shared';

export function computeCostUsd(
  pricing: PricingTable,
  model: string,
  inputTokens: number,
  outputTokens: number,
): number | null {
  const entry = pricing[model];
  if (!entry) return null;
  const cost = (inputTokens / 1_000_000) * entry.inputPer1M + (outputTokens / 1_000_000) * entry.outputPer1M;
  return Math.round(cost * 1_000_000) / 1_000_000;
}
