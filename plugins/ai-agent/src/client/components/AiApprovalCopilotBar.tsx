import React, { useCallback } from 'react';
import { Sparkles, ShieldCheck, FileSearch } from 'lucide-react';
import { Button } from '@supertoolmarket/admin-ui';
import type { ApplyBusinessPatchResult } from '@supertoolmarket/ai-agent-core';
import { useAiApprovalBridge } from '../hooks/useAiApprovalBridge.js';
import { useAiAssistant } from '../context/AiAssistantProvider.js';

export interface AiApprovalCopilotBarProps {
  documentId: string;
  title: string;
  applicant?: string;
  amount?: number | string;
  version: number;
  status?: string;
  comment?: string;
  attachments?: Array<{ name: string; id?: string; url?: string }>;
  fields?: Record<string, unknown>;
  onUpdateComment?: (nextComment: string) => void;
  onApprove?: (comment?: string) => Promise<void> | void;
  onReject?: (comment?: string) => Promise<void> | void;
  onRefreshLatest?: () => Promise<void> | void;
  className?: string;
}

export function AiApprovalCopilotBar({
  documentId,
  title,
  applicant,
  amount,
  version,
  status,
  comment,
  attachments,
  fields,
  onUpdateComment,
  onApprove,
  onReject,
  onRefreshLatest,
  className = '',
}: AiApprovalCopilotBarProps) {
  const { setIsOpen, handleSendMessage } = useAiAssistant();

  const handleApplyPatch = useCallback(
    async (
      patch: Record<string, unknown>,
      baseVersion: number,
    ): Promise<ApplyBusinessPatchResult> => {
      if (baseVersion !== version) {
        return {
          applied: false,
          conflict: true,
          currentVersion: version,
          baseVersion,
          conflicts: [
            {
              field: 'version',
              localValue: version,
              incomingValue: baseVersion,
            },
          ],
        };
      }

      if (typeof patch.comment === 'string' && onUpdateComment) {
        onUpdateComment(patch.comment);
      }
      if (patch.status === 'approved' && onApprove) {
        await onApprove(typeof patch.comment === 'string' ? patch.comment : comment);
      } else if (patch.status === 'rejected' && onReject) {
        await onReject(typeof patch.comment === 'string' ? patch.comment : comment);
      }

      return {
        applied: true,
        conflict: false,
        currentVersion: version + 1,
        baseVersion,
        conflicts: [],
        nextFields: { ...fields, ...patch },
      };
    },
    [version, fields, comment, onUpdateComment, onApprove, onReject],
  );

  useAiApprovalBridge({
    documentId,
    title,
    version,
    status,
    applicant,
    amount,
    fields: {
      ...(fields || {}),
      comment: comment || '',
      attachmentsCount: attachments?.length ?? 0,
      attachmentNames: attachments?.map((a) => a.name).join(', ') || undefined,
    },
    onApplyPatch: handleApplyPatch,
    onRefreshLatest,
  });

  const handleTriggerAudit = () => {
    setIsOpen(true);
    const attachmentHint =
      attachments && attachments.length > 0
        ? `（含 ${attachments.length} 个附件：${attachments.map((a) => a.name).join('、')}）`
        : '';
    void handleSendMessage(
      `请对当前审批单据「${title}」(#${documentId}) ${attachmentHint}进行 AI 智能合规审查，结合企业知识库规章制度核查风险点并给出标准审批意见建议。`,
    );
  };

  return (
    <div
      data-testid="ai-approval-copilot-bar"
      className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-xs ${className}`}
    >
      <div className="flex items-center gap-2 text-foreground min-w-0">
        <Sparkles className="w-4 h-4 text-primary shrink-0" />
        <span className="font-medium truncate">
          AI 审批副驾驶已挂载当前单据（{documentId} · v{version}）
        </span>
        <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-muted-foreground">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
          乐观锁保护中
        </span>
      </div>

      <Button
        type="button"
        size="sm"
        data-testid="ai-copilot-audit-btn"
        onClick={handleTriggerAudit}
        className="h-7 px-3 text-xs gap-1.5"
      >
        <FileSearch className="w-3.5 h-3.5" />
        <span>AI 智能审查</span>
      </Button>
    </div>
  );
}
