import { useEffect, useRef, useState } from 'react';
import type { Agent, Session, TaskCard } from '@iwork/shared';
import { api, useLiveEvents, type ExternalSessionInfo, type ProviderQuotas } from '../lib/api.ts';
import { drawCharacter, lookFor } from '../office/sprites.ts';
import { AvatarSprite } from '../office/AvatarSprite.tsx';
import { TrayPage } from './TrayPage.tsx';
import logoUrl from '../assets/logo.png';

const BAR_W = 420;
const BAR_H = 32;
const PANEL_W = 660;
const PANEL_H = 560;
const COLLAPSE_DELAY_MS = 60;
const IS_TAURI = '__TAURI_INTERNALS__' in window;

async function invokeNotch(command: 'notch_expand' | 'notch_collapse'): Promise<void> {
  if (!('__TAURI_INTERNALS__' in window)) return;
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke(command);
}

function remainText(resetsAt: string | null): string {
  if (!resetsAt) return '';
  const ms = new Date(resetsAt).getTime() - Date.now();
  if (ms <= 0) return '即将重置';
  const hours = Math.floor(ms / 3600_000);
  const minutes = Math.round((ms % 3600_000) / 60_000);
  if (hours >= 24) return `${Math.floor(hours / 24)}d${hours % 24}h`;
  return hours > 0 ? `${hours}h${minutes}m` : `${minutes}m`;
}

function quotaColor(u: number): string {
  return u >= 85 ? '#f0736a' : u >= 60 ? '#e0a93a' : '#5bd6a0';
}

// 完成提示音：两声轻快上行的合成 ding（不依赖音频资源文件）
let audioCtx: AudioContext | null = null;
function playDing(): void {
  try {
    audioCtx ??= new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    const now = audioCtx.currentTime;
    for (const [i, freq] of [880, 1320].entries()) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const t = now + i * 0.12;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.18, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t);
      osc.stop(t + 0.24);
    }
  } catch {
    // 音频不可用（被策略阻止等）则静默跳过
  }
}

// 配额窗口：标签 + 着色百分比 + 重置时间，下方一条细进度条
function QuotaMini({ label, win }: { label: string; win: { utilization: number; resetsAt: string | null } }) {
  const color = quotaColor(win.utilization);
  return (
    <div style={{ flex: 1, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, fontSize: 11.5 }}>
        <span style={{ color: '#8a8f98', fontWeight: 600 }}>{label}</span>
        <span style={{ color, fontWeight: 700 }}>{win.utilization}%</span>
        <span style={{ flex: 1 }} />
        <span style={{ color: '#6a6f78' }}>{remainText(win.resetsAt)}</span>
      </div>
      <div style={{ height: 4, borderRadius: 3, background: 'rgba(255,255,255,0.08)', marginTop: 4 }}>
        <div style={{ width: `${Math.min(100, win.utilization)}%`, height: 4, borderRadius: 3, background: color }} />
      </div>
    </div>
  );
}

