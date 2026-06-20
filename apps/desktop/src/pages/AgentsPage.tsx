import { useCallback, useEffect, useRef, useState } from 'react';
import type { Agent, SkillMeta } from '@iwork/shared';
import { api, useLiveEvents, type AgentDraft } from '../lib/api.ts';
import { AvatarSprite } from '../office/AvatarSprite.tsx';
import { Icon, ICON_PATHS } from '../lib/icons.tsx';
import { invalidateAvatarCache, sliceSheetFrames } from '../office/imageProc.ts';
import { navigateTo } from '../lib/nav.ts';
import { startTaskDraft } from '../lib/taskRecords.ts';

const EMPTY_DRAFT: AgentDraft = { name: '', emoji: '🤖', backend: 'claude', model: '', teams: [], title: '', skills: [], systemPrompt: '', workdir: '' };

const CUSTOM_MODEL = '__custom__';

// 卡片上展示具体模型版本（别名 → 映射表里的版本名，去掉括号备注）；自定义模型原样显示
function modelLabel(backend: AgentDraft['backend'], model: string | undefined | null): string {
  if (!model) return '默认模型';
  const found = BACKEND_MODELS[backend]?.find((m) => m.value === model);
  return found ? found.label.replace(/（[^）]*）/g, '') : model;
}

