import React from 'react';
import { Sparkles, ArrowUpRight } from 'lucide-react';
import type { AiQuickPromptItem, ViewportContextPayload } from '@supertoolmarket/ai-agent-core';

export interface QuickPromptContext {
  pathname?: string;
  menuCode?: string;
  roles?: string[];
  businessContext?: ViewportContextPayload['businessContext'];
  locale?: string;
}

/**
 * 根据当前路由、角色与挂载的业务上下文动态生成场景化推荐词 (M24 REQ-01-11)
 */
export function resolveContextualQuickPrompts(ctx: QuickPromptContext = {}): AiQuickPromptItem[] {
  const path = (ctx.pathname || '/').toLowerCase();
  const isEn = ctx.locale?.startsWith('en');
  const isJa = ctx.locale?.startsWith('ja');
  const entityType = ctx.businessContext?.entityType;
  const entityId = ctx.businessContext?.entityId;

  // 1. 审批待办或单据详情场景
  if (path.includes('/bpm/todo') || path.includes('/approval') || entityType === 'approval') {
    if (isEn) {
      return [
        {
          id: 'approval-risk',
          title: 'Analyze approval risks',
          description: entityId ? `Check compliance for #${entityId}` : 'Inspect pending approval items',
          prompt: entityId
            ? `Analyze compliance risks and key points for approval #${entityId}`
            : 'Query my pending approval tasks and highlight urgent items',
        },
        {
          id: 'approval-summary',
          title: 'Summarize pending workload',
          description: 'Group by process & SLA timeout',
          prompt: 'Summarize my current todo distribution and highlight overdue tasks',
        },
        {
          id: 'approval-draft',
          title: 'Draft approval comment',
          description: 'Compare with similar historical cases',
          prompt: 'Compare similar historical approvals and draft an approval comment',
        },
      ];
    }
    if (isJa) {
      return [
        {
          id: 'approval-risk',
          title: '承認リスクの分析',
          description: entityId ? `案件 #${entityId} を点検` : '保留中タスクを確認',
          prompt: '保留中の承認タスクを照会し、緊急案件を強調してください',
        },
        {
          id: 'approval-summary',
          title: '未処理タスク集計',
          description: '期限超過・プロセス別分布',
          prompt: '現在の未処理タスク分布を集計してください',
        },
        {
          id: 'approval-draft',
          title: '承認コメント作成',
          description: '類似の過去案件を参照',
          prompt: '類似の過去承認案件を比較し、承認コメント案を作成してください',
        },
      ];
    }
    return [
      {
        id: 'approval-risk',
        title: entityId ? '分析当前单据合规风险' : '查询我的待办审批任务',
        description: entityId ? `针对单据 ${entityId} 自动核查要点` : '按优先级与滞留时长列出待审任务',
        prompt: entityId
          ? `分析当前单据（${entityId}）是否存在合规风险并给出审批建议`
          : '帮我查询当前名下的待办审批任务，并标出超时风险项',
      },
      {
        id: 'approval-summary',
        title: '汇总当前待办分布与待处理项',
        description: '快速掌握积压节点与待处理数量',
        prompt: '汇总当前待办分布与待处理项，并生成简要待办清单',
      },
      {
        id: 'approval-draft',
        title: '对比历史同类审批并起草意见',
        description: '结合上下文生成结构化审批意见',
        prompt: '对比历史同类审批记录，帮我起草一条规范的审批意见',
      },
    ];
  }

  // 2. 流程监控 / 流程编排场景
  if (path.includes('/bpm/monitor') || path.includes('/bpm/process') || path.includes('/bpm/incidents')) {
    if (isEn) {
      return [
        {
          id: 'proc-timeout',
          title: 'Inspect stalled instances',
          description: 'Find overdue or failed BPMN jobs',
          prompt: 'Inspect currently stalled or timed-out process instances',
        },
        {
          id: 'proc-csv',
          title: 'Weekly SLA CSV report',
          description: 'Export process duration statistics',
          prompt: 'Summarize weekly process durations and output a downloadable CSV artifact',
        },
        {
          id: 'proc-todo-nav',
          title: 'Go to my pending tasks',
          description: 'Navigate to /bpm/todo',
          prompt: 'Open my pending approvals page',
        },
      ];
    }
    return [
      {
        id: 'proc-timeout',
        title: '排查当前超时或挂起的流程实例',
        description: '定位滞留节点、死信作业与失败原因',
        prompt: '帮我排查当前超时或异常挂起的流程实例并汇总原因',
      },
      {
        id: 'proc-csv',
        title: '统计本周各流程处理时长并导出 CSV',
        description: '生成可直接下载的表格成果物',
        prompt: '统计本周各流程平均处理时长，并生成一份 CSV 成果物报表',
      },
      {
        id: 'proc-todo-nav',
        title: '前往我的待办审批中心',
        description: '一键跳转至 /bpm/todo',
        prompt: '打开我的待办中心页面',
      },
    ];
  }

  // 3. 组织权限 / 系统管理 / AI 治理场景
  if (path.includes('/system/') || path.includes('/ai-agent/')) {
    if (isEn) {
      return [
        {
          id: 'sys-perm',
          title: 'Audit high-privilege roles',
          description: 'Review member role distribution',
          prompt: 'Inventory recent permission changes and high-privilege role assignments',
        },
        {
          id: 'sys-quota',
          title: 'Check AI quota & cost',
          description: 'Inspect tenant token usage & cache savings',
          prompt: 'Check current tenant AI token quota usage and cost trends',
        },
        {
          id: 'sys-audit',
          title: 'Inspect recent AI audit logs',
          description: 'Check anomalies or denied tools',
          prompt: 'Summarize recent AI compliance audit events and blocked actions',
        },
      ];
    }
    return [
      {
        id: 'sys-perm',
        title: '盘点近期权限变更与高敏角色分布',
        description: '核查超管与审批管理权限配置',
        prompt: '盘点当前租户高敏角色与权限分配情况，给出安全建议',
      },
      {
        id: 'sys-quota',
        title: '检查当前租户 AI Token 配额与成本趋势',
        description: '查看日/月用量与 Prompt Cache 节省情况',
        prompt: '检查当前租户 AI Token 配额消耗与缓存命中成本趋势',
      },
      {
        id: 'sys-audit',
        title: '概览近期 AI 合规审计与人工接管工单',
        description: '快速定位拦截事件与异常调用',
        prompt: '汇总近期 AI 合规审计记录与人工接管工单状态',
      },
    ];
  }

  // 4. 默认工作台兜底
  if (isEn) {
    return [
      {
        id: 'default-todo',
        title: 'Query my pending approvals',
        description: 'Inspect tasks waiting for my action',
        prompt: 'Query my pending approval tasks',
      },
      {
        id: 'default-summary',
        title: 'Summarize todo distribution',
        description: 'Overview by category and urgency',
        prompt: 'Summarize my current todo distribution',
      },
      {
        id: 'default-nav',
        title: 'Open pending approvals page',
        description: 'Navigate to /bpm/todo',
        prompt: 'Open my pending approvals page',
      },
    ];
  }
  return [
    {
      id: 'default-todo',
      title: '查询我的待办审批任务',
      description: '查看当前待处理审批列表与紧急项',
      prompt: '查询我的待办审批任务',
    },
    {
      id: 'default-summary',
      title: '汇总当前待办分布与待处理项',
      description: '按流程类型与滞留时间快速归类',
      prompt: '汇总当前待办分布与待处理项',
    },
    {
      id: 'default-nav',
      title: '打开我的待办中心页面',
      description: '自动跳转至待办工作台',
      prompt: '打开我的待办中心页面',
    },
  ];
}

