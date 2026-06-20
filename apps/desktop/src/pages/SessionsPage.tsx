import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Agent, IworkEvent, Session, SessionDiff } from '@iwork/shared';
import { api, useLiveEvents } from '../lib/api.ts';
import { consumePendingSession } from '../lib/nav.ts';

function diffLineColor(line: string): string | undefined {
  if (line.startsWith('+') && !line.startsWith('+++')) return 'var(--success)';
  if (line.startsWith('-') && !line.startsWith('---')) return 'var(--danger)';
  if (line.startsWith('@@')) return 'var(--accent-hover)';
  if (line.startsWith('diff --git')) return 'var(--ink)';
  return undefined;
}

const STATUS_LABELS: Record<Session['status'], string> = {
  running: '运行中',
  done: '完成',
  error: '出错',
  cancelled: '已取消',
};

interface ReplayRow {
  at: string;
  label: string;
  body: string;
  tone?: 'ok' | 'fail' | 'muted';
}

// 工具参数 JSON → 人能读的关键信息（优先描述/路径/命令）
function prettyToolDetail(detail: string): string {
  const clip = (s: string) => (s.length > 140 ? `${s.slice(0, 140)}…` : s);
  try {
    const parsed = JSON.parse(detail) as Record<string, unknown>;
    for (const key of ['description', 'file_path', 'path', 'command', 'pattern', 'url', 'prompt']) {
      const value = parsed[key];
      if (typeof value === 'string' && value.trim()) return clip(value);
    }
    const first = Object.values(parsed).find((v): v is string => typeof v === 'string' && v.trim() !== '');
    return first ? clip(first) : clip(detail);
  } catch {
    return clip(detail);
  }
}

// 原始事件流 → 可读记录：流式碎片合并成整段回复，tool.call 与 tool.result 合成一行
function buildRows(events: IworkEvent[]): ReplayRow[] {
  const rows: ReplayRow[] = [];
  let buf = '';
  let bufAt = '';
  const flush = () => {
    if (buf.trim()) rows.push({ at: bufAt, label: '回复', body: buf.trim() });
    buf = '';
  };
  for (const event of events) {
    if (event.type === 'message.delta') {
      if (!buf) bufAt = event.at;
      buf += event.partial ? event.text : `${event.text}\n`;
      continue;
    }
    flush();
    switch (event.type) {
      case 'session.start':
        rows.push({ at: event.at, label: '任务', body: event.prompt });
        break;
      case 'tool.call':
        rows.push({ at: event.at, label: '工具', body: `${event.tool} · ${prettyToolDetail(event.detail)}` });
        break;
      case 'tool.result': {
        // 回填最近一条未标结果的同名工具行
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          const row = rows[i]!;
          if (row.label === '工具' && row.tone === undefined && row.body.startsWith(`${event.tool} `)) {
            row.tone = event.ok ? 'ok' : 'fail';
            if (!event.ok) row.body += '　→ 失败';
            break;
          }
        }
        break;
      }
      case 'usage':
        rows.push({
          at: event.at,
          label: '用量',
          body: `${event.inputTokens}↑ / ${event.outputTokens}↓ tokens${event.costUsd ? `，$${event.costUsd.toFixed(4)}` : ''}`,
          tone: 'muted',
        });
        break;
      case 'session.end':
        rows.push({
          at: event.at,
          label: STATUS_LABELS[event.status],
          body: event.summary || (event.status === 'done' ? '会话正常结束' : ''),
          tone: event.status === 'done' ? 'ok' : 'fail',
        });
        break;
      default:
        rows.push({ at: (event as { at: string }).at, label: event.type, body: JSON.stringify(event), tone: 'muted' });
    }
  }
  flush();
  return rows;
}

function rowColor(tone: ReplayRow['tone']): string | undefined {
  if (tone === 'fail') return 'var(--danger)';
  if (tone === 'muted') return 'var(--ink-subtle)';
  return undefined;
}

