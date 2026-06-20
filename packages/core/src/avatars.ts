import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const AVATAR_STATES = ['idle', 'thinking', 'working', 'happy', 'error'] as const;
export type AvatarState = (typeof AVATAR_STATES)[number];

export interface ImageGenConfig {
  provider: 'gemini' | 'openai';
  apiKey: string;
  model?: string;
}

export const DEFAULT_MODELS: Record<ImageGenConfig['provider'], string> = {
  gemini: 'gemini-3.1-flash-image', // Nano Banana 2
  openai: 'gpt-image-2',
};

const BASE_PROMPT =
  'Convert the person in this photo into a 16-bit pixel art video game character. ' +
  'Generate exactly ONE square (1:1) image — a single character, NOT a sprite sheet, NOT a collage, ' +
  'absolutely no text, labels or captions anywhere in the image. ' +
  'Bust portrait, strongly preserving their distinctive real features: hairstyle, hair color, ' +
  'clothing, accessories and overall vibe. Clean light-lavender gradient background, ' +
  'crisp chunky pixels, charming cozy game style.';

// 静态姿势：API 单张生成流程使用
const STATE_PROMPTS: Record<AvatarState, string> = {
  idle: 'neutral relaxed expression, looking forward calmly, gentle breathing',
  thinking: 'thinking hard — one hand on cheek/chin, furrowed brow, eyes looking up pensively',
  working: 'focused and determined — both hands raised typing on a keyboard, concentrated eyes looking down',
  happy: 'big joyful laugh — eyes squeezed shut with happiness, wide open smile, sparkles around the head',
  error: 'alarmed and flustered — wide shocked eyes, open mouth, big sweat drop on forehead',
};

// 动作弧线：雪碧图流程使用——描述跨帧的渐变过程（起 → 峰 → 收），帧帧累积而非各自微调
const STATE_ARCS: Record<AvatarState, string> = {
  idle:
    'a calm breathing loop — shoulders and chest rise and fall gently; around the middle frames the eyes slowly ' +
    'blink (gradually close, then reopen); the last frame nearly matches the first for a seamless loop',
  thinking:
    'a pondering loop — one hand on the chin throughout; the eyebrows slowly furrow deeper, the eyes drift from ' +
    'looking up-left to up-right, then a small head tilt before easing back to the start',
  working:
    'a typing loop — both hands on the keyboard alternating up and down rhythmically; the eyes scan across the ' +
    'screen from left to right, with one quick glance down at the keys near the middle frames',
  happy:
    'a laugh building up and settling — starts with a gentle closed-mouth smile; the smile gradually widens into ' +
    'a big open laugh while the eyes slowly squeeze shut; holds the peak laugh for a couple of frames; then the ' +
    'mouth gradually closes and the eyes reopen, settling back to the gentle smile',
  error:
    'growing alarm — starts almost normal; the eyes widen progressively and the mouth opens in shock; a sweat ' +
    'drop appears and slides down the forehead frame by frame; a slight head shake at the peak, then eases back slightly',
};

function agentDir(avatarsDir: string, agentId: string): string {
  return path.join(avatarsDir, agentId);
}

