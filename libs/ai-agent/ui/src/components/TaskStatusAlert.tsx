import React, { useState } from 'react';
import type { CancelStage, ConfirmedWriteOperation } from '@supertoolmarket/ai-agent-core';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Info,
  OctagonAlert,
} from 'lucide-react';
import { useAgentTheme, type AgentThemeColorMode } from './AgentThemeContext';

export interface TaskStatusAlertProps extends React.HTMLAttributes<HTMLDivElement> {
  /** 两态取消阶段 */
  cancelStage?: CancelStage;
  /** 已确认在后端落地生效的写操作清单 */
  confirmedOperations?: ConfirmedWriteOperation[];
  /** 是否存在状态不明需要人工对账的在途写操作 */
  reconcileRequired?: boolean;
  /** 主题颜色模式 */
  themeColor?: AgentThemeColorMode;
  /** 默认是否展开已生效操作回执列表 (in_execution 默认展开) */
  defaultExpanded?: boolean;
}

/**
 * M12 任务取消两态回执与在途对账提示横幅
 * 严格区分 pre_execution (无副作用安全中止)、in_execution (部分写操作已生效不回滚)、reconcile_required (在途未知须人工介入)
 */
export function TaskStatusAlert({
  cancelStage,
  confirmedOperations = [],
  reconcileRequired = false,
  themeColor,
  defaultExpanded = true,
  className = '',
  ...rest
}: TaskStatusAlertProps) {
  const contextTheme = useAgentTheme();
  const dataThemeAttr = (themeColor || contextTheme.themeColor) === 'full' ? 'full' : undefined;

  const [expanded, setExpanded] = useState<boolean>(defaultExpanded);

  if (!reconcileRequired && !cancelStage) {
    return null;
  }

  const hasConfirmedOps = confirmedOperations.length > 0;

  if (reconcileRequired) {
    return (
      <div
        role="alert"
        data-theme-color={dataThemeAttr}
        data-testid="task-status-alert"
        data-severity="destructive"
        className={`rounded-xl border border-red-200/90 dark:border-red-900/60 bg-red-50/75 dark:bg-red-950/35 text-red-800 dark:text-red-200 px-3 py-2 text-xs stm-agent-root ${className}`}
        {...rest}
      >
        <div className="flex items-start gap-2">
          <OctagonAlert className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="font-medium">存在在途未决写操作，需人工对账</div>
            <p className="text-red-700/90 dark:text-red-300/90 leading-relaxed">
              任务中止时仍有写入结果不确定的操作，系统已锁定禁止自动重试，请核查业务单据状态或联系管理员对账处理。
            </p>
            {hasConfirmedOps && (
              <div className="pt-1">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpanded((prev) => !prev)}
                  className="inline-flex items-center gap-1 font-medium underline underline-offset-2 hover:opacity-80"
                >
                  {expanded ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                  已确认生效操作 ({confirmedOperations.length})
                </button>
                {expanded && <ConfirmedOperationsList operations={confirmedOperations} />}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (cancelStage === 'in_execution') {
    return (
      <div
        role="alert"
        data-theme-color={dataThemeAttr}
        data-testid="task-status-alert"
        data-severity="warning"
        className={`rounded-xl border border-amber-200/80 dark:border-amber-800/60 bg-amber-50/75 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200 px-3 py-2 text-xs stm-agent-root ${className}`}
        {...rest}
      >
        <div className="flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="font-medium">任务已停止，部分已执行操作已生效</div>
            <p className="opacity-90 leading-relaxed">
              后续步骤已停止，但中止前已落地确认的写操作保持生效且不会自动回滚。
            </p>
            {hasConfirmedOps && (
              <div className="pt-1">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpanded((prev) => !prev)}
                  className="inline-flex items-center gap-1 font-medium underline underline-offset-2 hover:opacity-80"
                >
                  {expanded ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                  查看已生效操作清单 ({confirmedOperations.length})
                </button>
                {expanded && <ConfirmedOperationsList operations={confirmedOperations} />}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      data-theme-color={dataThemeAttr}
      data-testid="task-status-alert"
      data-severity="info"
      className={`rounded-xl border border-border/50 dark:border-neutral-800 bg-muted/35 dark:bg-neutral-900/50 text-muted-foreground px-3 py-2 text-xs stm-agent-root ${className}`}
      {...rest}
    >
      <div className="flex items-center gap-2">
        <Info className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>任务已安全中止，未产生任何系统副作用。</span>
      </div>
    </div>
  );
}

function ConfirmedOperationsList({ operations }: { operations: ConfirmedWriteOperation[] }) {
  return (
    <ul
      data-testid="confirmed-operations-list"
      className="mt-1.5 space-y-1 rounded border border-current/15 bg-background/60 p-2"
    >
      {operations.map((op, index) => (
        <li
          key={`${op.toolName}-${op.stepIndex}-${index}`}
          className="flex items-start gap-1.5 text-[11px] leading-snug"
        >
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
          <div className="min-w-0 flex-1">
            <span className="font-mono font-medium">{op.toolName}</span>
            <span className="ml-1.5 opacity-70">步骤 #{op.stepIndex + 1}</span>
            {op.result !== undefined && (
              <pre className="mt-0.5 whitespace-pre-wrap break-all font-mono text-[10px] opacity-80">
                {typeof op.result === 'string' ? op.result : JSON.stringify(op.result)}
              </pre>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
