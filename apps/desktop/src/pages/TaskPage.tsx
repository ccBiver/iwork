import { memo, useEffect, useRef, useState } from 'react';
import type { Agent, AgentMode } from '@iwork/shared';
import { api, useLiveEvents } from '../lib/api.ts';
import { Markdown } from '../lib/Markdown.tsx';
import { AvatarSprite } from '../office/AvatarSprite.tsx';
import { KanbanPage } from './KanbanPage.tsx';
import { GoalFlow } from './GoalFlow.tsx';
import { Icon, ICON_PATHS } from '../lib/icons.tsx';
import {
  consumePendingDraft,
  consumePendingTask,
  onStartDraft,
  fmtDuration,
  getActiveTaskId,
  getTaskRecords,
  onOpenTask,
  setActiveTaskId,
  setRecordPlanning,
  setTaskRecords,
  useActiveTaskId,
  usePlanningRecords,
  useRunningRecords,
  useTaskRecords,
  type TaskRecord,
  type ThreadMessage,
} from '../lib/taskRecords.ts';
import { getRunStart, registerRun, usePendingPermissions, useRecordActivity, type PendingPermission } from '../lib/runService.ts';
import { notifyError } from '../lib/notify.ts';

const HISTORY_TURNS = 12;

// 任务附件：path 是 daemon 可读的本地路径；preview 仅粘贴图片时有（dataURL 缩略图）
interface Attachment {
  name: string;
  path: string;
  preview?: string;
}

// work 模式的默认派发对象：秘书拆解目标并自动指派
const AUTO_ID = '__auto__';

// 缩到 ≤320px 的缩略图：预览存进任务记录（localStorage），原图太大会撑爆配额
function makeThumb(dataUrl: string): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 320 / Math.max(img.width, img.height, 1));
      if (scale === 1) return resolve(dataUrl);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

const MODES: Array<{ key: AgentMode; label: string; icon: readonly string[]; hint: string }> = [
  { key: 'chat', label: 'chat 模式', icon: ICON_PATHS.message, hint: `轻量对话，不动文件，带最近 ${HISTORY_TURNS} 轮上下文` },
  { key: 'code', label: 'code 模式', icon: ICON_PATHS.code, hint: '在工作空间里写代码，仓库并发时自动开独立 worktree' },
  { key: 'work', label: 'work 模式', icon: ICON_PATHS.briefcase, hint: '把目标变成看板任务卡：秘书拆解、指派、自动派发，去看板跟进进度并验收' },
];

// 空输入时的提示建议(按模式),作为幽灵文案轮换显示;按 Tab 采用当前这条
const SUGGESTIONS: Record<AgentMode, string[]> = {
  chat: ['帮我梳理一下这个项目的整体结构', '这个报错是什么原因，怎么修？', '解释一下这段代码的逻辑', '对比两种实现方案的优劣'],
  code: ['修复我描述的 bug 并自测', '给这个模块补上单元测试', '重构这个函数，提升可读性', '实现这个需求，完成后说明改动与产物位置'],
  work: ['把这个目标拆解成任务并分派给合适的成员', '调研→实现→自测，串成一条任务链', '规划这个功能的开发步骤'],
};

// 工具图标:执行类用代码图标,写文件类用铅笔
function toolIcon(tool: string): readonly string[] {
  if (/edit|write|notebook/i.test(tool)) return ICON_PATHS.pencil;
  return ICON_PATHS.code;
}

