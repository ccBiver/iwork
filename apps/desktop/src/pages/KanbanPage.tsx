import { useCallback, useEffect, useState } from 'react';
import { TASK_STATUSES, type Agent, type Session, type TaskCard, type TaskStatus, type TeamInfo } from '@iwork/shared';
import { api, useLiveEvents } from '../lib/api.ts';
import { Icon, ICON_PATHS } from '../lib/icons.tsx';
import { navigateTo } from '../lib/nav.ts';
import { fmtDuration } from '../lib/taskRecords.ts';

const COLUMN_LABELS: Record<TaskStatus, string> = {
  backlog: '待规划',
  todo: '待办',
  in_progress: '进行中',
  review: '待验收',
  done: '已完成',
};

// 手动拖拽允许的目标列（系统自动流转不受此限）：
// 待规划→待办；待办→待规划/进行中(派发)；进行中→待规划/待办(停止)；
// 待验收→待规划/待办(打回)、进行中(重跑)、已完成(人工验收通过)；已完成→待规划/待办/进行中(重开/重做)
const ALLOWED_MOVES: Record<TaskStatus, TaskStatus[]> = {
  backlog: ['todo'],
  todo: ['backlog', 'in_progress'],
  in_progress: ['backlog', 'todo'],
  review: ['backlog', 'todo', 'in_progress', 'done'],
  done: ['backlog', 'todo', 'in_progress'],
};
function canMove(from: TaskStatus, to: TaskStatus): boolean {
  return from === to || (ALLOWED_MOVES[from]?.includes(to) ?? false);
}

