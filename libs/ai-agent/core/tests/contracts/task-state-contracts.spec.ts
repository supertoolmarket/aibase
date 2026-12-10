import { describe, it, expect } from 'vitest';
import {
  TaskStatus,
  TERMINAL_TASK_STATUSES,
  isValidTaskStatusTransition,
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  AI_LEDGER_STORAGE_PROVIDER_TOKEN,
  STORAGE_PROVIDER_TOKEN,
  AI_FALLBACK_PROVIDER_TOKEN,
  AI_AUDIT_PROVIDER_TOKEN,
  newAiTaskId,
  newAiStepLedgerId,
  newAiSessionId,
  newAiMessageId,
  newAiInterventionId,
  newAiAuditId,
  isAiTaskId,
  isAiStepLedgerId,
  isPrefixedBase62Id,
  generateUuidV4,
  type AiTaskStorageProvider,
  type AiLedgerStorageProvider,
  type CancelStage,
  type WriteOperationProtocol,
  type StepLedgerStatus,
  type ReconcileVerdict,
  type TaskRecoveryContext,
} from '../../src';

describe('M12 Core 7态状态机契约、存储 SPI 与 ID 规范测试', () => {
  describe('【TC-M12-CORE-001】7态状态机流转白名单与终态不可逆全矩阵校验', () => {
    it('验证 7x7 = 49 组状态迁移矩阵，确保合法流转全通、非法流转与终态逆转全部阻断', () => {
      const allStatuses = Object.values(TaskStatus);
      expect(allStatuses).toHaveLength(7);

      const expectedAllowed: Record<TaskStatus, Set<TaskStatus>> = {
        [TaskStatus.RUNNING]: new Set([
          TaskStatus.WAITING_INPUT,
          TaskStatus.WAITING_APPROVAL,
          TaskStatus.COMPLETED,
          TaskStatus.FAILED,
          TaskStatus.CANCELLED,
        ]),
        [TaskStatus.WAITING_INPUT]: new Set([
          TaskStatus.RUNNING,
          TaskStatus.FAILED,
          TaskStatus.CANCELLED,
        ]),
        [TaskStatus.WAITING_APPROVAL]: new Set([
          TaskStatus.RUNNING,
          TaskStatus.REJECTED,
          TaskStatus.CANCELLED,
        ]),
        [TaskStatus.COMPLETED]: new Set(),
        [TaskStatus.FAILED]: new Set(),
        [TaskStatus.CANCELLED]: new Set(),
        [TaskStatus.REJECTED]: new Set(),
      };

      let checkedCount = 0;
      for (const from of allStatuses) {
        for (const to of allStatuses) {
          checkedCount++;
          const expected = expectedAllowed[from].has(to);
          expect(isValidTaskStatusTransition(from, to)).toBe(expected);
        }
      }
      expect(checkedCount).toBe(49);

      // 终态集合验证
      expect(TERMINAL_TASK_STATUSES.size).toBe(4);
      for (const terminal of [
        TaskStatus.COMPLETED,
        TaskStatus.FAILED,
        TaskStatus.CANCELLED,
        TaskStatus.REJECTED,
      ]) {
        expect(TERMINAL_TASK_STATUSES.has(terminal)).toBe(true);
        for (const target of allStatuses) {
          expect(isValidTaskStatusTransition(terminal, target)).toBe(false);
        }
      }

      // 跳步非法迁移验证
      expect(isValidTaskStatusTransition(TaskStatus.WAITING_INPUT, TaskStatus.COMPLETED)).toBe(false);
      expect(isValidTaskStatusTransition(TaskStatus.WAITING_APPROVAL, TaskStatus.COMPLETED)).toBe(false);
    });
  });

  describe('【TC-M12-CORE-002】存储 SPI 契约与注入令牌完整性校验', () => {
    it('注入令牌为互不相等的独立 Symbol，且存储端口类型完备', () => {
      expect(typeof AI_TASK_STORAGE_PROVIDER_TOKEN).toBe('symbol');
      expect(typeof AI_LEDGER_STORAGE_PROVIDER_TOKEN).toBe('symbol');
      expect(AI_TASK_STORAGE_PROVIDER_TOKEN).not.toBe(AI_LEDGER_STORAGE_PROVIDER_TOKEN);
      expect(AI_TASK_STORAGE_PROVIDER_TOKEN).not.toBe(STORAGE_PROVIDER_TOKEN);
      expect(AI_LEDGER_STORAGE_PROVIDER_TOKEN).not.toBe(STORAGE_PROVIDER_TOKEN);

      const verdicts: ReconcileVerdict[] = [
        'CONFIRMED_EXECUTED',
        'CONFIRMED_NOT_EXECUTED',
        'EXECUTING',
        'UNKNOWN',
      ];
      const ledgerStatuses: StepLedgerStatus[] = [
        'pending_call',
        'call_completed',
        'call_failed',
        'cancelled',
        'reconcile_required',
      ];
      const cancelStages: CancelStage[] = ['pre_execution', 'in_execution'];
      const protocols: WriteOperationProtocol[] = [
        'intra_db_transaction',
        'external_idempotent_fencing',
      ];
      const recoveryCtx: TaskRecoveryContext = {
        lastAssistantMessageId: 'aimsg_1',
        model: 'deepseek-chat',
        streamEpoch: 2,
        pendingTools: [
          {
            toolCallId: 'tc_1',
            toolName: 'bpm_approve_task',
            args: { id: '1' },
            idempotencyKey: 'k1',
            writeProtocol: 'intra_db_transaction',
          },
        ],
      };

      expect(verdicts).toHaveLength(4);
      expect(ledgerStatuses).toHaveLength(5);
      expect(cancelStages).toHaveLength(2);
      expect(protocols).toHaveLength(2);
      expect(recoveryCtx.streamEpoch).toBe(2);

      // 编译期 & 运行期接口桩验证
      const taskStorageStub: AiTaskStorageProvider = {
        createTaskRun: async () => ({} as any),
        getTaskRun: async () => null,
        getTaskRunForUpdate: async () => null,
        transitionState: async () => ({} as any),
        appendCheckpoint: async () => undefined,
        findUnfinishedTaskRuns: async () => [],
        beginTransaction: async () => ({
          txId: 'tx_1',
          commit: async () => undefined,
          rollback: async () => undefined,
        }),
      };

      const ledgerStorageStub: AiLedgerStorageProvider = {
        preBindLedger: async () => ({ isNew: true, ledger: {} as any }),
        getLedger: async () => null,
        getLedgerByIdempotencyKey: async () => null,
        hasAnyWriteOperations: async () => false,
        listWriteOperations: async () => [],
        atomicIncrementFencingToken: async () => 2,
        updateLedgerStatus: async () => undefined,
        atomicTakeoverLease: async () => ({ success: true, newFencingToken: 2 }),
      };

      expect(typeof taskStorageStub.beginTransaction).toBe('function');
      expect(typeof ledgerStorageStub.atomicTakeoverLease).toBe('function');
    });
  });

  describe('【TC-M12-CORE-003】单轨任务 ID 与账本 ID（21位 Base62）双向一致性校验', () => {
    it('连续生成 100 个任务 ID 与账本 ID 100% 匹配 21 位 Base62 契约且零碰撞，非法样本全部拒绝', () => {
      const taskIds = new Set<string>();
      const ledgerIds = new Set<string>();

      for (let i = 0; i < 100; i++) {
        const tid = newAiTaskId();
        const lid = newAiStepLedgerId();
        expect(tid).toMatch(/^aitask_[0-9A-Za-z]{21}$/);
        expect(lid).toMatch(/^ailedg_[0-9A-Za-z]{21}$/);
        expect(isAiTaskId(tid)).toBe(true);
        expect(isAiStepLedgerId(lid)).toBe(true);
        expect(isPrefixedBase62Id(tid, 'aitask')).toBe(true);
        expect(isPrefixedBase62Id(lid, 'ailedg')).toBe(true);
        taskIds.add(tid);
        ledgerIds.add(lid);
      }

      expect(taskIds.size).toBe(100);
      expect(ledgerIds.size).toBe(100);

      // 非法样本拒绝校验
      const rawUuid = generateUuidV4();
      const invalidSamples = [
        rawUuid,
        `aitask_${rawUuid}`,
        'aitask_short123',
        'aitask_' + 'a'.repeat(22),
        'task_' + 'a'.repeat(21),
        'ailedg_' + 'a'.repeat(21),
        'aitask_invalid-char_12345678',
        '',
        null,
        undefined,
        12345,
      ];

      for (const sample of invalidSamples) {
        expect(isAiTaskId(sample)).toBe(false);
      }
      expect(isAiStepLedgerId(`aitask_${'a'.repeat(21)}`)).toBe(false);

      // 验证会话/消息/M14工单与审计 ID 生成器及 SPI Token 唯一性
      const sid = newAiSessionId();
      const mid = newAiMessageId();
      const iid = newAiInterventionId();
      const aid = newAiAuditId();
      expect(sid).toMatch(/^aisess_[0-9A-Za-z]{21}$/);
      expect(mid).toMatch(/^aimsg_[0-9A-Za-z]{21}$/);
      expect(iid).toMatch(/^aiint_[0-9A-Za-z]{21}$/);
      expect(aid).toMatch(/^aiaud_[0-9A-Za-z]{21}$/);
      expect(typeof AI_FALLBACK_PROVIDER_TOKEN).toBe('symbol');
      expect(typeof AI_AUDIT_PROVIDER_TOKEN).toBe('symbol');

      const originalCrypto = globalThis.crypto;
      try {
        Object.defineProperty(globalThis, 'crypto', {
          value: undefined,
          configurable: true,
        });
        const fallbackId = newAiTaskId();
        expect(isAiTaskId(fallbackId)).toBe(true);
      } finally {
        Object.defineProperty(globalThis, 'crypto', {
          value: originalCrypto,
          configurable: true,
        });
      }
    });
  });
});