export function ensureAgentDir(avatarsDir: string, agentId: string): string {
  const dir = agentDir(avatarsDir, agentId);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const STATE_LABELS: Record<AvatarState, string> = {
  idle: '待机',
  thinking: '思考',
  working: '执行',
  happy: '开心',
  error: '出错',
};

// 手动生成模式：把规则复制给 Gemini 等对话产品，生成 6 格逐帧动画雪碧图，
// 导入时由前端按网格自动切帧。非首张带"延续同一角色"约束，利用同一对话的上下文保证一致性。
const CONSISTENCY_CHAT =
  'Keep the EXACT same character design, face, hairstyle, clothing, art style, palette and background ' +
  'as the previous image you generated in this chat, BUT this sheet shows a DIFFERENT pose — the new pose ' +
  'described below must be clearly visible and obviously different from the previous sheet. ';

const SHEET_PROMPT =
  'Convert the person in this photo into a 16-bit pixel art video game character. ' +
  'Generate exactly ONE square image: a sprite sheet of a 16-frame looping animation, arranged as a strict ' +
  'grid of 4 columns x 4 rows (16 equal-sized square cells), frames read left-to-right, top-to-bottom. ' +
  'CRITICAL: every cell must look like the EXACT SAME sprite copy-pasted into each cell — identical character, ' +
  'identical size, identical position, identical colors. ONLY the eyes, eyebrows, mouth and hands may change ' +
  'between frames, and the change must ACCUMULATE gradually frame by frame to form one continuous, clearly ' +
  'readable motion arc that loops smoothly — consecutive frames differ slightly, but frame 1 vs frame 8 must look obviously different. ' +
  'The head must stay at the same pixel height and size in every cell; do NOT redraw or rescale the character. ' +
  'Draw a thin straight pure black (#000000) grid line, about 2 pixels wide, between the cells — perfectly ' +
  'horizontal and vertical, evenly spaced, forming a precise 4x4 lattice. The grid fills the whole canvas edge ' +
  'to edge with no extra margins around it. Center the character identically inside every cell. ' +
  'Absolutely no text, labels or captions anywhere. Bust portrait, strongly preserving their distinctive real ' +
  'features: hairstyle, hair color, clothing, accessories and overall vibe. ' +
  'Background of every cell: completely FLAT solid pure magenta (#FF00FF) — absolutely uniform, no gradient, ' +
  'no dithering, no noise, no pattern, no vignette. Crisp chunky pixels, charming cozy game style.';

export function avatarPromptList(): Array<{ state: AvatarState; label: string; filename: string; prompt: string }> {
  return AVATAR_STATES.map((state, index) => ({
    state,
    label: STATE_LABELS[state],
    filename: `${state}.png`,
    prompt: `${index > 0 ? CONSISTENCY_CHAT : ''}${SHEET_PROMPT} THE ANIMATION FOR THIS SHEET: the character performs ${STATE_ARCS[state]}. Spread this motion smoothly and evenly across all 16 frames in reading order — every frame must visibly progress the motion, NEVER repeat the previous frame's expression; the copy-paste rule applies WITHIN this sheet only.`,
  }));
}

// 手动导入：把对话产品里下载的成图（单帧或切好的多帧）按状态直接存入 agent 目录，
// 免去手动改文件名。frames[0] 存为 state.ext，其余存为 state_2.ext…（轮播帧）。
export const MAX_AVATAR_FRAMES = 36; // 帧文件名后缀 _2…_36（AI 可能多给格子，如要 24 给 32）

export function saveAvatarFrames(avatarsDir: string, agentId: string, state: AvatarState, frames: string[]): void {
  const dir = ensureAgentDir(avatarsDir, agentId);
  // 清掉同状态的全部旧文件（含旧帧和别的扩展名），避免读取时混入陈旧图
  const oldRe = new RegExp(`^${state}(_\\d{1,2})?\\.(png|jpg|jpeg|webp)$`);
  for (const file of readdirSync(dir)) {
    if (oldRe.test(file)) unlinkSync(path.join(dir, file));
  }
  frames.slice(0, MAX_AVATAR_FRAMES).forEach((base64, index) => {
    const match = /^data:image\/(png|jpe?g|webp);base64,/.exec(base64);
    const ext = match?.[1] === 'jpeg' ? 'jpg' : match?.[1] ?? 'png';
    const raw = base64.replace(/^data:image\/\w+;base64,/, '');
    const name = index === 0 ? `${state}.${ext}` : `${state}_${index + 1}.${ext}`;
    writeFileSync(path.join(dir, name), Buffer.from(raw, 'base64'));
  });
}

export function saveSourcePhoto(avatarsDir: string, agentId: string, base64: string): void {
  const raw = base64.replace(/^data:image\/\w+;base64,/, '');
  const dir = agentDir(avatarsDir, agentId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'source.png'), Buffer.from(raw, 'base64'));
}

// 支持多帧（working_2 为第 2 帧轮播）与多格式（png/jpg/jpeg/webp，下载什么放什么）
const EXTS = ['png', 'jpg', 'jpeg', 'webp'] as const;
const MIMES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const STATE_FILE_RE = /^(idle|thinking|working|happy|error)(_\d{1,2})?\.(png|jpg|jpeg|webp)$/;

export function listAvatarStates(avatarsDir: string, agentId: string): string[] {
  const dir = agentDir(avatarsDir, agentId);
  if (!existsSync(dir)) return [];
  const bases = new Set(
    readdirSync(dir)
      .filter((file) => STATE_FILE_RE.test(file))
      .map((file) => file.replace(/\.[a-z]+$/, '')),
  );
  // 数字感知排序：working < working_2 < … < working_10（纯字典序会把 _10 排到 _2 前面）
  return [...bases].sort((a, b) => {
    const pa = /^(.*?)(?:_(\d+))?$/.exec(a);
    const pb = /^(.*?)(?:_(\d+))?$/.exec(b);
    const baseA = pa?.[1] ?? a;
    const baseB = pb?.[1] ?? b;
    if (baseA !== baseB) return baseA < baseB ? -1 : 1;
    return Number(pa?.[2] ?? 1) - Number(pb?.[2] ?? 1);
  });
}

