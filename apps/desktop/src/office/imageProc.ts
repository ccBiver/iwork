import { api, avatarUrl } from '../lib/api.ts';
import { getCachedFrame, putCachedFrame, pruneCachedFrames } from './avatarCache.ts';

// 256 已覆盖最大显示尺寸的 Retina 需求（桌宠 128@2x），处理像素量是 512 的 1/4
const MAX_SIZE = 256;
const TOLERANCE = 58;

// 色相(0-360)与饱和度(0-1)：用于高饱和专用底色（品红等）的色相抠像
function hueSat(r: number, g: number, b: number): [number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return [h, s];
}

function hueDist(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

// 从图片边缘做泛洪填充，把与边缘同色系的背景（如浅紫渐变）转透明。
// 人物有深色描边会挡住扩散；人物内部的同色高光因不与边缘连通而保留。
export function keyOutBackground(img: HTMLImageElement): HTMLCanvasElement {
  const scale = Math.min(1, MAX_SIZE / Math.max(img.naturalWidth, img.naturalHeight, 1));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  ctx.drawImage(img, 0, 0, w, h);

  const image = ctx.getImageData(0, 0, w, h);
  const px = image.data;

  // 背景参考色优先用"边框像素主色"：统计四边像素的量化颜色众数。
  // 角色顶到画面边缘时，按行取左右边缘均值会被角色颜色带偏（导致整块背景漏抠），
  // 众数统计不受少数角色像素影响；背景是渐变（主色占比低）时回退到按行参考色。
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  let borderTotal = 0;
  const addBorder = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    const key = ((px[i]! >> 4) << 8) | ((px[i + 1]! >> 4) << 4) | (px[i + 2]! >> 4);
    const b = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    b.n += 1;
    b.r += px[i]!;
    b.g += px[i + 1]!;
    b.b += px[i + 2]!;
    buckets.set(key, b);
    borderTotal += 1;
  };
  for (let x = 0; x < w; x += 1) {
    addBorder(x, 0);
    addBorder(x, h - 1);
  }
  for (let y = 0; y < h; y += 1) {
    addBorder(0, y);
    addBorder(w - 1, y);
  }
  let dominant: { n: number; r: number; g: number; b: number } | null = null;
  for (const b of buckets.values()) {
    if (!dominant || b.n > dominant.n) dominant = b;
  }
  const solid: [number, number, number] | null =
    dominant && dominant.n / Math.max(1, borderTotal) > 0.5
      ? [dominant.r / dominant.n, dominant.g / dominant.n, dominant.b / dominant.n]
      : null;

  // 专用抠像色（品红/亮绿等）检测：统计边框里高饱和像素的主色相。
  // 即使角色占了部分边缘、纯色占比不足 50%，只要边框有明显的鲜艳主色相也判定为抠像色，
  // 后面按色相全图清除——解决"角色内侧/贴边的品红块没被清掉"。
  const hueHist = new Float64Array(36);
  let vividBorder = 0;
  const accHue = (x: number, y: number): void => {
    const i = (y * w + x) * 4;
    const [hh, ss] = hueSat(px[i]!, px[i + 1]!, px[i + 2]!);
    if (ss > 0.4) {
      hueHist[Math.floor(hh / 10) % 36]! += 1;
      vividBorder += 1;
    }
  };
  for (let x = 0; x < w; x += 1) {
    accHue(x, 0);
    accHue(x, h - 1);
  }
  for (let y = 0; y < h; y += 1) {
    accHue(0, y);
    accHue(w - 1, y);
  }
  let peak = 0;
  for (let k = 0; k < 36; k += 1) if (hueHist[k]! > hueHist[peak]!) peak = k;
  const chromaHue: number | null =
    vividBorder / Math.max(1, borderTotal) > 0.18 && hueHist[peak]! / Math.max(1, vividBorder) > 0.5
      ? peak * 10 + 5
      : null;

  // 渐变背景的回退：每行参考色 = 该行左右边缘像素均值
  const rowRef = new Array<[number, number, number]>(h);
  for (let y = 0; y < h; y += 1) {
    const l = y * w * 4;
    const r = (y * w + w - 1) * 4;
    rowRef[y] = [(px[l]! + px[r]!) / 2, (px[l + 1]! + px[r + 1]!) / 2, (px[l + 2]! + px[r + 2]!) / 2];
  }
  const refFor = (y: number): [number, number, number] => solid ?? rowRef[y]!;
  const distToRef = (i: number, y: number): number => {
    const ref = refFor(y);
    const dr = px[i]! - ref[0];
    const dg = px[i + 1]! - ref[1];
    const db = px[i + 2]! - ref[2];
    return Math.sqrt(dr * dr + dg * dg + db * db);
  };
  const isBg = (x: number, y: number): boolean => distToRef((y * w + x) * 4, y) < TOLERANCE;

  const visited = new Uint8Array(w * h);
  const queue: number[] = [];
  const push = (x: number, y: number) => {
    const idx = y * w + x;
    if (visited[idx] || !isBg(x, y)) return;
    visited[idx] = 1;
    queue.push(idx);
  };
  for (let x = 0; x < w; x += 1) {
    push(x, 0);
    push(x, h - 1);
  }
  for (let y = 0; y < h; y += 1) {
    push(0, y);
    push(w - 1, y);
  }
  while (queue.length > 0) {
    const idx = queue.pop()!;
    const x = idx % w;
    const y = (idx - x) / w;
    px[idx * 4 + 3] = 0;
    if (x > 0) push(x - 1, y);
    if (x < w - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < h - 1) push(x, y + 1);
  }

  // 背景是否高饱和色（品红等专用底色）：白/灰底时角色的浅色衣物会撞上背景容差，
  // 激进的全图清扫和去边会把衣服啃出洞（且每帧位置不同，播放时闪烁），必须走保守路径。
  // solid 纯色高饱和，或边框检出鲜艳主色相，都算专用底色
  const vividBg = (solid !== null && Math.max(...solid) - Math.min(...solid) > 60) || chromaHue !== null;

  // 第二道：全局清扫——背景里不与边缘连通的杂点（被角色围住/贴边的内侧色块、噪点）泛洪够不到。
  if (vividBg) {
    // 2a) 按"色相+饱和度"全图抠像：凡是色相接近抠像色、且足够饱和的像素一律去掉（不论明暗），
    // 清掉比边缘更亮/更暗的同色块；角色肤色/头发/中性衣物饱和度低或色相不同，不受影响
    const keyHue = chromaHue ?? (solid ? hueSat(solid[0], solid[1], solid[2])[0] : null);
    if (keyHue !== null) {
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const i = (y * w + x) * 4;
          if (px[i + 3] === 0) continue;
          const [ph, ps] = hueSat(px[i]!, px[i + 1]!, px[i + 2]!);
          if (ps > 0.3 && hueDist(ph, keyHue) < 30) px[i + 3] = 0;
        }
      }
    }
    // 2b) 纯色底再按 RGB 紧容差补一遍（同色但低饱和的边缘混合像素）
    if (solid) {
      const TIGHT = 40;
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const i = (y * w + x) * 4;
          if (px[i + 3] === 0) continue;
          if (distToRef(i, y) < TIGHT) px[i + 3] = 0;
        }
      }
    }
  }

  // 第三道：去边——抗锯齿边缘是"背景色×角色色"的混合像素，距离背景色超出常规容差，
  // 会留下一圈背景色描边。对与透明区相邻、且颜色仍明显偏背景色的像素逐层剥除。
  // 白/灰底时收紧阈值，避免剥掉浅色衣物的边缘
  const DEFRINGE = vividBg ? 115 : 60;
  for (let pass = 0; pass < 2; pass += 1) {
    const kill: number[] = [];
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const idx = y * w + x;
        const i = idx * 4;
        if (px[i + 3] === 0) continue;
        const nearClear =
          (x > 0 && px[(idx - 1) * 4 + 3] === 0) ||
          (x < w - 1 && px[(idx + 1) * 4 + 3] === 0) ||
          (y > 0 && px[(idx - w) * 4 + 3] === 0) ||
          (y < h - 1 && px[(idx + w) * 4 + 3] === 0);
        if (nearClear && distToRef(i, y) < DEFRINGE) kill.push(i);
      }
    }
    if (kill.length === 0) break;
    for (const i of kill) px[i + 3] = 0;
  }
  // 第四道：内容居中——AI 逐帧生成的角色常带几像素的上下左右漂移，帧间播放会抖动。
  // 按不透明像素包围盒把内容平移到画布正中（水平+垂直），消除帧间位置跳变。
  let minX = w;
  let maxX = -1;
  let minY = h;
  let maxY = -1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (px[(y * w + x) * 4 + 3] !== 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const shiftX = maxX >= minX ? Math.round(w / 2 - (minX + maxX + 1) / 2) : 0;
  const shiftY = maxY >= minY ? Math.round(h / 2 - (minY + maxY + 1) / 2) : 0;
  if (shiftX !== 0 || shiftY !== 0) {
    ctx.clearRect(0, 0, w, h);
    ctx.putImageData(image, shiftX, shiftY);
  } else {
    ctx.putImageData(image, 0, 0);
  }
  return canvas;
}

