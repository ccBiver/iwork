import { useEffect, useRef, useState } from 'react';
import { api, clearAuthExpired, setAuthExpired, useAuthExpired, useDaemonConnected, useLiveEvents } from './lib/api.ts';
import { Icon, ICON_PATHS } from './lib/icons.tsx';
import { navigateTo, onNavigate } from './lib/nav.ts';
import { dismissGoal, dismissSession, openTask, relativeTime, setTaskRecords, useActiveTaskId, useTaskRecords } from './lib/taskRecords.ts';
import { feedRunEvent } from './lib/runService.ts';
import { dismissNotice, useNotice } from './lib/notify.ts';
import { openExternal } from './lib/openExternal.ts';
import { preloadAvatars } from './office/imageProc.ts';
import { applyTheme, readTheme, type Theme } from './lib/theme.ts';
import { invalidateAvatarCache } from './office/imageProc.ts';
import logoUrl from './assets/logo.png';
import { ActivityPage } from './pages/ActivityPage.tsx';
import { AgentsPage } from './pages/AgentsPage.tsx';
import { PlansPage } from './pages/PlansPage.tsx';
import { OfficePage } from './pages/OfficePage.tsx';
import { SessionsPage } from './pages/SessionsPage.tsx';
import { SkillsPage } from './pages/SkillsPage.tsx';
import { TaskPage } from './pages/TaskPage.tsx';
import { UsagePage } from './pages/UsagePage.tsx';

const MODE_ICONS: Record<string, readonly string[]> = {
  chat: ICON_PATHS.message,
  code: ICON_PATHS.code,
  work: ICON_PATHS.briefcase,
};

const PAGES = [
  {
    key: 'task',
    label: '任务',
    component: TaskPage,
    icon: ['m22 2-7 20-4-9-9-4z', 'M22 2 11 13'],
  },
  {
    key: 'plans',
    label: '计划',
    component: PlansPage,
    icon: ['M9 11l3 3L22 4', 'M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11'],
  },
  {
    key: 'office',
    label: '办公室',
    component: OfficePage,
    icon: ['M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18', 'M2 22h20', 'M9 6h.01', 'M15 6h.01', 'M9 10h.01', 'M15 10h.01', 'M9 14h.01', 'M15 14h.01', 'M10 22v-4h4v4'],
  },
  {
    key: 'agents',
    label: '团队',
    component: AgentsPage,
    icon: ['M12 8V4H8', 'M4 10a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z', 'M2 14h2', 'M20 14h2', 'M15 13v2', 'M9 13v2'],
  },
  {
    key: 'skills',
    label: '技能',
    component: SkillsPage,
    icon: ['M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z'],
  },
  {
    key: 'sessions',
    label: '会话',
    component: SessionsPage,
    icon: ['M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'],
  },
  {
    key: 'usage',
    label: '用量',
    component: UsagePage,
    icon: ['M3 3v16a2 2 0 0 0 2 2h16', 'M18 17V9', 'M13 17V5', 'M8 17v-3'],
  },
  {
    key: 'activity',
    label: '事件流',
    component: ActivityPage,
    icon: ['M13 2 3 14h9l-1 8 10-12h-9z'],
  },
] as const;

type PageKey = (typeof PAGES)[number]['key'];

const SUN_PATHS = [
  'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  'M12 2v2',
  'M12 20v2',
  'm4.93 4.93 1.41 1.41',
  'm17.66 17.66 1.41 1.41',
  'M2 12h2',
  'M20 12h2',
  'm6.34 17.66-1.41 1.41',
  'm19.07 4.93-1.41 1.41',
];
const MOON_PATHS = ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z'];

function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(readTheme);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const next: Theme = theme === 'dark' ? 'light' : 'dark';
  return (
    <button
      className="theme-toggle"
      title={next === 'dark' ? '切换到深色主题' : '切换到浅色主题'}
      aria-label={next === 'dark' ? '切换到深色主题' : '切换到浅色主题'}
      onClick={() => setTheme(next)}
    >
      <Icon paths={theme === 'dark' ? SUN_PATHS : MOON_PATHS} />
    </button>
  );
}

