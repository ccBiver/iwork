import { useEffect, useMemo, useRef, useState } from 'react';
import type { Agent, TaskCard, TaskStatus } from '@iwork/shared';
import { api, useLiveEvents } from '../lib/api.ts';
import { AvatarSprite } from '../office/AvatarSprite.tsx';

// work 目标的执行流程图（只读）：按依赖深度自上而下分层——没有前置的在最上面，
// 箭头向下指到"被它解锁"的任务，清楚呈现阶段与先后；无依赖时平铺成网格。

const STATUS_META: Record<TaskStatus, { label: string; color: string }> = {
  backlog: { label: '待开始', color: '#8a8f98' },
  todo: { label: '待开始', color: '#8a8f98' },
  in_progress: { label: '进行中', color: '#5bd6a0' },
  review: { label: '待验收', color: '#e0a64e' },
  done: { label: '已完成', color: '#7da7e8' },
};

const NODE_W = 188;
const NODE_H = 60;
const GAP_X = 26;
const ROW_GAP = 44; // 行距（留给依赖连线箭头）

export function GoalFlow({ goalId }: { goalId: string }) {
  const [tasks, setTasks] = useState<TaskCard[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [wrapW, setWrapW] = useState(0);
  const [hover, setHover] = useState<string | null>(null);

  const refresh = () => {
    api.tasks
      .list()
      .then((all) => setTasks(all.filter((t) => t.goalId === goalId)))
      .catch(() => undefined);
  };

  useEffect(() => {
    refresh();
    api.agents.list().then(setAgents).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goalId]);

  useLiveEvents((event) => {
    if (event.type === 'task.updated' || event.type === 'session.end' || event.type === 'session.start') refresh();
  });

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setWrapW(w);
    });
    ro.observe(el);
    setWrapW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // 依赖深度分层：无前置=第 0 层，其余 = max(前置层)+1
  const { byId, ordered } = useMemo(() => {
    const map = new Map(tasks.map((t) => [t.id, t]));
    const d = new Map<string, number>();
    const resolve = (t: TaskCard, seen: Set<string>): number => {
      if (d.has(t.id)) return d.get(t.id)!;
      if (seen.has(t.id)) return 0;
      seen.add(t.id);
      const deps = (t.deps ?? []).map((id) => map.get(id)).filter((x): x is TaskCard => !!x);
      const l = deps.length ? 1 + Math.max(...deps.map((x) => resolve(x, seen))) : 0;
      d.set(t.id, l);
      return l;
    };
    for (const t of tasks) resolve(t, new Set());
    const idx = new Map(tasks.map((t, i) => [t.id, i]));
    const ord = [...tasks].sort((a, b) => (d.get(a.id)! - d.get(b.id)!) || (idx.get(a.id)! - idx.get(b.id)!));
    return { byId: map, ordered: ord };
  }, [tasks]);

  const hasDeps = tasks.some((t) => (t.deps ?? []).length > 0);
  const isDone = (t: TaskCard | undefined): boolean => t?.status === 'done';
  const depsSatisfied = (t: TaskCard): boolean => (t.deps ?? []).every((id) => isDone(byId.get(id)));
  const actionable = (t: TaskCard): boolean => (t.status === 'todo' || t.status === 'backlog') && depsSatisfied(t);

  const nodeCard = (task: TaskCard, posStyle?: React.CSSProperties) => {
    const meta = STATUS_META[task.status];
    const agent = agents.find((a) => a.id === task.assigneeId);
    const hot = actionable(task);
    const running = task.status === 'in_progress';
    return (
      <div
        key={task.id}
        title={task.title}
        style={{
          width: NODE_W,
          height: NODE_H,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '0 10px',
          boxSizing: 'border-box',
          borderRadius: 10,
          background: 'var(--surface-2)',
          border: `1.5px solid ${running || hot ? meta.color : 'var(--hairline)'}`,
          boxShadow: hot ? `0 0 0 3px ${meta.color}22` : undefined,
          opacity: task.status === 'done' ? 0.7 : 1,
          ...posStyle,
        }}
      >
        <div style={{ width: 30, height: 30, flexShrink: 0 }}>
          {agent ? (
            <AvatarSprite agentId={agent.id} size={30} state={running ? 'working' : 'idle'} />
          ) : (
            <span style={{ width: 30, height: 30, borderRadius: '50%', background: 'var(--hairline)', display: 'inline-block' }} />
          )}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {task.title}
          </div>
          <div style={{ fontSize: 11, color: meta.color, marginTop: 1 }}>
            {hot ? '可开工' : meta.label}
            <span style={{ color: 'var(--ink-subtle)' }}> · {agent?.name ?? '待分配'}</span>
          </div>
        </div>
      </div>
    );
  };

  const header = (
    <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-muted)', marginBottom: 8 }}>
      {hasDeps ? '执行流程（按依赖，自上而下）' : '执行流程（并行）'}
    </div>
  );

  if (tasks.length === 0) return null;

  // 无依赖：平铺网格、自动换行（无连线）
  if (!hasDeps) {
    return (
      <div style={{ flexShrink: 0, marginBottom: 14 }} ref={wrapRef}>
        {header}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>{ordered.map((t) => nodeCard(t))}</div>
      </div>
    );
  }

  // 有依赖：S 形蛇形铺排——按拓扑序铺满一行换行，奇数行从右往左；真实依赖画箭头。
  const perRow = Math.max(1, Math.floor((Math.max(wrapW, NODE_W) + GAP_X) / (NODE_W + GAP_X)));
  const pos = new Map<string, { x: number; y: number }>();
  ordered.forEach((t, k) => {
    const row = Math.floor(k / perRow);
    const inRow = k % perRow;
    const col = row % 2 === 0 ? inRow : perRow - 1 - inRow;
    pos.set(t.id, { x: col * (NODE_W + GAP_X), y: row * (NODE_H + ROW_GAP) });
  });
  const rows = Math.ceil(ordered.length / perRow);
  const flowW = Math.min(perRow, ordered.length) * (NODE_W + GAP_X) - GAP_X;
  const flowH = Math.max(NODE_H, rows * (NODE_H + ROW_GAP) - ROW_GAP);

  // 边界交点：从节点中心朝目标方向，落在节点矩形边上（让箭头连到卡片边缘而非中心）
  const border = (p: { x: number; y: number }, tx: number, ty: number) => {
    const cx = p.x + NODE_W / 2;
    const cy = p.y + NODE_H / 2;
    const dx = tx - cx;
    const dy = ty - cy;
    if (dx === 0 && dy === 0) return { x: cx, y: cy };
    const tX = dx !== 0 ? NODE_W / 2 / Math.abs(dx) : Infinity;
    const tY = dy !== 0 ? NODE_H / 2 / Math.abs(dy) : Infinity;
    const tt = Math.min(tX, tY);
    return { x: cx + dx * tt, y: cy + dy * tt };
  };

  // 边：dep（前置）→ 依赖它的任务，带方向箭头
  const edges = ordered.flatMap((t) =>
    (t.deps ?? [])
      .map((depId) => ({ depId, taskId: t.id, a: pos.get(depId), b: pos.get(t.id), done: isDone(byId.get(depId)) }))
      .filter((e) => e.a && e.b),
  ) as Array<{ depId: string; taskId: string; a: { x: number; y: number }; b: { x: number; y: number }; done: boolean }>;

  const hoverTask = hover ? byId.get(hover) : undefined;
  const hoverDeps = new Set(hoverTask?.deps ?? []);
  const depNames = hoverTask ? (hoverTask.deps ?? []).map((id) => byId.get(id)?.title).filter(Boolean) : [];

  return (
    <div style={{ flexShrink: 0, marginBottom: 14 }} ref={wrapRef}>
      {header}
      <div style={{ position: 'relative', width: Math.max(NODE_W, flowW), height: flowH }}>
        <svg width={Math.max(NODE_W, flowW)} height={flowH} style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'visible' }}>
          <defs>
            <marker id="gf-arrow" markerWidth="7" markerHeight="7" refX="5.5" refY="3" orient="auto">
              <path d="M0,0 L6,3 L0,6 Z" fill="var(--hairline-strong)" />
            </marker>
            <marker id="gf-arrow-hot" markerWidth="8" markerHeight="8" refX="6" refY="3.2" orient="auto">
              <path d="M0,0 L6.4,3.2 L0,6.4 Z" fill="var(--accent)" />
            </marker>
          </defs>
          {edges.map((e, i) => {
            // 悬停某任务时，连到它的前置边高亮，其余淡化
            const related = hover ? e.taskId === hover : false;
            const dim = hover && !related;
            const s = border(e.a, e.b.x + NODE_W / 2, e.b.y + NODE_H / 2);
            const t2 = border(e.b, e.a.x + NODE_W / 2, e.a.y + NODE_H / 2);
            const mx = (s.x + t2.x) / 2;
            const my = (s.y + t2.y) / 2;
            return (
              <path
                key={i}
                d={`M ${s.x} ${s.y} Q ${mx} ${my} ${t2.x} ${t2.y}`}
                fill="none"
                stroke={related ? 'var(--accent)' : e.done ? 'rgba(125,167,232,0.55)' : 'var(--hairline-strong)'}
                strokeWidth={related ? 2.2 : 1.5}
                strokeOpacity={dim ? 0.2 : 1}
                markerEnd={`url(#${related ? 'gf-arrow-hot' : 'gf-arrow'})`}
              />
            );
          })}
        </svg>
        {ordered.map((t) => {
          const p = pos.get(t.id)!;
          const isHover = hover === t.id;
          const isDep = hover ? hoverDeps.has(t.id) : false;
          const dim = !!hover && !isHover && !isDep;
          const meta = STATUS_META[t.status];
          const agent = agents.find((a) => a.id === t.assigneeId);
          const hot = actionable(t);
          const running = t.status === 'in_progress';
          return (
            <div
              key={t.id}
              title={t.title}
              onMouseEnter={() => setHover(t.id)}
              onMouseLeave={() => setHover((h) => (h === t.id ? null : h))}
              style={{
                position: 'absolute',
                left: p.x,
                top: p.y,
                width: NODE_W,
                height: NODE_H,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '0 10px',
                boxSizing: 'border-box',
                borderRadius: 10,
                background: 'var(--surface-2)',
                border: `1.5px solid ${isDep ? 'var(--accent)' : running || hot ? meta.color : 'var(--hairline)'}`,
                boxShadow: isHover ? '0 0 0 3px var(--accent-soft)' : hot ? `0 0 0 3px ${meta.color}22` : undefined,
                opacity: dim ? 0.4 : t.status === 'done' ? 0.75 : 1,
                transition: 'opacity 120ms, border-color 120ms',
                cursor: 'default',
              }}
            >
              <div style={{ width: 30, height: 30, flexShrink: 0 }}>
                {agent ? (
                  <AvatarSprite agentId={agent.id} size={30} state={running ? 'working' : 'idle'} />
                ) : (
                  <span style={{ width: 30, height: 30, borderRadius: '50%', background: 'var(--hairline)', display: 'inline-block' }} />
                )}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {t.title}
                </div>
                <div style={{ fontSize: 11, color: meta.color, marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {hot ? '可开工' : meta.label}
                  <span style={{ color: 'var(--ink-subtle)' }}> · {agent?.name ?? '待分配'}</span>
                </div>
              </div>
            </div>
          );
        })}
        {/* 悬停提示：显示该任务的前置依赖 */}
        {hoverTask && pos.get(hoverTask.id) && (
          <div
            style={{
              position: 'absolute',
              left: pos.get(hoverTask.id)!.x,
              top: pos.get(hoverTask.id)!.y - 30,
              maxWidth: NODE_W + 80,
              padding: '4px 9px',
              borderRadius: 7,
              background: 'var(--ink)',
              color: 'var(--canvas)',
              fontSize: 11,
              fontWeight: 500,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              pointerEvents: 'none',
              zIndex: 10,
            }}
          >
            {depNames.length ? `依赖：${depNames.join('、')}` : '无前置依赖，可直接开工'}
          </div>
        )}
      </div>
    </div>
  );
}
