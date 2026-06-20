import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SkillDetail, SkillMeta } from '@iwork/shared';
import { api, type MarketCategory, type MarketDetailI18n, type MarketSkill, type MarketSkillDetail } from '../lib/api.ts';
import { Icon } from '../lib/icons.tsx';
import { openExternal } from '../lib/openExternal.ts';

// 分类图标：skillstore 的分类 slug → lucide 风格描边路径，统一线性图标，禁止 emoji
const CATEGORY_ICON: Record<string, readonly string[]> = {
  coding: ['m16 18 6-6-6-6', 'm8 6-6 6 6 6'],
  devops: [
    'M4 2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z',
    'M4 14h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z',
    'M6 6h.01',
    'M6 18h.01',
  ],
  writing: ['M12 20h9', 'M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4z'],
  documentation: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6', 'M16 13H8', 'M16 17H8', 'M10 9H8'],
  productivity: [
    'M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z',
  ],
  office: ['M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16', 'M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  data: ['M3 3v18h18', 'M18 17V9', 'M13 17V5', 'M8 17v-3'],
  research: [
    'M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z',
    'M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z',
  ],
  communication: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  design: [
    'M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z',
  ],
  security: ['M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z', 'm9 12 2 2 4-4'],
  legal: ['m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1z', 'm2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1z', 'M7 21h10', 'M12 3v18', 'M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2'],
};
const CATEGORY_ICON_FALLBACK: readonly string[] = ['M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z'];

// 分类名中文化：skillstore 公开接口只给英文,这里本地硬编码映射(零成本)
const CATEGORY_ZH: Record<string, string> = {
  coding: '编程开发',
  devops: '运维与基础设施',
  writing: '写作与内容',
  documentation: '文档',
  productivity: '效率工具',
  office: '办公与报表',
  data: '数据与分析',
  research: '研究与学习',
  communication: '沟通协作',
  design: '设计与创意',
  security: '安全与合规',
  legal: '法务与合同',
};
const ALL_ICON: readonly string[] = ['M3 3h7v7H3z', 'M14 3h7v7h-7z', 'M14 14h7v7h-7z', 'M3 14h7v7H3z'];
const ICON_X: readonly string[] = ['M18 6 6 18', 'm6 6 12 12'];

// 分类列表缓存到 localStorage：进页面立刻按缓存渲染,避免每次空→2 行的跳动
const CATS_LS_KEY = 'market.cats';
function readCachedCats(): MarketCategory[] {
  try {
    const raw = localStorage.getItem(CATS_LS_KEY);
    const parsed = raw ? (JSON.parse(raw) as MarketCategory[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
const ICON_UPLOAD: readonly string[] = ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm17 8-5-5-5 5', 'M12 3v12'];

// 已安装技能的彩色图标块：按名称哈希取一个柔和配色，让列表不那么单调（深浅主题通用的半透明底）
const TILE_COLORS: readonly { bg: string; fg: string }[] = [
  { bg: 'rgba(232,154,126,0.16)', fg: '#e89a7e' },
  { bg: 'rgba(52,211,153,0.15)', fg: '#34d399' },
  { bg: 'rgba(96,165,250,0.16)', fg: '#60a5fa' },
  { bg: 'rgba(167,139,250,0.16)', fg: '#a78bfa' },
  { bg: 'rgba(244,191,99,0.18)', fg: '#e0a83a' },
  { bg: 'rgba(244,114,182,0.15)', fg: '#f472b6' },
  { bg: 'rgba(45,212,191,0.16)', fg: '#2dd4bf' },
];
function tileColor(name: string): { bg: string; fg: string } {
  let h = 0;
  for (let i = 0; i < name.length; i += 1) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return TILE_COLORS[h % TILE_COLORS.length]!;
}

// 统一的技能图标：彩色圆角块 + 线性图标(有分类则按分类取图标，颜色按分类/名称哈希，同类同色)
function SkillIcon({ seed, category, size = 34 }: { seed: string; category?: string; size?: number }) {
  const color = tileColor(category || seed);
  const paths = (category && CATEGORY_ICON[category]) || CATEGORY_ICON_FALLBACK;
  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.26),
        flexShrink: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: color.bg,
        color: color.fg,
      }}
    >
      <Icon paths={paths} size={Math.round(size * 0.52)} />
    </span>
  );
}

export function SkillsPage() {
  const [tab, setTab] = useState<'mine' | 'market'>('market');
  const [skills, setSkills] = useState<SkillMeta[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [content, setContent] = useState('');
  const [viewing, setViewing] = useState<SkillMeta | null>(null);
  const [localDetail, setLocalDetail] = useState<SkillDetail | null>(null);
  const [creating, setCreating] = useState(false);
  const [genDetail, setGenDetail] = useState<SkillDetail | null>(null);
  const [genDescZh, setGenDescZh] = useState<string | undefined>(undefined);
  const [genCategory, setGenCategory] = useState<string | undefined>(undefined);
  const [detailLoading, setDetailLoading] = useState(false);
  const [showContent, setShowContent] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState('');
  const [brief, setBrief] = useState('');
  const [generating, setGenerating] = useState(false);

  const generate = async () => {
    if (!brief.trim() || generating) return;
    setGenerating(true);
    setError('');
    try {
      const draft = await api.skills.generate(brief.trim());
      setName(draft.name);
      setDescription(draft.description);
      setContent(draft.content);
      setGenDetail(draft.detail ?? null);
      setGenCategory(draft.category);
      setBrief('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGenerating(false);
    }
  };

  const refresh = useCallback(() => {
    api.skills.list().then(setSkills).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(refresh, [refresh]);

  const openCreate = () => {
    setName('');
    setDescription('');
    setContent('');
    setBrief('');
    setGenDetail(null);
    setGenDescZh(undefined);
    setGenCategory(undefined);
    setShowContent(false);
    setDetailLoading(false);
    setError('');
    setCreating(true);
  };

  // 拖入/选择 .md 文件：解析 frontmatter 的 name/description,正文作为内容
  const loadMdFile = async (file: File) => {
    if (!/\.(md|markdown|txt)$/i.test(file.name)) return setError('请拖入 .md 文件');
    try {
      const text = await file.text();
      const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
      let nm = '';
      let desc = '';
      let body = text.trim();
      if (m) {
        nm = m[1]?.match(/^name:\s*(.*)$/m)?.[1]?.trim() ?? '';
        desc = m[1]?.match(/^description:\s*(.*)$/m)?.[1]?.trim() ?? '';
        body = (m[2] ?? '').trim();
      }
      if (!nm) nm = file.name.replace(/\.[^.]+$/, '');
      if (!body) return setError('文件内容为空');
      setName(nm);
      setDescription(desc);
      setContent(body);
      setGenDetail(null);
      setError('');
      // 拖入的 .md 没有结构化要点,让秘书补全(含中文描述,供展示)
      setGenDescZh(undefined);
      setGenCategory(undefined);
      setDetailLoading(true);
      api.skills
        .detail({ name: nm, description: desc, content: body })
        .then((r) => {
          setGenDetail(r.detail);
          setGenDescZh(r.descriptionZh);
          setGenCategory(r.category);
        })
        .catch(() => undefined)
        .finally(() => setDetailLoading(false));
    } catch {
      setError('读取文件失败');
    }
  };
  const resetDraft = () => {
    setName('');
    setDescription('');
    setContent('');
    setGenDetail(null);
    setGenDescZh(undefined);
    setGenCategory(undefined);
    setShowContent(false);
    setError('');
  };

  const save = async () => {
    if (!name.trim() || !content.trim()) return setError('技能名和内容必填');
    try {
      await api.skills.save({ name: name.trim(), description: description.trim(), descriptionZh: genDescZh, category: genCategory, content, detail: genDetail ?? undefined });
      setError('');
      setCreating(false);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // 查看已安装技能：有 slug 走 skillstore;无 slug(自建)拉本地 detail.json
  const openInstalled = (skill: SkillMeta) => {
    setViewing(skill);
    setLocalDetail(null);
    if (!skill.slug) {
      api.skills.get(skill.name).then((s) => setLocalDetail(s.detail ?? null)).catch(() => undefined);
    }
  };

  const removeSkill = async (skillName: string) => {
    try {
      await api.skills.remove(skillName);
      setViewing(null);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(() => {
    if (!creating) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setCreating(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [creating]);

  const installedNames = useMemo(() => new Set(skills.map((s) => s.name)), [skills]);

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16 }}>
        <div>
          <h1 className="page-title">技能</h1>
          <p className="page-sub">SKILL.md 格式的共享技能池——成员绑定后运行时自动注入；可自己写，也可从技能市场安装</p>
        </div>
        <button className="primary" style={{ flexShrink: 0, marginTop: 4 }} onClick={openCreate}>＋ 创建技能</button>
      </div>

      <div className="tab-bar">
        <button className={`tab-item${tab === 'market' ? ' active' : ''}`} onClick={() => setTab('market')}>
          技能市场
        </button>
        <button className={`tab-item${tab === 'mine' ? ' active' : ''}`} onClick={() => setTab('mine')}>
          已安装{skills.length > 0 ? `（${skills.length}）` : ''}
        </button>
      </div>

      <div style={{ display: tab === 'mine' ? 'block' : 'none' }}>
          {skills.length === 0 ? (
            <div className="muted">技能库为空——点右上角「创建技能」自己写一个，或去技能市场安装</div>
          ) : (
            <div className="market-grid">
              {skills.map((skill) => (
                <div
                  key={skill.name}
                  className="market-card market-card-clickable"
                  role="button"
                  tabIndex={0}
                  onClick={() => openInstalled(skill)}
                  onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && openInstalled(skill)}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 11 }}>
                    <SkillIcon seed={skill.slug || skill.name} category={skill.category} size={34} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {skill.name}
                      </div>
                      <div className="market-desc">{skill.descriptionZh || skill.description || '（无描述）'}</div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 10, fontSize: 11, color: 'var(--ink-subtle)' }}>
                    <span style={{ color: tileColor(skill.category || skill.slug || skill.name).fg }}>●</span>
                    {skill.slug ? '来自技能市场' : '自建技能'}
                  </div>
                </div>
              ))}
            </div>
          )}
      </div>

      {/* 市场视图常驻挂载,切到「已安装」只是隐藏,切回来保留分类/搜索/已加载结果 */}
      <div style={{ display: tab === 'market' ? 'block' : 'none' }}>
        <SkillMarket installedNames={installedNames} onInstalled={refresh} />
      </div>

      {viewing && (
        <SkillDetailModal
          base={{ slug: viewing.slug ?? '', displayName: viewing.name, name: viewing.name, description: viewing.description, category: viewing.category }}
          description={viewing.descriptionZh || viewing.description}
          localDetail={localDetail}
          onDelete={() => void removeSkill(viewing.name)}
          onClose={() => setViewing(null)}
        />
      )}

      {creating && (
        <div className="modal-overlay" onClick={() => setCreating(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 16, fontWeight: 700 }}>创建技能</div>
                <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>让秘书生成，或拖入 .md 文件</div>
              </div>
              <button className="ghost" style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center' }} onClick={() => setCreating(false)} aria-label="关闭">
                <Icon paths={ICON_X} size={15} />
              </button>
            </div>
            <div className="modal-body">
              {name.trim() && content.trim() ? (
                <div>
                  <div className="form-row">
                    <input placeholder="技能名" style={{ width: '100%', fontWeight: 600 }} value={name} onChange={(e) => setName(e.target.value)} />
                  </div>
                  <div className="form-row" style={{ marginBottom: genDescZh && genDescZh !== description ? 6 : undefined }}>
                    <textarea
                      placeholder="一句话描述"
                      style={{ width: '100%', minHeight: 56, resize: 'vertical', lineHeight: 1.5 }}
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                    />
                  </div>
                  {genDescZh && genDescZh !== description && (
                    <div className="muted" style={{ fontSize: 12, marginBottom: 2 }}>展示用中文：{genDescZh}</div>
                  )}
                  {detailLoading ? (
                    <span className="translating-tag" style={{ marginTop: 4 }}>
                      <span className="translating-dot" />秘书正在补全适用场景…
                    </span>
                  ) : (
                    genDetail?.useCases &&
                    genDetail.useCases.length > 0 && (
                      <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12.5 }}>
                        {genDetail.useCases.slice(0, 4).map((u, i) => (
                          <li key={i} style={{ marginBottom: 3 }}>
                            {u.title && <span style={{ fontWeight: 600 }}>{u.title}</span>}
                            {u.title && u.description ? '：' : ''}
                            {u.description && <span className="muted">{u.description}</span>}
                          </li>
                        ))}
                      </ul>
                    )
                  )}
                  <div className="muted" style={{ fontSize: 11.5, marginTop: 12 }}>
                    正文约 {content.length} 字 · 已就绪
                    <button className="ghost" style={{ marginLeft: 10, padding: '2px 10px', fontSize: 11.5 }} onClick={resetDraft}>
                      重新选择
                    </button>
                    <button className="ghost" style={{ marginLeft: 6, padding: '2px 10px', fontSize: 11.5 }} onClick={() => setShowContent((v) => !v)}>
                      {showContent ? '收起内容' : '查看内容'}
                    </button>
                  </div>
                  {showContent && (
                    <pre style={{ marginTop: 10, marginBottom: 0, padding: '10px 12px', background: 'var(--surface-2)', borderRadius: 8, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, lineHeight: 1.6, color: 'var(--ink-muted)', fontFamily: 'inherit', maxHeight: 240, overflowY: 'auto' }}>
                      {content}
                    </pre>
                  )}
                </div>
              ) : (
                <>
                  <div className="form-row" style={{ marginBottom: 0 }}>
                    <input
                      placeholder="一句话描述你要的技能，让秘书来写（如：数据分析工作流，含清洗、探查、可视化）…"
                      style={{ flex: 1, minWidth: 0 }}
                      value={brief}
                      disabled={generating}
                      onChange={(e) => setBrief(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && void generate()}
                    />
                    <button className="primary" disabled={generating || !brief.trim()} onClick={() => void generate()}>
                      {generating ? '秘书撰写中…' : 'AI 生成'}
                    </button>
                  </div>

                  <div className="dropzone-or"><span>或</span></div>

                  <label
                    className={`skill-dropzone${dragOver ? ' over' : ''}`}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOver(true);
                    }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOver(false);
                      const f = e.dataTransfer.files[0];
                      if (f) void loadMdFile(f);
                    }}
                  >
                    <input
                      type="file"
                      accept=".md,.markdown,text/markdown"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void loadMdFile(f);
                        e.target.value = '';
                      }}
                    />
                    <Icon paths={ICON_UPLOAD} size={22} />
                    <div>
                      把 SKILL.md / .md 文件拖到这里，或<span style={{ color: 'var(--ink)', fontWeight: 600 }}>点击选择</span>
                    </div>
                  </label>
                </>
              )}
              {error && <div style={{ color: 'var(--danger)', fontSize: 12.5, marginTop: 12 }}>{error}</div>}
            </div>
            {name.trim() && content.trim() && (
              <div className="modal-foot">
                <span />
                <button className="primary" disabled={detailLoading} onClick={() => void save()}>
                  保存技能
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function SkillMarket({ installedNames, onInstalled }: { installedNames: Set<string>; onInstalled: () => void }) {
  const [cats, setCats] = useState<MarketCategory[]>(readCachedCats);
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [category, setCategory] = useState('');
  const [sort, setSort] = useState('popular');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<MarketSkill[]>([]);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [installing, setInstalling] = useState<string | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const [cols, setCols] = useState(3);
  const [selected, setSelected] = useState<MarketSkill | null>(null);
  const [zhMap, setZhMap] = useState<Record<string, string>>({});
  const [translating, setTranslating] = useState<Set<string>>(new Set());

  // 加载即自动翻译：按页批量翻译描述(后端按 slug 缓存,每条只翻一次)
  useEffect(() => {
    if (items.length === 0) return;
    const pending = items.filter((s) => s.description && zhMap[s.slug] === undefined);
    if (pending.length === 0) return;
    const slugs = pending.map((s) => s.slug);
    let alive = true;
    setTranslating((prev) => new Set([...prev, ...slugs]));
    api.market
      .translate(pending.map((s) => ({ slug: s.slug, description: s.description ?? '' })))
      .then((r) => alive && setZhMap((prev) => ({ ...prev, ...r.translations })))
      .catch(() => undefined)
      .finally(() =>
        setTranslating((prev) => {
          const next = new Set(prev);
          slugs.forEach((s) => next.delete(s));
          return next;
        }),
      );
    return () => {
      alive = false;
    };
  }, [items, zhMap]);

  const descOf = (s: MarketSkill) => zhMap[s.slug] ?? s.description;
  const isTranslating = (s: MarketSkill) => translating.has(s.slug) && zhMap[s.slug] === undefined;

  const openDetail = (s: MarketSkill) => setSelected(s);
  const closeDetail = () => setSelected(null);

  useEffect(() => {
    api.market
      .categories()
      .then((r) => {
        const data = r.data ?? [];
        if (data.length > 0) {
          setCats(data);
          try {
            localStorage.setItem(CATS_LS_KEY, JSON.stringify(data));
          } catch {
            // 忽略
          }
        }
      })
      .catch(() => undefined);
  }, []);

  // 探测网格当前列数(随窗口宽度变),骨架屏据此铺满整行/整屏
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const update = () => {
      const tpl = getComputedStyle(el).gridTemplateColumns;
      if (!tpl || tpl === 'none') return; // 隐藏时(display:none)不更新,避免列数被算成 1
      const n = tpl.split(' ').filter(Boolean).length;
      if (n > 0) setCols(n);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 搜索防抖
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 350);
    return () => clearTimeout(t);
  }, [q]);

  // 筛选条件变化 → 回到第 1 页并清空旧结果(让骨架屏占满,而不是停留在上一分类)
  useEffect(() => {
    setPage(1);
    setItems([]);
  }, [debouncedQ, category, sort]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setErr('');
    api.market
      .skills({ q: debouncedQ, category, sort, page })
      .then((r) => {
        if (!alive) return;
        setItems((prev) => (page === 1 ? r.data : [...prev, ...r.data]));
        setTotalPages(r.pagination?.totalPages ?? 1);
      })
      .catch((e: Error) => alive && setErr(e.message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [debouncedQ, category, sort, page]);

  const install = async (s: MarketSkill) => {
    if (!s.repo) return;
    const skillName = s.displayName || s.name || s.slug;
    setInstalling(s.slug);
    setErr('');
    try {
      // 存原描述 + 中文译文 + slug(供已安装查看时拉取富详情)
      await api.market.install({ name: skillName, description: s.description, descriptionZh: zhMap[s.slug], slug: s.slug, category: s.category, repo: s.repo, ref: s.ref });
      onInstalled();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setInstalling(null);
    }
  };

  const isInstalled = (s: MarketSkill) => {
    const n = s.displayName || s.name || s.slug;
    return installedNames.has(n) || installedNames.has(n.replace(/\s+/g, '-'));
  };

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <input placeholder="搜索技能…" style={{ flex: 1, minWidth: 240, height: 36 }} value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={sort} onChange={(e) => setSort(e.target.value)} style={{ fontSize: 12.5, height: 36, minWidth: 100 }}>
          <option value="popular">热门</option>
          <option value="downloads">下载最多</option>
          <option value="newest">最新</option>
        </select>
        <a
          href="https://skillstore.io"
          onClick={(e) => {
            e.preventDefault();
            void openExternal('https://skillstore.io');
          }}
          className="muted"
          style={{ fontSize: 11.5, textDecoration: 'none', cursor: 'pointer' }}
        >
          来自 skillstore.io ↗
        </a>
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
        <button
          className={category === '' ? 'primary' : 'ghost'}
          style={{ padding: '2px 12px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 }}
          onClick={() => setCategory('')}
        >
          <Icon paths={ALL_ICON} size={13} />
          全部
        </button>
        {cats.map((c) => (
          <button
            key={c.slug}
            className={category === c.slug ? 'primary' : 'ghost'}
            style={{ padding: '5px 13px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 }}
            onClick={() => setCategory(c.slug)}
          >
            <Icon paths={CATEGORY_ICON[c.slug] ?? CATEGORY_ICON_FALLBACK} size={13} />
            {CATEGORY_ZH[c.slug] ?? c.name}
          </button>
        ))}
      </div>

      {err && <div style={{ color: 'var(--danger)', fontSize: 12.5, marginBottom: 10 }}>{err}</div>}

      <div className="market-grid" ref={gridRef}>
        {items.map((s) => {
          const installed = isInstalled(s);
          const risky = s.riskLevel && s.riskLevel !== 'safe';
          return (
            <div
              key={s.slug}
              className="market-card market-card-clickable"
              role="button"
              tabIndex={0}
              onClick={() => openDetail(s)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && openDetail(s)}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 11 }}>
                <SkillIcon seed={s.slug} category={s.category} size={36} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {s.displayName || s.name || s.slug}
                  </div>
                  {isTranslating(s) ? (
                    <div className="market-desc market-desc-skel" aria-label="翻译中">
                      <span className="skel skel-line" style={{ width: '94%' }} />
                      <span className="skel skel-line" style={{ width: '72%', marginTop: 7 }} />
                    </div>
                  ) : (
                    <div className="market-desc">{descOf(s)}</div>
                  )}
                </div>
                <button
                  className={installed ? 'ghost' : 'primary'}
                  style={{ flexShrink: 0, padding: '3px 12px', fontSize: 12 }}
                  disabled={installed || installing === s.slug || !s.repo}
                  onClick={(e) => {
                    e.stopPropagation();
                    void install(s);
                  }}
                >
                  {installed ? '已安装' : installing === s.slug ? '安装中…' : '安装'}
                </button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, fontSize: 11, color: 'var(--ink-subtle)', flexWrap: 'wrap' }}>
                {typeof s.stats?.downloadCount === 'number' && <span>↓ {s.stats.downloadCount}</span>}
                {s.claude && <span style={{ color: '#e89a7e' }}>claude</span>}
                {s.codex && <span style={{ color: '#34d399' }}>codex</span>}
                {risky && <span style={{ color: 'var(--warning)' }}>⚠ {s.riskLevel}</span>}
                {s.license && <span>· {s.license}</span>}
              </div>
            </div>
          );
        })}
        {loading &&
          Array.from({ length: items.length === 0 ? cols * 4 : cols }).map((_, i) => (
            <div key={`skel-${i}`} className="market-card skel-card" aria-hidden="true">
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                <span className="skel skel-emoji" />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <span className="skel skel-line" style={{ width: '55%' }} />
                  <span className="skel skel-line" style={{ width: '92%', marginTop: 8 }} />
                  <span className="skel skel-line" style={{ width: '78%', marginTop: 6 }} />
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <span className="skel skel-line" style={{ width: 40 }} />
                <span className="skel skel-line" style={{ width: 48 }} />
              </div>
            </div>
          ))}
      </div>

      {!loading && items.length === 0 && <div className="muted" style={{ textAlign: 'center', padding: '32px 0' }}>没有匹配的技能</div>}
      {!loading && page < totalPages && (
        <div style={{ textAlign: 'center', marginTop: 14 }}>
          <button className="ghost" onClick={() => setPage((p) => p + 1)}>加载更多</button>
        </div>
      )}

      {selected && (
        <SkillDetailModal
          base={selected}
          description={descOf(selected)}
          installed={isInstalled(selected)}
          installing={installing === selected.slug}
          onInstall={() => void install(selected)}
          onClose={closeDetail}
        />
      )}
    </div>
  );
}

function SkillDetailModal({
  base,
  description,
  localDetail,
  installed,
  installing,
  onInstall,
  onDelete,
  onClose,
}: {
  base: MarketSkill;
  description?: string;
  localDetail?: SkillDetail | null;
  installed?: boolean;
  installing?: boolean;
  onInstall?: () => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<MarketSkillDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [zhDetail, setZhDetail] = useState<MarketDetailI18n | null>(null);
  const [detailTranslating, setDetailTranslating] = useState(false);
  const [content, setContent] = useState<string | null>(null);
  const [contentShown, setContentShown] = useState(false);
  const [contentLoading, setContentLoading] = useState(false);

  // 查看本地技能的 SKILL.md 正文(按需拉取一次)
  const toggleContent = () => {
    if (contentShown) return setContentShown(false);
    setContentShown(true);
    if (content === null && base.name) {
      setContentLoading(true);
      api.skills
        .get(base.name)
        .then((s) => setContent(s.content))
        .catch(() => setContent(''))
        .finally(() => setContentLoading(false));
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // 拉取富详情(按 slug);自建技能无 slug 或已有本地详情则跳过
  useEffect(() => {
    if (!base.slug || localDetail) return;
    let alive = true;
    setDetail(null);
    setLoading(true);
    api.market
      .detail(base.slug)
      .then((r) => alive && setDetail(r.data))
      .catch(() => undefined)
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [base.slug]);

  // 详情到手后按需翻译(整份按 slug 缓存,只翻一次)
  useEffect(() => {
    if (!detail) return;
    setZhDetail(null);
    setDetailTranslating(true);
    const ai = detail.aiContent;
    let alive = true;
    api.market
      .translateDetail(base.slug, {
        userTitle: ai?.user_title ?? base.aiTitle,
        valueStatement: ai?.value_statement ?? base.aiDescription,
        summary: detail.summary,
        useCases: (ai?.use_cases ?? []).map((u) => ({ title: u.title, description: u.description })),
        limitations: ai?.limitations ?? [],
      })
      .then((r) => alive && setZhDetail(r.detail))
      .catch(() => undefined)
      .finally(() => alive && setDetailTranslating(false));
    return () => {
      alive = false;
    };
  }, [detail, base.slug]);

  const d = detail;
  const title = base.displayName || base.name || base.slug;
  const ai = d?.aiContent;
  const risky = base.riskLevel && base.riskLevel !== 'safe';
  // 标题/定位/价值说明/作者列表接口已带,优先用 base 秒显,详情译文到了再替换
  const userTitle = zhDetail?.userTitle ?? base.aiTitle ?? ai?.user_title;
  const valueStatement = localDetail?.valueStatement ?? zhDetail?.valueStatement ?? base.aiDescription ?? ai?.value_statement;
  const summaryText = zhDetail?.summary ?? d?.summary;
  const author = base.author ?? d?.author;
  const useCases = (
    localDetail?.useCases ??
    (ai?.use_cases ?? []).map((u, i) => ({
      title: zhDetail?.useCases?.[i]?.title ?? u.title,
      description: zhDetail?.useCases?.[i]?.description ?? u.description,
    }))
  )
    .filter((u) => u.title || u.description)
    .slice(0, 4);
  const limitations = (localDetail?.limitations ?? (ai?.limitations ?? []).map((l, i) => zhDetail?.limitations?.[i] ?? l)).slice(0, 4);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <SkillIcon seed={base.slug || base.name || ''} category={base.category} size={40} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 16, fontWeight: 700 }}>{title}</div>
            {userTitle && <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>{userTitle}</div>}
          </div>
          <button className="ghost" style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center' }} onClick={onClose} aria-label="关闭">
            <Icon paths={ICON_X} size={15} />
          </button>
        </div>

        <div className="modal-meta">
          {author && <span>作者 {author}</span>}
          {d?.version && <span>· v{d.version}</span>}
          {base.license && <span>· {base.license}</span>}
          {typeof base.stats?.downloadCount === 'number' && <span>· ↓ {base.stats.downloadCount}</span>}
          {base.claude && <span style={{ color: '#e89a7e' }}>claude</span>}
          {base.codex && <span style={{ color: '#34d399' }}>codex</span>}
          {risky ? <span style={{ color: 'var(--warning)' }}>⚠ {base.riskLevel}</span> : <span style={{ color: '#34d399' }}>✓ safe</span>}
          {d?.qualityTier ? <span>· {d.qualityTier}</span> : typeof base.qualityScore === 'number' && <span>· 评分 {base.qualityScore}</span>}
        </div>

        <div className="modal-body">
          {!loading && detailTranslating && (
            <span className="translating-tag" style={{ marginTop: 0, marginBottom: 8 }}>
              <span className="translating-dot" />翻译中…
            </span>
          )}
          {(description || base.description) && <p style={{ marginTop: 0 }}>{description || base.description}</p>}
          {valueStatement && <p className="muted" style={{ fontSize: 12.5 }}>{valueStatement}</p>}
          {summaryText && summaryText !== base.description && summaryText !== description && (
            <p className="muted" style={{ fontSize: 12.5, fontStyle: 'italic' }}>{summaryText}</p>
          )}

          {useCases.length > 0 && (
            <>
              <div className="modal-section-title">适用场景</div>
              <ul style={{ margin: '0 0 4px', paddingLeft: 18, fontSize: 12.5 }}>
                {useCases.map((u, i) => (
                  <li key={i} style={{ marginBottom: 4 }}>
                    {u.title && <span style={{ fontWeight: 600 }}>{u.title}</span>}
                    {u.title && u.description ? '：' : ''}
                    {u.description && <span className="muted">{u.description}</span>}
                  </li>
                ))}
              </ul>
            </>
          )}

          {limitations.length > 0 && (
            <>
              <div className="modal-section-title">限制</div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>
                {limitations.map((l, i) => (
                  <li key={i} className="muted" style={{ marginBottom: 2 }}>{l}</li>
                ))}
              </ul>
            </>
          )}

          {loading && <div className="muted" style={{ fontSize: 12.5 }}>加载适用场景、限制…</div>}

          {contentShown && (
            <>
              <div className="modal-section-title">技能内容</div>
              {contentLoading ? (
                <div className="muted" style={{ fontSize: 12.5 }}>加载内容…</div>
              ) : (
                <pre style={{ margin: 0, padding: '10px 12px', background: 'var(--surface-2)', borderRadius: 8, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, lineHeight: 1.6, color: 'var(--ink-muted)', fontFamily: 'inherit' }}>
                  {content || '（空）'}
                </pre>
              )}
            </>
          )}
        </div>

        <div className="modal-foot">
          {(base.repo || d?.repo) ? (
            <a
              href={base.repo || d?.repo}
              onClick={(e) => {
                e.preventDefault();
                const url = base.repo || d?.repo;
                if (url) void openExternal(url);
              }}
              className="muted"
              style={{ fontSize: 12, textDecoration: 'none', cursor: 'pointer' }}
            >
              在 GitHub 查看 ↗
            </a>
          ) : (
            <span />
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {onDelete && base.name && (
              <button className="ghost" onClick={toggleContent}>
                {contentShown ? '收起内容' : '查看内容'}
              </button>
            )}
            {onDelete ? (
              <button className="ghost" style={{ color: 'var(--danger)' }} onClick={onDelete}>
                卸载技能
              </button>
            ) : (
              <button
                className={installed ? 'ghost' : 'primary'}
                disabled={installed || installing || !base.repo}
                onClick={onInstall}
              >
                {installed ? '已安装' : installing ? '安装中…' : '安装到技能库'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
