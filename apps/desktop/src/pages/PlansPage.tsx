import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlanItem, PlanProposal, PlanProvision } from '@iwork/shared';
import { api } from '../lib/api.ts';
import { Icon, ICON_PATHS } from '../lib/icons.tsx';
import { navigateTo } from '../lib/nav.ts';
import { relativeTime, startTaskDraft } from '../lib/taskRecords.ts';

// 已定方案 → 带给任务页的 brief（比一行字准，秘书据此拆 work）
function briefFromProposal(p: PlanProposal): string {
  const parts = [p.goal];
  if (p.decisions.length) parts.push(`关键决定：\n${p.decisions.map((d) => `- ${d}`).join('\n')}`);
  if (p.steps.length) parts.push(`执行步骤：\n${p.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`);
  return parts.join('\n\n');
}

type RefineState = {
  plan: PlanItem;
  phase: 'loading' | 'questions' | 'proposal' | 'provision';
  questions: string[];
  answers: string[];
  extra: string;
  proposal: PlanProposal | null;
  provision: PlanProvision | null;
  creating: boolean;
  busy: boolean;
  error: string;
  feedbackMode: 'questions' | 'proposal' | null; // 正在填"哪里跑偏/要改"的反馈
  feedbackText: string;
};
type CacheEntry = { questions: string[]; answers: string[]; extra: string; proposal: PlanProposal | null };