// ask 模式的授权条:成员想用写/执行类工具时,在输入框上方逐条弹出,等用户决议
function PermissionBar({ pending, agentName }: { pending: PendingPermission[]; agentName: string }) {
  if (pending.length === 0) return null;
  const decide = (id: string, behavior: 'allow' | 'deny', scope: 'once' | 'always') => {
    void api.permission.respond(id, behavior, scope).catch(() => undefined);
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 10 }}>
      {pending.map((p) => (
        <div
          key={p.id}
          style={{
            border: '1px solid var(--border)',
            background: 'var(--accent-soft)',
            borderRadius: 12,
            padding: '10px 12px',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <span
            aria-hidden="true"
            style={{
              flexShrink: 0,
              width: 30,
              height: 30,
              borderRadius: 9,
              background: 'var(--accent)',
              color: '#fff',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Icon paths={toolIcon(p.tool)} size={15} />
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13 }}>
              <span style={{ fontWeight: 600 }}>{agentName}</span> 想使用 <span style={{ fontWeight: 600 }}>{p.tool}</span>
            </div>
            {p.summary && (
              <code
                style={{
                  display: 'block',
                  marginTop: 3,
                  fontSize: 12,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  color: 'var(--text-muted, #9aa0aa)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={p.summary}
              >
                {p.summary}
              </code>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            <button className="ghost" style={{ padding: '5px 12px' }} onClick={() => decide(p.id, 'deny', 'once')}>
              拒绝
            </button>
            <button className="ghost" style={{ padding: '5px 12px' }} onClick={() => decide(p.id, 'allow', 'always')}>
              始终允许
            </button>
            <button className="primary" style={{ padding: '5px 14px' }} onClick={() => decide(p.id, 'allow', 'once')}>
              允许
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

// 粘贴进来的文本是否像代码:多行 + 含典型符号/关键字或多行缩进,且未自带围栏。
// 命中则自动包 ``` 围栏,发送后渲染成代码块(输入框里也清晰分隔)。
function looksLikeCode(t: string): boolean {
  if (!t || !t.includes('\n') || /^```/m.test(t)) return false;
  const lines = t.split('\n');
  if (lines.length < 2) return false;
  const signals = /[{};]|=>|<\/?[a-zA-Z]|\b(function|const|let|var|def|class|import|export|return|public|private|void|fun|val|interface|struct|#include)\b/;
  const indented = lines.filter((l) => /^\s{2,}\S/.test(l)).length;
  return signals.test(t) || indented >= 2;
}

// 单条消息气泡。memo:仅当这条消息对象变化才重渲染——避免在输入框打字(只改 input 状态)时
// 把整串对话的 Markdown 全部重解析,那是打字卡顿的根因。未变的消息保持同一对象引用故跳过。
const MessageBubble = memo(function MessageBubble({ message }: { message: ThreadMessage }) {
  const isUser = message.role === 'user';
  return (
    <div
      className={isUser ? 'bubble-user' : undefined}
      style={{
        alignSelf: isUser ? 'flex-end' : 'flex-start',
        maxWidth: '82%',
        minWidth: 0, // flex 列里子项默认 min-width:auto,宽表格/代码块会撑破气泡 → 归零让其内部滚动
        background: isUser ? 'var(--accent)' : 'var(--surface-3)',
        color: isUser ? 'var(--on-accent)' : 'var(--ink)',
        border: isUser ? 'none' : '1px solid var(--hairline)',
        borderRadius: 12,
        padding: '9px 13px',
        fontSize: 13.5,
      }}
    >
      {message.images && message.images.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: message.text ? 8 : 0 }}>
          {message.images.map((src, imgIndex) => (
            <img key={imgIndex} src={src} alt="附件图片" style={{ maxWidth: 240, maxHeight: 200, borderRadius: 8, display: 'block' }} />
          ))}
        </div>
      )}
      {/* 用户消息也走 Markdown:粘贴/输入的代码块、行内代码能正常呈现(样式见 .bubble-user .md) */}
      {message.text && <Markdown text={message.text} />}
    </div>
  );
});

// WorkBuddy 式任务主页：居中形象 + 模式切换胶囊 + 大输入框；任务记录在应用侧栏
export function TaskPage() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agentId, setAgentId] = useState('');
  const [mode, setMode] = useState<AgentMode>('chat');
  const [thread, setThread] = useState<ThreadMessage[]>([]);
  const [input, setInput] = useState('');
  const [pendingSession, setPendingSession] = useState<string | null>(null);
  const [planning, setPlanning] = useState(false);
  const [workspace, setWorkspace] = useState('');
  // 默认"安全编辑"(写入限工作区内、直接干活)；想逐次把关再手动切"确认执行"(仅 claude 生效)
  const [permission, setPermission] = useState<'plan' | 'safe' | 'full' | 'ask'>('safe');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [firstRun, setFirstRun] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const activeId = useActiveTaskId();
  const records = useTaskRecords();
  const planningRecords = usePlanningRecords();
  const runningRecords = useRunningRecords();

  // 当前记录的线程由全局运行服务（含桌宠窗口）统一写入，本地视图始终镜像它，
  // 这样流式输出、跨窗口更新、切走再回来都能即时反映
  useEffect(() => {
    // 没有选中记录(点"任务"开新对话)→ 清空本地线程,否则会残留上一条记录的内容
    if (!activeId) {
      setThread((t) => (t.length ? [] : t));
      return;
    }
    const record = records.find((r) => r.id === activeId);
    if (record && record.thread !== thread) setThread(record.thread);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [records, activeId]);

  // 粘贴/HTML 拖入的文件：读内容上传到 daemon 落盘，图片生成缩略图预览
  const addFiles = (files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result);
        const isImage = file.type.startsWith('image/');
        const name = file.name || (isImage ? `粘贴图片-${Date.now() % 100000}.png` : `粘贴文件-${Date.now() % 100000}`);
        void api.uploads.put(name, dataUrl).then(async ({ path }) => {
          const preview = isImage ? await makeThumb(dataUrl) : undefined;
          setAttachments((prev) => [...prev, { name, path, preview }]);
        }).catch((e: Error) => notifyError(e.message));
      };
      reader.readAsDataURL(file);
    }
  };

  const copyMessage = (index: number, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedIndex(index);
      setTimeout(() => setCopiedIndex(null), 2000);
    }).catch(() => undefined);
  };
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // 是否"贴在底部":只有贴底(或刚发消息)才自动跟随输出;往上滑了就不强拉回去
  const stickRef = useRef(true);
  const runStartRef = useRef(0);
  // 进行中的会话归属哪条任务记录：流式输出始终写进它，切换视图也不会串
  const pendingRecordRef = useRef('');
  const [, tick] = useState(0);
  const [stopping, setStopping] = useState(false); // 点了停止、等进程真正结束的过渡

  // 运行中：本地（刚发起）或模块级（切走再回来仍为真）任一为真
  const recordRunning = !!activeId && (runningRecords.has(activeId) || planningRecords.has(activeId));
  const running = !!pendingSession || planning || recordRunning;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => tick((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, [running]);
  useEffect(() => {
    if (!running) setStopping(false); // 会话真正结束后复位
  }, [running]);

  // 耗时起点：优先本地 runStart，缺失时（切走再回来）取模块级登记的起点
  const elapsedStart = runStartRef.current > 0 ? runStartRef.current : activeId ? getRunStart(activeId) : 0;
  const elapsedText = running && elapsedStart > 0 ? fmtDuration(Date.now() - elapsedStart) : '';

  useEffect(() => {
    api.agents.list().then((list) => {
      setAgents(list);
      setAgentId((prev) => prev || (list[0]?.id ?? ''));
    }).catch((e: Error) => notifyError(e.message));
  }, []);

  const newTask = () => {
    setActiveTaskId('');
    setThread([]);
    setInput('');
    setWorkspace('');
    setFirstRun(false);
  };

  const selectRecord = (record: TaskRecord) => {
    setActiveTaskId(record.id);
    setThread(record.thread);
    setMode(record.mode);
    setAgentId(record.agentId);
    setWorkspace(record.workspace ?? '');
    setFirstRun(false);
  };

  // 改工作空间：更新状态，并存进当前任务记录（按记录隔离，不影响其他任务）
  const changeWorkspace = (dir: string) => {
    setWorkspace(dir);
    const id = getActiveTaskId();
    if (id) setTaskRecords((prev) => prev.map((r) => (r.id === id ? { ...r, workspace: dir } : r)));
  };

  // 侧栏的「新建任务/打开记录」信号：挂载时消费暂存项，挂载期间实时响应
  useEffect(() => {
    const apply = (id: string | null) => {
      if (!id) {
        newTask();
        return;
      }
      const record = getTaskRecords().find((r) => r.id === id);
      if (record) selectRecord(record);
    };
    // 有打开信号才处理：null=新建空白页（由「任务」导航点击触发 openTask(null)），
    // id=打开对应记录。无信号时什么都不做——避免 StrictMode 双次挂载时第二次把已选中的记录重置掉。
    const pending = consumePendingTask();
    if (pending !== undefined) apply(pending);
    const off = onOpenTask(apply);

    // 从「计划」开始一项：新建任务 + 预填文本与模式
    const applyDraft = (draft: { text: string; mode: AgentMode; agentId?: string }) => {
      newTask();
      setMode(draft.mode);
      if (draft.mode === 'work') setAgentId(AUTO_ID);
      else if (draft.agentId) setAgentId(draft.agentId);
      setInput(draft.text);
    };
    const pendingDraft = consumePendingDraft();
    if (pendingDraft) applyDraft(pendingDraft);
    const offDraft = onStartDraft(applyDraft);

    return () => {
      off();
      offDraft();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (stickRef.current) bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [thread]);

  // 切换记录时回到底部(并恢复跟随)
  useEffect(() => {
    stickRef.current = true;
    bottomRef.current?.scrollIntoView();
  }, [activeId]);

  // 注：线程不再用反应式 effect 回写记录——记录是唯一真相源，由发送(ensureRecord)、
  // 全局运行服务、work 拆解直接写入；本地 thread 只镜像它（见上方 mirror effect）。
  // mode/agentId 改动则在各自的处理器里显式落库（switchMode / agent 选择），
  // 避免重新挂载时本地默认值（chat）反向覆盖掉记录里的 work/goalId。

  useLiveEvents((event) => {
    if (event.type === 'agents.changed') {
      api.agents.list().then(setAgents).catch(() => undefined);
      return;
    }
    // 流式输出/元信息由全局运行服务写进记录（离开页面也不丢）；这里只维护本页本地状态
    if (!pendingSession || !('sessionId' in event) || event.sessionId !== pendingSession) return;
    if (event.type === 'message.delta') {
      setFirstRun(false);
    }
    if (event.type === 'session.end') {
      // 错误详情由全局服务写进对应记录（见 runService），这里不再设浮动 error，免得漂到新建任务页
      runStartRef.current = 0;
      pendingRecordRef.current = '';
      setPendingSession(null);
      setFirstRun(false);
    }
  });

  // 首条消息时落一条任务记录，默认名取消息前缀；此时标记首跑（过渡画面只展示这一次）
  // 创建/更新记录时与本地线程共用同一数组引用，跨窗口跟随逻辑才不会误判回拉；返回归属记录 id
  const ensureRecord = (text: string, initialThread: ThreadMessage[]): string => {
    if (activeId) {
      setTaskRecords((prev) => prev.map((r) => (r.id === activeId ? { ...r, thread: initialThread, updatedAt: Date.now() } : r)));
      return activeId;
    }
    const id = crypto.randomUUID();
    const name = text.replace(/\s+/g, ' ').slice(0, 24) || '未命名任务';
    setTaskRecords((prev) => [{ id, name, mode, agentId, thread: initialThread, updatedAt: Date.now() }, ...prev]);
    setActiveTaskId(id);
    setFirstRun(true);
    return id;
  };

  const switchMode = (key: AgentMode) => {
    setMode(key);
    // work 模式默认交给秘书分配；离开 work 模式时回退到具体 agent
    const nextAgent = key === 'work' ? AUTO_ID : agentId === AUTO_ID ? agents[0]?.id ?? '' : agentId;
    setAgentId(nextAgent);
    // 显式落库（已无反应式回写）：把 mode/agentId 存进当前记录
    const id = getActiveTaskId();
    if (id) setTaskRecords((prev) => prev.map((r) => (r.id === id ? { ...r, mode: key, agentId: nextAgent } : r)));
  };

  const send = async () => {
    const text = input.trim();
    if (!text || running) return;
    stickRef.current = true; // 自己发消息时回到底部并恢复跟随

    // 附件以本地路径拼进 prompt，由 agent 自行读取；图片在气泡顶部展示，其他文件列文件名
    const files = attachments;
    const fileBlock = files.length > 0
      ? `\n\n[附件文件]\n${files.map((a) => a.path).join('\n')}\n请先读取上述附件文件作为上下文再处理。`
      : '';
    const images = files.map((a) => a.preview).filter((p): p is string => Boolean(p));
    const otherNames = files.filter((a) => !a.preview).map((a) => a.name);
    const shownText = otherNames.length > 0 ? `${text}\n[附件] ${otherNames.join('、')}` : text;
    const userMessage: ThreadMessage = { role: 'user', text: shownText, ...(images.length > 0 ? { images } : {}) };
    const newThread = [...thread, userMessage];
    const owner = ensureRecord(text, newThread);
    pendingRecordRef.current = owner;
    // 把当前工作空间存进这条记录（新建任务选了工作空间但记录此时才创建，需在这里落库）
    if (owner && workspace) setTaskRecords((prev) => prev.map((r) => (r.id === owner ? { ...r, workspace } : r)));
    setAttachments([]);

    // 写入归属记录（切换视图也不串）；仍停留在该记录时同步本地视图
    const appendToOwner = (build: (prev: ThreadMessage[]) => ThreadMessage[]) => {
      setTaskRecords((prev) =>
        prev.map((r) => {
          if (r.id !== owner) return r;
          const merged = build(r.thread);
          if (getActiveTaskId() === owner) setThread(merged);
          return { ...r, thread: merged, updatedAt: Date.now() };
        }),
      );
    };

    // 自动分配：秘书拆解目标并派发，结果在看板呈现
    if (mode === 'work' && agentId === AUTO_ID) {
      setThread(newThread);
      setInput('');
      setPlanning(true);
      setRecordPlanning(owner, true);
      runStartRef.current = Date.now();
      try {
        const result = await api.brain.plan(`${text}${fileBlock}`, true, workspace.trim() || undefined);
        // 记录绑定 goalId → 该记录渲染为专属看板
        if (owner && result.goalId) {
          setTaskRecords((prev) => prev.map((r) => (r.id === owner ? { ...r, goalId: result.goalId } : r)));
        }
        appendToOwner((prev) => [
          ...prev,
          { role: 'agent', text: `已拆解为 ${result.tasks.length} 个任务，自动派发 ${result.dispatched} 个。` },
          { role: 'meta', text: `规划完成 · 用时 ${fmtDuration(Date.now() - runStartRef.current)}` },
        ]);
      } catch (e) {
        notifyError((e as Error).message);
      } finally {
        runStartRef.current = 0;
        pendingRecordRef.current = '';
        setPlanning(false);
        setRecordPlanning(owner, false);
        setFirstRun(false);
      }
      return;
    }

    if (!agentId) return;
    // 续接同一记录的 CLI 会话(claude --resume / codex resume):有它就发原始指令,
    // 上下文(含读过的文件)由 CLI 自管,行为对齐 Claude Code。没有(首轮/老记录)再退回拼历史。
    const resumeId = getTaskRecords().find((r) => r.id === owner)?.resumeId;
    let prompt = text;
    // 没有原生会话可续(首轮 / 老记录 / 刚交接给新成员)但有历史时:把最近对话拼进开头,
    // 让新成员/新会话带着上下文继续(交接式切换、chat 续聊都走这条)。
    if (!resumeId && thread.length > 0) {
      const history = thread
        .filter((m) => m.role !== 'meta')
        .slice(-HISTORY_TURNS)
        .map((m) => `${m.role === 'user' ? '用户' : '你'}：${m.text}`)
        .join('\n');
      prompt = `以下是此前的对话记录（请基于此继续,不要重头来过）：\n${history}\n\n用户最新消息：${text}`;
    }
    setThread(newThread);
    setInput('');
    try {
      const dir = mode !== 'chat' ? workspace.trim() : '';
      runStartRef.current = Date.now();
      const session = await api.agents.run(agentId, `${prompt}${fileBlock}`, mode, dir || undefined, permission, resumeId, files.map((a) => a.path));
      setPendingSession(session.id);
      // 记录 sessionId（最新）+ 累加进 sessionIds，供刘海定位记录并按任务去重
      const owner = pendingRecordRef.current;
      if (owner) {
        setTaskRecords((prev) =>
          prev.map((r) =>
            r.id === owner
              ? { ...r, sessionId: session.id, sessionIds: [...new Set([...(r.sessionIds ?? []), session.id])] }
              : r,
          ),
        );
        // 登记给全局运行服务：流式输出与运行状态由它统一维护，离开页面也不丢
        registerRun(session.id, owner);
      }
    } catch (e) {
      runStartRef.current = 0;
      notifyError((e as Error).message);
    }
  };

  const auto = agentId === AUTO_ID;
  // 空输入建议:轮换显示一条幽灵建议(走 placeholder),按 Tab 采用
  const [sugIdx, setSugIdx] = useState(0);
  const sugList = SUGGESTIONS[mode] ?? [];
  const showSug = !input.trim() && !running && !auto && sugList.length > 0;
  const suggestion = showSug ? (sugList[sugIdx % sugList.length] ?? '') : '';
  useEffect(() => {
    if (!showSug) return;
    const t = setInterval(() => setSugIdx((n) => n + 1), 4500);
    return () => clearInterval(t);
  }, [showSug, mode]);
  const agent = agents.find((a) => a.id === agentId);
  // 秘书本人：自动分配项显示真实名字；work 模式成员列表里排除它避免重复
  const brain = agents.find((a) => a.role === 'brain');
  const brainName = brain?.name ?? '秘书';
  const selectableAgents = mode === 'work' ? agents.filter((a) => a.role !== 'brain') : agents;
  const activeMode = MODES.find((m) => m.key === mode);
  // 过渡画面：新建任务首条消息时展示；规划中的记录提到模块级，切走再回来仍显示"规划中"
  const viewingOwner = activeId === pendingRecordRef.current;
  const recordPlanning = !!activeId && planningRecords.has(activeId);
  // 该记录待用户决议的工具授权(ask 模式)
  const pendingPerms = usePendingPermissions(activeId);
  // 成员当前的工具活动(读文件/检索/执行…):有它说明已经在干活,不是"准备中"
  const activity = useRecordActivity(activeId);
  // 全屏过渡只在"还没有过任何回复、也还没开始动手"时展示（新任务首轮）；
  // 一旦有待授权或工具活动,就停在对话视图(用行内指示+进度),否则会一直卡在"正在准备执行"。
  const hasReply = thread.some((m) => m.role === 'agent');
  const preparing =
    !hasReply &&
    pendingPerms.length === 0 &&
    !activity &&
    (recordPlanning || (firstRun && viewingOwner && ((!!pendingSession && thread[thread.length - 1]?.role === 'user') || planning)));
  // 区分"规划中（work，秘书拆解）"与"思考/准备中（chat/code）"：work 用秘书形象与"规划中"文案
  const showPlanning = planning || (recordPlanning && mode === 'work');
  const effectiveDir = workspace || agent?.workdir || '~';
  const dirName = effectiveDir.split('/').filter(Boolean).pop() ?? effectiveDir;

  // 打开系统目录选择器（访达）；非 Tauri 环境退化为手输
  const pickWorkspace = async () => {
    if ('__TAURI_INTERNALS__' in window) {
      try {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const dir = await open({ directory: true, title: '选择工作空间', defaultPath: workspace || agent?.workdir || undefined });
        if (typeof dir === 'string') changeWorkspace(dir);
      } catch (e) {
        notifyError((e as Error).message);
      }
      return;
    }
    const dir = window.prompt('输入工作空间路径', effectiveDir);
    if (dir != null && dir.trim()) changeWorkspace(dir.trim());
  };

  // 准备阶段整页只展示过渡画面，回复一到切回正常视图
  if (preparing) {
    return (
      <div style={{ maxWidth: 720, margin: '0 auto', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, paddingTop: 140 }}>
        {(showPlanning ? brain : agent) ? (
          <AvatarSprite agentId={(showPlanning ? brain : agent)!.id} size={110} state="thinking" />
        ) : (
          <span
            aria-hidden="true"
            style={{
              width: 88,
              height: 88,
              borderRadius: 22,
              background: 'var(--accent-soft)',
              color: 'var(--accent)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Icon paths={ICON_PATHS.sparkles} size={40} strokeWidth={1.5} />
          </span>
        )}
        <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: '-0.4px', marginTop: 8 }}>
          {showPlanning ? `${brainName} 规划中…` : mode === 'chat' ? '正在思考…' : '正在准备执行…'}
        </div>
        <div className="muted" style={{ fontSize: 13.5 }}>
          {showPlanning ? '正在拆解目标并指派给合适的成员。' : `${agent?.name ?? '成员'} 正在接手并进入工作状态。`}
        </div>
      </div>
    );
  }

  // work 目标记录：渲染为专属看板（只显示该目标的任务），而非聊天串
  const activeRecord = records.find((r) => r.id === activeId);
  if (activeRecord?.goalId) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <h1 className="page-title">{activeRecord.name}</h1>
        <p className="page-sub">work 目标 · 专属看板（秘书拆解的任务都在这里）</p>
        <GoalFlow goalId={activeRecord.goalId} />
        <KanbanPage goalId={activeRecord.goalId} />
      </div>
    );
  }

  // 仅当线程有内容、或正在看运行中会话所属的那条记录时才算"有内容"；
  // 否则（如任务运行时点「任务」切到新任务）应展示 hero 而非空白
  const hasContent = thread.length > 0 || (!!pendingSession && viewingOwner) || (planning && viewingOwner) || recordRunning;

  return (
    <div style={{ maxWidth: 720, margin: '0 auto', display: 'flex', flexDirection: 'column', height: 'calc(100vh - 56px)' }}>
      {/* 上方区域：空白任务展示 hero，有聊天记录后只展示聊天内容 */}
      <div
        ref={scrollRef}
        onScroll={() => {
          const el = scrollRef.current;
          if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}
      >
        {!hasContent ? (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 0 }}>
            {auto ? (
              brain ? (
                <AvatarSprite agentId={brain.id} size={96} />
              ) : (
                <span
                  aria-hidden="true"
                  style={{
                    width: 80,
                    height: 80,
                    borderRadius: 20,
                    background: 'var(--accent-soft)',
                    color: 'var(--accent)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Icon paths={ICON_PATHS.sparkles} size={36} strokeWidth={1.5} />
                </span>
              )
            ) : agent ? (
              <AvatarSprite agentId={agent.id} size={96} />
            ) : (
              <span
                aria-hidden="true"
                style={{
                  width: 80,
                  height: 80,
                  borderRadius: 20,
                  background: 'var(--accent-soft)',
                  color: 'var(--accent-hover)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 32,
                  fontWeight: 700,
                }}
              >
                {'i'}
              </span>
            )}
            <h1 style={{ fontSize: 26, fontWeight: 700, letterSpacing: '-0.5px', margin: '16px 0 22px' }}>
              {auto ? `${brainName} 帮你拆解分配` : `${agent?.name ?? 'iwork'}，我帮你`}
            </h1>
            <div style={{ display: 'flex', gap: 8 }}>
              {MODES.map((m) => (
                <button
                  key={m.key}
                  className={mode === m.key ? 'primary' : 'ghost'}
                  style={{ padding: '8px 18px', fontSize: 13.5 }}
                  onClick={() => switchMode(m.key)}
                >
                  <Icon paths={m.icon} size={15} />
                  {m.label}
                </button>
              ))}
            </div>
            <p className="muted" style={{ fontSize: 12.5, margin: '12px 0 0' }}>{activeMode?.hint}</p>
          </div>
        ) : (
          <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 10, padding: '8px 2px 16px' }}>
            {thread.map((message, index) =>
              message.role === 'meta' ? (
                <div key={index} className="muted" style={{ alignSelf: 'flex-start', display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                  {message.text}
                  {(() => {
                    // 完成行旁的复制按钮：复制它前面最近一条 agent 回复
                    const reply = thread.slice(0, index).reverse().find((m) => m.role === 'agent');
                    if (!reply) return null;
                    return (
                      <button
                        className="icon-btn"
                        style={{ width: 22, height: 22 }}
                        title={copiedIndex === index ? '已复制' : '复制回复内容'}
                        aria-label="复制回复内容"
                        onClick={() => copyMessage(index, reply.text)}
                      >
                        <Icon paths={copiedIndex === index ? ICON_PATHS.check : ICON_PATHS.copy} size={12} />
                      </button>
                    );
                  })()}
                </div>
              ) : (
                <MessageBubble key={index} message={message} />
              ),
            )}
            {(pendingSession && viewingOwner) || recordRunning ? (
              <div className="muted" style={{ fontSize: 12.5 }}>
                {agent?.name ?? '成员'} {activity || `正在${mode === 'chat' ? '思考' : '执行'}…`}{elapsedText ? ` ${elapsedText}` : ''}
              </div>
            ) : null}
            <div ref={bottomRef} />
          </div>
        )}
      </div>


      {/* 输入卡片：固定底部 */}
      <div
        className="panel"
        style={{ width: '100%', borderRadius: 16, padding: '14px 16px', flexShrink: 0, marginBottom: 4 }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          // 主窗已关闭 Tauri 原生拖放拦截（它会吞掉看板的 HTML5 拖拽），文件拖入统一走内容上传
          e.preventDefault();
          if (e.dataTransfer.files.length > 0) addFiles(e.dataTransfer.files);
        }}
      >
        <PermissionBar pending={pendingPerms} agentName={agent?.name ?? '成员'} />
        {attachments.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
            {attachments.map((file, index) => (
              <span
                key={`${file.path}-${index}`}
                className="chip"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0, padding: '4px 8px' }}
                title={file.path}
              >
                {file.preview ? (
                  <img src={file.preview} alt={file.name} style={{ width: 28, height: 28, borderRadius: 6, objectFit: 'cover' }} />
                ) : (
                  <Icon paths={ICON_PATHS.folder} size={13} />
                )}
                <span style={{ maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{file.name}</span>
                <button
                  className="icon-btn"
                  style={{ width: 18, height: 18 }}
                  aria-label={`移除附件 ${file.name}`}
                  onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== index))}
                >
                  <Icon paths={ICON_PATHS.x} size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          placeholder={
            suggestion
              ? `${suggestion}   （Tab 采用）`
              : auto
                ? `给 ${brainName} 一个目标，它会拆解任务并指派给合适的成员…`
                : `今天让 ${agent?.name ?? '成员'} 帮你做点什么？（可粘贴或拖入图片/文件）`
          }
          rows={hasContent ? 2 : 3}
          style={{ width: '100%', border: 'none', outline: 'none', boxShadow: 'none', background: 'transparent', padding: 0, resize: 'none', fontSize: 14 }}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onPaste={(e) => {
            if (e.clipboardData.files.length > 0) {
              e.preventDefault();
              addFiles(e.clipboardData.files);
              return;
            }
            const pasted = e.clipboardData.getData('text');
            if (looksLikeCode(pasted)) {
              e.preventDefault();
              const ta = e.currentTarget;
              const start = ta.selectionStart ?? input.length;
              const end = ta.selectionEnd ?? input.length;
              const fenced = `\`\`\`\n${pasted.replace(/\s+$/, '')}\n\`\`\`\n`;
              const next = input.slice(0, start) + fenced + input.slice(end);
              setInput(next);
              requestAnimationFrame(() => {
                ta.selectionStart = ta.selectionEnd = start + fenced.length;
              });
            }
          }}
          onKeyDown={(e) => {
            // 空输入按 Tab:采用当前建议(不插入制表符)
            if (e.key === 'Tab' && suggestion && !input.trim()) {
              e.preventDefault();
              setInput(suggestion);
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10 }}>
          <select
            value={agentId}
            onChange={(e) => {
              const nextId = e.target.value;
              setAgentId(nextId);
              // 进行中的对话里换人 = 交接:保留对话,清掉 resumeId(新成员开自己的会话),
              // 加一条交接标记;下一条消息会自动把此前对话作为上下文带给新成员(见 send 里的历史注入)。
              if (activeId && thread.length > 0) {
                const newName = agents.find((a) => a.id === nextId)?.name ?? '新成员';
                const tip: ThreadMessage = { role: 'meta', text: `已交接给 ${newName}，TA 将接手当前对话` };
                setThread((t) => [...t, tip]);
                setTaskRecords((prev) =>
                  prev.map((r) => (r.id === activeId ? { ...r, agentId: nextId, resumeId: undefined, thread: [...r.thread, tip], updatedAt: Date.now() } : r)),
                );
              } else {
                // 没有进行中的对话:只是选定开新任务用的成员
                setActiveTaskId('');
                setThread([]);
              }
            }}
          >
            {mode === 'work' && <option value={AUTO_ID}>自动分配（{brainName} 拆解）</option>}
            {selectableAgents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}（{a.backend}）
              </option>
            ))}
          </select>
          {!auto && (
            <select
              value={permission}
              aria-label="权限模式"
              title="本次的权限：安全编辑(工作区内写) / 确认执行(写/执行前逐次问你) / 只读规划 / 完全放开"
              onChange={(e) => setPermission(e.target.value as 'plan' | 'safe' | 'full' | 'ask')}
            >
              <option value="safe">安全编辑</option>
              <option value="ask">确认执行</option>
              <option value="plan">只读规划</option>
              <option value="full">完全放开</option>
            </select>
          )}
          {mode !== 'chat' && (
            <>
              <button
                className="ghost"
                style={
                  workspace
                    ? { maxWidth: 200, color: 'var(--accent-hover)', borderColor: 'var(--accent)', background: 'var(--accent-soft)' }
                    : { maxWidth: 200 }
                }
                title={
                  auto
                    ? workspace
                      ? `项目目录：${workspace}，拆解出的任务都在此执行；点击重新选择`
                      : '可选：指定整个目标的项目目录，拆解出的任务都会在此执行'
                    : workspace
                      ? `工作空间：${effectiveDir}，点击重新选择`
                      : `点击选择目录（不选则用成员默认：${effectiveDir}）`
                }
                onClick={() => void pickWorkspace()}
              >
                <Icon paths={ICON_PATHS.folder} size={14} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {workspace ? dirName : '选择工作空间'}
                </span>
              </button>
              {workspace && (
                <button className="icon-btn" aria-label="恢复成员默认目录" title="恢复成员默认目录" onClick={() => changeWorkspace('')}>
                  <Icon paths={ICON_PATHS.x} size={13} />
                </button>
              )}
            </>
          )}
          <span style={{ flex: 1 }} />
          {(() => {
            // 运行中且有可取消的会话 → 显示停止按钮，点了取消当前会话；否则正常发送
            const stopSid = pendingSession ?? (activeId ? records.find((r) => r.id === activeId)?.sessionId : undefined);
            return running && stopSid ? (
              <button
                className="primary"
                aria-label="停止"
                title={stopping ? '停止中…' : '停止当前任务'}
                disabled={stopping}
                style={{ width: 36, height: 36, borderRadius: 99, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                onClick={() => {
                  setStopping(true);
                  void api.sessions.cancel(stopSid).catch(() => setStopping(false));
                }}
              >
                <span style={{ width: 11, height: 11, borderRadius: 2, background: 'currentColor', display: 'block', opacity: stopping ? 0.5 : 1 }} />
              </button>
            ) : (
              <button
                className="primary"
                aria-label="发送"
                title="发送（Enter）"
                disabled={running || !input.trim()}
                style={{ width: 36, height: 36, borderRadius: 99, padding: 0 }}
                onClick={() => void send()}
              >
                <Icon paths={ICON_PATHS.arrowUp} size={16} strokeWidth={2.2} />
              </button>
            );
          })()}
        </div>
      </div>
    </div>
  );
}
