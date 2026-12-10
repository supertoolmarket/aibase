import React, { useMemo, useState } from 'react';
import {
  AgentFloatingTrigger,
  AgentDrawer,
  ToolStateCard,
  AiAdminProvider,
  AiAdminConsole,
} from '@supertoolmarket/ai-agent-ui';
import {
  useAiAssistantState,
  useHumanInTheLoop,
  normalizeAiError,
  useSafeChat,
} from '@supertoolmarket/ai-agent-react';
import {
  AI_PERMISSIONS,
  defineClientTool,
  type AiErrorPayload,
  type AiHostAuthAdapter,
  type AiPermissionCode,
  TaskStatus,
} from '@supertoolmarket/ai-agent-core';
import { z } from 'zod';
import { Sparkles, Bot, Send, CheckCircle2, RotateCcw, AlertCircle } from 'lucide-react';

export function App() {
  const { isOpen, setIsOpen, toggleOpen } = useAiAssistantState();
  const [chatError, setChatError] = useState<AiErrorPayload['error'] | null>(null);
  // 还原真实状态：默认无未读消息（未读数 0），不展示模拟红点
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [input, setInput] = useState<string>('');
  const [themeColor, setThemeColor] = useState<'indigo' | 'emerald' | 'amber' | 'rose' | 'sky'>('indigo');
  const [activeView, setActiveView] = useState<'demo' | 'console'>('demo');
  const [demoRole, setDemoRole] = useState<'superadmin' | 'readonly_ops' | 'employee'>('superadmin');

  const demoAuth = useMemo<AiHostAuthAdapter>(() => {
    const rolePerms: Record<typeof demoRole, AiPermissionCode[]> = {
      superadmin: Object.values(AI_PERMISSIONS),
      readonly_ops: [
        AI_PERMISSIONS.ASSISTANT_USE,
        AI_PERMISSIONS.OPS_VIEW,
        AI_PERMISSIONS.MCP_VIEW,
        AI_PERMISSIONS.KNOWLEDGE_VIEW,
        AI_PERMISSIONS.PROVIDER_VIEW,
        AI_PERMISSIONS.INTERVENTION_VIEW,
        AI_PERMISSIONS.AUDIT_VIEW,
      ],
      employee: [AI_PERMISSIONS.ASSISTANT_USE],
    };
    const perms = rolePerms[demoRole];
    return {
      user: {
        id: `demo-${demoRole}`,
        name:
          demoRole === 'superadmin'
            ? '超级管理员'
            : demoRole === 'readonly_ops'
              ? '运维只读专员'
              : '普通员工',
        tenantId: 'demo-tenant',
        isSuperAdmin: demoRole === 'superadmin',
      },
      hasPermission: (required) => {
        if (demoRole === 'superadmin') return true;
        const list = Array.isArray(required) ? required : [required];
        return list.some((code) => perms.includes(code));
      },
    };
  }, [demoRole]);

  // 标准 JSON Schema 7 契约（用于 HTTP 请求安全序列化，杜绝 Zod 原型序列化丢失方法或携带 _def 引发 Ajv 严格校验异常）
  const changeThemeJsonSchema = {
    type: 'object',
    properties: {
      color: {
        type: 'string',
        enum: ['indigo', 'emerald', 'amber', 'rose', 'sky'],
        description: '目标主色调（indigo=经典靛蓝, emerald=翡翠绿, amber=琥珀金, rose=玫瑰红, sky=天空蓝）',
      },
    },
    required: ['color'],
    additionalProperties: false,
  };

  // 示范：第三方前端应用在 React 组件中声明客户端专属工具 (Client Tool)
  const clientTools = [
    defineClientTool({
      name: 'change_theme',
      label: '切换主题主色调',
      description: '根据用户自然语言偏好动态切换当前页面主色调（支持：indigo=经典靛蓝, emerald=翡翠绿, amber=琥珀金, rose=玫瑰红, sky=天空蓝）',
      parameters: z.object({
        color: z.enum(['indigo', 'emerald', 'amber', 'rose', 'sky']).describe('目标主色调'),
      }),
      outputSchema: z.object({
        appliedColor: z.string(),
        success: z.boolean(),
      }),
      execute: async ({ color }) => {
        setThemeColor(color);
        return { appliedColor: color, success: true };
      },
    }),
  ];

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setInput(e.target.value);
  };

  const handleOpenDrawer = () => {
    setUnreadCount(0);
    setIsOpen(true);
  };

  const handleToggleOpen = () => {
    if (!isOpen) {
      setUnreadCount(0);
    }
    toggleOpen();
  };

  // 接入企业级 useSafeChat 管道：天然支持分块缓存、跨包流式、工具执行闭环与异常自愈
  const {
    messages,
    setMessages,
    isLoading,
    sendMessage,
  } = useSafeChat({
    api: '/api/ai-agent/chat',
    body: {
      tools: {
        change_theme: {
          description: clientTools[0].description,
          parameters: changeThemeJsonSchema,
        },
      },
    },
    onToolCall: async ({ toolName, args }) => {
      const tool = clientTools.find((t) => t.name === toolName);
      if (tool && tool.execute) {
        return await tool.execute(args, {} as any);
      }
      throw new Error(`Client tool not found: ${toolName}`);
    },
    initialMessages: [
      {
        id: 'init-msg',
        role: 'assistant',
        content: '您好！我是 AI 业务智能助手。您可以向我咨询工作流、审批进度或发起业务操作。',
      },
    ],
    onError: (err) => {
      // 统一归一化处理流式分块 Part 3 错误及 HTTP 业务异常
      const normalized = normalizeAiError(err);
      setChatError(normalized);
    },
  });

  // 人在回路审批状态验证
  const hitl = useHumanInTheLoop({
    initialStatus: TaskStatus.WAITING_APPROVAL,
    onApprove: () => {
      setMessages((prev) => [
        ...prev,
        {
          id: Date.now().toString(),
          role: 'assistant',
          content: '已确认批准该敏感操作，系统已继续执行后续业务流程。',
        },
      ]);
    },
    onReject: (reason?: string) => {
      setMessages((prev) => [
        ...prev,
        {
          id: Date.now().toString(),
          role: 'assistant',
          content: `操作已被人工拒绝。原因：${reason || '无'}`,
        },
      ]);
    },
  });

  const onFormSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;
    setChatError(null);
    const text = input.trim();
    setInput('');
    sendMessage(text);
  };

  return (
    <div className="flex flex-col min-h-screen">
      {/* 顶部导航 */}
      <header className="border-b border-slate-200 bg-white px-6 py-4 flex items-center justify-between shadow-xs">
        <div className="flex items-center gap-3">
          <div className="flex items-center justify-center w-9 h-9 rounded-lg bg-indigo-600 text-white font-bold">
            <Bot className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-base font-semibold text-slate-900">
              AI Agent 独立样板工程 (ai-agent-demo)
            </h1>
            <p className="text-xs text-slate-500">
              Web: 5175 / Server: 4600 · 开箱即用架构验证
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setActiveView('demo')}
              className={`px-2.5 py-1 rounded cursor-pointer transition-colors ${
                activeView === 'demo' ? 'bg-white text-slate-900 shadow-xs font-medium' : 'text-slate-600'
              }`}
            >
              助手演练场
            </button>
            <button
              type="button"
              onClick={() => setActiveView('console')}
              className={`px-2.5 py-1 rounded cursor-pointer transition-colors ${
                activeView === 'console' ? 'bg-white text-slate-900 shadow-xs font-medium' : 'text-slate-600'
              }`}
            >
              AI 管控中心
            </button>
          </div>
          {activeView === 'console' && (
            <select
              aria-label="模拟角色权限"
              value={demoRole}
              onChange={(e) => setDemoRole(e.target.value as any)}
              className="h-8 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-700"
            >
              <option value="superadmin">超管 (全部权限)</option>
              <option value="readonly_ops">运维只读 (仅 *:view)</option>
              <option value="employee">普通员工 (仅 ai:assistant:use)</option>
            </select>
          )}
          <button
            type="button"
            onClick={handleToggleOpen}
            className="px-3.5 py-1.5 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md transition-colors cursor-pointer shadow-xs"
          >
            打开 AI 抽屉
          </button>
        </div>
      </header>

      {activeView === 'console' ? (
        <div className="flex-1 bg-slate-50">
          <AiAdminProvider auth={demoAuth} apiBaseUrl="/api">
            <AiAdminConsole />
          </AiAdminProvider>
        </div>
      ) : (
      /* 主界面内容 */
      <main className="flex-1 max-w-5xl w-full mx-auto p-6 space-y-6">
        <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-xs space-y-4">
          <div className="flex items-center gap-2 text-indigo-600 font-semibold text-sm">
            <Sparkles className="w-4 h-4" />
            <span>M01 核心骨架与运行时底座已就绪</span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            本项目基于 Vite 8 + React 19 构建，直接集成{' '}
            <code className="text-indigo-600 font-mono">@supertoolmarket/ai-agent-core</code>、
            <code className="text-indigo-600 font-mono">@supertoolmarket/ai-agent-react</code> 与{' '}
            <code className="text-indigo-600 font-mono">@supertoolmarket/ai-agent-ui</code>。
            无需启动庞大的外部后端数据库即可独立验证交互状态机、卡片与抽屉联动。
          </p>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <span className="text-xs font-semibold text-slate-700">1. 常驻浮动球</span>
              <p className="text-xs text-slate-500">
                右下角展示高质感悬浮球，支持点击与状态指示，一键唤醒工作区。
              </p>
            </div>
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <span className="text-xs font-semibold text-slate-700">2. 受控抽屉容器</span>
              <p className="text-xs text-slate-500">
                基于 Radix UI Dialog 封装，支持 ESC 退出、遮罩关闭及焦点锁定。
              </p>
            </div>
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <span className="text-xs font-semibold text-slate-700">3. 人在回路 (HITL)</span>
              <p className="text-xs text-slate-500">
                7 态状态机流转控制与审批卡片互斥锁保障。
              </p>
            </div>
          </div>
        </div>

        {/* UTC-M01-003: 悬浮球未读气泡与动态徽标演练卡片 */}
        <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <span>悬浮触发球未读状态演练 (UTC-M01-003)</span>
            </h2>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-500">当前未读消息数:</span>
              <span className="font-bold text-red-600 bg-red-50 border border-red-200 px-2 py-0.5 rounded-full">
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            </div>
          </div>
          <p className="text-xs text-slate-600">
            观察屏幕右下角悬浮球右上角的红色未读气泡徽标。点击下方模拟按钮可动态增减未读消息；唤醒抽屉时将自动清零标为已读。
          </p>
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setUnreadCount((c) => c + 1)}
              className="px-3 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md transition-colors cursor-pointer"
            >
              模拟推送 +1 未读
            </button>
            <button
              type="button"
              onClick={() => setUnreadCount((c) => c + 10)}
              className="px-3 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md transition-colors cursor-pointer"
            >
              模拟推送 +10 未读
            </button>
            <button
              type="button"
              onClick={() => setUnreadCount(120)}
              className="px-3 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md transition-colors cursor-pointer"
            >
              模拟超限 120 (测试 99+)
            </button>
            <button
              type="button"
              onClick={() => setUnreadCount(0)}
              className="px-3 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md transition-colors cursor-pointer"
            >
              一键标为已读 (清零)
            </button>
          </div>
        </div>

        {/* 第三方接入标准示范卡片 (Server & Client Tools) */}
        <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              <span>第三方原子工具调用示范 (Server & Client Tools)</span>
            </h2>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-500">当前页面强调色:</span>
              <span
                className="font-bold px-2 py-0.5 rounded-full capitalize text-white"
                style={{
                  backgroundColor:
                    themeColor === 'indigo'
                      ? '#4f46e5'
                      : themeColor === 'emerald'
                      ? '#059669'
                      : themeColor === 'amber'
                      ? '#d97706'
                      : themeColor === 'rose'
                      ? '#e11d48'
                      : '#0284c7',
                }}
              >
                {themeColor}
              </span>
            </div>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            本示例演示在脱离任何中台底座（零数据库依赖）的情况下，第三方应用如何声明和使用工具：
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800">服务端工具：安全数学计算器 (calculator)</span>
                <span className="text-[10px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded font-mono">Server Tool</span>
              </div>
              <p className="text-[11px] text-slate-500">
                由 NestJS 后端独立声明并注入 ServerToolRegistry，支持四则运算表达式求值。
              </p>
              <button
                type="button"
                onClick={() => {
                  handleOpenDrawer();
                  sendMessage('请帮我计算 (128 + 256) * 3 / 2 的精确结果');
                }}
                className="w-full text-left px-2.5 py-1.5 text-[11px] bg-white hover:bg-slate-100 border border-slate-200 rounded text-slate-700 transition-colors cursor-pointer flex items-center justify-between"
              >
                <span>试一试：计算 (128 + 256) * 3 / 2</span>
                <Send className="w-3 h-3 text-slate-400" />
              </button>
            </div>

            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800">客户端工具：主题动态切换 (change_theme)</span>
                <span className="text-[10px] bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded font-mono">Client Tool</span>
              </div>
              <p className="text-[11px] text-slate-500">
                在 React 组件内通过 defineClientTool 注册，大模型决定调用时直接由浏览器端驱动执行。
              </p>
              <button
                type="button"
                onClick={() => {
                  handleOpenDrawer();
                  sendMessage('请调用 change_theme 工具将页面主题主色调切换为翡翠绿 emerald');
                }}
                className="w-full text-left px-2.5 py-1.5 text-[11px] bg-white hover:bg-slate-100 border border-slate-200 rounded text-slate-700 transition-colors cursor-pointer flex items-center justify-between"
              >
                <span>试一试：换成翡翠绿 (emerald) 主题</span>
                <Send className="w-3 h-3 text-slate-400" />
              </button>
            </div>
          </div>
        </div>

        {/* 交互卡片演练区 */}
        <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-xs space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center justify-between">
            <span>人在回路 (HITL) 决策演练卡片</span>
            <span className="text-xs font-normal text-slate-500">
              当前状态: <code className="text-indigo-600 font-semibold">{hitl.status}</code>
            </span>
          </h2>

          <ToolStateCard
            toolName="execute_high_risk_workflow_transition"
            status={hitl.status}
            args={{
              processInstanceId: 'proc_leave_0098',
              targetActivity: 'financial_reimbursement_approval',
              amount: 150000,
              currency: 'CNY',
            }}
            errorMessage={hitl.rejectionReason}
            onApprove={hitl.approve}
            onReject={() => hitl.reject('经核实超出发起权限，已拒绝')}
          />
        </div>
      </main>
      )}

      {/* 常驻浮动球（展开时隐藏以防遮挡右下角发送按钮） */}
      {!isOpen && (
        <AgentFloatingTrigger
          isOpen={isOpen}
          onClick={handleToggleOpen}
          unreadCount={unreadCount}
        />
      )}

      {/* 侧边抽屉 */}
      <AgentDrawer
        open={isOpen}
        onOpenChange={(open) => {
          if (open) setUnreadCount(0);
          setIsOpen(open);
        }}
        title="AI 业务智能助手"
      >
        <div className="flex flex-col h-full space-y-4">
          {/* 业务错误 Alert 警示条 (抽屉/弹窗内部展示，严禁仅依靠屏幕边缘 Toast) */}
          {chatError && (
            <div
              role="alert"
              className="p-3 bg-red-50 border border-red-200 text-red-900 rounded-lg text-xs space-y-1 dark:bg-red-950/40 dark:border-red-800 dark:text-red-200"
            >
              <div className="font-semibold flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 text-red-600 dark:text-red-400 shrink-0" />
                  业务异常：{chatError.errorCode}
                </span>
                <span className="font-mono text-[10px] text-red-600/80 dark:text-red-400/80">
                  代码: {chatError.code}
                </span>
              </div>
              <div className="pl-5 leading-relaxed text-red-800 dark:text-red-300">
                {chatError.message}
              </div>
            </div>
          )}

          {/* 消息对话列表 */}
          <div className="flex-1 space-y-3 overflow-y-auto pr-1">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex gap-2.5 text-xs ${
                  msg.role === 'user' ? 'justify-end' : 'justify-start'
                }`}
              >
                {msg.role === 'assistant' && (
                  <div className="w-6 h-6 rounded-full bg-primary text-primary-foreground flex items-center justify-center shrink-0">
                    <Bot className="w-3.5 h-3.5" />
                  </div>
                )}
                <div
                  className={`p-3 rounded-lg max-w-[85%] leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-primary text-primary-foreground rounded-br-none'
                      : 'bg-muted text-foreground rounded-bl-none'
                  }`}
                >
                  {msg.content}
                </div>
              </div>
            ))}
            {isLoading && (
              <div className="flex gap-2 text-xs text-muted-foreground items-center">
                <Bot className="w-4 h-4 animate-spin" />
                <span>AI 正在思考中...</span>
              </div>
            )}
          </div>

          {/* 底部输入框 */}
          <form onSubmit={onFormSubmit} className="pt-2 border-t border-border flex gap-2">
            <input
              type="text"
              value={input}
              onChange={handleInputChange}
              placeholder="输入问题或指令..."
              disabled={isLoading}
              className="flex-1 px-3 py-2 text-xs rounded-md border border-input bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            />
            <button
              type="submit"
              disabled={isLoading || !input.trim()}
              className="px-3 py-2 rounded-md bg-primary text-primary-foreground text-xs font-medium hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer flex items-center gap-1"
            >
              <Send className="w-3.5 h-3.5" />
              <span>发送</span>
            </button>
          </form>
        </div>
      </AgentDrawer>
    </div>
  );
}