export function KanbanPage({ goalId }: { goalId?: string } = {}) {
  const [tasks, setTasks] = useState<TaskCard[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [title, setTitle] = useState('');
  const [assignee, setAssignee] = useState('');
  const [dragOver, setDragOver] = useState<TaskStatus | null>(null);
  const [dragTask, setDragTask] = useState<TaskCard | null>(null);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [reviewingAll, setReviewingAll] = useState(false);
  // 验收结论弹窗（可多条：全部验收时逐条累加进同一弹窗）
  type ReviewItem = { taskTitle: string; reviewer: string; verdict: 'approve' | 'reject'; feedback: string };
  const [reviewResults, setReviewResults] = useState<ReviewItem[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [sessions, setSessions] = useState<Session[]>([]);
  const [teamInfos, setTeamInfos] = useState<TeamInfo[]>([]);
  const [liveTools, setLiveTools] = useState<Record<string, string>>({});
  const [, tick] = useState(0);

  const refresh = useCallback(() => {
    api.tasks.list().then((list) => {
      setTasks(list);
      // 加载成功后清除加载类报错（daemon 启动竞态/断线期间的失败提示）
      setError((prev) => (prev.includes('请求失败') || prev.includes('Load failed') ? '' : prev));
    }).catch((e: Error) => setError(e.message));
    api.agents.list().then(setAgents).catch(() => undefined);
    api.sessions.list().then(setSessions).catch(() => undefined);
    api.teams.list().then(setTeamInfos).catch(() => undefined);
  }, []);

  useEffect(refresh, [refresh]);
  useLiveEvents((event) => {
    if (
      event.type === 'task.updated' ||
      event.type === 'agent.status' ||
      event.type === 'agents.changed' ||
      event.type === 'session.start' ||
      event.type === 'session.end'
    ) {
      refresh();
    }
    if (event.type === 'tool.call') {
      setLiveTools((prev) => ({ ...prev, [event.sessionId]: event.tool }));
    }
  });

  // 有进行中的任务时每秒刷新一次耗时显示
  const hasRunning = tasks.some((t) => t.status === 'in_progress');
  useEffect(() => {
    if (!hasRunning) return;
    const timer = setInterval(() => tick((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, [hasRunning]);

  // 未完成的前置任务（已删除的依赖视为满足）；有未完成前置的卡不参与整列派发，等上游完成后自动派发
  const pendingDeps = (task: TaskCard): TaskCard[] =>
    task.deps
      .map((id) => tasks.find((t) => t.id === id))
      .filter((d): d is TaskCard => !!d && d.status !== 'done');

  // 任务最近一次会话（执行记录入口 + 进行中的耗时/工具展示）
  const latestSessionOf = (taskId: string): Session | undefined =>
    sessions
      .filter((s) => s.taskId === taskId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];

  const createTask = async () => {
    if (!title.trim()) return;
    try {
      // 委托选人（秘书/组长）只记标记，真正选人发生在派发的那一刻
      const delegated = assignee === 'brain' || assignee.startsWith('team:');
      // 内嵌到目标看板时，新建任务归入该目标
      const goalTitle = goalId ? tasks.find((t) => t.goalId === goalId)?.goalTitle ?? '' : '';
      await api.tasks.create({
        title: title.trim(),
        assigneeId: delegated ? null : assignee || null,
        delegate: delegated ? assignee : '',
        status: 'todo',
        ...(goalId ? { goalId, goalTitle } : {}),
      });
      setTitle('');
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // 整列派发：把待办列里已指派的任务依次派出（正忙的 agent 会被跳过并提示）
  const dispatchAll = async (cards: TaskCard[]) => {
    const targets = cards.filter((t) => (t.assigneeId || t.delegate) && pendingDeps(t).length === 0);
    if (targets.length === 0) return setNotice('待办列没有可派发的任务（未指派或在等前置任务）');
    setError('');
    let ok = 0;
    const failures: string[] = [];
    for (const task of targets) {
      try {
        await api.tasks.dispatch(task.id);
        ok += 1;
      } catch (e) {
        failures.push(`${task.title.slice(0, 12)}：${(e as Error).message}`);
      }
    }
    refresh();
    setNotice(`已派发 ${ok} 个${failures.length > 0 ? `，失败 ${failures.length} 个（${failures[0]}）` : ''}`);
  };

  // 停止：取消执行会话并退回待办
  const stopTask = async (taskId: string) => {
    setError('');
    try {
      await api.tasks.cancel(taskId);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const stopAll = async (cards: TaskCard[]) => {
    for (const task of cards) await api.tasks.cancel(task.id).catch(() => undefined);
    refresh();
  };

  // 清空已完成列
  const clearDone = async (cards: TaskCard[]) => {
    if (cards.length === 0) return;
    if (!window.confirm(`确定删除 ${cards.length} 个已完成任务？`)) return;
    for (const task of cards) {
      await api.tasks.remove(task.id).catch(() => undefined);
    }
    refresh();
  };

  const moveTask = async (taskId: string, status: TaskStatus) => {
    const task = tasks.find((t) => t.id === taskId);
    if (!task || task.status === status || !canMove(task.status, status)) return; // 非法拖动兜底（UI 已置灰）
    try {
      // 拖进「进行中」= 派发执行/重做（待办派发、待验收/已完成重跑）；委托卡会先选好人再开工
      if (status === 'in_progress') {
        await dispatchTask(taskId);
        return;
      }
      // 进行中拖回待办/待规划 = 停止：先取消会话，再落到目标列
      if (task.status === 'in_progress') {
        await api.tasks.cancel(taskId); // 取消会话 + 退回 todo
        if (status !== 'todo') await api.tasks.update(taskId, { status });
        refresh();
        return;
      }
      // 待验收拖到已完成 = 人工验收通过（留一条验收记录）
      if (task.status === 'review' && status === 'done') {
        await api.tasks.update(taskId, { status: 'done', feedback: '人工 验收通过：手动拖动确认通过' });
        refresh();
        return;
      }
      await api.tasks.update(taskId, { status });
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const dispatchTask = async (taskId: string) => {
    try {
      setError('');
      // 委托卡的"正在分配"状态由卡片自身呈现（先挪进进行中），这里不弹全局文案
      await api.tasks.dispatch(taskId);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // 单条验收并返回结论（不直接弹窗，供单条/全部复用）
  const runReview = async (taskId: string): Promise<ReviewItem | null> => {
    const task = tasks.find((t) => t.id === taskId);
    setReviewing(taskId);
    setNotice('');
    setError('');
    try {
      const result = await api.tasks.review(taskId);
      refresh();
      return { taskTitle: task?.title ?? '', reviewer: result.reviewer ?? brainName, verdict: result.verdict, feedback: result.feedback };
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setReviewing(null);
    }
  };

  const review = async (taskId: string) => {
    if (reviewing || reviewingAll) return;
    const r = await runReview(taskId);
    if (r) setReviewResults([r]);
  };

  // 全部验收：逐个验收待验收任务，结论实时累加进同一弹窗
  const reviewAll = async (cards: TaskCard[]) => {
    if (reviewing || reviewingAll) return;
    setReviewingAll(true);
    setReviewResults([]);
    for (const t of cards) {
      const r = await runReview(t.id);
      if (r) setReviewResults((prev) => [...prev, r]);
    }
    setReviewingAll(false);
  };

  const agentOf = (id: string | null) => agents.find((a) => a.id === id);
  // 可被指派执行任务的 agent（秘书负责拆解/验收，不接卡）
  const workers = agents.filter((a) => a.role !== 'brain');
  // 秘书的真实名字（用户可能已改名，如「臭狗」）
  const brainName = agents.find((a) => a.role === 'brain')?.name ?? '秘书';

  // 预计验收人：执行人所在组的组长优先（组长不验自己的活）；否则秘书
  const reviewerOf = (task: TaskCard): string => {
    const executor = agentOf(task.assigneeId);
    if (executor) {
      for (const teamName of executor.teams) {
        const info = teamInfos.find((t) => t.name === teamName);
        if (info?.leadId && info.leadId !== executor.id) {
          const lead = agentOf(info.leadId);
          if (lead) return `组长 ${lead.name}`;
        }
      }
    }
    return `秘书 ${brainName}`;
  };
  // 设有组长的团队可整体作为指派对象，由组长（LLM）选人
  const leadTeams = teamInfos.filter((t) => t.leadId).map((t) => t.name);

  // 给已有卡片指派/改派：具体成员直接落库；秘书/组长只打委托标记，执行前一刻才真正选人
  const assignTask = async (taskId: string, value: string) => {
    try {
      const delegated = value === 'brain' || value.startsWith('team:');
      await api.tasks.update(
        taskId,
        delegated ? { assigneeId: null, delegate: value } : { assigneeId: value || null, delegate: '' },
      );
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };


  return (
    <>
      {/* 内嵌到任务记录（goalId 模式）时隐藏大标题，但保留建任务表单 */}
      {!goalId && (
        <>
          <h1 className="page-title">看板</h1>
          <p className="page-sub">任务流：拖动卡片改变状态，指派给成员；要让秘书拆解目标请用「任务」页的 work 模式</p>
        </>
      )}

      <div className="form-row">
        <input
          placeholder={goalId ? '给这个目标加一项任务…' : '记一件要做的事…'}
          value={title}
          style={{ width: 320 }}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void createTask()}
        />
        <select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
          <option value="">不指派</option>
          {workers.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
          <optgroup label="委托选人">
            <option value="brain">{brainName}（自动分配）</option>
            {leadTeams.map((t) => (
              <option key={t} value={`team:${t}`}>
                {t}（组长分配）
              </option>
            ))}
          </optgroup>
        </select>
        <button className="primary" onClick={() => void createTask()}>
          新建任务
        </button>
        {error && <span style={{ color: 'var(--danger)' }}>{error}</span>}
        {notice && <span style={{ color: 'var(--success)', fontSize: 12.5 }}>{notice}</span>}
      </div>

      <div className={`board ${goalId ? 'board-embedded' : ''}`}>
        {TASK_STATUSES.map((status) => {
          const cards = tasks.filter((t) => t.status === status && (goalId ? t.goalId === goalId : true));
          return (
            <div
              key={status}
              className={`column ${dragOver === status ? 'drag-over' : ''} ${dragTask && !canMove(dragTask.status, status) ? 'drag-disabled' : ''}`}
              onDragOver={(e) => {
                if (dragTask && !canMove(dragTask.status, status)) return; // 非法目标：不接受放置
                e.preventDefault();
                setDragOver(status);
              }}
              onDragLeave={() => setDragOver(null)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(null);
                const taskId = e.dataTransfer.getData('text/task-id');
                setDragTask(null);
                if (taskId) void moveTask(taskId, status);
              }}
            >
              <div className="column-head">
                <span>{COLUMN_LABELS[status]}</span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {status === 'todo' && cards.some((t) => t.assigneeId || t.delegate) && (
                    <button
                      className="ghost"
                      style={{ padding: '0 7px', fontSize: 11 }}
                      title="把本列已指派的任务全部派发"
                      onClick={() => void dispatchAll(cards)}
                    >
                      全部派发
                    </button>
                  )}
                  {status === 'in_progress' && cards.length > 0 && (
                    <button
                      className="ghost"
                      style={{ padding: '0 7px', fontSize: 11 }}
                      title="停止本列全部进行中的任务，退回待办"
                      onClick={() => void stopAll(cards)}
                    >
                      全部停止
                    </button>
                  )}
                  {status === 'review' && cards.length > 0 && (
                    <button
                      className="ghost"
                      style={{ padding: '0 7px', fontSize: 11 }}
                      title="把本列待验收的任务全部验收"
                      disabled={reviewingAll || !!reviewing}
                      onClick={() => void reviewAll(cards)}
                    >
                      {reviewingAll ? '验收中…' : '全部验收'}
                    </button>
                  )}
                  {status === 'done' && cards.length > 0 && (
                    <button
                      className="ghost"
                      style={{ padding: '0 7px', fontSize: 11 }}
                      title="删除全部已完成任务"
                      onClick={() => void clearDone(cards)}
                    >
                      清空
                    </button>
                  )}
                  {cards.length}
                </span>
              </div>
              {cards.map((task) => {
                const agent = agentOf(task.assigneeId);
                const session = latestSessionOf(task.id);
                const running = session && session.status === 'running' ? session : null;
                const blockers = status === 'todo' || status === 'backlog' ? pendingDeps(task) : [];
                return (
                  <div
                    key={task.id}
                    className="card"
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('text/task-id', task.id);
                      setDragTask(task);
                    }}
                    onDragEnd={() => setDragTask(null)}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
                      <div className="card-title" style={{ flex: 1, minWidth: 0 }}>{task.title}</div>
                      <button
                        className="icon-btn"
                        aria-label="删除任务"
                        title="删除任务"
                        style={{ width: 22, height: 22, flexShrink: 0 }}
                        onClick={() => void api.tasks.remove(task.id).then(refresh)}
                      >
                        <Icon paths={ICON_PATHS.x} size={12} />
                      </button>
                    </div>
                    {task.description && <div className="card-desc">{task.description}</div>}
                    {task.feedback && status !== 'done' && (
                      <div style={{ color: 'var(--warning)', fontSize: 12, marginTop: 4 }}>{task.feedback}</div>
                    )}
                    {blockers.length > 0 && (
                      <div style={{ color: 'var(--text-muted)', fontSize: 12, marginTop: 4 }}>
                        等待前置：{blockers.map((d) => d.title).join('、')}（验收通过后自动派发）
                      </div>
                    )}
                    {status === 'in_progress' && running && (
                      <div style={{ color: 'var(--accent-hover)', fontSize: 12, marginTop: 4 }}>
                        执行中 · {fmtDuration(Date.now() - new Date(running.startedAt).getTime())}
                        {liveTools[running.id] ? ` · ${liveTools[running.id]}` : ''}
                      </div>
                    )}
                    <div className="card-meta">
                      {status === 'backlog' || status === 'todo' ? (
                        <select
                          value={task.assigneeId ?? (task.delegate || '')}
                          title="指派给谁执行；选秘书/组长则在派发那一刻才选人"
                          style={{ fontSize: 12, padding: '1px 6px', maxWidth: 120 }}
                          onChange={(e) => void assignTask(task.id, e.target.value)}
                        >
                          <option value="">未指派</option>
                          {workers.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                          <optgroup label="委托选人">
                            <option value="brain">{brainName}（自动分配）</option>
                            {leadTeams.map((t) => (
                              <option key={t} value={`team:${t}`}>
                                {t}（组长分配）
                              </option>
                            ))}
                          </optgroup>
                        </select>
                      ) : (
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                          {agent
                            ? agent.name
                            : task.delegate
                              ? task.delegate === 'brain'
                                ? `${brainName} 正在分配…`
                                : `「${task.delegate.slice(5)}」组长正在分配…`
                              : '未指派'}
                          {agent && status === 'in_progress' && <span className={`dot ${agent.status}`} style={{ marginLeft: 6 }} />}
                        </span>
                      )}
                      <span style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                        {session && (
                          <button
                            className="ghost"
                            style={{ padding: '2px 10px', whiteSpace: 'nowrap' }}
                            title="查看这次执行的事件回放与工作区 diff"
                            onClick={() => navigateTo('sessions', session.id)}
                          >
                            执行记录
                          </button>
                        )}
                        {status === 'in_progress' && (
                          <button
                            className="ghost"
                            style={{ padding: '2px 10px', whiteSpace: 'nowrap', color: 'var(--danger)' }}
                            title="停止这条任务，退回待办"
                            onClick={() => void stopTask(task.id)}
                          >
                            停止
                          </button>
                        )}
                        {status === 'review' && (
                          <button
                            className="ghost"
                            style={{ padding: '2px 10px', whiteSpace: 'nowrap', color: 'var(--accent-hover)', borderColor: 'var(--accent)' }}
                            title={`让${reviewerOf(task)}验收执行结果（组长正忙时由秘书兜底）`}
                            disabled={reviewing === task.id}
                            onClick={() => void review(task.id)}
                          >
                            {reviewing === task.id ? '验收中…' : '验收'}
                          </button>
                        )}
                        {status === 'done' && task.feedback && (
                          <button
                            className="ghost"
                            style={{ padding: '2px 10px', whiteSpace: 'nowrap' }}
                            title="查看这张卡的验收结论"
                            onClick={() => {
                              const m = task.feedback!.match(/^(.{1,24}?) 验收通过：([\s\S]*)$/);
                              setReviewResults([{
                                taskTitle: task.title,
                                reviewer: m?.[1] ?? brainName,
                                verdict: 'approve',
                                feedback: m?.[2] ?? task.feedback!,
                              }]);
                            }}
                          >
                            验收结果
                          </button>
                        )}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>

      {reviewResults.length > 0 && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(0, 0, 0, 0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => !reviewingAll && setReviewResults([])}
        >
          <div
            className="panel"
            style={{ width: 'min(480px, 86vw)', maxHeight: '80vh', display: 'flex', flexDirection: 'column', padding: 20, boxShadow: '0 18px 48px rgba(0, 0, 0, 0.4)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexShrink: 0 }}>
              <span style={{ fontSize: 15, fontWeight: 600 }}>
                验收结果{reviewResults.length > 1 ? `（${reviewResults.length}）` : ''}
              </span>
              {reviewingAll ? (
                <span className="muted" style={{ fontSize: 12 }}>验收中…</span>
              ) : reviewResults.length > 1 ? (
                <span style={{ fontSize: 12 }}>
                  <span style={{ color: 'var(--success)' }}>通过 {reviewResults.filter((r) => r.verdict === 'approve').length}</span>
                  <span className="muted"> · </span>
                  <span style={{ color: 'var(--warning)' }}>打回 {reviewResults.filter((r) => r.verdict === 'reject').length}</span>
                </span>
              ) : null}
            </div>
            <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
              {reviewResults.map((r, i) => {
                const color = r.verdict === 'approve' ? 'var(--success)' : 'var(--warning)';
                return (
                  <div key={i} style={{ border: '1px solid var(--hairline)', borderRadius: 10, borderLeft: `3px solid ${color}`, padding: '10px 12px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                      <span style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {r.taskTitle || '任务'}
                      </span>
                      <span style={{ flexShrink: 0, fontSize: 12, fontWeight: 600, color }}>{r.verdict === 'approve' ? '通过 ✓' : '打回'}</span>
                    </div>
                    <div style={{ fontSize: 12.5, lineHeight: 1.65, whiteSpace: 'pre-wrap', color: 'var(--ink-muted)' }}>
                      {r.feedback || (r.verdict === 'approve' ? '质量合格，任务已移入已完成。' : '未通过，任务已退回待办。')}
                    </div>
                    <div className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>验收人：{r.reviewer}</div>
                  </div>
                );
              })}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16, flexShrink: 0 }}>
              <button className="primary" style={{ padding: '5px 16px' }} disabled={reviewingAll} onClick={() => setReviewResults([])}>
                知道了
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
