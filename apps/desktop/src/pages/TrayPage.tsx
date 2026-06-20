import { useCallback, useEffect, useRef, useState } from 'react';
import type { Agent, IworkEvent, Session, TaskCard } from '@iwork/shared';
import { api, useLiveEvents, type ExternalSessionInfo } from '../lib/api.ts';
import { AvatarSprite } from '../office/AvatarSprite.tsx';
import { Icon, ICON_PATHS } from '../lib/icons.tsx';
import { dismissGoal, dismissSession, getTaskRecords, reloadTaskRecords, useDismissedGoals, useDismissedSessions } from '../lib/taskRecords.ts';

const RECENT_MS = 3 * 60_000;

// 普通单行的状态圆点颜色
function statusColor(status: Session['status']): string {
  if (status === 'running') return '#5bd6a0';
  if (status === 'error') return '#f0736a';
  if (status === 'cancelled') return '#6a6f78';
  return '#8a8f98';
}

// 后端徽章：与团队卡片一致——claude 橙、codex 绿、小写文字（暗色窗口用暗色主题配色）
function Badge({ kind }: { kind: 'claude' | 'codex' | 'external' }) {
  // 同款实心胶囊，仅颜色不同：claude 橙 / codex 绿 / 外部 灰
  const palette =
    kind === 'codex'
      ? { color: '#34d399', background: 'rgba(52,211,153,0.14)', text: 'codex' }
      : kind === 'external'
        ? { color: '#7da7e8', background: 'rgba(125,167,232,0.16)', text: '外部' }
        : { color: '#e89a7e', background: 'rgba(218,119,86,0.16)', text: 'claude' };
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        height: 22,
        fontSize: 11,
        fontWeight: 600,
        lineHeight: 1,
        color: palette.color,
        background: palette.background,
        borderRadius: 99,
        padding: '0 8px',
      }}
    >
      {palette.text}
    </span>
  );
}

function backendKind(agent: Agent | undefined): 'claude' | 'codex' {
  return agent?.backend === 'codex' ? 'codex' : 'claude';
}

// 特征卡（带边框）：运行中，或刚完成 6 秒内（陪着 happy 庆祝一起保留，之后取消）
function isFeatured(session: Session): boolean {
  if (session.status === 'running') return true;
  return session.status === 'done' && !!session.endedAt && Date.now() - new Date(session.endedAt).getTime() < 6_000;
}

// 头像状态：运行中跟随真实状态；刚完成 6 秒内 happy 庆祝，之后回待机（与桌宠一致）
function avatarState(session: Session, agent: Agent | undefined): string {
  if (session.status === 'running') return agent?.status === 'waiting' ? 'thinking' : agent?.status ?? 'working';
  if (session.status === 'done' && session.endedAt && Date.now() - new Date(session.endedAt).getTime() < 6_000) {
    return 'happy';
  }
  return 'idle';
}

// 从回放事件里提取 agent 的回复文本（拼接 message.delta）
function extractReply(events: IworkEvent[]): string {
  let buf = '';
  for (const e of events) {
    if (e.type === 'message.delta') buf += e.partial ? e.text : `${e.text} `;
  }
  return buf.replace(/\s+/g, ' ').trim();
}