// ---------- 雪碧图网格识别与切帧 ----------
// 不依赖画幅比例（Gemini 输出画幅不稳定），按内容相似度识别网格：
// 正确的网格切出来每格都是同一个角色，格间差异最小；错误网格的格子是错位裁切，差异大。
// 候选程序生成，覆盖 AI 的各种"自由发挥"：要求 24 格可能给 15/20/30/32（8×4）格
const GRID_CANDIDATES: Array<{ cols: number; rows: number }> = [];
for (let cols = 2; cols <= 8; cols += 1) {
  for (let rows = 2; rows <= 6; rows += 1) {
    const cells = cols * rows;
    if (cells >= 6 && cells <= 36) GRID_CANDIDATES.push({ cols, rows });
  }
}
const GRID_SAMPLE = 24;
// 实测：正确网格得分 ~20-25，错误网格 ~50+，单张非网格图全部候选都 >40
const GRID_THRESHOLD = 35;

interface SheetSource {
  source: CanvasImageSource;
  width: number;
  height: number;
}

// 裁掉四周的纯背景留白：AI 可能只在画布的一部分画网格（比如底部留一条空白带），
// 不裁掉的话所有网格候选都对不齐，整张图会被误判成单帧。
function trimBackground(img: HTMLImageElement): SheetSource {
  const full: SheetSource = { source: img, width: img.naturalWidth, height: img.naturalHeight };
  const scale = Math.min(1, 512 / Math.max(full.width, full.height, 1));
  const w = Math.max(1, Math.round(full.width * scale));
  const h = Math.max(1, Math.round(full.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return full;
  ctx.drawImage(img, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const at = (x: number, y: number, k: number) => px[(y * w + x) * 4 + k]!;
  const ref = [0, 1, 2].map((k) => (at(0, 0, k) + at(w - 1, 0, k) + at(0, h - 1, k) + at(w - 1, h - 1, k)) / 4);
  let minX = w;
  let maxX = -1;
  let minY = h;
  let maxY = -1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const dr = at(x, y, 0) - ref[0]!;
      const dg = at(x, y, 1) - ref[1]!;
      const db = at(x, y, 2) - ref[2]!;
      if (Math.sqrt(dr * dr + dg * dg + db * db) >= 50) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return full;
  const inv = 1 / scale;
  const pad = 2 * inv;
  const sx = Math.max(0, minX * inv - pad);
  const sy = Math.max(0, minY * inv - pad);
  const sw = Math.min(full.width, (maxX + 1) * inv + pad) - sx;
  const sh = Math.min(full.height, (maxY + 1) * inv + pad) - sy;
  // 留白可忽略时不折腾，直接用原图
  if (sw > full.width * 0.98 && sh > full.height * 0.98) return full;
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(sw));
  out.height = Math.max(1, Math.round(sh));
  const outCtx = out.getContext('2d');
  if (!outCtx) return full;
  outCtx.drawImage(img, sx, sy, sw, sh, 0, 0, out.width, out.height);
  return { source: out, width: out.width, height: out.height };
}

function sampleCells(sheet: SheetSource, cols: number, rows: number): Uint8ClampedArray[] {
  const cellW = sheet.width / cols;
  const cellH = sheet.height / rows;
  const canvas = document.createElement('canvas');
  canvas.width = GRID_SAMPLE;
  canvas.height = GRID_SAMPLE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  const cells: Uint8ClampedArray[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      ctx.clearRect(0, 0, GRID_SAMPLE, GRID_SAMPLE);
      ctx.drawImage(sheet.source, col * cellW, row * cellH, cellW, cellH, 0, 0, GRID_SAMPLE, GRID_SAMPLE);
      cells.push(ctx.getImageData(0, 0, GRID_SAMPLE, GRID_SAMPLE).data);
    }
  }
  return cells;
}

function gridScore(cells: Uint8ClampedArray[]): number {
  const len = GRID_SAMPLE * GRID_SAMPLE * 4;
  const avg = new Float64Array(len);
  for (const cell of cells) {
    for (let i = 0; i < len; i += 1) avg[i] = (avg[i] ?? 0) + (cell[i] ?? 0);
  }
  for (let i = 0; i < len; i += 1) avg[i] = (avg[i] ?? 0) / cells.length;
  let total = 0;
  for (const cell of cells) {
    let diff = 0;
    for (let i = 0; i < len; i += 4) {
      diff += Math.abs(cell[i]! - avg[i]!) + Math.abs(cell[i + 1]! - avg[i + 1]!) + Math.abs(cell[i + 2]! - avg[i + 2]!);
    }
    total += diff / (GRID_SAMPLE * GRID_SAMPLE * 3);
  }
  return total / cells.length;
}

// 识别并切帧；不是网格图时返回空数组（调用方按单帧处理）。
// 两步选择：先找最低分（真网格），再只在"接近最低分"的候选里选格子最多的——
// 粗网格是真网格的整数倍分组时（如 6×4 图按 3×2 切）得分与真网格接近，按格子数让细网格胜出；
// 而"劈半"类错误候选（如 5×3 图按 5×6 切）分数会明显高于最低分，被排除。
export function sliceSheetFrames(img: HTMLImageElement): string[] {
  const sheet = trimBackground(img);
  const scored: Array<{ cols: number; rows: number; score: number }> = [];
  for (const { cols, rows } of GRID_CANDIDATES) {
    const cells = sampleCells(sheet, cols, rows);
    if (cells.length === 0) continue;
    const score = gridScore(cells);
    if (score <= GRID_THRESHOLD) scored.push({ cols, rows, score });
  }
  if (scored.length === 0) return [];
  const lowest = Math.min(...scored.map((s) => s.score));
  const nearBest = scored.filter((s) => s.score <= lowest * 1.5 + 3);
  const best = nearBest.reduce((a, b) => (b.cols * b.rows > a.cols * a.rows ? b : a));

  const cellW = sheet.width / best.cols;
  const cellH = sheet.height / best.rows;
  // 往内缩 3%：AI 经常无视"无分隔线"的要求在格子间画线，内缩把边线裁掉
  const inset = Math.min(cellW, cellH) * 0.03;
  const srcW = cellW - inset * 2;
  const srcH = cellH - inset * 2;
  const scale = Math.min(1, MAX_SIZE / Math.max(srcW, srcH));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const frames: string[] = [];
  for (let row = 0; row < best.rows; row += 1) {
    for (let col = 0; col < best.cols; col += 1) {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;
      ctx.drawImage(sheet.source, col * cellW + inset, row * cellH + inset, srcW, srcH, 0, 0, w, h);
      frames.push(canvas.toDataURL('image/png'));
    }
  }
  return frames;
}

// 帧序列取帧：≥3 帧用往返播放（1→N→1 来回）消除尾帧跳回首帧的突变，两帧轮播保持慢节奏。
// 循环时长随帧数自适应：每帧约停留 180ms，帧越多整个来回越舒缓（限制在 3~5.5s 之间）。
export function pickFrame<T>(frames: T[], t: number): T | undefined {
  const n = frames.length;
  if (n === 0) return undefined;
  if (n <= 2) return frames[Math.floor(t * 2.5) % n];
  const cycle = 2 * n - 2;
  const duration = Math.min(5.5, Math.max(3, cycle * 0.18));
  const fps = Math.max(3, Math.round(cycle / duration));
  const step = Math.floor(t * fps) % cycle;
  return frames[step < n ? step : cycle - step];
}

// 加载某 agent 的全部形象帧：按状态分组（working_2 为第 2 帧），加载完成后自动抠背景
// 抠图很重（泛洪+全图扫+去边），排队逐帧处理，帧与帧之间让出主线程避免页面卡死
const keyingQueue: Array<() => void> = [];
let keyingActive = false;

function enqueueKeying(job: () => void): void {
  keyingQueue.push(job);
  if (keyingActive) return;
  keyingActive = true;
  const drain = () => {
    const next = keyingQueue.shift();
    if (next) next();
    if (keyingQueue.length > 0) setTimeout(drain, 0);
    else keyingActive = false;
  };
  setTimeout(drain, 0);
}

// 抠图结果按图片地址缓存：跨页面/重复进入不再重复处理
const keyedCache = new Map<string, CanvasImageSource>();
// 各 agent 的形象状态列表缓存：启动时预拉，挂载时同步拿到，避免每次都等一次网络往返。
// 持久化到 localStorage 并在模块加载时同步水合——冷启动也能立刻拿到 states 去 IndexedDB 取帧，
// 不必先等一次网络往返，避免开局闪默认小人。
const STATES_LS_KEY = 'iwork-avatar-states';
const statesCache = new Map<string, string[]>();
try {
  const raw = localStorage.getItem(STATES_LS_KEY);
  if (raw) {
    for (const [id, states] of Object.entries(JSON.parse(raw) as Record<string, string[]>)) {
      if (Array.isArray(states)) statesCache.set(id, states);
    }
  }
} catch {
  // 忽略损坏的缓存
}
function persistStates(): void {
  try {
    localStorage.setItem(STATES_LS_KEY, JSON.stringify(Object.fromEntries(statesCache)));
  } catch {
    // 忽略
  }
}
function setStates(agentId: string, states: string[]): void {
  statesCache.set(agentId, states);
  persistStates();
}

export function getCachedStates(agentId: string): string[] | undefined {
  return statesCache.get(agentId);
}

// 启动时预热：拉全部 agent 的形象状态 + 加载并抠好所有帧进缓存。
// 之后切换/打开任意 agent 时，状态与帧都已就绪，直接显示真实形象，不再先闪默认小人。
export function preloadAvatars(): void {
  api.agents
    .list()
    .then((agents) => {
      for (const a of agents) {
        api.avatars
          .states(a.id)
          .then(({ states }) => {
            setStates(a.id, states);
            loadAvatarFrames(a.id, states); // 触发加载+抠图，结果进 keyedCache
          })
          .catch(() => undefined);
      }
    })
    .catch(() => undefined);
}
// 每个 agent 的形象版本号：拼进图片 URL 防浏览器 HTTP 缓存吐旧图
const avatarVersions = new Map<string, number>();
// 失效订阅：AvatarSprite 等组件据此重载帧
const invalidateListeners = new Set<(agentId: string) => void>();

export function onAvatarInvalidated(listener: (agentId: string) => void): () => void {
  invalidateListeners.add(listener);
  return () => invalidateListeners.delete(listener);
}

// 重新导入/生成形象后调用：清旧缓存、升版本号（换 URL）、通知组件重载
export function invalidateAvatarCache(agentId: string): void {
  for (const key of [...keyedCache.keys()]) {
    if (key.includes(agentId)) keyedCache.delete(key);
  }
  void pruneCachedFrames((key) => key.includes(agentId)); // 同步清持久缓存，避免读到旧帧
  statesCache.delete(agentId); // 状态可能变了（新增/删除帧），重拉
  persistStates();
  avatarVersions.set(agentId, (avatarVersions.get(agentId) ?? 0) + 1);
  for (const listener of invalidateListeners) listener(agentId);
  // 重新预热这一个 agent，下次打开仍直接命中
  api.avatars
    .states(agentId)
    .then(({ states }) => {
      setStates(agentId, states);
      loadAvatarFrames(agentId, states);
    })
    .catch(() => undefined);
}

export function loadAvatarFrames(agentId: string, files: string[]): Map<string, CanvasImageSource[]> {
  const map = new Map<string, CanvasImageSource[]>();
  const slots = new Map<string, Array<CanvasImageSource | null>>();
  for (const file of files) {
    const base = file.replace(/_\d+$/, '');
    const arr = slots.get(base) ?? [];
    const index = arr.length;
    arr.push(null);
    slots.set(base, arr);
    const url = `${avatarUrl(agentId, file)}?v=${avatarVersions.get(agentId) ?? 0}`;
    const publish = (frame: CanvasImageSource) => {
      arr[index] = frame;
      // 抠完背景才发布给渲染层：避免带背景的原图先被画出来闪一下
      map.set(base, arr.filter((f): f is CanvasImageSource => f !== null));
    };

    const cached = keyedCache.get(url);
    if (cached) {
      publish(cached);
      map.set(base, arr.filter((f): f is CanvasImageSource => f !== null));
      continue;
    }

    // 先查持久缓存（IndexedDB）：命中则直接用已抠好的透明图，免网络+免抠图
    const loadAndKey = (attempt = 0) => {
      const img = new Image();
      // 生产环境头像跨域(tauri:// → 本机 daemon),不设 crossOrigin 会污染 canvas，
      // 导致抠图(getImageData)被拒、退回带底色的原图。daemon 已开 CORS，此处声明匿名跨域即可
      img.crossOrigin = 'anonymous';
      // 加载失败(多半是 daemon 重启预热未就绪)→ 退避重试;publish 直接写回 framesRef 持有的同一 map，
      // 渲染循环每帧读它,补上后立即显示,无需组件重载(自愈)
      img.onerror = () => {
        if (attempt < 5) setTimeout(() => loadAndKey(attempt + 1), 500 * (attempt + 1));
      };
      img.onload = () => {
        enqueueKeying(() => {
          let frame: CanvasImageSource = img;
          try {
            frame = keyOutBackground(img);
          } catch {
            // 抠图失败保留原图
          }
          keyedCache.set(url, frame);
          publish(frame);
          // 抠好的帧持久化，下次启动秒显
          if (frame instanceof HTMLCanvasElement) {
            frame.toBlob((b) => {
              if (b) void putCachedFrame(url, b);
            }, 'image/png');
          }
        });
      };
      img.src = url;
    };
    getCachedFrame(url)
      .then((blob) => {
        if (keyedCache.has(url)) return; // 期间已被其它途径填充
        if (!blob) return loadAndKey();
        createImageBitmap(blob)
          .then((bmp) => {
            keyedCache.set(url, bmp);
            publish(bmp);
          })
          .catch(() => loadAndKey()); // 缓存损坏 → 回退网络(不要把错误对象当 attempt 传进去)
      })
      .catch(() => loadAndKey());
  }
  return map;
}