// 刘海常驻条：平时是贴着刘海的小黑条；悬停时同一窗口内向下展开成完整状态面板
export function NotchPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [tasks, setTasks] = useState<TaskCard[]>([]);
  const [guests, setGuests] = useState<ExternalSessionInfo[]>([]);
  const [quotas, setQuotas] = useState<ProviderQuotas | null>(null);
  const [expanded, setExpanded] = useState(false);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverHandlers = useRef<{ expand: () => void; collapse: () => void }>({ expand: () => {}, collapse: () => {} });
  // hover 状态 + 完成探出计时器：任务完成时探出几秒，但不打断用户正在 hover 的操作
  const hoveringRef = useRef(false);
  // 展开面板按内容自适应高度：实测内容高度驱动外层高度
  const contentRef = useRef<HTMLDivElement>(null);
  const [contentH, setContentH] = useState(0);
  // 当前 agent 是否有生成形象：有则用真实头像，否则回退像素小人
  const [currentHasAvatar, setCurrentHasAvatar] = useState(false);
  // 刚完成的 agent：完成后头像保持「happy」5 秒再回落普通状态
  const [celebrateId, setCelebrateId] = useState<string | null>(null);
  const celebrateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setContentH(el.scrollHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    document.body.style.background = 'transparent';
    const refresh = () => {
      api.agents.list().then(setAgents).catch(() => undefined);
      api.sessions.list().then((list) => setSessions(list.filter((s) => !s.internal).slice(0, 10))).catch(() => undefined);
      api.tasks.list().then(setTasks).catch(() => undefined);
      api.external.active().then(setGuests).catch(() => undefined);
      api.quota.get().then(setQuotas).catch(() => undefined);
    };
    refresh();
    const timer = setInterval(refresh, 8_000);
    return () => clearInterval(timer);
  }, []);

  useLiveEvents((event) => {
    if (event.type === 'session.start' || event.type === 'session.end' || event.type === 'agent.status') {
      api.sessions.list().then((list) => setSessions(list.filter((s) => !s.internal).slice(0, 10))).catch(() => undefined);
      api.agents.list().then(setAgents).catch(() => undefined);
    }
    // 会话结束：只响一声 + 头像庆祝 5 秒;不再自动探出刘海(避免打扰)
    if (event.type === 'session.end') {
      playDing();
      if (event.status === 'done') {
        setCelebrateId(event.agentId);
        if (celebrateTimer.current) clearTimeout(celebrateTimer.current);
        celebrateTimer.current = setTimeout(() => setCelebrateId(null), 5_000);
      }
    }
  });

  // 用量还没拿到时（如 daemon 重启窗口期拉取失败）快速重试，拿到后回归 8s 轮询
  useEffect(() => {
    if (quotas) return;
    const timer = setTimeout(() => {
      api.quota.get().then(setQuotas).catch(() => undefined);
    }, 2_000);
    return () => clearTimeout(timer);
  }, [quotas]);

  const running = sessions.filter((s) => s.status === 'running');
  const activeGuests = guests.filter((g) => g.idleSeconds < 30);
  const current = running[0] ?? null;
  const currentAgent = current ? agents.find((a) => a.id === current.agentId) : null;
  const currentTask = current?.taskId ? tasks.find((t) => t.id === current.taskId) : null;
  const busy = running.length > 0 || activeGuests.length > 0;

  // 收起条显示的 agent：运行中优先；否则刚完成的（庆祝期内）
  const celebrateAgent = celebrateId ? agents.find((a) => a.id === celebrateId) : null;
  const displayAgent = currentAgent ?? celebrateAgent ?? null;
  // 头像动画状态：运行中跟随真实状态；庆祝期播 happy
  const displayState = currentAgent
    ? currentAgent.status === 'waiting'
      ? 'thinking'
      : currentAgent.status
    : 'happy';

  // 显示的 agent 变化时查它有没有生成形象
  useEffect(() => {
    if (!displayAgent) return setCurrentHasAvatar(false);
    api.avatars.states(displayAgent.id)
      .then(({ states }) => setCurrentHasAvatar(states.includes('idle')))
      .catch(() => setCurrentHasAvatar(false));
  }, [displayAgent?.id]);

  const cap = expanded ? 18 : 9;
  const leftText = current
    ? `${currentAgent ? currentAgent.name : '工作中'} · ${(currentTask?.title ?? current.prompt).replace(/\n+/g, ' ').slice(0, cap)}`
    : activeGuests.length > 0
      ? `${activeGuests[0]?.project ?? ''}${activeGuests[0]?.lastTool ? ` · ${activeGuests[0].lastTool}` : ''}`.slice(0, cap + 6)
      : 'iwork';

  const sessionCount = running.length + activeGuests.length;
  // 额度跟随当前会话的后端：codex 会话显示 Codex 额度（可用时），否则回落到 Claude
  const providerQuota =
    currentAgent?.backend === 'codex' && quotas?.codex ? { label: 'Codex', info: quotas.codex }
    : quotas?.claude ? { label: 'Claude', info: quotas.claude }
    : quotas?.codex ? { label: 'Codex', info: quotas.codex }
    : null;
  // 未展开时（空间有限）：有会话只显示会话数，否则简显 5h 用量
  const quotaText = providerQuota?.info.fiveHour
    ? `${providerQuota.label} 5h ${providerQuota.info.fiveHour.utilization}%`
    : '';
  const rightText = sessionCount > 0 ? `${sessionCount} 个会话` : quotaText;
  // 左上角图标：展开→后端图标；有头像的当前/庆祝 agent→真实头像；否则→像素小人 canvas
  const showProviderIcon = expanded && !!providerQuota;
  const showAvatar = !showProviderIcon && !!displayAgent && currentHasAvatar;
  const showCanvas = !showProviderIcon && !showAvatar;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    canvas.width = 22;
    canvas.height = 22;
    let raf = 0;
    const look = currentAgent ? lookFor(currentAgent.id) : { shirt: '#1d9e75', hair: '#2c2c2a' };
    const draw = () => {
      ctx.clearRect(0, 0, 22, 22);
      ctx.imageSmoothingEnabled = false;
      drawCharacter(ctx, 11, 1, 1.7, look, busy ? 'working' : 'idle', performance.now() / 1000);
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
    // showCanvas/expanded 进依赖：canvas 条件渲染，切换时需重新绑定到新挂载的 canvas
  }, [busy, currentAgent, showCanvas, expanded]);

  // 窗口尺寸固定，expand/collapse 仅切换鼠标穿透 + CSS 动画，无任何原生 resize
  const expand = () => {
    if (leaveTimer.current) {
      clearTimeout(leaveTimer.current);
      leaveTimer.current = null;
    }
    if (expanded) return;
    void invokeNotch('notch_expand');
    setExpanded(true);
  };

  const collapse = () => {
    if (leaveTimer.current) clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(() => {
      setExpanded(false);
      void invokeNotch('notch_collapse');
    }, COLLAPSE_DELAY_MS);
  };

  hoverHandlers.current = { expand, collapse };

  // Rust 全局鼠标轮询广播——未聚焦窗口的 DOM hover 不可靠，以此为主信号
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return;
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/event').then(({ listen }) =>
      listen<boolean>('notch-hover', (event) => {
        hoveringRef.current = event.payload;
        if (event.payload) hoverHandlers.current.expand();
        else hoverHandlers.current.collapse();
      }).then((fn) => {
        unlisten = fn;
      }),
    );
    return () => unlisten?.();
  }, []);

  return (
    <div
      onMouseEnter={IS_TAURI ? undefined : expand}
      onMouseLeave={IS_TAURI ? undefined : collapse}
      style={{
        width: expanded ? PANEL_W : BAR_W,
        maxWidth: '100%',
        margin: '0 auto',
        // 展开高度随内容自适应：标题栏 + 内容实测高度，封顶 PANEL_H 避免超出窗口
        height: expanded ? Math.min(PANEL_H, BAR_H + contentH) : BAR_H,
        background: '#000',
        borderRadius: '0 0 16px 16px',
        overflow: 'hidden',
        transition: 'height 0.28s cubic-bezier(0.32, 0.72, 0.22, 1), width 0.28s cubic-bezier(0.32, 0.72, 0.22, 1)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div
        style={{
          height: BAR_H,
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 14px',
          boxSizing: 'border-box',
        }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, fontSize: 11.5, fontWeight: 600 }}>
          {showProviderIcon ? (
            // 展开：用 iwork 自己的 logo
            <img src={logoUrl} alt="iwork" style={{ height: 18, flexShrink: 0, display: 'block' }} />
          ) : showAvatar ? (
            <AvatarSprite agentId={displayAgent!.id} size={22} state={displayState} />
          ) : (
            <canvas ref={canvasRef} style={{ width: 22, height: 22, flexShrink: 0 }} />
          )}
          {/* 未展开显示当前活动；展开时顶栏中间留空，避开屏幕刘海/摄像头 */}
          {!expanded && (
            <span
              style={{
                color: busy ? '#828fff' : '#d0d6e0',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                maxWidth: 150,
              }}
            >
              {leftText}
            </span>
          )}
        </span>
        <span style={{ color: '#d0d6e0', fontSize: 11.5, fontWeight: 600, flexShrink: 0, whiteSpace: 'nowrap' }}>
          {expanded ? (sessionCount > 0 ? `${sessionCount} 个会话` : '') : rightText}
        </span>
      </div>
      <div
        style={{
          flex: 1,
          overflow: 'hidden',
          opacity: expanded ? 1 : 0,
          transition: 'opacity 0.2s ease 0.08s',
        }}
      >
        <div ref={contentRef}>
          {/* 配额卡片放在内容区顶部（避开顶部摄像头）：标题行（彩点 + 平台名）+ 双窗口进度条 */}
          {expanded && providerQuota && (
            <div
              style={{
                margin: '10px 14px 6px',
                padding: '11px 14px 12px',
                borderRadius: 10,
                background: 'rgba(255,255,255,0.05)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                {/* 紧凑平台名：彩点 + 名字，不单独占行 */}
                <span style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <span
                    style={{ width: 7, height: 7, borderRadius: 99, background: providerQuota.label === 'Codex' ? '#34d399' : '#e89a7e' }}
                  />
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#e4e5e9' }}>{providerQuota.label}</span>
                </span>
                {providerQuota.info.fiveHour && <QuotaMini label="5h" win={providerQuota.info.fiveHour} />}
                {providerQuota.info.sevenDay && <QuotaMini label="7d" win={providerQuota.info.sevenDay} />}
              </div>
            </div>
          )}
          {expanded && <TrayPage />}
        </div>
      </div>
    </div>
  );
}