// 简短时间：<1m / 5m / 2h / 3d
function shortAgo(ts: number): string {
  const m = Math.floor((Date.now() - ts) / 60_000);
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

const oneLine: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

// 点击会话：聚焦主窗，优先打开对应任务记录（先按 sessionId，再按 agent+首条消息兜底历史记录），
// 找不到才回落会话页。在刘海侧解析（这里能同时拿到会话与记录），结果用前缀标记传给主窗
function openSession(session: Session): void {
  if (!('__TAURI_INTERNALS__' in window)) return;
  reloadTaskRecords(); // 读最新记录再解析
  const firstUser = (text: string) => text.replace(/\n+/g, ' ').trim();
  const prompt = firstUser(session.prompt);
  const record = getTaskRecords().find(
    (r) =>
      r.sessionId === session.id ||
      (r.agentId === session.agentId &&
        (() => {
          const u = r.thread.find((m) => m.role === 'user');
          return u ? prompt.startsWith(firstUser(u.text)) || firstUser(u.text) === prompt : false;
        })()),
  );
  const target = record ? `task:${record.id}` : `session:${session.id}`;
  void import('@tauri-apps/api/core').then(({ invoke }) => invoke('open_session', { sessionId: target }));
}

// 点 work 目标汇总行：聚焦主窗并打开该目标的专属看板（对应任务记录）
function openGoal(goalId: string): void {
  if (!('__TAURI_INTERNALS__' in window)) return;
  reloadTaskRecords();
  const record = getTaskRecords().find((r) => r.goalId === goalId);
  if (!record) return;
  void import('@tauri-apps/api/core').then(({ invoke }) => invoke('open_session', { sessionId: `task:${record.id}` }));
}

// 时间标签 ↔ 删除按钮：默认显示相对时间，hover 行时变成删除按钮
function TimeOrDelete({ time, onDelete }: { time: string; onDelete?: () => void }) {
  return (
    <span style={{ flexShrink: 0, width: 38, display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end' }}>
      <span
        className={onDelete ? 'row-time' : 'row-time row-time-keep'}
        style={{
          fontSize: 11,
          lineHeight: 1,
          color: '#7d828b',
          background: 'rgba(255,255,255,0.06)',
          borderRadius: 6,
          padding: '0 7px',
        }}
      >
        {time}
      </span>
      {onDelete && (
        <button
          className="row-del"
          aria-label="从刘海移除"
          title="从刘海移除（不删除任务，侧栏仍可查看）"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
        >
          <Icon paths={ICON_PATHS.trash} size={13} />
        </button>
      )}
    </span>
  );
}

// 最近会话：两行富行（头像 + 名字·我的问题 + agent 回复）；emphasize 时带边框（最新一条）
function RichRow({
  agent,
  session,
  question,
  reply,
  emphasize,
  onDelete,
}: {
  agent: Agent | undefined;
  session: Session;
  question: string;
  reply: string;
  emphasize?: boolean;
  onDelete?: () => void;
}) {
  return (
    <div
      className="notch-row"
      data-row
      onClick={() => openSession(session)}
      style={{
        display: 'flex',
        gap: 11,
        padding: '10px 12px',
        marginBottom: emphasize ? 10 : 0,
        borderRadius: 12,
        border: emphasize ? '1px solid #2c2c31' : '1px solid transparent',
        background: emphasize ? 'rgba(255,255,255,0.025)' : undefined,
        cursor: 'pointer',
      }}
    >
      <div style={{ width: 38, height: 38, flexShrink: 0 }}>
        {agent ? <AvatarSprite agentId={agent.id} size={38} state={avatarState(session, agent)} /> : null}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ ...oneLine, flex: 1, minWidth: 0, color: '#f4f4f5', fontSize: 13, fontWeight: 600 }}>
            {agent?.name ?? '?'}
            <span style={{ color: '#8a8f98', fontWeight: 400 }}> · {question}</span>
          </span>
          <span style={{ flexShrink: 0, display: 'flex', justifyContent: 'flex-end' }}>
            <Badge kind={backendKind(agent)} />
          </span>
          {session.status === 'running' ? (
            <span style={{ flexShrink: 0, fontSize: 11, fontWeight: 600, color: '#5bd6a0', whiteSpace: 'nowrap' }}>运行中</span>
          ) : (
            <TimeOrDelete time={shortAgo(new Date(session.endedAt ?? session.startedAt).getTime())} onDelete={onDelete} />
          )}
        </div>
        <div style={{ ...oneLine, marginTop: 3, color: '#9aa0a8', fontSize: 12 }}>
          {reply ||
            (session.status === 'running'
              ? '正在执行…'
              : session.status === 'cancelled'
                ? '已停止'
                : session.status === 'error'
                  ? '已出错'
                  : '已完成')}
        </div>
      </div>
    </div>
  );
}

// 较早的会话：朴素单行。onClick 仅内部会话有（外部会话无窗口句柄可跳转）
function Row({ dotColor, title, subtitle, badge, time, onClick, onDelete }: { dotColor: string; title: string; subtitle: string; badge: 'claude' | 'codex' | 'external'; time: string; onClick?: () => void; onDelete?: () => void }) {
  return (
    <div className="notch-row" data-row onClick={onClick} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 10px', cursor: onClick ? 'pointer' : 'default' }}>
      <span style={{ width: 7, height: 7, borderRadius: 99, background: dotColor, flexShrink: 0 }} />
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ ...oneLine, display: 'block', color: '#d0d6e0', fontSize: 13, fontWeight: 500 }}>
          {title}
          {subtitle && <span style={{ color: '#8a8f98', fontWeight: 400 }}> · {subtitle}</span>}
        </span>
      </span>
      <span style={{ flexShrink: 0, display: 'flex', justifyContent: 'flex-end' }}>
        <Badge kind={badge} />
      </span>
      {time ? <TimeOrDelete time={time} onDelete={onDelete} /> : <span style={{ width: 38, flexShrink: 0 }} />}
    </div>
  );
}

