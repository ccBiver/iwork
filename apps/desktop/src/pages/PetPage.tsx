import { useCallback, useEffect, useRef, useState } from 'react';
import type { Agent, AgentStatus, UsageSummaryRow } from '@iwork/shared';
import { api, useLiveEvents } from '../lib/api.ts';
import { getCachedStates, invalidateAvatarCache, loadAvatarFrames, pickFrame, preloadAvatars } from '../office/imageProc.ts';
import { fmtDuration, getTaskRecords, setTaskRecords } from '../lib/taskRecords.ts';
import { drawCharacter, lookFor, type CharState } from '../office/sprites.ts';

const STATE_WORDS: Record<CharState, string> = {
  idle: '待机中',
  thinking: '思考中…',
  working: '正在执行',
  waiting: '等待输入',
  error: '出错了',
  happy: '搞定啦 ✓',
};

function toCharState(status: AgentStatus): CharState {
  if (status === 'thinking') return 'thinking';
  if (status === 'working') return 'working';
  if (status === 'waiting') return 'waiting';
  if (status === 'error') return 'error';
  return 'idle';
}

const PET_STORE_KEY = 'iwork-pet-agent';

function readStoredPetId(): string | null {
  try {
    return localStorage.getItem(PET_STORE_KEY);
  } catch {
    return null;
  }
}

function storePetId(id: string): void {
  try {
    localStorage.setItem(PET_STORE_KEY, id);
  } catch {
    // 持久化失败不影响本次切换
  }
}

async function startWindowDrag(): Promise<void> {
  if (!('__TAURI_INTERNALS__' in window)) return;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().startDragging();
}

