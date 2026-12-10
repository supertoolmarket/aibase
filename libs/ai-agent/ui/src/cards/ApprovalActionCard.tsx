import React, { useState } from 'react';
import {
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Filter,
  RefreshCw,
  FileText,
  User,
  Coins,
  ShieldAlert,
  Send,
  Loader2,
} from 'lucide-react';
import type {
  ApprovalActionCardPayload,
  BusinessPatchConflict,
  ApplyBusinessPatchResult,
} from '@supertoolmarket/ai-agent-core';
import { extractErrorMessage } from '../utils/error';

export interface ApprovalActionCardProps {
  payload: ApprovalActionCardPayload;
  onAction?: (action: {
    cardId: string;
    cardType: string;
    action: 'approve' | 'reject' | 'apply_filter' | 'adopt_comment' | 'refresh';
    payload: ApprovalActionCardPayload;
    comment?: string;
    baseVersion?: number;
  }) => Promise<ApplyBusinessPatchResult | void> | ApplyBusinessPatchResult | void;
  locale?: string;
  className?: string;
}

export function ApprovalActionCard({
  payload,
  onAction,
  locale = 'zh-CN',
  className = '',
}: ApprovalActionCardProps) {
  const isZh = !locale || locale.startsWith('zh');

  const [comment, setComment] = useState(payload.suggestedComment || '');
  const [submitting, setSubmitting] = useState(false);
  const [currentStatus, setCurrentStatus] = useState<string>(payload.status || 'pending');
  const [conflicts, setConflicts] = useState<BusinessPatchConflict[]>(payload.diffs || []);
  const [actionError, setActionError] = useState<string | null>(null);

  const handleActionClick = async (
    action: 'approve' | 'reject' | 'apply_filter' | 'adopt_comment' | 'refresh',
  ) => {
    if (!onAction) return;
    setSubmitting(true);
    setActionError(null);
    try {
      const res = await onAction({
        cardId: payload.cardId,
        cardType: 'approval_action',
        action,
        payload,
        comment: comment.trim(),
        baseVersion: payload.version,
      });

      if (action === 'refresh') {
        setCurrentStatus('pending');
        setConflicts([]);
        return;
      }

      if (res?.conflict) {
        setCurrentStatus('conflict');
        setConflicts(res.conflicts || []);
      } else {
        const nextStatus = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'applied';
        setCurrentStatus(nextStatus);
        setConflicts([]);
      }
    } catch (err: any) {
      setActionError(extractErrorMessage(err, isZh ? '操作失败，请稍后重试' : 'Action failed, please try again'));
    } finally {
      setSubmitting(false);
    }
  };

  const variantConfig = {
    approval_decision: {
      badge: isZh ? '单据审批确认' : 'Approval Decision',
      badgeClass: 'bg-primary/10 text-primary border-primary/20',
      icon: FileText,
    },
    risk_warning: {
      badge: isZh ? '合规风险预警' : 'Risk Warning',
      badgeClass: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20',
      icon: ShieldAlert,
    },
    todo_filter: {
      badge: isZh ? '待办筛选建议' : 'Filter Suggestion',
      badgeClass: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20',
      icon: Filter,
    },
  }[payload.variant || 'approval_decision'];

  const IconComp = variantConfig.icon;

  return (
    <div
      data-testid={`approval-card-${payload.cardId || payload.entityId}`}
      className={`my-3 rounded-xl border border-border/70 bg-card p-4 shadow-sm text-card-foreground select-text transition-all ${className}`}
    >
      {/* 头部元信息区 */}
      <div className="flex items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-border/50">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${variantConfig.badgeClass}`}
          >
            <IconComp className="w-3 h-3" />
            <span>{variantConfig.badge}</span>
          </span>
          <span className="font-mono text-xs font-semibold text-foreground truncate">
            {payload.entityId}
          </span>
          {payload.version !== undefined && (
            <span className="text-[10px] px-1.5 py-0.2 rounded bg-muted text-muted-foreground font-mono">
              v{payload.version}
            </span>
          )}
        </div>

        {/* 终态徽标 */}
        {currentStatus === 'approved' && (
          <span
            data-testid="status-approved-badge"
            className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400 font-medium"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {isZh ? '已同意' : 'Approved'}
          </span>
        )}
        {currentStatus === 'rejected' && (
          <span
            data-testid="status-rejected-badge"
            className="inline-flex items-center gap-1 text-xs text-destructive font-medium"
          >
            <XCircle className="w-3.5 h-3.5" />
            {isZh ? '已驳回' : 'Rejected'}
          </span>
        )}
        {currentStatus === 'applied' && (
          <span
            data-testid="status-applied-badge"
            className="inline-flex items-center gap-1 text-xs text-primary font-medium"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {isZh ? '已采纳应用' : 'Applied'}
          </span>
        )}
      </div>

      {/* 单据主体概览 */}
      <div className="space-y-2">
        <h4 className="font-medium text-sm text-foreground leading-snug">
          {payload.title}
        </h4>

        {(payload.applicant || payload.amount !== undefined) && (
          <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
            {payload.applicant && (
              <span className="inline-flex items-center gap-1">
                <User className="w-3 h-3" />
                <span>{isZh ? `申请人: ${payload.applicant}` : `Applicant: ${payload.applicant}`}</span>
              </span>
            )}
            {payload.amount !== undefined && (
              <span className="inline-flex items-center gap-1 font-mono">
                <Coins className="w-3 h-3 text-amber-500" />
                <span>{isZh ? `金额: ¥${payload.amount}` : `Amount: ¥${payload.amount}`}</span>
              </span>
            )}
          </div>
        )}

        <p className="text-xs text-muted-foreground/90 leading-relaxed bg-muted/30 p-2 rounded-md">
          {payload.summary}
        </p>

        {/* 风险条目预警列表 */}
        {payload.variant === 'risk_warning' && Array.isArray(payload.riskItems) && payload.riskItems.length > 0 && (
          <div
            data-testid="risk-warning-items"
            className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 space-y-1.5"
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>{isZh ? '发现潜在合规风险项' : 'Potential Compliance Risks'}</span>
            </div>
            <ul className="list-disc list-inside text-[11px] text-amber-700 dark:text-amber-300 space-y-1 pl-1">
              {payload.riskItems.map((risk, idx) => (
                <li key={idx}>{risk}</li>
              ))}
            </ul>
          </div>
        )}

        {/* 筛选参数列表 */}
        {payload.variant === 'todo_filter' && payload.filterParams && Object.keys(payload.filterParams).length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {Object.entries(payload.filterParams).map(([k, v]) => (
              <span
                key={k}
                className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-blue-500/10 text-blue-600 dark:text-blue-400 font-mono"
              >
                <span>{k}:</span>
                <span className="font-semibold">{String(v)}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* 操作异常警示条 (role="alert") */}
      {actionError && (
        <div
          role="alert"
          data-testid="card-action-error-alert"
          className="mt-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive flex items-center gap-2"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span className="flex-1">{actionError}</span>
        </div>
      )}

      {/* 并发冲突高亮警示条 (role="alert") */}
      {currentStatus === 'conflict' && (
        <div
          role="alert"
          data-testid="concurrency-conflict-alert"
          className="mt-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive space-y-2 animate-in fade-in"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="flex-1 space-y-1">
              <span className="font-semibold">
                {isZh
                  ? '并发冲突：该单据在此期间已被修改或审批'
                  : 'Concurrency Conflict: Document modified elsewhere'}
              </span>
              <p className="text-[11px] opacity-90">
                {isZh
                  ? '为防止脏数据覆盖，请比对差异后点击下方按钮刷新最新版本。'
                  : 'Please inspect the conflicting fields below and refresh latest state.'}
              </p>
            </div>
          </div>

          {conflicts.length > 0 && (
            <div className="rounded border border-destructive/20 bg-background/50 p-2 space-y-1 text-[11px]">
              {conflicts.map((diff, idx) => (
                <div key={idx} className="flex items-center justify-between gap-2 font-mono">
                  <span className="font-semibold text-foreground">{diff.field}:</span>
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground line-through">
                      {String(diff.incomingValue ?? '空')}
                    </span>
                    <span>→</span>
                    <span className="text-destructive font-semibold">
                      {String(diff.localValue ?? '空')}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex justify-end pt-1">
            <button
              type="button"
              data-testid="refresh-latest-data-btn"
              onClick={() => handleActionClick('refresh')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-destructive text-destructive-foreground hover:bg-destructive/90 text-[11px] font-medium transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>{isZh ? '刷新最新数据' : 'Refresh Latest'}</span>
            </button>
          </div>
        </div>
      )}

      {/* 操作与审批表单区（仅在未终态时可编辑） */}
      {currentStatus === 'pending' && (
        <div className="mt-3 pt-3 border-t border-border/50 space-y-2.5">
          {payload.variant !== 'todo_filter' && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                <label htmlFor={`comment-${payload.cardId}`}>
                  {isZh ? '审批意见 / 备忘说明' : 'Comment / Notes'}
                </label>
                {payload.suggestedComment && (
                  <button
                    type="button"
                    onClick={() => setComment(payload.suggestedComment ?? '')}
                    className="text-primary hover:underline text-[10px] cursor-pointer"
                  >
                    {isZh ? '恢复建议' : 'Reset to suggested'}
                  </button>
                )}
              </div>
              <textarea
                id={`comment-${payload.cardId}`}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder={isZh ? '可在此填写审批审批批注...' : 'Enter approval comment...'}
                rows={2}
                disabled={submitting}
                className="w-full text-xs rounded-md border border-input bg-background/50 px-2.5 py-1.5 text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary transition-all resize-none"
              />
            </div>
          )}

          {/* 决策操作按钮 */}
          <div className="flex items-center justify-end gap-2">
            {payload.variant === 'todo_filter' ? (
              <button
                type="button"
                data-testid="apply-filter-btn"
                onClick={() => handleActionClick('apply_filter')}
                disabled={submitting}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium shadow-xs transition-colors cursor-pointer disabled:opacity-50"
              >
                {submitting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Filter className="w-3.5 h-3.5" />
                )}
                <span>{isZh ? '应用筛选' : 'Apply Filter'}</span>
              </button>
            ) : payload.variant === 'risk_warning' ? (
              <button
                type="button"
                data-testid="adopt-suggestion-btn"
                onClick={() => handleActionClick('adopt_comment')}
                disabled={submitting}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-amber-600 text-white hover:bg-amber-700 text-xs font-medium shadow-xs transition-colors cursor-pointer disabled:opacity-50"
              >
                {submitting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>{isZh ? '采纳建议意见' : 'Adopt Suggestion'}</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="reject-action-btn"
                  onClick={() => handleActionClick('reject')}
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-destructive/30 text-destructive hover:bg-destructive/10 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                >
                  {submitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5" />
                  )}
                  <span>{isZh ? '驳回' : 'Reject'}</span>
                </button>
                <button
                  type="button"
                  data-testid="approve-action-btn"
                  onClick={() => handleActionClick('approve')}
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                >
                  {submitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  <span>{isZh ? '同意' : 'Approve'}</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