// 团队文字徽标（中性胶囊）：work 目标显示执行团队名，秘书直管则不显示
function TeamBadge({ name }: { name: string }) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        height: 22,
        fontSize: 11,
        fontWeight: 600,
        lineHeight: 1,
        color: '#a9b0bb',
        background: 'rgba(255,255,255,0.07)',
        borderRadius: 99,
        padding: '0 8px',
        maxWidth: 84,
        ...oneLine,
      }}
    >
      {name}
    </span>
  );
}

// work 目标汇总行：把同一目标并行/持续派发的多个任务合成一行——编排者头像 + 目标 + 进度
function GoalRow({
  orchestrator,
  title,
  pending,
  inProgress,
  review,
  doneCount,
  total,
  running,
  team,
  time,
  onClick,
  onDismiss,
}: {
  orchestrator: Agent | undefined;
  title: string;
  pending: number;
  inProgress: number;
  review: number;
  doneCount: number;
  total: number;
  running: boolean;
  team: string;
  time: string;
  onClick: () => void;
  onDismiss?: () => void;
}) {
  const complete = total > 0 && doneCount === total;
  // 第二层：按状态分解，流水线顺序、只显示非零项；全部完成则只说"已完成"
  const segs = complete
    ? ['已完成']
    : [
        pending > 0 ? `${pending} 待处理` : '',
        inProgress > 0 ? `${inProgress} 进行中` : '',
        review > 0 ? `${review} 待验收` : '',
        doneCount > 0 ? `${doneCount} 已完成` : '',
      ].filter(Boolean);
  const detail = segs.length > 0 ? segs.join(' · ') : `共 ${total} 项`;
  return (
    <div
      className="notch-row"
      data-row
      onClick={onClick}
      style={{
        display: 'flex',
        gap: 11,
        padding: '10px 12px',
        marginBottom: running ? 10 : 0,
        borderRadius: 12,
        border: running ? '1px solid #2c2c31' : '1px solid transparent',
        background: running ? 'rgba(255,255,255,0.025)' : undefined,
        cursor: 'pointer',
      }}
    >
      <div style={{ width: 38, height: 38, flexShrink: 0 }}>
        {orchestrator ? <AvatarSprite agentId={orchestrator.id} size={38} state={running ? 'working' : complete ? 'happy' : 'idle'} /> : null}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ ...oneLine, flex: 1, minWidth: 0, color: '#f4f4f5', fontSize: 13, fontWeight: 600 }}>
            {orchestrator?.name ?? '秘书'}
            <span style={{ color: '#8a8f98', fontWeight: 400 }}> · {title}</span>
          </span>
          {team && (
            <span style={{ flexShrink: 0 }}>
              <TeamBadge name={team} />
            </span>
          )}
          <TimeOrDelete time={time} onDelete={onDismiss} />
        </div>
        <div style={{ ...oneLine, marginTop: 3, color: '#9aa0a8', fontSize: 12 }}>{detail}</div>
      </div>
    </div>
  );
}

