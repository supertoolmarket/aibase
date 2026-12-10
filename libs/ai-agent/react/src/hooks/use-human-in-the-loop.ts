import { useState, useCallback, useRef, useMemo } from 'react';
import {
  TaskStatus,
  BusinessException,
  ErrorCode,
  stableJsonSerialize,
} from '@supertoolmarket/ai-agent-core';

export interface UseHumanInTheLoopOptions<
  TArgs extends Record<string, any> = Record<string, any>,
> {
  initialStatus?: TaskStatus;
  initialArgs?: TArgs;
  actionTicket?: string;
  ticketExpiresAt?: number;
  proposalVersion?: number;
  onApprove?: (finalArgs?: TArgs, actionTicket?: string) => void | Promise<void>;
  onReject?: (reason?: string) => void | Promise<void>;
  onRefreshTicket?: (modifiedArgs?: TArgs) => Promise<{
    actionTicket: string;
    ticketExpiresAt: number;
    proposalVersion?: number;
    args?: TArgs;
  }>;
}

export interface UseHumanInTheLoopReturn<
  TArgs extends Record<string, any> = Record<string, any>,
> {
  status: TaskStatus;
  isWaitingApproval: boolean;
  rejectionReason?: string;
  modifiedArgs: TArgs | undefined;
  setModifiedArgs: (nextArgs: TArgs) => void;
  isArgsModified: boolean;
  actionTicket?: string;
  ticketExpiresAt?: number;
  proposalVersion?: number;
  isTicketExpired: boolean;
  isSubmitting: boolean;
  actionError?: string;
  clearActionError: () => void;
  approve: (finalArgs?: TArgs) => void | Promise<void>;
  reject: (reason?: string) => void | Promise<void>;
  refreshTicket: (argsOverride?: TArgs) => Promise<void>;
}

/**
 * 人在回路 (HITL) 决策与审批状态管理 Hook
 * 1. 保留同步 `statusRef` 互斥锁，彻底规避 React 批量更新（Batching）下的并发重入竞争；
 * 2. 支持内联微调参数 (`modifiedArgs`)、防伪票据有效期感知与换绑 (`refreshTicket`)；
 * 3. 若异步 `onApprove` / `onReject` 发生失败，自动回滚至 `WAITING_APPROVAL` 并记录 `actionError` 供卡片内 Alert 展示。
 */
export function useHumanInTheLoop<
  TArgs extends Record<string, any> = Record<string, any>,
>(options: UseHumanInTheLoopOptions<TArgs> = {}): UseHumanInTheLoopReturn<TArgs> {
  const {
    initialStatus = TaskStatus.WAITING_APPROVAL,
    initialArgs,
    actionTicket: initialTicket,
    ticketExpiresAt: initialExpiresAt,
    proposalVersion: initialVersion,
    onApprove,
    onReject,
    onRefreshTicket,
  } = options;

  const [status, setStatus] = useState<TaskStatus>(initialStatus);
  const [rejectionReason, setRejectionReason] = useState<string | undefined>(undefined);
  const [modifiedArgs, setModifiedArgs] = useState<TArgs | undefined>(initialArgs);
  const [actionTicket, setActionTicket] = useState<string | undefined>(initialTicket);
  const [ticketExpiresAt, setTicketExpiresAt] = useState<number | undefined>(initialExpiresAt);
  const [proposalVersion, setProposalVersion] = useState<number | undefined>(initialVersion);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | undefined>(undefined);

  const statusRef = useRef<TaskStatus>(initialStatus);

  const isArgsModified = useMemo(() => {
    if (initialArgs === undefined && modifiedArgs === undefined) return false;
    return stableJsonSerialize(initialArgs ?? {}) !== stableJsonSerialize(modifiedArgs ?? {});
  }, [initialArgs, modifiedArgs]);

  const isTicketExpired = Boolean(ticketExpiresAt !== undefined && ticketExpiresAt <= Date.now());

  const clearActionError = useCallback(() => {
    setActionError(undefined);
  }, []);

  const approve = useCallback(
    (overrideArgs?: TArgs) => {
      if (statusRef.current !== TaskStatus.WAITING_APPROVAL) {
        throw new BusinessException(
          ErrorCode.AI_PERMISSION_DENIED,
          `当前任务状态 [${statusRef.current}] 不允许执行决策操作，仅允许在 [${TaskStatus.WAITING_APPROVAL}] 态下进行批准`,
        );
      }

      statusRef.current = TaskStatus.RUNNING;
      setStatus(TaskStatus.RUNNING);
      setActionError(undefined);

      const effectiveArgs = overrideArgs !== undefined ? overrideArgs : modifiedArgs;
      if (!onApprove) {
        return;
      }

      const maybePromise = onApprove(effectiveArgs, actionTicket);
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        setIsSubmitting(true);
        return Promise.resolve(maybePromise)
          .then(() => {
            setIsSubmitting(false);
          })
          .catch((err: any) => {
            statusRef.current = TaskStatus.WAITING_APPROVAL;
            setStatus(TaskStatus.WAITING_APPROVAL);
            setIsSubmitting(false);
            setActionError(err?.message || '批准执行失败，请检查参数或重新确认');
            throw err;
          });
      }
    },
    [onApprove, modifiedArgs, actionTicket],
  );

  const reject = useCallback(
    (reason?: string) => {
      if (statusRef.current !== TaskStatus.WAITING_APPROVAL) {
        throw new BusinessException(
          ErrorCode.AI_PERMISSION_DENIED,
          `当前任务状态 [${statusRef.current}] 不允许执行决策操作，仅允许在 [${TaskStatus.WAITING_APPROVAL}] 态下进行拒绝`,
        );
      }

      statusRef.current = TaskStatus.REJECTED;
      setStatus(TaskStatus.REJECTED);
      setRejectionReason(reason);
      setActionError(undefined);

      if (!onReject) {
        return;
      }

      const maybePromise = onReject(reason);
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        setIsSubmitting(true);
        return Promise.resolve(maybePromise)
          .then(() => {
            setIsSubmitting(false);
          })
          .catch((err: any) => {
            statusRef.current = TaskStatus.WAITING_APPROVAL;
            setStatus(TaskStatus.WAITING_APPROVAL);
            setIsSubmitting(false);
            setActionError(err?.message || '拒绝操作失败，请重试');
            throw err;
          });
      }
    },
    [onReject],
  );

  const refreshTicket = useCallback(
    async (argsOverride?: TArgs) => {
      if (!onRefreshTicket) return;
      setIsSubmitting(true);
      setActionError(undefined);
      try {
        const res = await onRefreshTicket(argsOverride !== undefined ? argsOverride : modifiedArgs);
        if (res?.actionTicket) setActionTicket(res.actionTicket);
        if (res?.ticketExpiresAt !== undefined) setTicketExpiresAt(res.ticketExpiresAt);
        if (res?.proposalVersion !== undefined) setProposalVersion(res.proposalVersion);
        if (res?.args !== undefined) setModifiedArgs(res.args);
      } catch (err: any) {
        setActionError(err?.message || '刷新防伪票据失败，请重试');
        throw err;
      } finally {
        setIsSubmitting(false);
      }
    },
    [onRefreshTicket, modifiedArgs],
  );

  return {
    status,
    isWaitingApproval: status === TaskStatus.WAITING_APPROVAL,
    rejectionReason,
    modifiedArgs,
    setModifiedArgs,
    isArgsModified,
    actionTicket,
    ticketExpiresAt,
    proposalVersion,
    isTicketExpired,
    isSubmitting,
    actionError,
    clearActionError,
    approve,
    reject,
    refreshTicket,
  };
}
