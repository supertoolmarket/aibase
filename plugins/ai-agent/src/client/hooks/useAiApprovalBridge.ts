import { useMemo } from 'react';
import type { ApplyBusinessPatchResult } from '@supertoolmarket/ai-agent-core';
import { useBusinessBridge } from '@supertoolmarket/ai-agent-react';

const EMPTY_FIELDS: Record<string, unknown> = {};

export interface UseAiApprovalBridgeOptions {
  documentId: string;
  title: string;
  version: number;
  status?: string;
  applicant?: string;
  amount?: number | string;
  fields?: Record<string, unknown>;
  filters?: Record<string, unknown>;
  onApplyPatch?: (
    patch: Record<string, unknown>,
    baseVersion: number,
  ) => Promise<ApplyBusinessPatchResult | void> | ApplyBusinessPatchResult | void;
  onRefreshLatest?: () => Promise<void> | void;
  enabled?: boolean;
}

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
