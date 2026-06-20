import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PricingTable } from '@iwork/shared';
import { computeCostUsd } from '../src/pricing.ts';

const PRICING: PricingTable = {
  'codex-default': { inputPer1M: 1.25, outputPer1M: 10 },
  'gpt-5.2-codex': { inputPer1M: 1.75, outputPer1M: 14 },
};

test('价格表命中：按百万 token 单价计算', () => {
  const cost = computeCostUsd(PRICING, 'codex-default', 200_000, 80_000);
  assert.equal(cost, 0.25 + 0.8);
});

test('精确模型键优先于默认键', () => {
  const cost = computeCostUsd(PRICING, 'gpt-5.2-codex', 1_000_000, 0);
  assert.equal(cost, 1.75);
});

test('未配置的模型返回 null（不瞎算）', () => {
  assert.equal(computeCostUsd(PRICING, 'unknown-model', 100, 100), null);
  assert.equal(computeCostUsd({}, 'codex-default', 100, 100), null);
});

test('零用量成本为 0', () => {
  assert.equal(computeCostUsd(PRICING, 'codex-default', 0, 0), 0);
});