// 常驻事件桥：把流式输出写进任务记录、刷新形象缓存（系统通知已移除，状态由桌宠/刘海屏呈现）
function EventBridge() {
  useLiveEvents((event) => {
    // 全局运行服务：把 chat/code 会话的流式输出写进对应任务记录、维护运行状态。
    // 放在常驻组件里，离开任务页也不会丢输出（替代 TaskPage 自接流）。
    feedRunEvent(event);
    if (event.type === 'auth.required') {
      setAuthExpired(event.backend); // 成员因登录过期失败 → 顶部横幅提示重新登录
      return;
    }
    if (event.type === 'agents.changed') {
      preloadAvatars(); // 新增/变更 agent 后重新预热形象缓存
      return;
    }
    // 形象更新：清本窗口抠图缓存并升版本号，各处 AvatarSprite 自动重载
    if (event.type === 'avatar.updated') {
      invalidateAvatarCache(event.agentId);
      return;
    }
    // 系统通知已移除：会话状态由桌宠/刘海屏 HUD 呈现，无需再弹系统横幅
  });
  return null;
}

function initialPage(): PageKey {
  const wanted = new URLSearchParams(location.search).get('page');
  return PAGES.some((p) => p.key === wanted) ? (wanted as PageKey) : 'task';
}

// 侧栏的任务记录分组：可折叠，支持重命名/删除，点击打开对应任务
function TaskRecordList({ page, onOpen }: { page: PageKey; onOpen: (id: string) => void }) {
  const records = useTaskRecords();
  const activeId = useActiveTaskId();
  const [open, setOpen] = useState(true);
  const [editingId, setEditingId] = useState('');
  const [editName, setEditName] = useState('');

  if (records.length === 0) return null;

  const commitRename = () => {
    const name = editName.trim();
    if (name) setTaskRecords((prev) => prev.map((r) => (r.id === editingId ? { ...r, name } : r)));
    setEditingId('');
  };

  return (
    <>
      <button className="side-section-head" onClick={() => setOpen((o) => !o)}>
        任务（{records.length}）
        <Icon paths={open ? ICON_PATHS.chevronDown : ICON_PATHS.chevronRight} size={12} />
      </button>
      {open && (
        <div className="sidebar-scroll">
        {records.map((record) => (
          <div
            key={record.id}
            className={`nav-item task-row ${page === 'task' && activeId === record.id ? 'active' : ''}`}
            onClick={() => onOpen(record.id)}
          >
            {editingId === record.id ? (
              <input
                autoFocus
                value={editName}
                style={{ flex: 1, minWidth: 0, fontSize: 12, padding: '1px 6px' }}
                onChange={(e) => setEditName(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitRename();
                  if (e.key === 'Escape') setEditingId('');
                }}
              />
            ) : (
              <span style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 7, overflow: 'hidden' }}>
                {(() => {
                  // 有 goalId 一定是 work 目标，图标以此为准（自愈老数据里被写坏的 mode）
                  const iconMode = record.goalId ? 'work' : record.mode;
                  return (
                    <span className={`mode-icon ${iconMode}`} title={`${iconMode} 模式`} style={{ flexShrink: 0, display: 'inline-flex' }}>
                      <Icon paths={[...(MODE_ICONS[iconMode] ?? ICON_PATHS.message)]} size={13} />
                    </span>
                  );
                })()}
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {record.name}
                </span>
              </span>
            )}
            <span className="row-time">{relativeTime(record.updatedAt)}</span>
            <span className="row-actions">
              <button
                className="icon-btn"
                style={{ width: 20, height: 20 }}
                title="重命名"
                aria-label="重命名任务"
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingId(record.id);
                  setEditName(record.name);
                }}
              >
                <Icon paths={ICON_PATHS.pencil} size={11} />
              </button>
              <button
                className="icon-btn danger"
                style={{ width: 20, height: 20 }}
                title="删除记录"
                aria-label="删除任务记录"
                onClick={(e) => {
                  e.stopPropagation();
                  // 把该任务名下全部会话加入墓碑表，让刘海彻底隐藏（不只是最新那个）
                  for (const sid of record.sessionIds ?? (record.sessionId ? [record.sessionId] : [])) {
                    dismissSession(sid);
                  }
                  // work 目标：按 goalId 整组打墓碑，刘海的汇总行同步消失
                  if (record.goalId) dismissGoal(record.goalId);
                  setTaskRecords((prev) => prev.filter((r) => r.id !== record.id));
                  // 删的是当前打开的记录 → 重置回新任务空页，不再停留在已删除的任务上
                  if (activeId === record.id) openTask(null);
                }}
              >
                <Icon paths={ICON_PATHS.trash} size={11} />
              </button>
            </span>
          </div>
        ))}
        </div>
      )}
    </>
  );
}

