import { useMemo } from 'react';
import type { ApplyBusinessPatchResult } from '@stm/ai-agent-core';
import { useBusinessBridge } from '@stm/ai-agent-react';

const EMPTY_FIELDS: Record<string, unknown> = {};

export interface UseAiApprovalBridgeOptions {
  /** 审批单据或任务唯一 ID */
  documentId: string;
  /** 单据标题 */
  title: string;
  /** 当前乐观锁版本号 */
  version: number;
  /** 单据审批状态 */
  status?: string;
  /** 申请人姓名 */
  applicant?: string;
  /** 涉及审批金额 */
  amount?: number | string;
  /** 详细表单字段字典 */
  fields?: Record<string, unknown>;
  /** 筛选参数字典（若位于待办列表视图） */
  filters?: Record<string, unknown>;
  /** 状态补丁应用回调（AI 卡片点击批准/驳回/修改字段时触发） */
  onApplyPatch?: (
    patch: Record<string, unknown>,
    baseVersion: number,
  ) => Promise<ApplyBusinessPatchResult | void> | ApplyBusinessPatchResult | void;
  /** 刷新单据最新服务端状态回调 */
  onRefreshLatest?: () => Promise<void> | void;
  /** 是否启用自动挂载，默认 true */
  enabled?: boolean;
}

/**
 * Admin 2.0 审批业务单据上下文与乐观锁桥接适配 Hook
 * 在审批单据详情或待办视图页面调用，自动将单据切片注入 AI 视口上下文，并在单据关闭时清理
 */
export function useAiApprovalBridge({
  documentId,
  title,
  version,
  status,
  applicant,
  amount,
  fields = EMPTY_FIELDS,
  filters,
  onApplyPatch,
  onRefreshLatest,
  enabled = true,
}: UseAiApprovalBridgeOptions) {
  const mergedFields = useMemo(() => {
    const res: Record<string, unknown> = { ...fields };
    if (applicant !== undefined) res.applicant = applicant;
    if (amount !== undefined) res.amount = amount;
    return res;
  }, [fields, applicant, amount]);

  return useBusinessBridge({
    entityType: 'approval_document',
    entityId: documentId,
    title,
    version,
    status,
    fields: mergedFields,
    filters,
    onApplyPatch,
    onRefreshLatest,
    enabled,
  });
}
