export type CharState = 'idle' | 'thinking' | 'working' | 'waiting' | 'error' | 'happy';

export interface AgentLook {
  shirt: string;
  hair: string;
}

const SKIN = '#e8b88a';
const SKIN_SHADE = '#d49a6a';
const INK = '#2c2c2a';
const BUBBLE_BG = '#f7f8f8';
// 头发用自然色，衬衫按哈希在整个色相环上取色（区分度高、几乎不撞）
const HAIRS = ['#2c2c2a', '#6b4a2f', '#444441', '#71503a', '#8a5a3b', '#3a3a38'];

function hash(text: string): number {
  let value = 0;
  for (let i = 0; i < text.length; i += 1) value = (value * 31 + text.charCodeAt(i)) >>> 0;
  return value;
}

// HSL → hex（标准换算），固定饱和度/明度让色相均匀打散又不过艳/过淡
function hslHex(hue: number, s: number, l: number): string {
  const sn = s / 100;
  const ln = l / 100;
  const a = sn * Math.min(ln, 1 - ln);
  const f = (n: number): string => {
    const k = (n + hue / 30) % 12;
    const c = ln - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * c).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

export function lookFor(id: string): AgentLook {
  const h = hash(id);
  return {
    shirt: hslHex(h % 360, 62, 55),
    hair: HAIRS[(h >> 9) % HAIRS.length] ?? HAIRS[0]!,
  };
}

function px(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string): void {
  ctx.fillStyle = color;
  // 按"起点取整、终点取整"对齐到像素网格：共享同一边坐标的相邻色块（如躯干与手臂）
  // 取整后边缘一致，不再因逐宽度取整错位 1px（小数 u 时肩/臂参差的根因）
  const x0 = Math.round(x);
  const y0 = Math.round(y);
  ctx.fillRect(x0, y0, Math.round(x + w) - x0, Math.round(y + h) - y0);
}

// 办公室场景双主题调色板：绘制时实时读取应用主题
export function officePalette() {
  const dark = document.documentElement.dataset.theme !== 'light';
  return dark
    ? {
        bg: '#101012',
        tile: '#131316',
        wallTop: '#0f1011',
        wallLine: '#23252a',
        window: '#1d2a3a',
        windowGap: '#0f1011',
        name: '#f7f8f8',
        label: '#d0d6e0',
        sub: '#8a8f98',
        corridor: '#23252a',
      }
    : {
        bg: '#f6f5f1',
        tile: '#efeee8',
        wallTop: '#edece6',
        wallLine: '#dfddd3',
        window: '#bcd4ea',
        windowGap: '#edece6',
        name: '#1a1a1e',
        label: '#3f3f46',
        sub: '#71717a',
        corridor: '#dfddd3',
      };
}

export function drawBubble(ctx: CanvasRenderingContext2D, x: number, y: number, u: number, state: CharState, t: number): void {
  const w = 8 * u;
  const h = 5 * u;
  px(ctx, x + u, y, w - 2 * u, h, BUBBLE_BG);
  px(ctx, x, y + u, w, h - 2 * u, BUBBLE_BG);
  px(ctx, x + u, y + h, u, u, BUBBLE_BG);
  if (state === 'thinking') {
    const dots = (Math.floor(t * 2.5) % 3) + 1;
    for (let i = 0; i < dots; i += 1) {
      px(ctx, x + u * (1.6 + i * 2), y + h / 2 - u / 2, u, u, INK);
    }
  } else {
    ctx.fillStyle = state === 'error' ? '#a32d2d' : '#854f0b';
    ctx.font = `bold ${3.4 * u}px ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.fillText(state === 'error' ? '!' : '?', x + w / 2, y + h - 1.4 * u);
  }
}

// 像素小人：头 8u 宽、身 12u 宽，topY 为头顶
export function drawCharacter(
  ctx: CanvasRenderingContext2D,
  cx: number,
  topY: number,
  u: number,
  look: AgentLook,
  state: CharState,
  t: number,
  // 头顶思考气泡会画到角色框外，紧凑的小头像（AvatarSprite）传 true 跳过它
  noBubble = false,
): void {
  const headL = cx - 4 * u;
  px(ctx, headL, topY, 8 * u, 7 * u, SKIN);
  px(ctx, headL, topY, 8 * u, 2 * u, look.hair);
  px(ctx, headL, topY + 2 * u, u, 2 * u, look.hair);
  px(ctx, headL + 7 * u, topY + 2 * u, u, 2 * u, look.hair);
  const blink = (t + cx * 0.01) % 3.4 < 0.14;
  if (!blink) {
    px(ctx, headL + 2 * u, topY + 4 * u, u, u, INK);
    px(ctx, headL + 5 * u, topY + 4 * u, u, u, INK);
  }
  px(ctx, headL + 3 * u, topY + 6 * u, 2 * u, 0.6 * u, SKIN_SHADE);

  const bob = state === 'idle' ? Math.round(Math.sin(t * 2) * 0.5) : 0;
  px(ctx, cx - 6 * u, topY + 7 * u + bob, 12 * u, 5 * u, look.shirt);
  px(ctx, cx - 6 * u, topY + 7 * u + bob, 2 * u, 3 * u, look.shirt);
  px(ctx, cx + 4 * u, topY + 7 * u + bob, 2 * u, 3 * u, look.shirt);

  if (!noBubble && (state === 'thinking' || state === 'waiting' || state === 'error')) {
    drawBubble(ctx, cx + 5 * u, topY - 6 * u, u, state, t);
  }
}

const PANTS = '#23252a';

// 站立/行走的小人：在 drawCharacter 基础上加腿，walking 时双腿交替
export function drawStandingCharacter(
  ctx: CanvasRenderingContext2D,
  cx: number,
  topY: number,
  u: number,
  look: AgentLook,
  state: CharState,
  t: number,
  walking: boolean,
): void {
  drawCharacter(ctx, cx, topY, u, look, state, t);
  const legTop = topY + 12 * u;
  if (walking) {
    const frame = Math.floor(t * 6) % 2;
    px(ctx, cx - 3 * u, legTop, 2 * u, (3 - frame) * u, PANTS);
    px(ctx, cx + u, legTop, 2 * u, (2 + frame) * u, PANTS);
  } else {
    px(ctx, cx - 3 * u, legTop, 2 * u, 3 * u, PANTS);
    px(ctx, cx + u, legTop, 2 * u, 3 * u, PANTS);
  }
}

export function drawWalkerLabel(ctx: CanvasRenderingContext2D, cx: number, y: number, name: string): void {
  ctx.textAlign = 'center';
  ctx.fillStyle = officePalette().label;
  ctx.font = '11px ui-sans-serif, sans-serif';
  ctx.fillText(name, cx, y);
}

export interface StationOptions {
  name: string;
  state: CharState;
  tool: string;
  look: AgentLook;
  t: number;
  occupied: boolean;
  image?: CanvasImageSource | null;
}

const STATE_LABELS: Record<CharState, string> = {
  idle: '待机',
  thinking: '思考中',
  working: '执行中',
  waiting: '等待输入',
  error: '出错',
  happy: '搞定 ✓',
};

export const STATION_W = 200;
export const STATION_H = 175;

// 一个工位：小人 + 桌子 + 笔记本 + 名牌
export function drawStation(ctx: CanvasRenderingContext2D, x: number, y: number, opts: StationOptions): void {
  const u = 3;
  const cx = x + STATION_W / 2;
  if (opts.occupied) {
    if (opts.image) {
      // 像素化形象图：轻微浮动呼吸（76px 与走廊行走精灵同尺寸）
      const bob = Math.sin(opts.t * 2 + cx * 0.01) * 1.5;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(opts.image, cx - 38, y + 8 + bob, 76, 76);
      ctx.imageSmoothingEnabled = false;
    } else {
      drawCharacter(ctx, cx, y + 28, u, opts.look, opts.state, opts.t);
    }
  }

  px(ctx, x + 44, y + 82, 8, 32, '#4a3420');
  px(ctx, x + STATION_W - 52, y + 82, 8, 32, '#4a3420');
  px(ctx, x + 36, y + 74, STATION_W - 72, 12, '#7a5230');
  px(ctx, x + 36, y + 86, STATION_W - 72, 4, '#5d3f25');

  const lidL = cx - 5 * u;
  if (opts.occupied && opts.state === 'working') {
    const glow = Math.floor(opts.t * 6) % 2 === 0 ? '#a9c4ff' : '#7d9fe8';
    px(ctx, lidL - 2, y + 50, 10 * u + 4, 26, glow);
  }
  // MacBook：圆角合盖 + 顶部高光/右侧阴影 + 苹果标 + 外扩薄底座
  // 深色主题铝银、浅色主题深空灰（银色在浅底上对比不足）
  const darkTheme = document.documentElement.dataset.theme !== 'light';
  const mac = darkTheme
    ? { lid: '#d2d3d8', hi: '#e4e5e9', side: '#aaabb2', base: '#d8d9de', shadow: '#97989f', logo: '#fbfbfd' }
    : { lid: '#6e6e73', hi: '#808085', side: '#55555a', base: '#737378', shadow: '#47474c', logo: '#f5f5f7' };
  const lw = 10 * u;
  px(ctx, lidL + 1, y + 52, lw - 2, 22, mac.lid);
  px(ctx, lidL, y + 53, lw, 20, mac.lid);
  px(ctx, lidL + 2, y + 52, lw - 4, 2, mac.hi);
  px(ctx, lidL + lw - 2, y + 54, 1, 18, mac.side);
  // 苹果标：直接用 macOS 系统字体的  字形（U+F8FF），比手画的像
  ctx.fillStyle = mac.logo;
  ctx.font = '12px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('', cx, y + 63);
  ctx.textBaseline = 'alphabetic';
  px(ctx, lidL - 4, y + 74, lw + 8, 3, mac.base);
  px(ctx, lidL - 5, y + 75, 2, 2, mac.base);
  px(ctx, lidL + lw + 3, y + 75, 2, 2, mac.base);
  px(ctx, lidL - 2, y + 77, lw + 4, 1, mac.shadow);

  if (opts.occupied && opts.state === 'working') {
    const frame = Math.floor(opts.t * 8) % 2;
    px(ctx, cx - 7 * u, y + 70 - frame * u, 2 * u, u, SKIN);
    px(ctx, cx + 5 * u, y + 70 - (1 - frame) * u, 2 * u, u, SKIN);
  }

  if (!opts.occupied) return;
  const pal = officePalette();
  ctx.textAlign = 'center';
  ctx.fillStyle = pal.name;
  ctx.font = '13px ui-sans-serif, sans-serif';
  ctx.fillText(opts.name, cx, y + 138);
  const status = STATE_LABELS[opts.state];
  const detail = opts.tool ? `${status} · ${opts.tool}` : status;
  ctx.fillStyle = opts.state === 'working' ? '#828fff' : opts.state === 'error' ? '#e5534b' : pal.sub;
  ctx.font = '11px ui-sans-serif, sans-serif';
  ctx.fillText(detail.length > 24 ? `${detail.slice(0, 24)}…` : detail, cx, y + 156);
}

// ---------- 团队房间 ----------

export const ROOM_LABEL_H = 26;

// 房间标头：顶部分隔墙线 + 左侧组名（豪华间金色 ★）
export function drawRoomHeader(ctx: CanvasRenderingContext2D, top: number, w: number, name: string, luxury: boolean): void {
  const pal = officePalette();
  px(ctx, 0, top, w, 2, pal.wallLine);
  ctx.textAlign = 'left';
  ctx.fillStyle = luxury ? '#d4982e' : pal.sub;
  ctx.font = 'bold 12px ui-sans-serif, sans-serif';
  ctx.fillText(luxury ? `★ ${name}` : name, 14, top + 18);
}

// 秘书豪华间装饰：红地毯 + 双盆栽 + 桌上金杯（在工位之前绘制）
export function drawLuxuryDecor(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  px(ctx, x + 4, y + 56, STATION_W - 8, 78, '#6e2a2a');
  px(ctx, x + 10, y + 62, STATION_W - 20, 66, '#8f3838');
  px(ctx, x + 16, y + 68, STATION_W - 32, 54, '#a64444');
  const plant = (pxX: number) => {
    px(ctx, pxX, y + 96, 14, 11, '#5d3f25');
    px(ctx, pxX + 2, y + 78, 4, 18, '#27500a');
    px(ctx, pxX + 7, y + 72, 4, 24, '#3b6d11');
    px(ctx, pxX + 11, y + 82, 4, 14, '#27500a');
  };
  plant(x + 6);
  plant(x + STATION_W - 22);
  // 桌沿金杯
  px(ctx, x + STATION_W - 62, y + 64, 8, 8, '#e8b339');
  px(ctx, x + STATION_W - 60, y + 72, 4, 3, '#b3831f');
}

// ---------- 走廊设施与彩蛋站位 ----------

export interface AmenitySpot {
  kind: 'coffee' | 'water' | 'wc' | 'gym_run' | 'gym_lift' | 'gym_pullup' | 'gym_fly';
  x: number;
  y: number;
}

const WATER_X = 20;
const COFFEE_X = 70;

function wcDoorX(w: number): number {
  return Math.max(200, w - 120);
}

// 健身区起点：放在走廊中段，给 WC 留出空间
function gymX(w: number): number {
  return Math.min(Math.max(150, Math.round(w * 0.4)), wcDoorX(w) - 280);
}

// 小人停留的站位点（y 为行走精灵顶部坐标，76px 精灵的脚部贴近设施底线；x 偏在设施侧边避免遮挡）
export function amenitySpots(w: number, corridorTop: number, corridorH: number): AmenitySpot[] {
  const floorY = corridorTop + corridorH - 10;
  const standY = floorY - 78;
  const gx = gymX(w);
  return [
    { kind: 'water', x: WATER_X + 48, y: standY },
    { kind: 'coffee', x: COFFEE_X + 62, y: standY },
    { kind: 'gym_run', x: gx + 22, y: standY },
    { kind: 'gym_pullup', x: gx + 97, y: standY },
    { kind: 'gym_fly', x: gx + 97, y: standY },
    { kind: 'gym_lift', x: gx + 174, y: standY },
    { kind: 'wc', x: wcDoorX(w) + 18, y: standY },
  ];
}

// 走廊设施：饮水机、咖啡机（蒸汽动画）、洗手间门，统一站在走廊地面线上。
// 在角色之前绘制，闲逛的小人会从设施前面经过。
export function drawAmenities(ctx: CanvasRenderingContext2D, w: number, corridorTop: number, corridorH: number, t: number): void {
  const floorY = corridorTop + corridorH - 10;

  // 饮水机：白机身 + 蓝/红龙头 + 顶上的水桶
  const wx = WATER_X;
  px(ctx, wx, floorY - 36, 22, 36, '#e4e5e9');
  px(ctx, wx + 18, floorY - 36, 4, 36, '#c9cad0');
  px(ctx, wx + 3, floorY - 30, 6, 4, '#3f7fd9');
  px(ctx, wx + 12, floorY - 30, 6, 4, '#d9534f');
  px(ctx, wx + 4, floorY - 22, 14, 8, '#2a2a30');
  px(ctx, wx + 2, floorY - 50, 18, 14, '#a8cdf0');
  px(ctx, wx + 4, floorY - 48, 6, 8, '#cfe6fa');

  // 咖啡机：木台 + 机身 + 呼吸灯 + 杯子 + 升腾的蒸汽
  const cx = COFFEE_X;
  px(ctx, cx - 2, floorY - 26, 40, 6, '#7a5230');
  px(ctx, cx, floorY - 20, 5, 20, '#5d3f25');
  px(ctx, cx + 32, floorY - 20, 5, 20, '#5d3f25');
  px(ctx, cx + 4, floorY - 50, 28, 24, '#3a3a42');
  px(ctx, cx + 8, floorY - 46, 12, 6, '#1c1c22');
  px(ctx, cx + 24, floorY - 46, 4, 4, Math.floor(t * 2) % 2 === 0 ? '#e0653a' : '#8a3c20');
  px(ctx, cx + 14, floorY - 34, 8, 8, '#f5f5f7');
  const steam = Math.floor((t * 5) % 3);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
  ctx.fillRect(cx + 17, floorY - 40 - steam * 3, 2, 2);
  ctx.fillRect(cx + 20, floorY - 44 - ((steam + 1) % 3) * 3, 2, 2);

  // 健身区：深色垫子 + 跑步机（履带 + 扶手台）+ 杠铃架 + 龙门架
  const gx = gymX(w);
  px(ctx, gx - 10, floorY - 6, 236, 6, '#3a3a42');
  // 跑步机
  px(ctx, gx, floorY - 16, 48, 10, '#52525c');
  px(ctx, gx + 4, floorY - 14, 38, 6, '#1c1c22');
  const belt = Math.floor(t * 8) % 4;
  px(ctx, gx + 6 + belt * 9, floorY - 13, 4, 4, '#3a3a42');
  px(ctx, gx + 44, floorY - 46, 4, 30, '#52525c');
  px(ctx, gx + 32, floorY - 48, 16, 5, '#3a3a42');
  px(ctx, gx + 34, floorY - 47, 6, 3, Math.floor(t * 2) % 2 === 0 ? '#4cae5a' : '#2e7038');
  // 龙门架（居中）：双立柱 + 顶梁 + 引体拉杆 + 底座
  const rx = gx + 72;
  px(ctx, rx, floorY - 84, 5, 84, '#52525c');
  px(ctx, rx + 46, floorY - 84, 5, 84, '#52525c');
  px(ctx, rx - 4, floorY - 88, 59, 5, '#3a3a42');
  px(ctx, rx + 5, floorY - 76, 41, 3, '#9a9fa8');
  px(ctx, rx - 5, floorY - 4, 15, 4, '#3a3a42');
  px(ctx, rx + 41, floorY - 4, 15, 4, '#3a3a42');
  // 杠铃片架 + 备用杠铃
  const bx = gx + 152;
  px(ctx, bx, floorY - 11, 46, 3, '#9a9fa8');
  px(ctx, bx - 5, floorY - 18, 8, 16, '#3f3f46');
  px(ctx, bx + 43, floorY - 18, 8, 16, '#3f3f46');
  px(ctx, bx + 2, floorY - 16, 4, 12, '#52525c');
  px(ctx, bx + 40, floorY - 16, 4, 12, '#52525c');

  // 洗手间：木门 + 金把手 + WC 标牌（避开右下角的绿植）
  const dx = wcDoorX(w);
  px(ctx, dx - 4, floorY - 58, 44, 58, '#4a3420');
  px(ctx, dx, floorY - 54, 36, 54, '#7a5230');
  px(ctx, dx + 28, floorY - 30, 4, 4, '#e8b339');
  px(ctx, dx + 8, floorY - 48, 20, 12, '#f0f0f2');
  ctx.fillStyle = '#2c2c2a';
  ctx.font = 'bold 9px ui-sans-serif, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('WC', dx + 18, floorY - 39);
}

export function drawOfficeBg(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const pal = officePalette();
  px(ctx, 0, 0, w, h, pal.bg);
  const tile = 40;
  for (let ty = 0; ty < h; ty += tile) {
    for (let tx = 0; tx < w; tx += tile) {
      if ((tx / tile + ty / tile) % 2 === 0) px(ctx, tx, ty, tile, tile, pal.tile);
    }
  }
  px(ctx, 0, 0, w, 26, pal.wallTop);
  px(ctx, 0, 26, w, 2, pal.wallLine);
  for (let wx = 24; wx + 64 < w; wx += 240) {
    px(ctx, wx, 6, 64, 16, pal.window);
    px(ctx, wx + 30, 6, 3, 16, pal.windowGap);
  }
  px(ctx, w - 40, h - 58, 16, 12, '#5d3f25');
  px(ctx, w - 44, h - 78, 10, 20, '#27500a');
  px(ctx, w - 34, h - 84, 10, 26, '#3b6d11');
  px(ctx, w - 26, h - 74, 10, 16, '#27500a');
}