export interface AiQuickPromptsProps {
  items: AiQuickPromptItem[];
  variant?: 'empty' | 'compact';
  disabled?: boolean;
  contextLabel?: string;
  locale?: string;
  onSelect: (prompt: string) => void;
}

/**
 * M24 空状态推荐词与紧凑快捷指令条 (REQ-01-11)
 */
export function AiQuickPrompts({
  items,
  variant = 'compact',
  disabled = false,
  contextLabel,
  locale,
  onSelect,
}: AiQuickPromptsProps) {
  if (!items || items.length === 0) return null;
  const isZh = !locale || locale.startsWith('zh');

  if (variant === 'empty') {
    return (
      <div data-testid="quick-prompts-empty" className="px-4 py-4 space-y-3 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Sparkles className="w-3.5 h-3.5 text-primary shrink-0" />
            <span>{isZh ? '你可以这样开始' : 'Suggested prompts'}</span>
          </div>
          {contextLabel && (
            <span className="text-[11px] px-2 py-0.5 rounded-full bg-primary/10 text-primary truncate max-w-[180px]">
              {contextLabel}
            </span>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={disabled}
              data-testid={`quick-prompt-card-${item.id}`}
              onClick={() => onSelect(item.prompt)}
              className="group text-left p-3 rounded-xl border border-border/70 bg-card hover:bg-accent/50 hover:border-primary/40 transition-all disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-w-0"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-medium text-foreground leading-snug">
                  {item.title}
                </span>
                <ArrowUpRight className="w-3.5 h-3.5 text-muted-foreground group-hover:text-primary shrink-0 mt-0.5 transition-colors" />
              </div>
              {item.description && (
                <p className="text-[11px] text-muted-foreground mt-1 line-clamp-2">
                  {item.description}
                </p>
              )}
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="quick-prompts-bar"
      className="px-4 pb-2 flex items-center gap-2 overflow-x-auto no-scrollbar min-w-0"
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          disabled={disabled}
          onClick={() => onSelect(item.prompt)}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-full bg-secondary/80 hover:bg-secondary text-secondary-foreground border border-border/50 shrink-0 transition-colors disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Sparkles className="w-3 h-3 text-primary" />
          <span>{item.title}</span>
        </button>
      ))}
    </div>
  );
}
