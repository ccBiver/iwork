import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Agent, AgentMode, IworkEvent, Session } from '@iwork/shared';
import type { EventBus } from './bus.ts';
import { nowIso } from './db.ts';
import { createWorktree, isGitRepo } from './git.ts';
import { claudeAdapter } from './adapters/claude.ts';
import { codexAdapter } from './adapters/codex.ts';
import type { AgentAdapter, PermissionLevel, RunHandle } from './adapters/types.ts';
import type { PermissionBroker } from './permission.ts';
import { computeCostUsd } from './pricing.ts';
import { getAgent, setAgentStatus } from './store/agents.ts';
import { getBudget, getPricing } from './store/settings.ts';
import { composeSkillsText } from './store/skills.ts';
import { updateTask } from './store/tasks.ts';
import { getSession } from './store/sessions.ts';
import { recordUsage, todayCost } from './store/usage.ts';

const adapters: Record<Agent['backend'], AgentAdapter> = {
  claude: claudeAdapter,
  codex: codexAdapter,
};

interface ActiveRun {
  handle: RunHandle;
  baseDir: string;
}

export class Runner {
  private readonly active = new Map<string, ActiveRun>();
  // 被用户主动取消的会话 id：用于在 session.end 时把状态纠正为 cancelled（区分真出错）
  private readonly cancelling = new Set<string>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly bus: EventBus,
    private readonly skillsDir: string,
    private readonly worktreesDir: string,
    private readonly broker?: PermissionBroker,
    // ask 模式权限桥的启动方式(由 index.ts 按 dev/SEA 计算并注入)
    private readonly askBridge?: { command: string; args: string[]; port: number },
  ) {}

  // 同一仓库已有进行中的会话时，为新会话开独立 worktree，避免并发互踩
  private resolveWorkdir(mode: AgentMode, baseDir: string, sessionId: string): string {
    if (mode === 'chat') return baseDir;
    const conflict = [...this.active.values()].some((run) => run.baseDir === baseDir);
    if (!conflict || !isGitRepo(baseDir)) return baseDir;
    const shortId = sessionId.slice(0, 8);
    const dest = path.join(this.worktreesDir, shortId);
    return createWorktree(baseDir, dest, `iwork/${shortId}`) ? dest : baseDir;
  }

  // 预算熔断：当日累计成本达到上限即拒绝新会话
  private assertBudget(): void {
    const limit = getBudget(this.db);
    if (limit <= 0) return;
    const spent = todayCost(this.db);
    if (spent >= limit) {
      throw new Error(`预算熔断：今日成本 $${spent.toFixed(2)} 已达上限 $${limit}（用量页可调整）`);
    }
  }

  startRun(
    agent: Agent,
    prompt: string,
    mode: AgentMode,
    taskId: string | null,
    workdir?: string | null,
    permission?: PermissionLevel,
    internal = false,
    resumeId?: string,
    extraDirs?: string[],
  ): Session {
    this.assertBudget();
    const sessionId = randomUUID();
    // 按次指定的工作空间优先于 agent 默认目录；支持 ~ 展开
    const override = workdir?.trim() ? workdir.trim().replace(/^~(?=\/|$)/, os.homedir()) : '';
    const baseDir = override || agent.workdir || os.homedir();
    const session: Session = {
      id: sessionId,
      agentId: agent.id,
      mode,
      prompt,
      status: 'running',
      taskId,
      workdir: this.resolveWorkdir(mode, baseDir, sessionId),
      startedAt: nowIso(),
      endedAt: null,
      internal,
    };
    this.db
      .prepare(
        `INSERT INTO sessions (id, agent_id, mode, prompt, status, task_id, workdir, started_at, ended_at, internal)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.id,
        session.agentId,
        session.mode,
        session.prompt,
        session.status,
        session.taskId,
        session.workdir,
        session.startedAt,
        null,
        internal ? 1 : 0,
      );

    this.bus.publish({ type: 'session.start', sessionId: session.id, agentId: agent.id, mode, prompt, at: session.startedAt });
    this.setStatus(agent.id, 'thinking');

    const onEvent = (incoming: IworkEvent) => {
      const event: IworkEvent =
        incoming.type === 'usage' && incoming.costUsd === null
          ? {
              ...incoming,
              costUsd: computeCostUsd(getPricing(this.db), incoming.model, incoming.inputTokens, incoming.outputTokens),
            }
          : incoming;
      if (event.type === 'usage') {
        recordUsage(this.db, event);
      } else if (event.type === 'tool.call') {
        this.setStatus(agent.id, 'working');
      } else if (event.type === 'session.end') {
        // 用户主动取消：进程被杀通常以 error 结束，这里纠正为 cancelled（区分真出错）
        const status = this.cancelling.has(event.sessionId) ? 'cancelled' : event.status;
        this.cancelling.delete(event.sessionId);
        this.db
          .prepare('UPDATE sessions SET status = ?, ended_at = ? WHERE id = ?')
          .run(status, event.at, event.sessionId);
        this.active.delete(event.sessionId);
        // 清掉该会话所有挂起的授权请求与 always 记忆,避免泄漏到下一次
        this.broker?.clearSession(event.sessionId);
        // 出错时短暂显示"出错"脸,几秒后自动回 idle——否则桌宠会一直顶着出错脸不复位。
        // 期间若有新会话开始(状态变 thinking/working),则不覆盖。
        if (status === 'error') {
          this.setStatus(agent.id, 'error');
          const aid = agent.id;
          setTimeout(() => {
            if (getAgent(this.db, aid)?.status === 'error') this.setStatus(aid, 'idle');
          }, 6_000).unref?.();
        } else {
          this.setStatus(agent.id, 'idle');
        }
        if (session.taskId && status === 'done') {
          const task = updateTask(this.db, session.taskId, { status: 'review' });
          if (task) this.bus.publish({ type: 'task.updated', taskId: task.id, status: task.status, at: task.updatedAt });
        } else if (session.taskId && status === 'error') {
          // 执行失败：退回待办并记录原因，卡片可直接重新派发（否则会卡死在"进行中"）
          const reason = (event.summary || '执行失败').slice(0, 200);
          const task = updateTask(this.db, session.taskId, { status: 'todo', feedback: `执行失败：${reason}` });
          if (task) this.bus.publish({ type: 'task.updated', taskId: task.id, status: task.status, at: task.updatedAt });
        }
        // 取消的任务由取消接口负责退回待办，这里不另写 feedback
        this.bus.publish({ ...event, status });
        return;
      }
      this.bus.publish(event);
    };

    // 身份前言：名字/职务/团队注入运行时人格，让 agent 知道"自己是谁"（职务不只是派工标签）
    const identity = [
      `你是「${agent.name}」`,
      agent.title ? `职务：${agent.title}` : '',
      agent.teams.length > 0 ? `所属团队：${agent.teams.join('、')}` : '',
    ]
      .filter(Boolean)
      .join('，');
    // 全局默认：始终用简体中文回复(代码/专有名词保留原文),不依赖各 agent 的人设或技能
    const langRule = '\n无论用户使用何种语言提问，都始终用简体中文回复（代码、命令、专有名词可保留原文）。';
    // 前台对话(chat/code,用户在场)：遇到重大/不可逆的分叉先停下来问,不要自作主张。
    // 后台(work 派发、内部会话)没人即时应答,不能停——故仅前台注入此规则。
    const foreground = !internal && (mode === 'chat' || mode === 'code');
    const decisionRule = foreground
      ? '\n遇到重大或不可逆的方向选择（如多个实现/架构方案二选一、要删改大量文件、选择会显著影响后续的路线）时，先停下来：简要列出可选项和你的推荐，然后结束本轮、等用户拍板，不要默认替用户做决定再往下做。次要/可逆的小决策可自行合理决定并说明理由，不必每步都问。'
      : '';
    const persona = `${identity}。${langRule}${decisionRule}${agent.systemPrompt ? `\n${agent.systemPrompt}` : ''}`;

    const skillsText = agent.skills.length > 0 ? composeSkillsText(this.skillsDir, agent.skills) : '';
    const effectiveAgent = agent.backend === 'claude' ? { ...agent, systemPrompt: `${persona}${skillsText}` } : agent;
    const effectiveSession =
      agent.backend === 'codex'
        ? {
            ...session,
            prompt: `${persona}${skillsText ? `\n请先掌握以下技能再执行任务。${skillsText}` : ''}\n\n---\n\n${session.prompt}`,
          }
        : session;

    const adapter = adapters[agent.backend];
    // ask 模式仅对 claude、非内部会话生效:codex 走沙箱档位,内部(秘书规划等)不打扰用户
    const askPermission =
      permission === 'ask' && agent.backend === 'claude' && !internal && this.broker && this.askBridge
        ? this.askBridge
        : undefined;
    const handle = adapter.run({ session: effectiveSession, agent: effectiveAgent, cwd: session.workdir, permission, resumeId: resumeId || undefined, extraDirs: extraDirs && extraDirs.length > 0 ? extraDirs : undefined, askPermission, onEvent });
    this.active.set(session.id, { handle, baseDir });
    return session;
  }

  cancel(sessionId: string): boolean {
    const run = this.active.get(sessionId);
    if (run) {
      this.cancelling.add(sessionId);
      run.handle.cancel();
      return true;
    }
    // 本 daemon 不持有该会话(多半是上次 daemon 重启遗留的孤儿):无法杀进程,但仍要收尾 +
    // 广播 session.end,让前端从"执行中"解卡。后台残留进程(若有)由用户自行清理。
    const sess = getSession(this.db, sessionId);
    if (!sess) return false;
    if (sess.status === 'running') {
      this.db.prepare('UPDATE sessions SET status = ?, ended_at = ? WHERE id = ?').run('cancelled', nowIso(), sessionId);
    }
    this.bus.publish({ type: 'session.end', sessionId, agentId: sess.agentId, status: 'cancelled', summary: '', at: nowIso() });
    this.setStatus(sess.agentId, 'idle');
    return true;
  }

  private setStatus(agentId: string, status: Parameters<typeof setAgentStatus>[2]): void {
    setAgentStatus(this.db, agentId, status);
    this.bus.publish({ type: 'agent.status', agentId, status, at: nowIso() });
  }
}