export function SessionsPage() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [replay, setReplay] = useState<IworkEvent[]>([]);
  const [diff, setDiff] = useState<SessionDiff | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [error, setError] = useState('');
  // 自动滚底：打开会话强制滚一次；之后只有用户停在底部（锚点可见）才继续跟随
  const feedEndRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const forceScrollRef = useRef(false);

  useEffect(() => {
    const el = feedEndRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => {
      followRef.current = entry?.isIntersecting ?? false;
    });
    io.observe(el);
    return () => io.disconnect();
  }, [selected, showDiff]);

  useEffect(() => {
    if (forceScrollRef.current || followRef.current) {
      forceScrollRef.current = false;
      feedEndRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [replay]);

  // 原始事件 → 合并后的可读记录
  const rows = useMemo(() => buildRows(replay), [replay]);

  const refresh = useCallback(() => {
    api.sessions.list().then(setSessions).catch((e: Error) => setError(e.message));
    api.agents.list().then(setAgents).catch(() => undefined);
  }, []);

  useEffect(refresh, [refresh]);
  useLiveEvents((event) => {
    if (event.type === 'session.start' || event.type === 'session.end') refresh();
    if (selected && 'sessionId' in event && event.sessionId === selected) {
      setReplay((prev) => [...prev, event]);
    }
  });

  const open = (id: string) => {
    setSelected(id);
    setShowDiff(false);
    setDiff(null);
    forceScrollRef.current = true;
    api.sessions.replay(id).then((data) => setReplay(data.events)).catch((e: Error) => setError(e.message));
  };

  // 从看板卡片跳转过来时自动打开对应会话
  useEffect(() => {
    const pending = consumePendingSession();
    if (pending) open(pending);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleDiff = () => {
    if (showDiff) return setShowDiff(false);
    setShowDiff(true);
    if (selected) {
      api.sessions.diff(selected).then(setDiff).catch((e: Error) => setError(e.message));
    }
  };

  const agentName = (id: string) => {
    const agent = agents.find((a) => a.id === id);
    return agent ? agent.name : id.slice(0, 8);
  };

  return (
    <>
      <h1 className="page-title">会话</h1>
      <p className="page-sub">每次执行的完整记录——事件溯源回放</p>
      {error && <div style={{ color: 'var(--danger)' }}>{error}</div>}

      {/* 列表与回放各自独立滚动：左侧翻会话不影响右侧阅读位置 */}
      <div style={{ display: 'flex', gap: 16, alignItems: 'stretch', height: 'calc(100vh - 135px)' }}>
        <div style={{ width: 320, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8, overflowY: 'auto', paddingRight: 4 }}>
          {sessions.length === 0 && <div className="muted">还没有会话记录</div>}
          {sessions.map((session) => (
            <div
              key={session.id}
              className="panel"
              style={{ cursor: 'pointer', flexShrink: 0, borderColor: selected === session.id ? 'var(--accent)' : undefined }}
              onClick={() => open(session.id)}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                <span>{agentName(session.agentId)}</span>
                <span className={session.status === 'error' ? '' : 'muted'} style={session.status === 'error' ? { color: 'var(--danger)' } : undefined}>
                  {STATUS_LABELS[session.status]}
                </span>
              </div>
              <div className="muted" style={{ fontSize: 12, margin: '4px 0' }}>
                {session.mode} · {new Date(session.startedAt).toLocaleString('zh-CN', { hour12: false })}
              </div>
              <div style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {session.prompt}
              </div>
            </div>
          ))}
        </div>

        <div style={{ flex: 1, minWidth: 0, overflowY: 'auto', paddingRight: 4 }}>
          {!selected && <div className="muted">选择左侧会话查看回放</div>}
          {selected && (
            <>
              <div className="form-row">
                <button className="ghost" onClick={toggleDiff}>
                  {showDiff ? '← 返回事件回放' : '± 查看工作区 diff'}
                </button>
              </div>
              {showDiff ? (
                <div className="panel">
                  {!diff && <div className="muted">加载中…</div>}
                  {diff && !diff.isGitRepo && (
                    <div className="muted">工作目录 {diff.workdir || '（未设置）'} 不是 git 仓库</div>
                  )}
                  {diff && diff.isGitRepo && (
                    <>
                      <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                        {diff.workdir}
                        {diff.untracked.length > 0 && ` · 未跟踪文件：${diff.untracked.join('、')}`}
                      </div>
                      {diff.diff ? (
                        <pre style={{ margin: 0, fontSize: 12, lineHeight: 1.6, overflowX: 'auto', fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}>
                          {diff.diff.split('\n').map((line, index) => (
                            <div key={index} style={{ color: diffLineColor(line) }}>{line || ' '}</div>
                          ))}
                        </pre>
                      ) : (
                        <div className="muted">工作区没有未提交的变更</div>
                      )}
                    </>
                  )}
                </div>
              ) : (
                <div className="feed">
                  {rows.map((row, index) => (
                    <div key={index} className="feed-item">
                      <span className="feed-time">
                        {new Date(row.at).toLocaleTimeString('zh-CN', { hour12: false })}
                      </span>
                      <span className="feed-type" style={{ color: row.tone === 'ok' ? 'var(--success)' : row.tone === 'fail' ? 'var(--danger)' : undefined }}>
                        {row.label}
                        {row.tone === 'ok' && row.label === '工具' ? ' ✓' : ''}
                      </span>
                      <span className="feed-body" style={{ color: rowColor(row.tone) }}>{row.body}</span>
                    </div>
                  ))}
                  {/* 滚动锚点：打开自动滚到最新；停在底部时持续跟随，往上翻则停止跟随 */}
                  <div ref={feedEndRef} />
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}
