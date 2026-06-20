import { useCallback, useEffect, useRef, useState } from 'react';
import type { Agent, AgentStatus } from '@iwork/shared';
import { api, useLiveEvents, type ExternalSessionInfo } from '../lib/api.ts';
import { invalidateAvatarCache, loadAvatarFrames, pickFrame } from '../office/imageProc.ts';
import {
  amenitySpots,
  drawAmenities,
  drawLuxuryDecor,
  drawOfficeBg,
  drawRoomHeader,
  drawStandingCharacter,
  type AmenitySpot,
  drawStation,
  drawWalkerLabel,
  lookFor,
  officePalette,
  ROOM_LABEL_H,
  STATION_H,
  STATION_W,
  type AgentLook,
  type CharState,
} from '../office/sprites.ts';

interface LiveState {
  status: AgentStatus;
  tool: string;
  toolAt: number;
  happyUntil: number;
}

interface Point {
  x: number;
  y: number;
}

interface Actor {
  agent: Agent;
  look: AgentLook;
  phase: 'seated' | 'walking' | 'standing' | 'visiting';
  pos: Point;
  path: Point[];
  nextMoveAt: number;
  // 彩蛋：闲逛目的地（接咖啡/接水/上厕所），visiting 期间停留到 visitUntil
  visitKind: AmenitySpot['kind'] | null;
  visitUntil: number;
}

const TOOL_TTL_MS = 8_000;
const WALK_SPEED = 55;
const WALL_H = 36;
const CORRIDOR_H = 150;
const WALKER_SIZE = 76; // 与工位上的形象同尺寸，避免一坐一走忽大忽小
const GUEST_LOOK: AgentLook = { shirt: '#5f5e5a', hair: '#444441' };

function toCharState(status: AgentStatus): CharState {
  if (status === 'thinking') return 'thinking';
  if (status === 'working') return 'working';
  if (status === 'waiting') return 'waiting';
  if (status === 'error') return 'error';
  return 'idle';
}

function moveToward(pos: Point, target: Point, step: number): boolean {
  const dx = target.x - pos.x;
  const dy = target.y - pos.y;
  const dist = Math.hypot(dx, dy);
  if (dist <= step) {
    pos.x = target.x;
    pos.y = target.y;
    return true;
  }
  pos.x += (dx / dist) * step;
  pos.y += (dy / dist) * step;
  return false;
}

// 模块级持久状态：切到其他页面再回来，小人保持上次的位置与动作，不会全员重置回工位
const actorsStore: { current: Actor[] } = { current: [] };
const liveStore = { current: new Map<string, LiveState>() };
const guestsStore: { current: ExternalSessionInfo[] } = { current: [] };
const imagesStore = { current: new Map<string, Map<string, CanvasImageSource[]>>() };
// 最后一帧的模拟时间：页面切走时模拟暂停，回来据此判断离开了多久
let lastSimT = 0;
// 上一帧的走廊顶部位置：房间增减（如访客房出现/消失）时走廊整体位移，
// 出门的小人要跟着平移，否则停留在旧坐标会跑出画布外"消失"
let lastCorridorTop = 0;