export function PlansPage() {
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [refine, setRefine] = useState<RefineState | null>(null);
  // 缓存进行中的完善（澄清问题/答案/方案）：取消后重开不重新生成
  const cacheRef = useRef<Map<string, CacheEntry>>(new Map());

  const refresh = useCallback(() => {
    api.plans.list().then(setPlans).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(refresh, [refresh]);

  // 进行中的完善状态自动写回缓存
  useEffect(() => {
    if (refine && refine.plan.status !== 'refined' && refine.phase !== 'loading') {
      cacheRef.current.set(refine.plan.id, { questions: refine.questions, answers: refine.answers, extra: refine.extra, proposal: refine.proposal });
    }
  }, [refine]);

  const add = async () => {
    if (!text.trim()) return;
    try {
      await api.plans.create(text.trim());
      setText('');
      setError('');
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const remove = (id: string) => {
    cacheRef.current.delete(id);
    void api.plans.remove(id).then(refresh).catch(() => undefined);
  };

  const start = (plan: PlanItem) => {
    const refined = plan.status === 'refined' && plan.proposal;
    startTaskDraft(refined ? briefFromProposal(plan.proposal!) : plan.text, refined ? 'work' : 'code');
    navigateTo('task');
    void api.plans.remove(plan.id).then(refresh).catch(() => undefined);
  };

  const base = { provision: null, creating: false, feedbackMode: null, feedbackText: '' } as const;
  const openRefine = (plan: PlanItem) => {
    if (plan.status === 'refined' && plan.proposal) {
      setRefine({ plan, phase: 'proposal', questions: [], answers: [], extra: '', proposal: plan.proposal, busy: false, error: '', ...base });
      return;
    }
    const cached = cacheRef.current.get(plan.id);
    if (cached) {
      setRefine({ plan, phase: cached.proposal ? 'proposal' : 'questions', questions: cached.questions, answers: cached.answers, extra: cached.extra, proposal: cached.proposal, busy: false, error: '', ...base });
      return;
    }
    setRefine({ plan, phase: 'loading', questions: [], answers: [], extra: '', proposal: null, busy: true, error: '', ...base });
    api.plans
      .clarify(plan.text)
      .then(({ questions }) => setRefine((r) => (r && r.plan.id === plan.id ? { ...r, phase: 'questions', questions, answers: questions.map(() => ''), busy: false } : r)))
      .catch((e: Error) => setRefine((r) => (r && r.plan.id === plan.id ? { ...r, phase: 'questions', error: e.message, busy: false } : r)));
  };

  const submitAnswers = () => {
    const cur = refine;
    if (!cur) return;
    setRefine({ ...cur, busy: true, error: '' });
    const qa = cur.questions.map((q, i) => ({ q, a: cur.answers[i] ?? '' }));
    if (cur.extra.trim()) qa.push({ q: '用户补充', a: cur.extra.trim() });
    api.plans
      .proposal(cur.plan.text, qa)
      .then((proposal) => setRefine((r) => (r && r.plan.id === cur.plan.id ? { ...r, phase: 'proposal', proposal, busy: false } : r)))
      .catch((e: Error) => setRefine((r) => (r ? { ...r, busy: false, error: e.message } : r)));
  };

  const saveProposal = () => {
    const cur = refine;
    if (!cur || !cur.proposal) return;
    void api.plans
      .update(cur.plan.id, { status: 'refined', proposal: cur.proposal })
      .then(() => {
        cacheRef.current.delete(cur.plan.id);
        setRefine(null);
        refresh();
      })
      .catch((e: Error) => setRefine((r) => (r ? { ...r, error: e.message } : r)));
  };

  const openFeedback = (mode: 'questions' | 'proposal') => setRefine((r) => (r ? { ...r, feedbackMode: mode, feedbackText: '' } : r));
  const cancelFeedback = () => setRefine((r) => (r ? { ...r, feedbackMode: null } : r));

  // 带反馈迭代：问题阶段→结合反馈重出问题；方案阶段→不回问题页，带当前方案+反馈直接重出方案
  const confirmFeedback = () => {
    const cur = refine;
    if (!cur || !cur.feedbackMode) return;
    const fb = cur.feedbackText.trim();
    const qa = cur.questions.map((q, i) => ({ q, a: cur.answers[i] ?? '' }));
    if (cur.extra.trim()) qa.push({ q: '用户补充', a: cur.extra.trim() });
    if (cur.feedbackMode === 'questions') {
      cacheRef.current.delete(cur.plan.id);
      setRefine({ ...cur, phase: 'loading', feedbackMode: null, busy: true, error: '', questions: [], answers: [], proposal: null });
      api.plans
        .clarify(cur.plan.text, { feedback: fb, qa })
        .then(({ questions }) => setRefine((r) => (r && r.plan.id === cur.plan.id ? { ...r, phase: 'questions', questions, answers: questions.map(() => ''), busy: false } : r)))
        .catch((e: Error) => setRefine((r) => (r && r.plan.id === cur.plan.id ? { ...r, phase: 'questions', error: e.message, busy: false } : r)));
    } else {
      setRefine({ ...cur, busy: true, feedbackMode: null, error: '' });
      api.plans
        .proposal(cur.plan.text, qa, { prior: cur.proposal ?? undefined, feedback: fb })
        .then((proposal) => setRefine((r) => (r && r.plan.id === cur.plan.id ? { ...r, phase: 'proposal', proposal, busy: false } : r)))
        .catch((e: Error) => setRefine((r) => (r ? { ...r, busy: false, error: e.message } : r)));
    }
  };

  // 一键补齐：拉取秘书拟的新组 + 角色预览
  const openProvision = () => {
    const cur = refine;
    if (!cur || !cur.proposal) return;
    setRefine({ ...cur, phase: 'provision', busy: true, error: '', provision: null });
    api.plans
      .provision(cur.proposal.goal || cur.plan.text, cur.proposal.gaps)
      .then((provision) => setRefine((r) => (r && r.plan.id === cur.plan.id ? { ...r, phase: 'provision', provision, busy: false } : r)))
      .catch((e: Error) => setRefine((r) => (r ? { ...r, busy: false, error: e.message, phase: 'proposal' } : r)));
  };

  // 确认创建：先生成缺的技能并入库，再按人设建角色（带新组）；形象用默认小人
  const createProvision = async () => {
    const cur = refine;
    if (!cur || !cur.provision || !cur.proposal) return;
    setRefine({ ...cur, creating: true, error: '' });
    try {
      for (const name of cur.proposal.gaps.skills) {
        try {
          const gen = await api.skills.generate(`${name}（用于：${cur.proposal.goal}）`);
          await api.skills.save(gen);
        } catch {
          // 单个技能生成失败不阻断
        }
      }
      for (const role of cur.provision.roles) {
        await api.agents.create({
          name: role.name,
          backend: role.backend,
          title: role.title,
          teams: [cur.provision.teamName],
          skills: role.skills,
          systemPrompt: role.systemPrompt,
        });
      }
      // 缺口已补，清掉方案里的 gaps 并存回，卡片不再显示缺口
      const filled = { ...cur.proposal, gaps: { roles: [], skills: [] } };
      await api.plans.update(cur.plan.id, { status: 'refined', proposal: filled });
      cacheRef.current.delete(cur.plan.id);
      setRefine(null);
      refresh();
    } catch (e) {
      setRefine((r) => (r ? { ...r, creating: false, error: (e as Error).message } : r));
    }
  };

  return (
    <>
      <h1 className="page-title">计划</h1>
      <p className="page-sub">随手记下后续想做的事；点「完善方案」让秘书帮你把想法问清楚、定下来，再一键变任务</p>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4, maxWidth: 560 }}>
        <input
          placeholder="想做点什么？回车记进计划…"
          style={{ flex: 1, minWidth: 0 }}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void add()}
        />
        <button className="primary" disabled={!text.trim()} onClick={() => void add()}>
          添加
        </button>
      </div>
      {error && <div style={{ color: 'var(--danger)', fontSize: 12.5, marginBottom: 6 }}>{error}</div>}

      {plans.length === 0 ? (
        <div style={{ padding: '64px 0', color: 'var(--ink-subtle)', textAlign: 'center' }}>
          <div style={{ display: 'inline-flex', marginBottom: 10, opacity: 0.6 }}>
            <Icon paths={[...ICON_PATHS.sparkles]} size={34} strokeWidth={1.3} />
          </div>
          <div style={{ fontSize: 13.5, color: 'var(--ink-muted)' }}>还没有计划</div>
          <div style={{ fontSize: 12.5, marginTop: 3 }}>把后续想做的事记下来，想动手时让秘书帮你完善方案、一键变任务</div>
        </div>
      ) : (
        <div className="plan-grid">
          {plans.map((plan) => (
            <PlanNote key={plan.id} plan={plan} onRefine={() => openRefine(plan)} onStart={() => start(plan)} onRemove={() => remove(plan.id)} />
          ))}
        </div>
      )}

      {refine && (
        <RefineModal
          state={refine}
          onAnswer={(i, v) => setRefine((r) => (r ? { ...r, answers: r.answers.map((a, j) => (j === i ? v : a)) } : r))}
          onExtra={(v) => setRefine((r) => (r ? { ...r, extra: v } : r))}
          onClose={() => setRefine(null)}
          onSubmit={submitAnswers}
          onSave={saveProposal}
          onOpenFeedback={openFeedback}
          onFeedbackText={(v) => setRefine((r) => (r ? { ...r, feedbackText: v } : r))}
          onFeedbackCancel={cancelFeedback}
          onFeedbackConfirm={confirmFeedback}
          onProvision={openProvision}
          onBackToProposal={() => setRefine((r) => (r ? { ...r, phase: 'proposal' } : r))}
          onTeamName={(v) => setRefine((r) => (r && r.provision ? { ...r, provision: { ...r.provision, teamName: v } } : r))}
          onRoleName={(i, v) => setRefine((r) => (r && r.provision ? { ...r, provision: { ...r.provision, roles: r.provision.roles.map((ro, j) => (j === i ? { ...ro, name: v } : ro)) } } : r))}
          onRemoveRole={(i) => setRefine((r) => (r && r.provision ? { ...r, provision: { ...r.provision, roles: r.provision.roles.filter((_, j) => j !== i) } } : r))}
          onCreate={createProvision}
        />
      )}
    </>
  );
}

// 便签卡：草稿与已定方案统一成网格里的小卡，hover 出操作；已定方案多显示目标摘要与缺口
function PlanNote({ plan, onRefine, onStart, onRemove }: { plan: PlanItem; onRefine: () => void; onStart: () => void; onRemove: () => void }) {
  const refined = plan.status === 'refined' && plan.proposal ? plan.proposal : null;
  const gapCount = refined ? refined.gaps.roles.length + refined.gaps.skills.length : 0;
  return (
    <div className="plan-note">
      <button className="note-del icon-btn danger" aria-label="删除计划" title="删除计划" onClick={onRemove}>
        <Icon paths={ICON_PATHS.x} size={13} />
      </button>
      <div style={{ flex: 1 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 6 }}>
          <span className="plan-dot" style={{ background: refined ? 'var(--success)' : 'var(--accent)' }} />
          {refined && <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--success)', background: 'var(--accent-soft)', borderRadius: 99, padding: '1px 7px' }}>已定方案</span>}
        </div>
        <div className="note-text">{plan.text}</div>
        {refined && <div className="note-goal">{refined.goal}</div>}
        {refined && (refined.steps.length > 0 || gapCount > 0) && (
          <div className="note-meta">
            {refined.steps.length > 0 ? `${refined.steps.length} 步` : ''}
            {gapCount > 0 ? `${refined.steps.length > 0 ? ' · ' : ''}缺 ${gapCount} 项` : refined.steps.length > 0 ? ' · 齐备' : ''}
          </div>
        )}
      </div>
      <div className="note-foot">
        <span className="note-time muted">{relativeTime(new Date(plan.createdAt).getTime())}</span>
        <span className="note-actions">
          <button className="ghost" style={{ padding: '3px 10px', fontSize: 12 }} onClick={onRefine}>{refined ? '查看' : '完善'}</button>
          <button className="primary" style={{ padding: '3px 12px', fontSize: 12 }} onClick={onStart}>开始</button>
        </span>
      </div>
    </div>
  );
}

function RefineModal({
  state,
  onAnswer,
  onExtra,
  onClose,
  onSubmit,
  onSave,
  onOpenFeedback,
  onFeedbackText,
  onFeedbackCancel,
  onFeedbackConfirm,
  onProvision,
  onBackToProposal,
  onTeamName,
  onRoleName,
  onRemoveRole,
  onCreate,
}: {
  state: RefineState;
  onAnswer: (i: number, v: string) => void;
  onExtra: (v: string) => void;
  onClose: () => void;
  onSubmit: () => void;
  onSave: () => void;
  onOpenFeedback: (mode: 'questions' | 'proposal') => void;
  onFeedbackText: (v: string) => void;
  onFeedbackCancel: () => void;
  onFeedbackConfirm: () => void;
  onProvision: () => void;
  onBackToProposal: () => void;
  onTeamName: (v: string) => void;
  onRoleName: (i: number, v: string) => void;
  onRemoveRole: (i: number) => void;
  onCreate: () => void;
}) {
  const { plan, phase, questions, answers, extra, proposal, provision, busy, creating, error, feedbackMode, feedbackText } = state;
  return (
    <div
      style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}
      onClick={() => !busy && onClose()}
    >
      <div className="panel" style={{ width: 'min(560px, 92vw)', maxHeight: '84vh', display: 'flex', flexDirection: 'column', padding: 20, boxShadow: 'var(--shadow-pop)' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ flexShrink: 0, marginBottom: 12, display: 'flex', alignItems: 'flex-start', gap: 8 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 600 }}>完善方案</div>
            <div className="muted" style={{ fontSize: 12.5, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{plan.text}</div>
          </div>
          {phase === 'questions' && !feedbackMode && (
            <button className="ghost" style={{ flexShrink: 0, padding: '3px 11px', fontSize: 12 }} onClick={() => onOpenFeedback('questions')} disabled={busy} title="说说哪里跑偏，让秘书重出问题">
              重新生成
            </button>
          )}
        </div>

        <div style={{ overflowY: 'auto', flex: 1, minHeight: 0 }}>
          {phase === 'loading' && <div className="muted" style={{ fontSize: 13, padding: '16px 0' }}>秘书在想要问你什么…</div>}

          {phase === 'questions' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="muted" style={{ fontSize: 12.5 }}>回答几个关键问题，帮秘书把方案定准（可留空）：</div>
              {questions.map((q, i) => (
                <div key={i}>
                  <div style={{ fontSize: 13, marginBottom: 5 }}>{i + 1}. {q}</div>
                  <input style={{ width: '100%' }} value={answers[i] ?? ''} onChange={(e) => onAnswer(i, e.target.value)} placeholder="你的回答…" />
                </div>
              ))}
              <div>
                <div style={{ fontSize: 13, marginBottom: 5 }}>补充（可选）</div>
                <textarea style={{ width: '100%', minHeight: 60, resize: 'vertical' }} value={extra} onChange={(e) => onExtra(e.target.value)} placeholder="还有别的要补充说明的…" />
              </div>
            </div>
          )}

          {phase === 'proposal' && proposal && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <Section title="目标"><div style={{ fontSize: 13.5, fontWeight: 600 }}>{proposal.goal}</div></Section>
              {proposal.decisions.length > 0 && (
                <Section title="关键决定">
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.7, color: 'var(--ink-muted)' }}>{proposal.decisions.map((d, i) => <li key={i}>{d}</li>)}</ul>
                </Section>
              )}
              {proposal.steps.length > 0 && (
                <Section title="执行步骤">
                  <ol style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.7, color: 'var(--ink-muted)' }}>{proposal.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
                </Section>
              )}
              {(proposal.gaps.roles.length > 0 || proposal.gaps.skills.length > 0) && (
                <Section title="还缺什么">
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {proposal.gaps.roles.map((r, i) => <Chip key={`r${i}`} label={`角色：${r}`} />)}
                    {proposal.gaps.skills.map((s, i) => <Chip key={`s${i}`} label={`技能：${s}`} />)}
                  </div>
                  <button className="ghost" style={{ marginTop: 10, padding: '4px 12px', fontSize: 12.5 }} onClick={onProvision} disabled={busy}>
                    一键补齐这些缺口
                  </button>
                </Section>
              )}
            </div>
          )}

          {phase === 'provision' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {busy && !provision ? (
                <div className="muted" style={{ fontSize: 13, padding: '12px 0' }}>秘书在设计要新建的组和角色…</div>
              ) : provision ? (
                <>
                  <Section title="新建组">
                    <input style={{ width: '100%' }} value={provision.teamName} onChange={(e) => onTeamName(e.target.value)} placeholder="组名" />
                  </Section>
                  <Section title={`新建角色（${provision.roles.length}）`}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {provision.roles.map((role, i) => (
                        <div key={i} style={{ border: '1px solid var(--hairline)', borderRadius: 10, padding: '9px 11px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <input style={{ flex: 1, minWidth: 0 }} value={role.name} onChange={(e) => onRoleName(i, e.target.value)} placeholder="角色名" />
                            <span style={{ flexShrink: 0, fontSize: 11, fontWeight: 600, color: role.backend === 'codex' ? '#34d399' : '#e89a7e' }}>{role.backend}</span>
                            <button className="icon-btn danger" aria-label="移除" title="不创建这个角色" onClick={() => onRemoveRole(i)}>
                              <Icon paths={ICON_PATHS.x} size={13} />
                            </button>
                          </div>
                          {role.title && <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{role.title}</div>}
                          {role.systemPrompt && <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 4, lineHeight: 1.5 }}>{role.systemPrompt}</div>}
                          {role.skills.length > 0 && <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>技能：{role.skills.join('、')}</div>}
                        </div>
                      ))}
                    </div>
                  </Section>
                  {proposal && proposal.gaps.skills.length > 0 && (
                    <Section title="将生成技能">
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {proposal.gaps.skills.map((s, i) => <Chip key={i} label={s} />)}
                      </div>
                    </Section>
                  )}
                  <div className="muted" style={{ fontSize: 11.5 }}>形象用默认小人，创建后可在团队页自行调整。</div>
                </>
              ) : null}
            </div>
          )}

          {/* 反馈输入：填"哪里跑偏/要改"，再结合反馈重新生成 */}
          {feedbackMode && (
            <div style={{ marginTop: 14, border: '1px solid var(--hairline-strong)', borderRadius: 10, padding: 12 }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                {feedbackMode === 'questions' ? '哪里问偏了 / 想往哪个方向？' : '方案哪里要改 / 没覆盖到？'}
              </div>
              <textarea
                style={{ width: '100%', minHeight: 64, resize: 'vertical' }}
                value={feedbackText}
                onChange={(e) => onFeedbackText(e.target.value)}
                placeholder={feedbackMode === 'questions' ? '比如：重点其实是…，别纠结…' : '比如：方向应该是…；漏了…这块；把…去掉'}
                autoFocus
              />
            </div>
          )}

          {error && <div style={{ color: 'var(--danger)', fontSize: 12.5, marginTop: 10 }}>{error}</div>}
        </div>

        <div style={{ flexShrink: 0, display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          {feedbackMode ? (
            <>
              <button className="ghost" onClick={onFeedbackCancel} disabled={busy}>取消</button>
              <button className="primary" onClick={onFeedbackConfirm} disabled={busy}>
                {busy ? '生成中…' : feedbackMode === 'questions' ? '重出问题' : '重出方案'}
              </button>
            </>
          ) : (
            <>
              {phase === 'questions' && (
                <>
                  <button className="ghost" onClick={onClose} disabled={busy}>取消</button>
                  <button className="primary" onClick={onSubmit} disabled={busy}>{busy ? '生成中…' : '生成方案'}</button>
                </>
              )}
              {phase === 'proposal' && (
                <>
                  <button className="ghost" onClick={() => onOpenFeedback('proposal')} disabled={busy} title="说说哪里要改，带当前方案重出">调整方案</button>
                  <button className="primary" onClick={onSave} disabled={busy}>{plan.status === 'refined' ? '完成' : '保存方案'}</button>
                </>
              )}
              {phase === 'provision' && (
                <>
                  <button className="ghost" onClick={onBackToProposal} disabled={busy || creating}>返回</button>
                  <button className="primary" onClick={onCreate} disabled={busy || creating || !provision || provision.roles.length === 0}>
                    {creating ? '创建中…' : '确认创建'}
                  </button>
                </>
              )}
              {phase === 'loading' && <button className="ghost" onClick={onClose}>取消</button>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ink-subtle)', marginBottom: 5, letterSpacing: '0.02em' }}>{title}</div>
      {children}
    </div>
  );
}

function Chip({ label }: { label: string }) {
  return <span style={{ fontSize: 12, color: 'var(--warning)', background: 'rgba(224,166,78,0.14)', borderRadius: 99, padding: '2px 10px' }}>{label}</span>;
}