// 各后端 CLI 支持的模型（claude 用官方别名，自动跟随最新版；codex 用完整模型名）
const BACKEND_MODELS: Record<AgentDraft['backend'], Array<{ value: string; label: string }>> = {
  claude: [
    { value: 'fable', label: 'Fable 5（最强）' },
    { value: 'opus', label: 'Opus 4.8' },
    { value: 'sonnet', label: 'Sonnet 4.6' },
    { value: 'haiku', label: 'Haiku 4.5（最快）' },
  ],
  codex: [
    { value: 'gpt-5.5', label: 'GPT-5.5' },
    { value: 'gpt-5.5-pro', label: 'GPT-5.5 Pro' },
    { value: 'gpt-5.4', label: 'GPT-5.4' },
    { value: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' },
    { value: 'gpt-5.4-nano', label: 'GPT-5.4 Nano' },
    { value: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
    { value: 'gpt-5.2-codex', label: 'GPT-5.2 Codex' },
    { value: 'gpt-5.1-codex-max', label: 'GPT-5.1 Codex Max' },
    { value: 'gpt-5.1-codex-mini', label: 'GPT-5.1 Codex Mini' },
  ],
};

export function AgentsPage() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [draft, setDraft] = useState<AgentDraft>(EMPTY_DRAFT);
  const [modelCustom, setModelCustom] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [imageSettingsOpen, setImageSettingsOpen] = useState(false);
  const [expandedSkills, setExpandedSkills] = useState<Set<string>>(new Set());
  const toggleSkillsExpanded = (id: string) =>
    setExpandedSkills((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const [skillsText, setSkillsText] = useState('');
  const [library, setLibrary] = useState<SkillMeta[]>([]);
  const [prompts, setPrompts] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [genProvider, setGenProvider] = useState<'gemini' | 'openai'>('gemini');
  const [genKey, setGenKey] = useState('');
  const [genModel, setGenModel] = useState('');
  const [genHasKey, setGenHasKey] = useState(false);
  const [avatarStates, setAvatarStates] = useState<Record<string, string[]>>({});
  const [generating, setGenerating] = useState<string | null>(null);
  const [promptList, setPromptList] = useState<Array<{ state: string; label: string; filename: string; prompt: string }>>([]);
  // 手动提示词流程的目标成员(从角色卡 ✨ 在未配置 key 时打开);null 表示未打开
  const [manualAgentId, setManualAgentId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState('');
  const [teamDescs, setTeamDescs] = useState<Record<string, string>>({});
  const [teamLeads, setTeamLeads] = useState<Record<string, string | null>>({});
  const [editingTeamDesc, setEditingTeamDesc] = useState<string | null>(null);
  // 表单里"团队"输入框的待添加文本（回车/选择后落进 draft.teams chips）
  const [teamInput, setTeamInput] = useState('');
  const [dragOverTeam, setDragOverTeam] = useState<string | null>(null);
  // 拖拽中的 agent（WebKit 在 dragover 阶段读不到自定义 dataTransfer 类型，用 ref 兜底）
  const dragAgentRef = useRef<{ agentId: string; from: string } | null>(null);
  // 「＋ 成员」/「设组长」弹层当前打开的团队
  const [addMenuTeam, setAddMenuTeam] = useState<string | null>(null);
  const [leadMenuTeam, setLeadMenuTeam] = useState<string | null>(null);

  // 角色卡 ✨:配了 key → 选照片自动生成;没配 key → 打开手动提示词流程(目标就是该成员)
  const startAvatar = (agentId: string) => {
    if (genHasKey) pickPhoto(agentId);
    else void openManualPrompts(agentId);
  };
  const openManualPrompts = async (agentId: string) => {
    if (promptList.length === 0) {
      try {
        setPromptList(await api.avatars.prompts());
      } catch (e) {
        return setError((e as Error).message);
      }
    }
    setManualAgentId(agentId);
  };

  const copyText = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(''), 2000);
    }).catch(() => undefined);
  };
  const fileTargetRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importStateRef = useRef<string | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const [importTarget, setImportTarget] = useState('');
  const [importedFlash, setImportedFlash] = useState('');

  const refreshAvatars = useCallback((list: Agent[]) => {
    for (const agent of list) {
      api.avatars.states(agent.id).then((r) => {
        setAvatarStates((prev) => ({ ...prev, [agent.id]: r.states }));
      }).catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    api.imagegen.get().then((cfg) => {
      if (cfg) {
        setGenProvider(cfg.provider);
        setGenHasKey(cfg.hasKey);
        setGenModel(cfg.model ?? '');
      }
    }).catch(() => undefined);
  }, []);

  const pickPhoto = (agentId: string) => {
    fileTargetRef.current = agentId;
    fileInputRef.current?.click();
  };

  const onFile = (file: File | null) => {
    const agentId = fileTargetRef.current;
    if (!file || !agentId) return;
    const reader = new FileReader();
    reader.onload = () => {
      // 照片上传成功后直接进入形象生成
      void api.avatars.upload(agentId, String(reader.result)).then(() => {
        setError('');
        return generateAvatar(agentId);
      }).catch((e: Error) => setError(e.message));
    };
    reader.readAsDataURL(file);
  };

  const generateAvatar = async (agentId: string) => {
    setGenerating(agentId);
    setError('');
    try {
      const result = await api.avatars.generate(agentId);
      setAvatarStates((prev) => ({ ...prev, [agentId]: result.generated }));
      invalidateAvatarCache(agentId);
      const failed = Object.keys(result.errors);
      if (failed.length > 0) setError(`部分状态生成失败：${failed.join('、')}（${Object.values(result.errors)[0]}）`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGenerating(null);
    }
  };

  const refresh = useCallback(() => {
    api.agents.list().then((list) => {
      setAgents(list);
      refreshAvatars(list);
      setError((prev) => (prev.includes('请求失败') || prev.includes('Load failed') ? '' : prev));
    }).catch((e: Error) => setError(e.message));
    api.skills.list().then(setLibrary).catch(() => undefined);
    api.teams.list().then((list) => {
      setTeamDescs(Object.fromEntries(list.map((t) => [t.name, t.description])));
      setTeamLeads(Object.fromEntries(list.map((t) => [t.name, t.leadId])));
    }).catch(() => undefined);
  }, [refreshAvatars]);

  // 保存团队职责描述（失焦/回车触发）；职责会作为秘书拆解和指派时的路由依据
  const saveTeamDesc = (team: string, description: string) => {
    void api.teams.update(team, { description }).catch((e: Error) => setError(e.message));
  };

  // 表单 chips：添加/移除 draft.teams 里的团队
  const addDraftTeam = (name: string) => {
    const team = name.trim();
    if (!team) return;
    if (team === '系统' && !editingBrain) return setError('「系统」是秘书专属团队，请换个团队名');
    setDraft((prev) => ({ ...prev, teams: [...new Set([...(prev.teams ?? []), team])] }));
    setTeamInput('');
  };
  const removeDraftTeam = (name: string) => {
    setDraft((prev) => ({ ...prev, teams: (prev.teams ?? []).filter((t) => t !== name) }));
  };

  // 卡片删除：多组成员 = 仅移出当前组；最后一个组（或未分组）= 弹确认后彻底删除
  const removeFromTeam = (agent: Agent, team: string) => {
    if (editingId === agent.id) resetForm();
    if (agent.teams.length > 1) {
      void api.agents.update(agent.id, { teams: agent.teams.filter((t) => t !== team) })
        .then(refresh)
        .catch((e: Error) => setError(e.message));
      return;
    }
    if (!window.confirm(`${agent.name} 不在其他组了，将彻底删除该 agent（含形象配置），确定？`)) return;
    void api.agents.remove(agent.id).then(refresh).catch((e: Error) => setError(e.message));
  };

  // 把 agent 加入某团队（组头「+ 成员」入口）
  const addAgentToTeam = (agent: Agent, team: string) => {
    void api.agents.update(agent.id, { teams: [...new Set([...agent.teams, team])] })
      .then(refresh)
      .catch((e: Error) => setError(e.message));
  };

  // 卡片拖拽换组：从源组移除、加入目标组（未分组 = 没有任何团队）
  const moveAgentTeam = (agentId: string, from: string, to: string) => {
    const agent = agents.find((a) => a.id === agentId);
    if (!agent || from === to || to === '系统' || agent.role === 'brain') return;
    const without = agent.teams.filter((t) => t !== from);
    const next = to === '未分组' ? without : [...new Set([...without, to])];
    void api.agents.update(agentId, { teams: next })
      .then(refresh)
      .catch((e: Error) => setError(e.message));
  };

  const toggleSkill = (name: string) => {
    setDraft((prev) => {
      const skills = prev.skills ?? [];
      return { ...prev, skills: skills.includes(name) ? skills.filter((s) => s !== name) : [...skills, name] };
    });
  };

  useEffect(refresh, [refresh]);
  useLiveEvents((event) => {
    if (event.type === 'agent.status' || event.type === 'session.end') refresh();
  });

  // 「系统」是秘书专属团队，不向普通 agent 开放
  const teams = [...new Set(agents.flatMap((a) => a.teams).filter((t) => t !== '系统'))];
  // 团队分区（按出现顺序）：系统在前由秘书创建顺序天然保证；无团队的人归「未分组」
  const groupNames = (() => {
    const names: string[] = [];
    for (const a of agents) {
      if (a.teams.length === 0 && !names.includes('未分组')) names.push('未分组');
      for (const t of a.teams) if (!names.includes(t)) names.push(t);
    }
    return names;
  })();
  const groupMembers = (team: string) =>
    agents.filter((a) => (a.teams.length === 0 ? team === '未分组' : a.teams.includes(team)));
  const editingBrain = Boolean(editingId) && agents.find((a) => a.id === editingId)?.role === 'brain';
  // 手动流程的成图导入：6 格雪碧图自动切帧，单张图作为静态帧，服务端按状态落成正确文件名
  const onImportFile = (file: File | null) => {
    const state = importStateRef.current;
    const targetId = manualAgentId;
    if (!file || !state || !targetId) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result);
      const img = new Image();
      img.onload = () => {
        const sliced = sliceSheetFrames(img);
        const frames = sliced.length > 0 ? sliced : [dataUrl];
        void api.avatars.importState(targetId, state, frames).then((r) => {
          setAvatarStates((prev) => ({ ...prev, [targetId]: r.states }));
          invalidateAvatarCache(targetId);
          setError('');
          setImportedFlash(state);
          setTimeout(() => setImportedFlash(''), 2000);
        }).catch((e: Error) => setError(e.message));
      };
      img.onerror = () => setError('图片读取失败');
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  };

  const resetForm = () => {
    setDraft(EMPTY_DRAFT);
    setModelCustom(false);
    setSkillsText('');
    setTeamInput('');
    setEditingId('');
    setError('');
  };

  const openCreate = () => {
    resetForm();
    setFormOpen(true);
  };
  const closeForm = () => {
    resetForm();
    setFormOpen(false);
  };

  useEffect(() => {
    if (!formOpen && !imageSettingsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      closeForm();
      setImageSettingsOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formOpen, imageSettingsOpen]);

  // 编辑：把 agent 数据回填到顶部表单；库内技能进 chips，库外技能进自由输入框
  const startEdit = (agent: Agent) => {
    setEditingId(agent.id);
    setDraft({
      name: agent.name,
      emoji: agent.emoji,
      backend: agent.backend,
      model: agent.model ?? '',
      teams: agent.teams,
      title: agent.title ?? '',
      skills: agent.skills.filter((s) => library.some((k) => k.name === s)),
      systemPrompt: agent.systemPrompt ?? '',
      workdir: agent.workdir ?? '',
    });
    setTeamInput('');
    setSkillsText(agent.skills.filter((s) => !library.some((k) => k.name === s)).join(', '));
    const inList = BACKEND_MODELS[agent.backend]?.some((m) => m.value === agent.model);
    setModelCustom(Boolean(agent.model) && !inList);
    setError('');
    setFormOpen(true);
  };

  const save = async () => {
    if (!draft.name.trim()) return setError('请填写名字');
    // 输入框里没回车的团队名也一并算上
    const teams = [...new Set([...(draft.teams ?? []), ...(teamInput.trim() ? [teamInput.trim()] : [])])];
    if (!editingBrain && teams.includes('系统')) return setError('「系统」是秘书专属团队，请换个团队名');
    try {
      const extra = skillsText.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      const skills = [...new Set([...(draft.skills ?? []), ...extra])];
      const payload = { ...draft, name: draft.name.trim(), model: (draft.model ?? '').trim(), skills, teams };
      if (editingId) await api.agents.update(editingId, payload);
      else await api.agents.create(payload);
      resetForm();
      setFormOpen(false);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // 跳到「任务」页,预选该成员并带上已输入的内容(在任务页可看到对话、留记录)
  const run = (agent: Agent) => {
    const prompt = (prompts[agent.id] ?? '').trim();
    startTaskDraft(prompt, 'chat', agent.id);
    navigateTo('task');
    setPrompts((prev) => ({ ...prev, [agent.id]: '' }));
  };

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16 }}>
        <div>
          <h1 className="page-title">团队</h1>
          <p className="page-sub">组建你的团队：成员的人设、技能与形象；秘书按职责描述把任务派到组，组长再分给组内合适的人</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexShrink: 0, marginTop: 4 }}>
          <button className="ghost" onClick={() => setImageSettingsOpen(true)}>形象设置</button>
          <button className="primary" onClick={openCreate}>＋ 创建成员</button>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          onFile(e.target.files?.[0] ?? null);
          e.target.value = '';
        }}
      />
      <input
        ref={importInputRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          onImportFile(e.target.files?.[0] ?? null);
          e.target.value = '';
        }}
      />

      {imageSettingsOpen && (
      <div className="modal-overlay" onClick={() => setImageSettingsOpen(false)}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(680px, 100%)' }}>
        <div className="modal-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 16, fontWeight: 700 }}>形象设置</div>
            <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>配置生成形象用的 API Key(填了 Key,角色卡 ✨ 就能上传照片自动生成)</div>
          </div>
          <button className="ghost" style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center' }} onClick={() => setImageSettingsOpen(false)} aria-label="关闭">
            <Icon paths={ICON_PATHS.x} size={15} />
          </button>
        </div>
        <div className="modal-body">
          <label className="field-label">服务商</label>
          <div className="form-row">
            <select value={genProvider} style={{ width: '100%', height: 36 }} onChange={(e) => setGenProvider(e.target.value as 'gemini' | 'openai')}>
              <option value="gemini">Nano Banana 2（推荐）</option>
              <option value="openai">GPT Image 2</option>
            </select>
          </div>
          <label className="field-label">API Key</label>
          <div className="form-row">
            <input
              type="password"
              placeholder={genHasKey ? 'API Key 已保存（输入可更新）' : '粘贴 API Key'}
              style={{ width: '100%', height: 36 }}
              value={genKey}
              onChange={(e) => setGenKey(e.target.value)}
            />
          </div>
          <label className="field-label">模型（可选）</label>
          <div className="form-row" style={{ marginBottom: 0 }}>
            <input
              placeholder={genProvider === 'gemini' ? '默认 gemini-3.1-flash-image' : '默认 gpt-image-2'}
              style={{ width: '100%', height: 36 }}
              value={genModel}
              onChange={(e) => setGenModel(e.target.value)}
            />
          </div>
          <div className="muted" style={{ fontSize: 11.5, marginTop: 12, lineHeight: 1.6 }}>
            没有 Key？在角色卡点 ✨ 会改走「手动提示词」流程:复制提示词发给 Gemini/ChatGPT,把成图导入即可。
          </div>
        </div>
        <div className="modal-foot">
          <span />
          <div style={{ display: 'flex', gap: 8 }}>
            {genHasKey && (
              <button
                className="ghost"
                style={{ color: 'var(--danger)' }}
                onClick={() => {
                  void api.imagegen.clear().then(() => {
                    setGenHasKey(false);
                    setGenKey('');
                  }).catch((e: Error) => setError(e.message));
                }}
              >
                清除 Key
              </button>
            )}
            <button
              className="primary"
              disabled={!genKey.trim()}
              onClick={() => {
                if (!genKey.trim()) return;
                void api.imagegen.put(genProvider, genKey.trim(), genModel.trim()).then(() => {
                  setGenHasKey(true);
                  setGenKey('');
                  setImageSettingsOpen(false);
                }).catch((e: Error) => setError(e.message));
              }}
            >
              保存
            </button>
          </div>
        </div>
      </div>
      </div>
      )}

      {manualAgentId && (
      <div className="modal-overlay" onClick={() => setManualAgentId(null)}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(680px, 100%)' }}>
        <div className="modal-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 16, fontWeight: 700 }}>手动生成形象 · {agents.find((a) => a.id === manualAgentId)?.name ?? ''}</div>
            <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>没配 Key 时用:复制提示词发给 Gemini/ChatGPT,成图导回</div>
          </div>
          <button className="ghost" style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center' }} onClick={() => setManualAgentId(null)} aria-label="关闭">
            <Icon paths={ICON_PATHS.x} size={15} />
          </button>
        </div>
        <div className="modal-body">
          <div className="muted" style={{ fontSize: 12, lineHeight: 1.7, marginBottom: 10 }}>
            用法：<b style={{ color: 'var(--ink)' }}>一段一段发</b>——先发照片，再每次发一段提示词，
            让它生成一张 <b style={{ color: 'var(--ink)' }}>多格逐帧动画图</b>（提示词默认要 4×4 的 16 格）。
            下载后点对应行的「导入成图」选择文件，会自动识别网格并切帧——AI 实际给 6/12/15/32 格都能认。
            帧会存入该成员,桌宠/办公室里就是循环动图;普通单张图也能导入,作为静态形象。
          </div>
          {promptList.map((p) => {
            const hasState = (avatarStates[manualAgentId] ?? []).includes(p.state);
            return (
              <div key={p.state} style={{ background: 'var(--surface-2)', borderRadius: 8, padding: '8px 10px', marginBottom: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {p.label}
                    {hasState ? (
                      <span className="chip" style={{ margin: 0, padding: '1px 7px', fontSize: 11, color: '#34d399', borderColor: 'rgba(52,211,153,0.4)' }}>已有形象</span>
                    ) : (
                      <span className="muted" style={{ fontWeight: 400 }}>→ 导入后自动切帧保存</span>
                    )}
                  </span>
                  <span style={{ display: 'flex', gap: 4 }}>
                    <button className="ghost" onClick={() => copyText(p.state, p.prompt)}>
                      {copiedKey === p.state ? '已复制 ✓' : '复制'}
                    </button>
                    <button
                      className="ghost"
                      title="选择下载好的成图，自动按正确文件名保存"
                      onClick={() => {
                        importStateRef.current = p.state;
                        importInputRef.current?.click();
                      }}
                    >
                      {importedFlash === p.state ? '已导入 ✓' : '导入成图'}
                    </button>
                  </span>
                </div>
                <div className="muted" style={{ fontSize: 11.5, whiteSpace: 'pre-wrap' }}>{p.prompt}</div>
              </div>
            );
          })}
        </div>
      </div>
      </div>
      )}

      {formOpen && (
      <div className="modal-overlay" onClick={closeForm}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(680px, 100%)' }}>
        <div className="modal-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 16, fontWeight: 700 }}>{editingId ? '编辑成员' : '创建成员'}</div>
            {editingId && (
              <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>正在编辑：{agents.find((a) => a.id === editingId)?.name ?? ''}</div>
            )}
          </div>
          <button className="ghost" style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center' }} onClick={closeForm} aria-label="关闭">
            <Icon paths={ICON_PATHS.x} size={15} />
          </button>
        </div>
        <div className="modal-body">
          <label className="field-label">名字</label>
          <div className="form-row">
            <input placeholder="给 ta 起个名字" style={{ width: '100%', height: 36 }} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </div>

          <label className="field-label">运行后端 / 模型</label>
          <div className="form-row">
            <select
              value={draft.backend}
              style={{ width: 130, height: 36 }}
              onChange={(e) => {
                setModelCustom(false);
                setDraft({ ...draft, backend: e.target.value as AgentDraft['backend'], model: '' });
              }}
            >
              <option value="claude">Claude</option>
              <option value="codex">Codex</option>
            </select>
            <select
              value={modelCustom ? CUSTOM_MODEL : draft.model ?? ''}
              style={{ flex: 1, minWidth: 140, height: 36 }}
              onChange={(e) => {
                if (e.target.value === CUSTOM_MODEL) {
                  setModelCustom(true);
                  setDraft({ ...draft, model: '' });
                } else {
                  setModelCustom(false);
                  setDraft({ ...draft, model: e.target.value });
                }
              }}
            >
              <option value="">默认模型</option>
              {BACKEND_MODELS[draft.backend].map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
              <option value={CUSTOM_MODEL}>自定义…</option>
            </select>
            {modelCustom && (
              <input
                placeholder="模型名"
                style={{ width: 150, height: 36 }}
                value={draft.model}
                onChange={(e) => setDraft({ ...draft, model: e.target.value })}
              />
            )}
          </div>

          {!editingBrain && (
            <>
              <label className="field-label">团队（回车添加，可多个）</label>
              <div className="form-row" style={{ alignItems: 'center' }}>
                {(draft.teams ?? []).map((team) => (
                  <span key={team} className="chip" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {team}
                    <button
                      aria-label={`移出 ${team}`}
                      style={{ all: 'unset', cursor: 'pointer', display: 'inline-flex' }}
                      onClick={() => removeDraftTeam(team)}
                    >
                      <Icon paths={ICON_PATHS.x} size={11} />
                    </button>
                  </span>
                ))}
                <div className="combo" style={{ width: 200, height: 36 }}>
                  <input
                    placeholder="输入团队名…"
                    value={teamInput}
                    onChange={(e) => setTeamInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addDraftTeam(teamInput);
                      }
                    }}
                  />
                  {teams.filter((t) => !(draft.teams ?? []).includes(t)).length > 0 && (
                    <>
                      <select
                        value=""
                        aria-label="选择已有团队"
                        onChange={(e) => e.target.value && addDraftTeam(e.target.value)}
                      >
                        <option value="" disabled>选择已有团队</option>
                        {teams.filter((t) => !(draft.teams ?? []).includes(t)).map((team) => (
                          <option key={team} value={team}>{team}</option>
                        ))}
                      </select>
                      <span className="combo-chevron">
                        <Icon paths={ICON_PATHS.chevronsUpDown} size={13} />
                      </span>
                    </>
                  )}
                </div>
              </div>
            </>
          )}

          {library.length > 0 && (
            <>
              <label className="field-label">技能（点击绑定，可多选）</label>
              <div className="form-row" style={{ alignItems: 'center' }}>
                {library.map((skill) => {
                  const selected = (draft.skills ?? []).includes(skill.name);
                  return (
                    <button
                      key={skill.name}
                      className="chip"
                      title={skill.description}
                      style={{
                        cursor: 'pointer',
                        borderColor: selected ? 'var(--accent)' : undefined,
                        background: selected ? 'var(--accent-soft)' : undefined,
                        color: selected ? 'var(--accent-hover)' : undefined,
                      }}
                      onClick={() => toggleSkill(skill.name)}
                    >
                      {skill.name}
                    </button>
                  );
                })}
              </div>
            </>
          )}

          <label className="field-label">职务</label>
          <div className="form-row">
            <input
              placeholder="如：前端开发工程师（秘书/组长派工时按职务匹配）"
              style={{ width: '100%', height: 36 }}
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
          </div>

          <label className="field-label">工作目录（code 模式，留空用 ~）</label>
          <div className="form-row">
            <input placeholder="如：/Users/you/project" style={{ width: '100%', height: 36 }} value={draft.workdir} onChange={(e) => setDraft({ ...draft, workdir: e.target.value })} />
          </div>

          <label className="field-label">人设 / 系统提示词</label>
          <div className="form-row" style={{ marginBottom: 0 }}>
            <textarea
              placeholder="描述 ta 的性格、说话风格与职责…"
              style={{ width: '100%', minHeight: 84, resize: 'vertical', lineHeight: 1.5 }}
              value={draft.systemPrompt}
              onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })}
            />
          </div>
        </div>
        <div className="modal-foot">
          {error ? <span style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</span> : <span />}
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="ghost" onClick={closeForm}>取消</button>
            <button className="primary" onClick={() => void save()}>{editingId ? '保存修改' : '创建成员'}</button>
          </div>
        </div>
      </div>
      </div>
      )}

      {groupNames.map((team) => (
        <div
          key={team}
          style={{
            marginBottom: 20,
            borderRadius: 12,
            outline: dragOverTeam === team ? '2px dashed var(--accent)' : 'none',
            outlineOffset: 6,
          }}
          onDragOver={(e) => {
            if (dragAgentRef.current) {
              e.preventDefault();
              setDragOverTeam(team);
            }
          }}
          onDragLeave={() => setDragOverTeam((prev) => (prev === team ? null : prev))}
          onDrop={(e) => {
            e.preventDefault();
            setDragOverTeam(null);
            const dragging = dragAgentRef.current;
            dragAgentRef.current = null;
            if (dragging) moveAgentTeam(dragging.agentId, dragging.from, team);
          }}
        >
          <div className="column-head" style={{ padding: '0 0 8px' }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--ink)', fontSize: 13 }}>
              {team}
              {team !== '系统' && team !== '未分组' && (() => {
                const members = groupMembers(team);
                return (
                  <>
                    {(() => {
                      const leadId = teamLeads[team] ?? null;
                      const leadName = members.find((m) => m.id === leadId)?.name;
                      const setLead = (id: string | null) => {
                        setLeadMenuTeam(null);
                        void api.teams.update(team, { leadId: id })
                          .then(refresh)
                          .catch((err: Error) => setError(err.message));
                      };
                      const itemStyle = (active: boolean): React.CSSProperties => ({
                        display: 'block',
                        width: '100%',
                        textAlign: 'left',
                        border: 'none',
                        padding: '5px 9px',
                        fontSize: 12,
                        color: active ? 'var(--accent-hover)' : undefined,
                      });
                      return (
                        <span style={{ position: 'relative', fontWeight: 400 }}>
                          <button
                            className="ghost"
                            title="秘书把任务路由给团队时，由组长分配组内合适的人"
                            style={{ padding: '1px 9px', fontSize: 11 }}
                            onClick={() => setLeadMenuTeam((prev) => (prev === team ? null : team))}
                          >
                            {leadName ? `组长：${leadName}` : '设组长'}
                          </button>
                          {leadMenuTeam === team && (
                            <>
                              <div style={{ position: 'fixed', inset: 0, zIndex: 29 }} onClick={() => setLeadMenuTeam(null)} />
                              <div
                                style={{
                                  position: 'absolute',
                                  top: 'calc(100% + 6px)',
                                  left: 0,
                                  zIndex: 30,
                                  background: 'var(--surface-1)',
                                  border: '1px solid var(--hairline-strong)',
                                  borderRadius: 10,
                                  padding: 4,
                                  minWidth: 130,
                                  boxShadow: '0 10px 28px rgba(0, 0, 0, 0.28)',
                                }}
                              >
                                <button className="ghost" style={itemStyle(!leadId)} onClick={() => setLead(null)}>
                                  无组长
                                </button>
                                {members.map((m) => (
                                  <button key={m.id} className="ghost" style={itemStyle(m.id === leadId)} onClick={() => setLead(m.id)}>
                                    {m.name}
                                  </button>
                                ))}
                              </div>
                            </>
                          )}
                        </span>
                      );
                    })()}
                    {(() => {
                      const candidates = agents.filter((a) => a.role !== 'brain' && !a.teams.includes(team));
                      return (
                        <span style={{ position: 'relative', fontWeight: 400 }}>
                          <button
                            className="ghost"
                            disabled={candidates.length === 0}
                            title={candidates.length === 0 ? '所有成员都已在本组' : '把已有成员加入本组（一人可属于多个组）'}
                            style={{ padding: '1px 9px', fontSize: 11 }}
                            onClick={() => setAddMenuTeam((prev) => (prev === team ? null : team))}
                          >
                            ＋ 成员
                          </button>
                          {addMenuTeam === team && (
                            <>
                              <div style={{ position: 'fixed', inset: 0, zIndex: 29 }} onClick={() => setAddMenuTeam(null)} />
                              <div
                                style={{
                                  position: 'absolute',
                                  top: 'calc(100% + 6px)',
                                  left: 0,
                                  zIndex: 30,
                                  background: 'var(--surface-1)',
                                  border: '1px solid var(--hairline-strong)',
                                  borderRadius: 10,
                                  padding: 4,
                                  minWidth: 130,
                                  boxShadow: '0 10px 28px rgba(0, 0, 0, 0.28)',
                                }}
                              >
                                {candidates.map((a) => (
                                  <button
                                    key={a.id}
                                    className="ghost"
                                    style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', padding: '5px 9px', fontSize: 12 }}
                                    onClick={() => {
                                      addAgentToTeam(a, team);
                                      setAddMenuTeam(null);
                                    }}
                                  >
                                    {a.name}
                                  </button>
                                ))}
                              </div>
                            </>
                          )}
                        </span>
                      );
                    })()}
                  </>
                );
              })()}
            </span>
            <span>{groupMembers(team).length}</span>
          </div>
          {team !== '系统' &&
            (editingTeamDesc === team ? (
              <input
                autoFocus
                value={teamDescs[team] ?? ''}
                placeholder="本组负责什么？秘书拆解/指派任务时按这段职责路由…"
                style={{ fontSize: 12, padding: '3px 9px', width: '100%', maxWidth: 520, margin: '0 0 10px' }}
                onChange={(e) => setTeamDescs((prev) => ({ ...prev, [team]: e.target.value }))}
                onBlur={(e) => {
                  saveTeamDesc(team, e.target.value.trim());
                  setEditingTeamDesc(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
              />
            ) : (
              <div
                style={{
                  color: teamDescs[team]?.trim() ? 'var(--ink-muted)' : 'var(--ink-subtle)',
                  fontSize: 12,
                  margin: '-2px 0 10px',
                  cursor: 'pointer',
                  maxWidth: 640,
                }}
                title="点击编辑职责描述（秘书按此判断任务该进哪个组）"
                onClick={() => setEditingTeamDesc(team)}
              >
                {teamDescs[team]?.trim() || '＋ 添加职责描述'}
              </div>
            ))}
          <div className="agent-grid">
            {groupMembers(team).map((agent) => (
          <div key={`${team}:${agent.id}`} className="panel">
            <div
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: agent.role !== 'brain' ? 'grab' : undefined }}
              draggable={agent.role !== 'brain'}
              title={agent.role !== 'brain' ? '按住拖到其他组的区域可换组' : undefined}
              onDragStart={(e) => {
                dragAgentRef.current = { agentId: agent.id, from: team };
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', agent.name);
              }}
              onDragEnd={() => {
                dragAgentRef.current = null;
                setDragOverTeam(null);
              }}
            >
              <div style={{ fontSize: 15, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span className={`dot ${agent.status}`} />
                <AvatarSprite agentId={agent.id} size={34} state="idle" />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{agent.name}</span>
                {agent.role === 'brain' && (
                  <span className="muted" style={{ fontWeight: 400, fontSize: 12, flexShrink: 0 }}>（秘书）</span>
                )}
                {teamLeads[team] === agent.id && agent.role !== 'brain' && (
                  <span className="muted" style={{ fontWeight: 400, fontSize: 12, flexShrink: 0 }}>（组长）</span>
                )}
              </div>
              <span style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
                <button
                  className="icon-btn"
                  title="编辑名称、模型、技能、人设、团队等"
                  aria-label="编辑该成员"
                  onClick={() => startEdit(agent)}
                >
                  <Icon paths={ICON_PATHS.pencil} size={14} />
                </button>
                <button
                  className={`icon-btn ${generating === agent.id ? 'busy' : ''}`}
                  disabled={generating === agent.id}
                  title={generating === agent.id ? '生成中…' : genHasKey ? '选择一张照片，自动生成像素形象' : '未配置 Key：用提示词手动生成形象'}
                  aria-label="生成形象"
                  onClick={() => startAvatar(agent.id)}
                >
                  <Icon paths={ICON_PATHS.sparkles} size={15} />
                </button>
                {agent.role !== 'brain' && (
                  <button
                    className="icon-btn danger"
                    title={agent.teams.length > 1 ? `把 ${agent.name} 移出「${team}」（仍保留在其他组）` : '删除该 agent'}
                    aria-label={agent.teams.length > 1 ? '移出本组' : '删除该 agent'}
                    onClick={() => removeFromTeam(agent, team)}
                  >
                    <Icon paths={ICON_PATHS.trash} size={15} />
                  </button>
                )}
              </span>
            </div>
            <div style={{ margin: '8px 0', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className={`badge ${agent.backend}`}>{agent.backend}</span>
              <span className="muted" style={{ fontSize: 12 }}>{modelLabel(agent.backend, agent.model)}</span>
              {agent.title && <span className="muted" style={{ fontSize: 12 }}>· {agent.title}</span>}
              {agent.workdir && <span className="muted" style={{ fontSize: 12 }}>{agent.workdir}</span>}
            </div>
            <div>
              {agent.skills.length > 0 ? (
                (() => {
                  const expanded = expandedSkills.has(agent.id);
                  const shown = expanded ? agent.skills : agent.skills.slice(0, 4);
                  const extra = agent.skills.length - shown.length;
                  return (
                    <>
                      {shown.map((s) => <span key={s} className="chip">{s}</span>)}
                      {extra > 0 && (
                        <button className="chip" style={{ cursor: 'pointer' }} onClick={() => toggleSkillsExpanded(agent.id)}>
                          +{extra}
                        </button>
                      )}
                      {expanded && agent.skills.length > 4 && (
                        <button className="chip" style={{ cursor: 'pointer' }} onClick={() => toggleSkillsExpanded(agent.id)}>
                          收起
                        </button>
                      )}
                    </>
                  );
                })()
              ) : (
                <span className="muted" style={{ fontSize: 12 }}>未绑定技能</span>
              )}
            </div>
            {agent.systemPrompt && <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>{agent.systemPrompt}</div>}
            <div className="form-row" style={{ marginTop: 'auto', paddingTop: 10, marginBottom: 0 }}>
              <input
                placeholder="给ta派个活…"
                style={{ flex: 1, minWidth: 160 }}
                value={prompts[agent.id] ?? ''}
                onChange={(e) => setPrompts((prev) => ({ ...prev, [agent.id]: e.target.value }))}
                onKeyDown={(e) => e.key === 'Enter' && run(agent)}
              />
              <button className="primary" onClick={() => run(agent)}>
                对话
              </button>
            </div>
          </div>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