// 桌宠：按住小人拖动窗口；单击弹出状态卡（可直接聊天）；右键切换 agent
export function PetPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [index, setIndex] = useState(0);
  const [cardOpen, setCardOpen] = useState(false);
  const [usage, setUsage] = useState<UsageSummaryRow[]>([]);
  const [input, setInput] = useState('');
  const [reply, setReply] = useState('');
  const [pendingSession, setPendingSession] = useState<string | null>(null);
  const statusRef = useRef<AgentStatus>('idle');
  const toolRef = useRef('');
  const happyUntilRef = useRef(0);
  const imagesRef = useRef(new Map<string, CanvasImageSource[]>());
  const dragRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);

  // 桌宠窗口空白区域鼠标穿透:只有光标在头像/状态卡上才接收点击,空白处点击落到下层(不占地方)。
  // 轮询全局光标位置(穿透时 webview 收不到鼠标事件,只能轮询),按区域切 ignoreCursorEvents。
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return;
    let alive = true;
    let lastIgnore: boolean | null = null;
    const overInteractive = (x: number, y: number): boolean => {
      // 拖动中保持可交互
      if (dragRef.current) return true;
      const c = canvasRef.current?.getBoundingClientRect();
      // 头像实际像素框(在 300 宽画布里居中,留余量),含名字
      if (c && x >= c.left + 88 && x <= c.left + 212 && y >= c.top + 28 && y <= c.top + 192) return true;
      const card = cardRef.current?.getBoundingClientRect();
      if (card && x >= card.left && x <= card.right && y >= card.top && y <= card.bottom) return true;
      return false;
    };
    const tick = async () => {
      if (!alive) return;
      try {
        const { getCurrentWindow, cursorPosition } = await import('@tauri-apps/api/window');
        const w = getCurrentWindow();
        const [cur, pos, scale] = await Promise.all([cursorPosition(), w.outerPosition(), w.scaleFactor()]);
        const cx = (cur.x - pos.x) / scale;
        const cy = (cur.y - pos.y) / scale;
        const ignore = !overInteractive(cx, cy);
        if (ignore !== lastIgnore) {
          await w.setIgnoreCursorEvents(ignore);
          lastIgnore = ignore;
        }
      } catch {
        // 取不到光标/窗口位置时忽略本次
      }
      if (alive) setTimeout(tick, 120);
    };
    void tick();
    return () => {
      alive = false;
      // 卸载时恢复可交互,避免窗口永久穿透
      void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow().setIgnoreCursorEvents(false)).catch(() => undefined);
    };
  }, []);

  const agent = agents[index] ?? null;
  const currentIdRef = useRef<string | null>(null);
  // 桌宠聊天同步落任务记录（主窗侧栏可见、可续聊）；换人后下一条消息开新记录
  const recordIdRef = useRef('');
  const runStartRef = useRef(0);
  useEffect(() => {
    currentIdRef.current = agent?.id ?? null;
    recordIdRef.current = '';
  }, [agent?.id]);

  const appendAgentDelta = (text: string, partial: boolean | undefined) => {
    const id = recordIdRef.current;
    if (!id) return;
    setTaskRecords((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const thread = [...r.thread];
        const last = thread[thread.length - 1];
        if (last && last.role === 'agent') {
          thread[thread.length - 1] = { role: 'agent', text: partial ? `${last.text}${text}` : `${last.text}\n${text}`.trim() };
        } else {
          thread.push({ role: 'agent', text });
        }
        return { ...r, thread, updatedAt: Date.now() };
      }),
    );
  };

  // 列表变化时保持当前选中的 agent 不跳变
  const loadAgents = useCallback(() => {
    const wanted = new URLSearchParams(location.search).get('agent');
    api.agents.list().then((list) => {
      const ordered = [...list.filter((a) => !a.teams.includes('系统')), ...list.filter((a) => a.teams.includes('系统'))];
      setAgents(ordered);
      setIndex((prev) => {
        const keep = ordered.findIndex((a) => a.id === currentIdRef.current);
        if (keep >= 0) return keep;
        const found = wanted ? ordered.findIndex((a) => a.name === wanted) : -1;
        if (found >= 0) return found;
        // 启动时恢复上次选中的桌宠
        const storedId = readStoredPetId();
        const restored = storedId ? ordered.findIndex((a) => a.id === storedId) : -1;
        if (restored >= 0) return restored;
        return Math.min(prev, Math.max(0, ordered.length - 1));
      });
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    document.body.style.background = 'transparent';
    loadAgents();
    // 兜底：断线期间漏掉的状态变化靠周期同步补齐
    const timer = setInterval(loadAgents, 10_000);
    return () => clearInterval(timer);
  }, [loadAgents]);

  const agentRef = useRef<Agent | null>(null);
  agentRef.current = agent;

  // 周期兜底：以服务端状态为准（断线漏事件时纠偏）
  useEffect(() => {
    if (agent) statusRef.current = agent.status;
  }, [agent]);

  // 形象帧只在切换 agent 时重载，避免周期同步导致闪烁
  const agentId = agent?.id ?? null;
  useEffect(() => {
    if (!agentId) return;
    // 预热过的：用缓存状态同步拿帧，切换桌宠时直接显示真实形象不闪默认小人
    const cached = getCachedStates(agentId);
    imagesRef.current = cached ? loadAvatarFrames(agentId, cached) : new Map();
    api.avatars.states(agentId).then(({ states }) => {
      imagesRef.current = loadAvatarFrames(agentId, states);
    }).catch(() => undefined);
  }, [agentId]);

  useEffect(() => {
    if (cardOpen) api.usage.summary().then(setUsage).catch(() => undefined);
    // 收起时窗口缩小到只包住小人，避免透明区域挡住桌面点击；底边固定
    if ('__TAURI_INTERNALS__' in window) {
      void import('@tauri-apps/api/core').then(({ invoke }) => invoke('pet_card', { open: cardOpen }));
    }
  }, [cardOpen]);

  useLiveEvents((event) => {
    if (event.type === 'agents.changed') {
      preloadAvatars(); // 守护进程就绪/新增 agent 后预热本窗口形象缓存
      return loadAgents();
    }
    // 形象更新：清旧抠图缓存并重载当前桌宠的帧（其他 agent 的下次切换时自然重载）
    if (event.type === 'avatar.updated') {
      invalidateAvatarCache(event.agentId);
      if (event.agentId === agentId && agentId) {
        api.avatars.states(agentId).then(({ states }) => {
          imagesRef.current = loadAvatarFrames(agentId, states);
        }).catch(() => undefined);
      }
      return;
    }
    if (!agent) return;
    if (event.type === 'agent.status' && event.agentId === agent.id) {
      statusRef.current = event.status;
    } else if (event.type === 'tool.call' && event.agentId === agent.id) {
      toolRef.current = event.tool;
    } else if (event.type === 'message.delta' && pendingSession && event.sessionId === pendingSession) {
      // 逐 token 片段直接拼接；整段消息按段落换行
      setReply((prev) => (event.partial ? `${prev}${event.text}` : `${prev}${prev ? '\n' : ''}${event.text}`));
      appendAgentDelta(event.text, event.partial);
    } else if (event.type === 'session.end') {
      if (event.agentId === agent.id) {
        toolRef.current = '';
        if (event.status === 'done') happyUntilRef.current = Date.now() + 6_000;
      }
      if (pendingSession && event.sessionId === pendingSession) {
        setPendingSession(null);
        // 任务记录里落总耗时元信息（任务页打开时显示在左侧，旁带复制按钮）
        const recordId = recordIdRef.current;
        if (recordId && runStartRef.current > 0) {
          const duration = fmtDuration(Date.now() - runStartRef.current);
          runStartRef.current = 0;
          setTaskRecords((prev) =>
            prev.map((r) =>
              r.id === recordId
                ? { ...r, thread: [...r.thread, { role: 'meta', text: `${event.status === 'done' ? '已完成' : '会话出错'} · 用时 ${duration}` }], updatedAt: Date.now() }
                : r,
            ),
          );
        }
      }
    }
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !agentId) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // 按设备像素比渲染，Retina 屏上文字才清晰
    const dpr = window.devicePixelRatio || 1;
    canvas.width = 300 * dpr;
    canvas.height = 195 * dpr;
    canvas.style.width = '300px';
    canvas.style.height = '195px';
    let raf = 0;

    const draw = () => {
      const current = agentRef.current;
      if (!current) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, 300, 195);
      ctx.imageSmoothingEnabled = false;
      const t = performance.now() / 1000;
      let state = toCharState(statusRef.current);
      if (state === 'idle' && Date.now() < happyUntilRef.current && imagesRef.current.has('happy')) state = 'happy';
      const frames = imagesRef.current.get(state === 'waiting' ? 'thinking' : state) ?? imagesRef.current.get('idle');
      const image = frames ? pickFrame(frames, t) ?? frames[0] : undefined;
      if (image) {
        // 缩到 80%，中心 (150, 106)
        const bob = Math.sin(t * 2) * 2;
        const s = Math.round(128 * 0.8); // 102
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(image, 150 - s / 2, 106 - s / 2 + bob, s, s);
        ctx.imageSmoothingEnabled = false;
      } else {
        // 缩到 80%（u: 8→6.4），中心 (150, 106)
        const u = 8 * 0.8;
        drawCharacter(ctx, 150, 106 - 6 * u, u, lookFor(current.id), state, t);
      }
      ctx.textAlign = 'center';
      ctx.fillStyle = '#f7f8f8';
      ctx.font = '600 13px ui-sans-serif, sans-serif';
      // 桌面浅色壁纸上也要可读：白字加深色描影
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
      ctx.shadowBlur = 4;
      ctx.fillText(current.name, 150, 181);
      ctx.shadowBlur = 0;
      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [agentId]);

  const send = async () => {
    const text = input.trim();
    if (!text || !agent || pendingSession) return;
    setInput('');
    setReply('');
    // 首条消息建任务记录，后续追加进同一条；若当前记录已被删除则新建一条
    const stillExists = recordIdRef.current && getTaskRecords().some((r) => r.id === recordIdRef.current);
    if (!stillExists) {
      const id = crypto.randomUUID();
      recordIdRef.current = id;
      setTaskRecords((prev) => [
        { id, name: text.replace(/\s+/g, ' ').slice(0, 24) || '桌宠对话', mode: 'chat', agentId: agent.id, thread: [], updatedAt: Date.now() },
        ...prev,
      ]);
    }
    const recordId = recordIdRef.current;
    setTaskRecords((prev) => prev.map((r) => (r.id === recordId ? { ...r, thread: [...r.thread, { role: 'user', text }], updatedAt: Date.now() } : r)));
    try {
      runStartRef.current = Date.now();
      const session = await api.agents.run(agent.id, text, 'chat');
      setPendingSession(session.id);
      // 回填 sessionId（最新）+ 累加 sessionIds，让刘海能按会话定位并删除这条任务记录
      const rid = recordIdRef.current;
      if (rid) {
        setTaskRecords((prev) =>
          prev.map((r) =>
            r.id === rid
              ? { ...r, sessionId: session.id, sessionIds: [...new Set([...(r.sessionIds ?? []), session.id])] }
              : r,
          ),
        );
      }
    } catch (e) {
      runStartRef.current = 0;
      setReply(`发送失败：${(e as Error).message}`);
    }
  };

  const agentUsage = agent ? usage.filter((row) => row.agentId === agent.id) : [];
  const totalCost = agentUsage.reduce((sum, row) => sum + row.costUsd, 0);
  const totalSessions = agentUsage.reduce((sum, row) => sum + row.sessions, 0);
  const state = toCharState(statusRef.current);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '100%', paddingTop: 8 }}>
      <canvas
        ref={canvasRef}
        style={{ cursor: 'grab' }}
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          dragRef.current = { x: e.screenX, y: e.screenY, moved: false };
        }}
        onMouseMove={(e) => {
          const drag = dragRef.current;
          if (!drag || drag.moved) return;
          if (Math.hypot(e.screenX - drag.x, e.screenY - drag.y) > 5) {
            drag.moved = true;
            dragRef.current = null;
            void startWindowDrag();
          }
        }}
        onMouseUp={() => {
          if (dragRef.current && !dragRef.current.moved) setCardOpen((open) => !open);
          dragRef.current = null;
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          if (agents.length > 1) {
            setIndex((i) => {
              const next = (i + 1) % agents.length;
              const target = agents[next];
              if (target) storePetId(target.id);
              return next;
            });
            setCardOpen(false);
            setReply('');
          }
        }}
      />
      {cardOpen && agent && (
        <div
          ref={cardRef}
          style={{
            width: 300,
            background: 'rgba(15, 16, 17, 0.96)',
            border: '1px solid #34343a',
            borderRadius: 10,
            padding: 10,
            fontSize: 12.5,
            color: '#d0d6e0',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
            <span style={{ color: state === 'error' ? '#e5534b' : state === 'working' ? '#828fff' : '#f7f8f8' }}>
              {STATE_WORDS[state]}
              {toolRef.current ? ` · ${toolRef.current}` : ''}
            </span>
            <span style={{ color: '#8a8f98' }}>
              {totalSessions} 会话{totalCost > 0 ? ` · $${totalCost.toFixed(3)}` : ''}
            </span>
          </div>
          {(reply || pendingSession) && (
            <div
              style={{
                maxHeight: 110,
                overflowY: 'auto',
                background: '#18191a',
                borderRadius: 6,
                padding: '6px 8px',
                marginBottom: 6,
                whiteSpace: 'pre-wrap',
              }}
            >
              {reply || '思考中…'}
            </div>
          )}
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              placeholder={`和 ${agent.name} 说点什么…`}
              style={{ flex: 1, fontSize: 12.5 }}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void send()}
            />
            <button className="primary" style={{ padding: '4px 10px', fontSize: 12 }} disabled={!!pendingSession} onClick={() => void send()}>
              发送
            </button>
          </div>
          <div style={{ color: '#62666d', fontSize: 11, marginTop: 6 }}>按住拖动 · 单击收起 · 右键换人</div>
        </div>
      )}
    </div>
  );
}
