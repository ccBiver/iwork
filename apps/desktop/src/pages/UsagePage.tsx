import { useCallback, useEffect, useState } from 'react';
import type { PricingTable, UsageSummaryRow } from '@iwork/shared';
import { api, useLiveEvents, type UsageDailyRow } from '../lib/api.ts';

interface PricingDraftRow {
  model: string;
  inputPer1M: string;
  outputPer1M: string;
}

function tableToDraft(table: PricingTable): PricingDraftRow[] {
  return Object.entries(table).map(([model, entry]) => ({
    model,
    inputPer1M: String(entry.inputPer1M),
    outputPer1M: String(entry.outputPer1M),
  }));
}

function draftToTable(rows: PricingDraftRow[]): PricingTable {
  const table: PricingTable = {};
  for (const row of rows) {
    const model = row.model.trim();
    const input = Number(row.inputPer1M);
    const output = Number(row.outputPer1M);
    if (model && Number.isFinite(input) && Number.isFinite(output)) {
      table[model] = { inputPer1M: input, outputPer1M: output };
    }
  }
  return table;
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

export function UsagePage() {
  const [rows, setRows] = useState<UsageSummaryRow[]>([]);
  const [daily, setDaily] = useState<UsageDailyRow[]>([]);
  const [pricing, setPricing] = useState<PricingDraftRow[]>([]);
  const [saved, setSaved] = useState(false);
  const [budgetInput, setBudgetInput] = useState('');
  const [budgetInfo, setBudgetInfo] = useState<{ dailyUsd: number; todayUsd: number } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.budget.get().then((info) => {
      setBudgetInfo(info);
      setBudgetInput(info.dailyUsd > 0 ? String(info.dailyUsd) : '');
    }).catch(() => undefined);
  }, []);

  const saveBudget = async () => {
    const value = Number(budgetInput);
    if (!Number.isFinite(value) || value < 0) return setError('预算须为非负数字');
    try {
      setBudgetInfo(await api.budget.put(value));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const refresh = useCallback(() => {
    api.usage.summary().then(setRows).catch((e: Error) => setError(e.message));
    api.usage.daily().then(setDaily).catch(() => undefined);
  }, []);

  useEffect(() => {
    api.pricing.get().then((table) => setPricing(tableToDraft(table))).catch(() => undefined);
  }, []);

  const updateRow = (index: number, patch: Partial<PricingDraftRow>) => {
    setPricing((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const savePricing = async () => {
    try {
      const table = await api.pricing.put(draftToTable(pricing));
      setPricing(tableToDraft(table));
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(refresh, [refresh]);
  useLiveEvents((event) => {
    if (event.type === 'usage') refresh();
  });

  const totals = rows.reduce(
    (acc, row) => ({
      sessions: acc.sessions + row.sessions,
      input: acc.input + row.inputTokens,
      output: acc.output + row.outputTokens,
      cost: acc.cost + row.costUsd,
    }),
    { sessions: 0, input: 0, output: 0, cost: 0 },
  );

  return (
    <>
      <h1 className="page-title">用量</h1>
      <p className="page-sub">按成员与模型聚合的 token 消耗与成本（Codex 暂无单价，仅计 token）</p>
      {error && <div style={{ color: 'var(--danger)' }}>{error}</div>}

      {daily.length > 0 && (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>近 14 天 token 消耗</div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', height: 90 }}>
            {daily.map((d) => {
              const total = d.inputTokens + d.outputTokens;
              const max = Math.max(...daily.map((x) => x.inputTokens + x.outputTokens), 1);
              return (
                <div key={d.day} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                  <div
                    title={`${d.day}：${formatTokens(total)} tokens${d.costUsd > 0 ? `，$${d.costUsd.toFixed(4)}` : ''}`}
                    style={{
                      width: 28,
                      height: Math.max(4, Math.round((total / max) * 60)),
                      background: 'var(--accent)',
                      borderRadius: 3,
                    }}
                  />
                  <span className="muted" style={{ fontSize: 10.5 }}>{d.day.slice(5)}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="panel">
        <table className="usage">
          <thead>
            <tr>
              <th>Agent</th>
              <th>模型</th>
              <th>会话数</th>
              <th>输入 tokens</th>
              <th>输出 tokens</th>
              <th>成本 (USD)</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  还没有用量记录——去「团队」页给某个成员派个活试试
                </td>
              </tr>
            )}
            {rows.map((row) => (
              <tr key={`${row.agentId}-${row.model}`}>
                <td>{row.agentName}</td>
                <td>{row.model}</td>
                <td className="num">{row.sessions}</td>
                <td className="num">{formatTokens(row.inputTokens)}</td>
                <td className="num">{formatTokens(row.outputTokens)}</td>
                <td className="num">{row.costUsd > 0 ? `$${row.costUsd.toFixed(4)}` : '—'}</td>
              </tr>
            ))}
            {rows.length > 0 && (
              <tr style={{ fontWeight: 600 }}>
                <td>合计</td>
                <td />
                <td className="num">{totals.sessions}</td>
                <td className="num">{formatTokens(totals.input)}</td>
                <td className="num">{formatTokens(totals.output)}</td>
                <td className="num">{totals.cost > 0 ? `$${totals.cost.toFixed(4)}` : '—'}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="panel" style={{ marginTop: 16 }}>
        <div className="form-row" style={{ alignItems: 'center' }}>
          <span className="muted" style={{ fontSize: 12 }}>🛡 每日预算（USD，0 或留空=不限）：</span>
          <input
            placeholder="如 5"
            style={{ width: 100 }}
            value={budgetInput}
            onChange={(e) => setBudgetInput(e.target.value)}
          />
          <button className="ghost" onClick={() => void saveBudget()}>保存</button>
          {budgetInfo && (
            <span className="muted" style={{ fontSize: 12 }}>
              今日已花 ${budgetInfo.todayUsd.toFixed(2)}
              {budgetInfo.dailyUsd > 0 && ` / 上限 $${budgetInfo.dailyUsd}`}
              {budgetInfo.dailyUsd > 0 && budgetInfo.todayUsd >= budgetInfo.dailyUsd && (
                <span style={{ color: 'var(--danger)' }}>（已熔断，新会话将被拒绝）</span>
              )}
            </span>
          )}
        </div>
        <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>
          价格表（$/百万 token）——用于补算不带成本的后端（如 Codex）；只对保存后的新会话生效。
          模型键需与用量表"模型"列一致，如 codex-default。
        </div>
        {pricing.map((row, index) => (
          <div key={index} className="form-row">
            <input placeholder="模型键" style={{ width: 200 }} value={row.model} onChange={(e) => updateRow(index, { model: e.target.value })} />
            <input placeholder="输入 $/1M" style={{ width: 110 }} value={row.inputPer1M} onChange={(e) => updateRow(index, { inputPer1M: e.target.value })} />
            <input placeholder="输出 $/1M" style={{ width: 110 }} value={row.outputPer1M} onChange={(e) => updateRow(index, { outputPer1M: e.target.value })} />
            <button className="ghost" onClick={() => setPricing((prev) => prev.filter((_, i) => i !== index))}>✕</button>
          </div>
        ))}
        <div className="form-row" style={{ marginBottom: 0 }}>
          <button className="ghost" onClick={() => setPricing((prev) => [...prev, { model: '', inputPer1M: '', outputPer1M: '' }])}>
            + 添加模型
          </button>
          <button className="primary" onClick={() => void savePricing()}>保存价格表</button>
          {saved && <span style={{ color: 'var(--success)', fontSize: 12.5 }}>已保存</span>}
        </div>
      </div>
    </>
  );
}