// 全局错误弹窗：运行出错、发送失败等统一在这里弹出，不再塞进页面
function NoticeDialog() {
  const notice = useNotice();
  if (!notice) return null;
  return (
    <div
      onClick={dismissNotice}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 2000,
        background: 'rgba(0,0,0,0.45)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(520px, 90vw)',
          maxHeight: '70vh',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--surface-1)',
          border: '1px solid var(--hairline-strong)',
          borderRadius: 'var(--radius)',
          boxShadow: 'var(--shadow-pop)',
          overflow: 'hidden',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '14px 18px', borderBottom: '1px solid var(--hairline)' }}>
          <span style={{ width: 8, height: 8, borderRadius: 99, background: 'var(--danger)', flexShrink: 0 }} />
          <span style={{ fontWeight: 600, fontSize: 14, color: 'var(--ink)' }}>{notice.title}</span>
        </div>
        <div
          style={{
            padding: '14px 18px',
            overflowY: 'auto',
            fontSize: 12.5,
            lineHeight: 1.6,
            color: 'var(--ink-muted)',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          }}
        >
          {notice.detail}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '12px 16px', borderTop: '1px solid var(--hairline)' }}>
          <button className="primary" style={{ padding: '7px 18px' }} onClick={dismissNotice}>
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}

// 后台服务断线提示:WS 断开超过 3s 才显示(避免 daemon 重启的短暂抖动闪烁),
// 重连成功立即消失。supervisor 会自动重启 daemon,这里只是告知用户"正在恢复"。
function DaemonBanner() {
  const connected = useDaemonConnected();
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (connected) {
      setShow(false);
      return;
    }
    const t = setTimeout(() => setShow(true), 3_000);
    return () => clearTimeout(t);
  }, [connected]);
  if (!show) return null;
  return (
    <div className="cli-banner">
      <span>与后台服务的连接已断开，正在自动重连…若长时间未恢复，请重启 iwork。</span>
    </div>
  );
}