export function TrayPage() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [tasks, setTasks] = useState<TaskCard[]>([]);
  const [guests, setGuests] = useState<ExternalSessionInfo[]>([]);
  // 运行中会话的实时输出预览
  const [livePreview, setLivePreview] = useState<{ id: string; text: string } | null>(null);
  // 已结束会话的回复缓存（按需拉取一次）
  const [replies, setReplies] = useState<Record<string, string>>({});
  const repliesRef = useRef(replies);
  repliesRef.current = replies;

  const refresh = useCallback(() => {
    reloadTaskRecords(); // 主动重载主窗口写入的任务记录（去重/点击进任务依赖它）
    api.agents.list().then(setAgents).catch(() => undefined);
    // 过滤掉内部编排会话（秘书拆解/组长选人/验收）；取多一些供 work 目标按 goalId 分组
    api.sessions.list().then((list) => setSessions(list.filter((s) => !s.internal).slice(0, 20))).catch(() => undefined);
    api.tasks.list().then(setTasks).catch(() => undefined);
    api.external.active().then(setGuests).catch(() => undefined);
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 15_000);
    return () => clearInterval(timer);
  }, [refresh]);

  // macOS 非 key 窗口收不到 mousemove，用 Rust 广播的光标坐标 + elementFromPoint 命中行高亮
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return;
    let unlisten: (() => void) | undefined;
    let current: Element | null = null;
    let currentDel: Element | null = null;
    void import('@tauri-apps/api/event').then(({ listen }) =>
      listen<[number, number]>('notch-cursor', (e) => {
        const [x, y] = e.payload;
        const target = document.elementFromPoint(x, y);
        const hit = target?.closest('[data-row]') ?? null;
        if (hit !== current) {
          current?.classList.remove('is-hover');
          hit?.classList.add('is-hover');
          current = hit;
        }
        // 删除按钮悬停高亮（同样不依赖 mousemove）
        const del = target?.closest('.row-del') ?? null;
        if (del !== currentDel) {
          currentDel?.classList.remove('is-active');
          del?.classList.add('is-active');
          currentDel = del;
        }
      }).then((fn) => {
        unlisten = fn;
      }),
    );
    return () => unlisten?.();
  }, []);

  useLiveEvents((event) => {
    if (
      event.type === 'session.start' ||
      event.type === 'session.end' ||
      event.type === 'task.updated' ||
      event.type === 'agents.changed'
    ) {
      refresh();
      // 完成后 5 秒再刷新一次，让 happy 头像翻回待机
      if (event.type === 'session.end') setTimeout(refresh, 6_200);
    }
    if (event.type === 'message.delta' && 'sessionId' in event) {
      setLivePreview((prev) => {
        const base = prev && prev.id === event.sessionId ? prev.text : '';
        const next = event.partial ? `${base}${event.text}` : `${base}${base ? ' ' : ''}${event.text}`;
        return { id: event.sessionId, text: next.slice(-200) };
      });
    }
  });

  const agentOf = (id: string) => agents.find((a) => a.id === id);

  const dismissed = useDismissedSessions();
  const dismissedGoals = useDismissedGoals();
  // 会话 → 所属任务记录：同一任务多次提问会有多个会话，刘海按任务去重只显示最新一条
  const recordOf = (sessionId: string) =>
    getTaskRecords().find((r) => r.sessionIds?.includes(sessionId) || r.sessionId === sessionId);

  // 刘海只「移除」不删除：把该任务名下全部会话打墓碑从刘海隐藏，但保留侧栏记录（真删除在侧栏/看板做）
  const dismissRow = (sessionId: string) => {
    reloadTaskRecords();
    const record = recordOf(sessionId);
    if (record) {
      for (const id of record.sessionIds ?? [record.sessionId ?? sessionId]) dismissSession(id);
    }
    dismissSession(sessionId);
  };

  // 先去掉墓碑会话，再按任务去重（按时间倒序，每个任务保留最新一条；无任务的会话各自保留）
  const sorted = [...sessions]
    .filter((s) => !dismissed.includes(s.id))
    .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
  const seenRecords = new Set<string>();
  const visible = sorted.filter((s) => {
    const record = recordOf(s.id);
    if (!record) return true;
    if (seenRecords.has(record.id)) return false;
    seenRecords.add(record.id);
    return true;
  });
  // work 目标分组：会话 → 任务 → goalId；同一目标的并行/持续派发的多个任务合成一行
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const goalOf = (s: Session) => (s.taskId ? taskById.get(s.taskId)?.goalId || '' : '');
  // 第一个任务派发后才有会话 → 才出现这一行（规划/拆解阶段 internal，不显示）；已移除的目标整组隐藏
  const goalIds = [...new Set(visible.map(goalOf).filter(Boolean))].filter((gid) => !dismissedGoals.includes(gid));
  const goalRows = goalIds.map((gid) => {
    const goalTasks = tasks.filter((t) => t.goalId === gid);
    const goalSessions = visible.filter((s) => goalOf(s) === gid);
    // 最近活动取结束/开始时间较大者：完成后据此自动淡出
    const lastActivity = goalSessions
      .map((s) => new Date(s.endedAt ?? s.startedAt).getTime())
      .sort((a, b) => b - a)[0] ?? 0;
    const running = goalSessions.some((s) => s.status === 'running');
    // 按任务状态分解（比按会话更稳定）：待处理 / 进行中 / 待验收 / 已完成（done = 验收通过）
    const countBy = (fn: (s: string) => boolean) => goalTasks.filter((t) => fn(t.status)).length;
    const pending = countBy((s) => s === 'todo' || s === 'backlog');
    const inProgress = countBy((s) => s === 'in_progress');
    const review = countBy((s) => s === 'review');
    const doneCount = countBy((s) => s === 'done');
    const total = goalTasks.length;
    // 编排者：组内任务的 assignerId 唯一则用它（组长/秘书），否则回落秘书
    const assigners = [...new Set(goalTasks.map((t) => t.assignerId).filter(Boolean))];
    const brain = agents.find((a) => a.role === 'brain');
    const orchestrator = assigners.length === 1 ? agents.find((a) => a.id === assigners[0]) ?? brain : brain;
    // 团队徽标：组内执行者最常见的团队；秘书直管（无团队）则不显示
    const teamCounts = new Map<string, number>();
    for (const t of goalTasks) {
      const a = agents.find((x) => x.id === t.assigneeId);
      for (const tm of a?.teams ?? []) teamCounts.set(tm, (teamCounts.get(tm) ?? 0) + 1);
    }
    const team = [...teamCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
    return {
      gid,
      title: goalTasks[0]?.goalTitle || '目标',
      orchestrator,
      pending,
      inProgress,
      review,
      doneCount,
      total,
      running,
      team,
      lastActivity,
    };
  })
    // 只有"全部完成"的目标才在静置 RECENT_MS 后淡出；还有待办/进行中/待验收的目标一直留着
    // （那是没收尾的活，尤其待验收在等你验收），运行中也留着
    .filter((g) => {
      const complete = g.total > 0 && g.doneCount === g.total;
      return g.running || !complete || Date.now() - g.lastActivity < RECENT_MS;
    });

  const isRich = (s: Session) => s.status === 'running' || Date.now() - new Date(s.endedAt ?? s.startedAt).getTime() < RECENT_MS;
  const sessionTs = (s: Session) => (s.status === 'running' ? Date.now() : new Date(s.endedAt ?? s.startedAt).getTime());

  // work 目标固定在上面、最多 3 个（按最近活动）；chat/code 补满剩余名额，合计最多 5。
  const goalsShown = [...goalRows].sort((a, b) => b.lastActivity - a.lastActivity).slice(0, 3);
  const sessionsShown = visible
    .filter((s) => !goalOf(s))
    .sort((a, b) => sessionTs(b) - sessionTs(a))
    .slice(0, Math.max(0, 5 - goalsShown.length));

  // 展示中需要回复缓存的已结束会话，拉一次回放
  useEffect(() => {
    for (const s of sessionsShown) {
      if (s.status === 'running' || !isRich(s) || repliesRef.current[s.id] !== undefined) continue;
      api.sessions.replay(s.id)
        .then((data) => setReplies((prev) => ({ ...prev, [s.id]: extractReply(data.events).slice(0, 160) })))
        .catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions]);

  const replyOf = (s: Session): string =>
    s.status === 'running' && livePreview?.id === s.id ? livePreview.text : replies[s.id] ?? '';

  // 空状态：work 目标 + 会话都为空才提示待命（外部是环境活动，不计入）
  const empty = goalsShown.length === 0 && sessionsShown.length === 0;

  return (
    <div style={{ width: '100%', padding: '4px 14px 16px', fontSize: 13 }}>
      {/* 外部会话（环境活动）最多展示 3 个 */}
      {guests.slice(0, 3).map((guest) => (
        <Row
          key={guest.id}
          dotColor={guest.idleSeconds < 20 ? '#5bd6a0' : '#6a6f78'}
          title={guest.project}
          subtitle={guest.idleSeconds < 20 ? guest.lastTool || '执行中' : ''}
          badge="external"
          time={shortAgo(Date.now() - guest.idleSeconds * 1000)}
        />
      ))}

      {/* work 目标固定在上面（最多 3） */}
      {goalsShown.map((g) => (
        <GoalRow
          key={g.gid}
          orchestrator={g.orchestrator}
          title={g.title}
          pending={g.pending}
          inProgress={g.inProgress}
          review={g.review}
          doneCount={g.doneCount}
          total={g.total}
          running={g.running}
          team={g.team}
          time={shortAgo(g.lastActivity)}
          onClick={() => openGoal(g.gid)}
          onDismiss={g.running ? undefined : () => dismissGoal(g.gid)}
        />
      ))}

      {/* chat/code 补满剩余名额（合计最多 5）：运行中/最近用富布局，更早用普通单行 */}
      {sessionsShown.map((session) => {
        const agent = agentOf(session.agentId);
        if (isRich(session)) {
          return (
            <RichRow
              key={session.id}
              agent={agent}
              session={session}
              question={session.prompt.replace(/\n+/g, ' ')}
              reply={replyOf(session)}
              emphasize={isFeatured(session)}
              onDelete={isFeatured(session) ? undefined : () => dismissRow(session.id)}
            />
          );
        }
        return (
          <Row
            key={session.id}
            dotColor={statusColor(session.status)}
            title={agent ? agent.name : '?'}
            subtitle={session.prompt.replace(/\n+/g, ' ')}
            badge={backendKind(agent)}
            time={shortAgo(new Date(session.endedAt ?? session.startedAt).getTime())}
            onClick={() => openSession(session)}
            onDelete={() => dismissRow(session.id)}
          />
        );
      })}

      {empty && (
        <div style={{ padding: '24px 4px 20px', textAlign: 'center' }}>
          <div style={{ fontSize: 26, marginBottom: 6 }}>☕️</div>
          <div style={{ color: '#c2c6cc', fontSize: 13, fontWeight: 600 }}>团队都在待命</div>
          <div style={{ color: '#6a6f78', fontSize: 12, marginTop: 3 }}>去任务页发个活，这里会显示进度</div>
        </div>
      )}
    </div>
  );
}
