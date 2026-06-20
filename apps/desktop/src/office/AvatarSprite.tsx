import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, useDaemonConnected } from '../lib/api.ts';
import { getCachedStates, loadAvatarFrames, onAvatarInvalidated, pickFrame } from './imageProc.ts';
import { drawCharacter, lookFor, type CharState } from './sprites.ts';

const CHAR_STATES: readonly CharState[] = ['idle', 'thinking', 'working', 'waiting', 'error', 'happy'];
function toCharState(state: string): CharState {
  return (CHAR_STATES as readonly string[]).includes(state) ? (state as CharState) : 'idle';
}

interface AvatarSpriteProps {
  agentId: string;
  size?: number;
  state?: string;
  // 该 agent 没有任何形象时的兜底内容（如 emoji/首字母圈），不传则留空白
  fallback?: ReactNode;
}

// 动画头像：复用办公室的抠图（透明背景）与多帧往返播放管线
export function AvatarSprite({ agentId, size = 96, state = 'idle', fallback }: AvatarSpriteProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const framesRef = useRef<Map<string, CanvasImageSource[]>>(new Map());
  // 是否有可用形象：states 为空（没上传/生成形象）则用兜底
  const [hasAvatar, setHasAvatar] = useState(true);
  // 最新的 load 函数,供"daemon 重连后补拉"调用
  const loadRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    let disposed = false;
    const load = (attempt = 0) => {
      // 预热过的：用缓存状态同步拿帧（keyedCache 已抠好），直接显示真实形象不闪默认小人
      const cached = getCachedStates(agentId);
      if (cached) {
        framesRef.current = loadAvatarFrames(agentId, cached);
        setHasAvatar(cached.length > 0);
      }
      // 仍异步拉一次确保最新 / 未预热时填充
      api.avatars.states(agentId).then(({ states }) => {
        if (disposed) return;
        framesRef.current = loadAvatarFrames(agentId, states);
        setHasAvatar(states.length > 0);
      }).catch(() => {
        if (disposed) return;
        if (!cached) setHasAvatar(false);
        // states 拉取失败(多半是 daemon 重启预热慢)且无缓存:延时重试,避免永久卡在默认小人
        if (!cached && attempt < 6) setTimeout(() => { if (!disposed) load(attempt + 1); }, 1000 + attempt * 800);
      });
    };
    framesRef.current = new Map();
    if (!getCachedStates(agentId)) setHasAvatar(true);
    loadRef.current = () => load();
    load();
    // 形象更新（导入/生成）后自动重载
    const off = onAvatarInvalidated((id) => {
      if (id === agentId) load();
    });
    return () => {
      disposed = true;
      off();
    };
  }, [agentId]);

  // daemon 由断到通(冷启/重启预热完成)→ 补拉一次:救活"进来时 daemon 没就绪、首拉失败"的空白
  const connected = useDaemonConnected();
  const wasConnected = useRef(connected);
  useEffect(() => {
    if (connected && !wasConnected.current) loadRef.current();
    wasConnected.current = connected;
  }, [connected]);

  const cs = toCharState(state);
  // 默认小人 + 思考/等待/出错：头顶气泡会画到框外。此时把画布放大、绝对定位，
  // 让角色保持全尺寸并居中在 size 框里，气泡溢出到右上方（不缩小、不裁切）。
  const showBubble = !hasAvatar && (cs === 'thinking' || cs === 'waiting' || cs === 'error');
  const u = size / 14;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    // 角色+气泡整体约 19u×18u；放大画布容纳，否则用 size 方框
    const cw = showBubble ? 19 * u : size;
    const ch = showBubble ? 18 * u : size;
    canvas.width = cw * dpr;
    canvas.height = ch * dpr;
    canvas.style.width = `${cw}px`;
    canvas.style.height = `${ch}px`;
    // 角色中心 (6u, 12u) 对齐到 size 框中心；非气泡时画布即 size 框
    canvas.style.left = `${showBubble ? Math.round(size / 2 - 6 * u) : 0}px`;
    canvas.style.top = `${showBubble ? Math.round(size / 2 - 12 * u) : 0}px`;
    let raf = 0;

    const look = lookFor(agentId);
    const draw = () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);
      const frames = framesRef.current.get(state) ?? framesRef.current.get('idle');
      const image = frames ? pickFrame(frames, performance.now() / 1000) : undefined;
      const t = performance.now() / 1000;
      if (image) {
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(image, 0, 0, size, size);
      } else if (!hasAvatar && showBubble) {
        // 放大画布里：角色画在 (6u,6u)，头顶气泡落在 (11u,0)，整体不裁切
        drawCharacter(ctx, 6 * u, 6 * u, u, look, cs, t);
      } else if (!hasAvatar) {
        // 无气泡：角色全尺寸垂直居中（px() 内部按像素网格对齐，小数 u 也清晰）
        drawCharacter(ctx, size / 2, (size - 12 * u) / 2, u, look, cs, t, true);
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [agentId, size, state, hasAvatar, showBubble, cs, u]);

  // 显式兜底覆盖（少数场景想用别的占位）；不传则走上面 canvas 里的默认小人
  if (!hasAvatar && fallback !== undefined) {
    return (
      <span style={{ width: size, height: size, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
        {fallback}
      </span>
    );
  }
  // size 框稳定占位；画布绝对定位（透明、无底色），气泡可溢出到框外不被裁
  return (
    <span
      style={{ position: 'relative', display: 'inline-block', width: size, height: size, overflow: 'visible', verticalAlign: 'middle' }}
      aria-hidden="true"
    >
      <canvas ref={canvasRef} style={{ position: 'absolute' }} />
    </span>
  );
}