// 浏览器登录弹窗:拉起 CLI 登录、开浏览器、(claude)粘回授权码、轮询完成
function LoginModal({ backend, onClose }: { backend: 'claude' | 'codex'; onClose: (ok: boolean) => void }) {
  const [phase, setPhase] = useState<'starting' | 'await' | 'done' | 'error'>('starting');
  const [url, setUrl] = useState('');
  const [err, setErr] = useState('');
  const name = backend === 'claude' ? 'Claude' : 'Codex';
  // StrictMode 在 dev 下会双跑 effect。若不防,会起两个 claude auth login(开两个授权页、
  // 抢同一个 localhost 回调端口),且第一个被假卸载取消 → 浏览器授权常落到死进程上一直等待。
  const startedRef = useRef(false);
  const aliveRef = useRef(true);
  const idRef = useRef('');

  // 真正关闭(取消/完成):停轮询并取消后端登录进程;不在 effect cleanup 里做,免被 StrictMode 误杀
  const close = (ok: boolean) => {
    aliveRef.current = false;
    if (!ok && idRef.current) void api.auth.loginCancel(idRef.current).catch(() => undefined);
    onClose(ok);
  };

  useEffect(() => {
    if (startedRef.current) return; // StrictMode 第二次 mount:不重复发起登录
    startedRef.current = true;
    (async () => {
      try {
        const started = await api.auth.loginStart(backend);
        if (!aliveRef.current) return;
        idRef.current = started.loginId;
        setUrl(started.url);
        setPhase('await');
        // 不主动开浏览器:claude/codex login 自己会开。下面"打开登录页"按钮仅作没开成功时的兜底。
        const poll = async () => {
          if (!aliveRef.current) return;
          const s = await api.auth.loginState(started.loginId).catch(() => null);
          if (!aliveRef.current) return;
          if (s?.state === 'done') {
            setPhase('done');
            setTimeout(() => close(true), 800);
            return;
          }
          if (s?.state === 'error') {
            setErr(s.message || '登录失败');
            setPhase('error');
            return;
          }
          setTimeout(poll, 1500);
        };
        setTimeout(poll, 1500);
      } catch (e) {
        if (aliveRef.current) {
          setErr((e as Error).message);
          setPhase('error');
        }
      }
    })();
    // 故意不返回 cleanup:关闭统一走 close()
  }, [backend]);

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 2100, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      <div style={{ width: 'min(460px, 90vw)', background: 'var(--surface-1)', border: '1px solid var(--hairline-strong)', borderRadius: 'var(--radius)', boxShadow: 'var(--shadow-pop)', overflow: 'hidden' }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--hairline)', fontWeight: 600, fontSize: 14 }}>登录 {name}</div>
        <div style={{ padding: '16px 18px', fontSize: 13, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {phase === 'starting' && <div className="muted">正在拉起登录…</div>}
          {phase === 'await' && (
            <>
              <div>已在浏览器打开 {name} 登录页{url ? '' : '（若没弹出请点下方按钮）'}。在浏览器完成授权后会自动登录,稍候…</div>
              {url && (
                <button className="ghost" onClick={() => void openExternal(url)} style={{ alignSelf: 'flex-start' }}>
                  没打开？打开登录页
                </button>
              )}
              <div className="muted" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ width: 12, height: 12, border: '2px solid var(--hairline-strong)', borderTopColor: 'var(--accent)', borderRadius: 99, display: 'inline-block', animation: 'spin 0.8s linear infinite' }} />
                等待授权完成…
              </div>
            </>
          )}
          {phase === 'done' && <div style={{ color: 'var(--accent-hover)' }}>✓ 登录成功</div>}
          {phase === 'error' && <div style={{ color: 'var(--danger)' }}>登录失败:{err}</div>}
        </div>
        <div style={{ padding: '12px 18px', borderTop: '1px solid var(--hairline)', display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="ghost" onClick={() => close(phase === 'done')}>
            {phase === 'done' ? '关闭' : '取消'}
          </button>
        </div>
      </div>
    </div>
  );
}

// 登录过期提示:成员任务因 CLI 未登录/登录过期失败时显示,点"登录"走浏览器一键登录
function AuthBanner() {
  const expired = useAuthExpired();
  const [loginBackend, setLoginBackend] = useState<'claude' | 'codex' | null>(null);
  // 主动探测在 App 顶层做(已按"成员用到的后端"过滤),这里只负责渲染与登录交互
  if (expired.length === 0 && !loginBackend) return null;
  const label = expired.map((b) => (b === 'claude' ? 'Claude' : 'Codex')).join(' / ');
  return (
    <>
      {expired.length > 0 && (
        <div className="cli-banner">
          <span>
            <b>{label}</b> 登录已过期或未登录——用到该后端的成员无法执行任务。
          </span>
          <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
            {expired.map((b) => (
              <button key={b} className="primary" onClick={() => setLoginBackend(b)}>
                登录 {b === 'claude' ? 'Claude' : 'Codex'}
              </button>
            ))}
          </div>
        </div>
      )}
      {loginBackend && (
        <LoginModal
          key={loginBackend}
          backend={loginBackend}
          onClose={(ok) => {
            if (ok) clearAuthExpired(loginBackend);
            setLoginBackend(null);
          }}
        />
      )}
    </>
  );
}

export function App() {
  const [page, setPage] = useState<PageKey>(initialPage);
  const activeTaskId = useActiveTaskId();
  const Current = PAGES.find((p) => p.key === page)?.component ?? TaskPage;
  const [missingClis, setMissingClis] = useState<string[]>([]);
  const [cliNoticeDismissed, setCliNoticeDismissed] = useState(false);

  // 启动检测 CLI + 登录态:只在"确实有成员用到该后端"时才提示,避免不用的后端也一直报
  useEffect(() => {
    Promise.all([api.env.cli(), api.agents.list()])
      .then(async ([cli, agents]) => {
        const used = new Set(agents.map((a) => a.backend));
        const missing: string[] = [];
        if (used.has('claude') && !cli.claude) missing.push('claude');
        if (used.has('codex') && !cli.codex) missing.push('codex');
        setMissingClis(missing);
        // 已装且被用到的后端,主动查登录态:未登录就提前提示,已登录则清掉历史误标
        const auth = await api.auth.status().catch(() => null);
        if (auth) {
          for (const b of ['claude', 'codex'] as const) {
            if (used.has(b) && cli[b]) auth[b] ? clearAuthExpired(b) : setAuthExpired(b);
          }
        }
      })
      .catch(() => undefined);
  }, []);

  // 跨页导航信号（如看板卡片 → 会话回放）
  useEffect(() => {
    return onNavigate((target) => {
      if (PAGES.some((p) => p.key === target)) setPage(target as PageKey);
    });
  }, []);

  // 刘海点击会话：聚焦主窗后优先定位到对应任务记录，没有则回落会话页
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return;
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/event').then(({ listen }) =>
      listen<string>('open-session', (e) => {
        // 刘海侧已解析：task:<记录id> → 任务记录；page:<页面> → 切页；否则会话页
        if (e.payload.startsWith('task:')) {
          setPage('task');
          openTask(e.payload.slice(5));
        } else if (e.payload.startsWith('page:')) {
          setPage(e.payload.slice(5) as PageKey);
        } else {
          setPage('sessions');
          navigateTo('sessions', e.payload.replace(/^session:/, ''));
        }
      }).then((fn) => {
        unlisten = fn;
      }),
    );
    return () => unlisten?.();
  }, []);

  return (
    <>
      <EventBridge />
      <NoticeDialog />
      <aside className="sidebar">
        <div className="logo">
          <img src={logoUrl} alt="iwork" style={{ height: 34, display: 'block' }} />
        </div>
        <nav className="sidebar-nav">
          {PAGES.map((p) => (
            <button
              key={p.key}
              // 打开了某条任务记录时高亮记录行，「任务」菜单本身不再同时高亮
              className={`nav-item ${page === p.key && !(p.key === 'task' && activeTaskId) ? 'active' : ''}`}
              onClick={() => {
                setPage(p.key);
                // 点「任务」总是开一个全新会话
                if (p.key === 'task') openTask(null);
              }}
            >
              <Icon paths={[...p.icon]} />
              {p.label}
            </button>
          ))}
        </nav>
        <TaskRecordList
          page={page}
          onOpen={(id) => {
            setPage('task');
            openTask(id);
          }}
        />
        <div className="sidebar-footer">
          <span className="muted" style={{ fontSize: 11.5, paddingLeft: 8 }}>iwork v0.1</span>
          <ThemeToggle />
        </div>
      </aside>
      <main className="main">
        <AuthBanner />
        <DaemonBanner />
        {missingClis.length > 0 && !cliNoticeDismissed && (
          <div className="cli-banner">
            <span>
              未检测到 <b>{missingClis.join(' / ')}</b> CLI——用到该后端的成员无法运行任务。请先安装并登录对应命令行工具(装好后重启 iwork)。
            </span>
            <button className="ghost" style={{ flexShrink: 0 }} onClick={() => setCliNoticeDismissed(true)}>
              知道了
            </button>
          </div>
        )}
        <Current />
      </main>
    </>
  );
}