export function readAvatarFile(
  avatarsDir: string,
  agentId: string,
  name: string,
): { data: Buffer; mime: string } | null {
  if (!/^(idle|thinking|working|happy|error)(_\d{1,2})?$/.test(name) && name !== 'source') return null;
  const dir = agentDir(avatarsDir, agentId);
  for (const ext of EXTS) {
    const file = path.join(dir, `${name}.${ext}`);
    if (existsSync(file)) return { data: readFileSync(file), mime: MIMES[ext] ?? 'image/png' };
  }
  return null;
}

interface RefImage {
  data: string;
  mime: string;
}

async function generateWithGemini(apiKey: string, model: string, refs: RefImage[], prompt: string): Promise<string> {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({
        contents: [
          {
            parts: [
              ...refs.map((ref) => ({ inline_data: { mime_type: ref.mime, data: ref.data } })),
              { text: prompt },
            ],
          },
        ],
      }),
    },
  );
  if (!response.ok) throw new Error(`Gemini ${response.status}: ${(await response.text()).slice(0, 200)}`);
  const body = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ inline_data?: { data?: string }; inlineData?: { data?: string } }> } }>;
  };
  for (const part of body.candidates?.[0]?.content?.parts ?? []) {
    const data = part.inline_data?.data ?? part.inlineData?.data;
    if (data) return data;
  }
  throw new Error('Gemini 未返回图片');
}

async function generateWithOpenAI(apiKey: string, model: string, refs: RefImage[], prompt: string): Promise<string> {
  const form = new FormData();
  form.append('model', model);
  form.append('prompt', prompt);
  form.append('size', '1024x1024');
  refs.forEach((ref, index) => {
    form.append('image[]', new Blob([Buffer.from(ref.data, 'base64')], { type: ref.mime }), `ref-${index}.png`);
  });
  const response = await fetch('https://api.openai.com/v1/images/edits', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(180_000),
    body: form,
  });
  if (!response.ok) throw new Error(`OpenAI ${response.status}: ${(await response.text()).slice(0, 200)}`);
  const body = (await response.json()) as { data?: Array<{ b64_json?: string }> };
  const data = body.data?.[0]?.b64_json;
  if (!data) throw new Error('OpenAI 未返回图片');
  return data;
}

export interface GenerateResult {
  generated: string[];
  errors: Record<string, string>;
}

// 一致性约束：API 模式把已生成的 idle 作为参考图传给后续状态
const CONSISTENCY_API =
  'A reference pixel-art character image is provided: use the EXACT same character design, face, ' +
  'hairstyle, clothing, art style, palette and background — only change the pose/expression as described. ';

export async function generateAvatarStates(
  avatarsDir: string,
  agentId: string,
  config: ImageGenConfig,
): Promise<GenerateResult> {
  const source = readAvatarFile(avatarsDir, agentId, 'source');
  if (!source) throw new Error('请先上传形象照片');
  const sourceRef: RefImage = { data: source.data.toString('base64'), mime: source.mime };
  const dir = agentDir(avatarsDir, agentId);
  const result: GenerateResult = { generated: [], errors: {} };

  const model = config.model?.trim() || DEFAULT_MODELS[config.provider];
  let idleRef: RefImage | null = null;
  for (const state of AVATAR_STATES) {
    const refs: RefImage[] = idleRef ? [sourceRef, idleRef] : [sourceRef];
    const prompt: string = `${idleRef ? CONSISTENCY_API : ''}${BASE_PROMPT} Pose: the character ${STATE_PROMPTS[state]}.`;
    try {
      const imageB64: string =
        config.provider === 'gemini'
          ? await generateWithGemini(config.apiKey, model, refs, prompt)
          : await generateWithOpenAI(config.apiKey, model, refs, prompt);
      writeFileSync(path.join(dir, `${state}.png`), Buffer.from(imageB64, 'base64'));
      result.generated.push(state);
      if (state === 'idle') idleRef = { data: imageB64, mime: 'image/png' };
    } catch (error: unknown) {
      result.errors[state] = error instanceof Error ? error.message : '生成失败';
    }
  }
  return result;
}