export function OfficePage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const actorsRef = actorsStore;
  const liveRef = liveStore;
  const guestsRef = guestsStore;
  const imagesRef = imagesStore;
  const [agentCount, setAgentCount] = useState(0);
  const [guestCount, setGuestCount] = useState(0);

  // 增量重建：保留在场 actor 的位置与状态，新 agent 落座，删除的离场
  const loadAgents = useCallback(() => {
    api.agents.list().then((list) => {
      const t0 = performance.now() / 1000;
      const existing = new Map(actorsRef.current.map((actor) => [actor.agent.id, actor]));
      actorsRef.current = list.map((agent) => {
        const old = existing.get(agent.id);
        return old
          ? { ...old, agent }
          : {
              agent,
              look: lookFor(agent.id),
              phase: 'seated' as const,
              pos: { x: 0, y: 0 },
              path: [],
              // 首次起身时间完全随机，避免按工位顺序排队出门
              nextMoveAt: t0 + 3 + Math.random() * 18,
              visitKind: null,
              visitUntil: 0,
            };
      });
      for (const agent of list) {
        const entry = liveRef.current.get(agent.id);
        if (!entry) {
          liveRef.current.set(agent.id, { status: agent.status, tool: '', toolAt: 0, happyUntil: 0 });
        } else if (entry.status !== agent.status) {
          // 兜底纠偏：断线漏掉的状态变化以服务端为准（保留 tool/happy 字段）
          liveRef.current.set(agent.id, { ...entry, status: agent.status });
        }
        if (!imagesRef.current.has(agent.id)) {
          api.avatars.states(agent.id).then(({ states }) => {
            if (states.length === 0) return;
            imagesRef.current.set(agent.id, loadAvatarFrames(agent.id, states));
          }).catch(() => undefined);
        }
      }
      setAgentCount(list.length);
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    loadAgents();

    const poll = () => {
      api.external.active().then((guests) => {
        guestsRef.current = guests;
        setGuestCount(guests.length);
      }).catch(() => undefined);
      loadAgents();
    };
    poll();
    const timer = setInterval(poll, 5_000);
    return () => clearInterval(timer);
  }, []);

  useLiveEvents((event) => {
    const live = liveRef.current;
    const blank: LiveState = { status: 'idle', tool: '', toolAt: 0, happyUntil: 0 };
    if (event.type === 'agents.changed') {
      loadAgents();
    } else if (event.type === 'avatar.updated') {
      // 形象更新：清旧抠图缓存，重载该 agent 的帧
      invalidateAvatarCache(event.agentId);
      imagesRef.current.delete(event.agentId);
      api.avatars.states(event.agentId).then(({ states }) => {
        if (states.length > 0) imagesRef.current.set(event.agentId, loadAvatarFrames(event.agentId, states));
      }).catch(() => undefined);
    } else if (event.type === 'agent.status') {
      live.set(event.agentId, { ...(live.get(event.agentId) ?? blank), status: event.status });
    } else if (event.type === 'tool.call') {
      live.set(event.agentId, { ...(live.get(event.agentId) ?? blank), tool: event.tool, toolAt: Date.now() });
    } else if (event.type === 'session.end') {
      const entry = live.get(event.agentId);
      if (entry) {
        live.set(event.agentId, {
          ...entry,
          tool: '',
          toolAt: 0,
          happyUntil: event.status === 'done' ? Date.now() + 6_000 : 0,
        });
      }
    }
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let raf = 0;
    let lastT = performance.now() / 1000;

    // 补偿离开页面的时间：暂停超过 3 秒的话，期间忙起来的人早该回到工位了，直接落座
    if (lastSimT > 0 && lastT - lastSimT > 3) {
      for (const actor of actorsRef.current) {
        const busy = toCharState(liveRef.current.get(actor.agent.id)?.status ?? 'idle') !== 'idle';
        if (busy && actor.phase !== 'seated') {
          actor.phase = 'seated';
          actor.path = [];
          actor.visitKind = null;
        }
      }
    }

    const draw = () => {
      const actors = actorsRef.current;
      const guests = guestsRef.current;
      const width = canvas.parentElement?.clientWidth ?? 800;
      const cols = Math.max(1, Math.floor((width - 24) / STATION_W));

      // 按团队分房间：主团队 = teams[0]（秘书在「系统」豪华单间），访客单独一间，底部是公共走廊
      const roomOrder: string[] = [];
      const byRoom = new Map<string, Actor[]>();
      for (const actor of actors) {
        const room = actor.agent.teams[0] ?? '未分组';
        if (!byRoom.has(room)) {
          byRoom.set(room, []);
          roomOrder.push(room);
        }
        byRoom.get(room)!.push(actor);
      }
      roomOrder.sort((a, b) => (a === '系统' ? -1 : b === '系统' ? 1 : 0));

      const seatMap = new Map<string, Point>();
      const bands: Array<{ name: string; top: number; luxury: boolean }> = [];
      let yCursor = WALL_H;
      for (const room of roomOrder) {
        const members = byRoom.get(room)!;
        bands.push({ name: room, top: yCursor, luxury: room === '系统' });
        for (const [i, member] of members.entries()) {
          seatMap.set(member.agent.id, {
            x: 12 + (i % cols) * STATION_W,
            y: yCursor + ROOM_LABEL_H + Math.floor(i / cols) * STATION_H,
          });
        }
        yCursor += ROOM_LABEL_H + Math.max(1, Math.ceil(members.length / cols)) * STATION_H;
      }
      const guestSeats: Point[] = [];
      if (guests.length > 0) {
        bands.push({ name: '访客', top: yCursor, luxury: false });
        for (let i = 0; i < guests.length; i += 1) {
          guestSeats.push({
            x: 12 + (i % cols) * STATION_W,
            y: yCursor + ROOM_LABEL_H + Math.floor(i / cols) * STATION_H,
          });
        }
        yCursor += ROOM_LABEL_H + Math.ceil(guests.length / cols) * STATION_H;
      }
      const corridorTop = yCursor;
      const height = corridorTop + CORRIDOR_H;

      // 走廊位移补偿：布局变化（房间增减）时，出门的小人和未走完的路径整体平移
      if (lastCorridorTop > 0 && lastCorridorTop !== corridorTop) {
        const delta = corridorTop - lastCorridorTop;
        for (const actor of actorsRef.current) {
          if (actor.phase === 'seated') continue;
          actor.pos.y += delta;
          actor.path = actor.path.map((p) => ({ x: p.x, y: p.y + delta }));
        }
      }
      lastCorridorTop = corridorTop;
      // 按设备像素比渲染，Retina 屏上文字才清晰
      const dpr = window.devicePixelRatio || 1;
      const bw = Math.round(width * dpr);
      const bh = Math.round(height * dpr);
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = false;
      const t = performance.now() / 1000;
      const dt = Math.min(0.1, t - lastT);
      lastT = t;
      lastSimT = t;

      const randomCorridorPoint = (): Point => ({
        x: 40 + Math.random() * Math.max(40, width - 110),
        y: corridorTop + 14 + Math.random() * (CORRIDOR_H - 124),
      });

      const spots = amenitySpots(width, corridorTop, CORRIDOR_H);
      const randomSpot = () => spots[Math.floor(Math.random() * spots.length)]!;

      // 运动模拟：忙碌回座；空闲起身散步，偶尔去接咖啡/接水/上厕所
      actors.forEach((actor) => {
        const origin = seatMap.get(actor.agent.id) ?? { x: 12, y: WALL_H + ROOM_LABEL_H };
        const seatPoint: Point = { x: origin.x + STATION_W / 2, y: origin.y + 28 };
        const live = liveRef.current.get(actor.agent.id);
        const busy = toCharState(live?.status ?? 'idle') !== 'idle';

        // 自愈：旧布局遗留的越界坐标（画布缩短后人在屏幕外）直接回座
        if (actor.phase !== 'seated' && actor.pos.y > height - 70) {
          actor.phase = 'seated';
          actor.path = [];
          actor.visitKind = null;
        }

        if (busy && actor.phase !== 'seated') {
          // 只在"当前路径的终点不是工位"时重建一次回座路径。
          // 每帧重建会让首路点永远等于当前位置——到达即被消费、下一帧又重建，人物原地卡死
          actor.visitKind = null;
          const last = actor.path[actor.path.length - 1];
          if (!last || last.x !== seatPoint.x || last.y !== seatPoint.y) {
            actor.path = [{ x: actor.pos.x, y: Math.max(actor.pos.y, corridorTop + 14) }, { x: seatPoint.x, y: corridorTop + 14 }, seatPoint];
          }
          actor.phase = 'walking';
        }

        if (actor.phase === 'seated') {
          actor.pos = { ...seatPoint };
          if (!busy && t > actor.nextMoveAt) {
            const spot = Math.random() < 0.35 ? randomSpot() : null;
            actor.visitKind = spot?.kind ?? null;
            actor.path = [{ x: seatPoint.x, y: corridorTop + 14 }, spot ? { x: spot.x, y: spot.y } : randomCorridorPoint()];
            actor.phase = 'walking';
          }
        } else if (actor.phase === 'walking') {
          const target = actor.path[0];
          if (!target) {
            actor.phase = 'standing';
            actor.nextMoveAt = t + 2 + Math.random() * 4;
          } else if (moveToward(actor.pos, target, WALK_SPEED * dt)) {
            actor.path = actor.path.slice(1);
            if (actor.path.length === 0) {
              if (Math.abs(actor.pos.x - seatPoint.x) < 2 && Math.abs(actor.pos.y - seatPoint.y) < 2) {
                actor.phase = 'seated';
                actor.nextMoveAt = t + 6 + Math.random() * 10;
              } else if (actor.visitKind) {
                // 到达设施：接咖啡/接水停一会儿，健身练一组更久，上厕所则进门消失
                actor.phase = 'visiting';
                actor.visitUntil =
                  t +
                  (actor.visitKind === 'wc'
                    ? 6 + Math.random() * 6
                    : actor.visitKind.startsWith('gym')
                      ? 7 + Math.random() * 5
                      : 4 + Math.random() * 4);
              } else {
                actor.phase = 'standing';
                actor.nextMoveAt = t + 2 + Math.random() * 4;
              }
            }
          }
        } else if (actor.phase === 'visiting') {
          if (t > actor.visitUntil) {
            // 上完厕所出门直接走开，不在门口发呆
            if (actor.visitKind === 'wc') {
              actor.path = [randomCorridorPoint()];
              actor.phase = 'walking';
            } else {
              actor.phase = 'standing';
              actor.nextMoveAt = t + 0.5 + Math.random() * 2;
            }
            actor.visitKind = null;
          }
        } else if (actor.phase === 'standing' && t > actor.nextMoveAt) {
          const r = Math.random();
          if (r < 0.4) {
            actor.path = [{ x: seatPoint.x, y: corridorTop + 14 }, seatPoint];
          } else if (r < 0.72) {
            actor.path = [randomCorridorPoint()];
          } else {
            const spot = randomSpot();
            actor.visitKind = spot.kind;
            actor.path = [{ x: spot.x, y: spot.y }];
          }
          actor.phase = 'walking';
        }
      });

      drawOfficeBg(ctx, width, height);
      for (const band of bands) {
        drawRoomHeader(ctx, band.top, width, band.name, band.luxury);
        if (band.luxury) {
          const butler = byRoom.get(band.name)?.[0];
          const seat = butler ? seatMap.get(butler.agent.id) : undefined;
          if (seat) drawLuxuryDecor(ctx, seat.x, seat.y);
        }
      }
      px2(ctx, 0, corridorTop, width, 2, officePalette().corridor);
      drawAmenities(ctx, width, corridorTop, CORRIDOR_H, t);

      actors.forEach((actor) => {
        const origin = seatMap.get(actor.agent.id) ?? { x: 12, y: WALL_H + ROOM_LABEL_H };
        const live = liveRef.current.get(actor.agent.id);
        const toolFresh = live && Date.now() - live.toolAt < TOOL_TTL_MS ? live.tool : '';
        let state = toCharState(live?.status ?? 'idle');
        const images = imagesRef.current.get(actor.agent.id);
        if (state === 'idle' && live && Date.now() < live.happyUntil && images?.has('happy')) state = 'happy';
        const frames = images?.get(state === 'waiting' ? 'thinking' : state) ?? images?.get('idle');
        const image = frames ? pickFrame(frames, t) ?? frames[0] ?? null : null;
        drawStation(ctx, origin.x, origin.y, {
          name: actor.agent.name,
          state,
          tool: toolFresh,
          look: actor.look,
          t,
          occupied: actor.phase === 'seated',
          image,
        });
      });

      guests.forEach((guest, index) => {
        const origin = guestSeats[index] ?? { x: 12, y: corridorTop - STATION_H };
        drawStation(ctx, origin.x, origin.y, {
          name: guest.project,
          state: guest.idleSeconds < 20 ? 'working' : 'idle',
          tool: guest.lastTool,
          look: GUEST_LOOK,
          t,
          occupied: true,
        });
      });

      for (const actor of actors) {
        if (actor.phase === 'seated') continue;
        // 上厕所：人在门里，不可见
        if (actor.phase === 'visiting' && actor.visitKind === 'wc') continue;
        const walkImg = imagesRef.current.get(actor.agent.id)?.get('idle')?.[0];
        const onTreadmill = actor.phase === 'visiting' && actor.visitKind === 'gym_run';
        const onPullup = actor.phase === 'visiting' && actor.visitKind === 'gym_pullup';
        if (walkImg) {
          // 跑步机原地跑（快频小幅）；龙门架引体向上（悬空 + 慢频大幅拉起）
          const hop =
            actor.phase === 'walking'
              ? Math.abs(Math.sin(t * 6)) * -3
              : onTreadmill
                ? Math.abs(Math.sin(t * 10)) * -5
                : onPullup
                  ? -(14 + Math.abs(Math.sin(t * 1.8)) * 18)
                  : 0;
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(walkImg, actor.pos.x - WALKER_SIZE / 2, actor.pos.y + hop, WALKER_SIZE, WALKER_SIZE);
          ctx.imageSmoothingEnabled = false;
        } else {
          drawStandingCharacter(ctx, actor.pos.x, actor.pos.y, 3, actor.look, 'idle', t, actor.phase === 'walking' || onTreadmill || onPullup);
        }
        // 接咖啡/接水：手里多一只杯子
        if (actor.phase === 'visiting' && (actor.visitKind === 'coffee' || actor.visitKind === 'water')) {
          px2(ctx, actor.pos.x + 28, actor.pos.y + 44, 8, 9, '#f5f5f7');
          px2(ctx, actor.pos.x + 29, actor.pos.y + 45, 6, 3, actor.visitKind === 'coffee' ? '#6b4226' : '#7db8e8');
        }
        // 撸铁：杠铃在胸前与头顶之间往复推举
        if (actor.phase === 'visiting' && actor.visitKind === 'gym_lift') {
          const lift = Math.abs(Math.sin(t * 2.4)) * 30;
          const by = actor.pos.y + 46 - lift;
          px2(ctx, actor.pos.x - 27, by, 54, 4, '#9a9fa8');
          px2(ctx, actor.pos.x - 34, by - 6, 8, 16, '#3f3f46');
          px2(ctx, actor.pos.x + 26, by - 6, 8, 16, '#3f3f46');
        }
        // 拉胸：两条缆绳从龙门架顶角拉到手柄，随开合摆动
        if (actor.phase === 'visiting' && actor.visitKind === 'gym_fly') {
          const spread = 8 + Math.abs(Math.sin(t * 2)) * 14;
          const hy = actor.pos.y + 44;
          ctx.strokeStyle = '#9a9fa8';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(actor.pos.x - 25, actor.pos.y - 4);
          ctx.lineTo(actor.pos.x - spread - 4, hy);
          ctx.moveTo(actor.pos.x + 25, actor.pos.y - 4);
          ctx.lineTo(actor.pos.x + spread + 4, hy);
          ctx.stroke();
          px2(ctx, actor.pos.x - spread - 8, hy, 7, 9, '#3f3f46');
          px2(ctx, actor.pos.x + spread + 1, hy, 7, 9, '#3f3f46');
        }
        // 名牌在头顶：贴着地面走时脚下没有空间放名牌
        drawWalkerLabel(ctx, actor.pos.x, actor.pos.y - 8, actor.agent.name);
      }

      raf = requestAnimationFrame(draw);
    };

    const px2 = (c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string) => {
      c.fillStyle = color;
      c.fillRect(x, y, w, h);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [agentCount, guestCount]);

  return (
    <>
      <h1 className="page-title">办公室</h1>
      <p className="page-sub">
        每个团队一间办公室，秘书独享豪华间；打字在执行、冒泡在思考、空闲会去走廊散步；灰衣访客是你在外面开的 Claude Code 会话
      </p>
      <div style={{ borderRadius: 8, overflow: 'hidden', border: '1px solid var(--hairline)' }}>
        <canvas ref={canvasRef} style={{ display: 'block', width: '100%' }} />
      </div>
    </>
  );
}
