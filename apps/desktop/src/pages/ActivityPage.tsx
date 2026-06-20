import { useEffect, useState } from 'react';
import type { Agent, IworkEvent } from '@iwork/shared';
import { api, useLiveEvents } from '../lib/api.ts';

function describe(event: IworkEvent, agentName: (id: string) => string): string {
  switch (event.type) {
    case 'session.start':
      return `${agentName(event.agentId)} 开始 ${event.mode} 会话：${event.prompt.slice(0, 120)}`;
    case 'message.delta':
      return `${agentName(event.agentId)}：${event.text.slice(0, 300)}`;
    case 'tool.call':
      return `${agentName(event.agentId)} 调用 ${event.tool} ${event.detail.slice(0, 120)}`;
    case 'tool.result':
      return `${agentName(event.agentId)} 的 ${event.tool} ${event.ok ? '成功' : '失败'}`;
    case 'usage':
      return `${agentName(event.agentId)} 消耗 ${event.inputTokens}↑ / ${event.outputTokens}↓ tokens${event.costUsd ? `，$${event.costUsd.toFixed(4)}` : ''}`;
    case 'agent.status':
      return `${agentName(event.agentId)} 状态 → ${event.status}`;
    case 'task.updated':
      return `任务 ${event.taskId.slice(0, 8)} → ${event.status}`;
    case 'session.end':
      return `${agentName(event.agentId)} 会话结束（${event.status}）${event.summary ? `：${event.summary.slice(0, 200)}` : ''}`;
    case 'session.meta':
      return `${agentName(event.agentId)} 会话 id ${event.cliSessionId.slice(0, 8)}（用于续接）`;
    case 'agents.changed':
      return '成员名单已更新';
    case 'avatar.updated':
      return `${agentName(event.agentId)} 的形象已更新`;
    case 'permission.request':
      return `${agentName(event.agentId)} 申请使用 ${event.tool}${event.summary ? `：${event.summary.slice(0, 120)}` : ''}`;
    case 'permission.resolved':
      return `授权请求 ${event.id.slice(0, 8)} → ${event.behavior === 'allow' ? '已允许' : '已拒绝'}`;
    case 'auth.required':
      return `${event.backend === 'claude' ? 'Claude' : 'Codex'} 登录已过期/未登录`;
  }
}

export function ActivityPage() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const events = useLiveEvents();

  useEffect(() => {
    api.agents.list().then(setAgents).catch(() => undefined);
  }, []);

  const agentName = (id: string) => {
    const agent = agents.find((a) => a.id === id);
    return agent ? agent.name : id.slice(0, 8);
  };

  return (
    <>
      <h1 className="page-title">事件流</h1>
      <p className="page-sub">统一事件协议的实时视图——像素办公室和桌宠将来消费的就是这条流</p>

      <div className="feed">
        {events.length === 0 && <div className="muted">暂无事件。去 Agents 页运行一次试试。</div>}
        {[...events].reverse().map((event, index) => (
          <div key={index} className="feed-item">
            <span className="feed-time">{new Date(event.at).toLocaleTimeString('zh-CN', { hour12: false })}</span>
            <span className="feed-type">{event.type}</span>
            <span className="feed-body">{describe(event, agentName)}</span>
          </div>
        ))}
      </div>
    </>
  );
}
