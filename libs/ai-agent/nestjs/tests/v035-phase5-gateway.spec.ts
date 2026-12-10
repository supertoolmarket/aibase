import { describe, it, expect, vi } from 'vitest';
import {
  ErrorCode,
  BusinessException,
  ExecutionMode,
  TaskStatus,
} from '@supertoolmarket/ai-agent-core';
import {
  normalizeTasksEndpoint,
  AiTaskControllerBase,
} from '../src/controllers/ai-task.controller';
import {
  filterWriteToolsForRegenerate,
  parseCanonicalStepNumber,
  formatStepAckKey,
  mergeServerToolResults,
  lookupStepAck,
  stableJsonSerialize,
  normalizeToolsForAiSdk,
  appendReasoningDelta,
  sanitizeDanglingToolInvocations,
} from '../src/controllers/gateway/gateway-protocol.utils';
import { assembleChatRequestContext } from '../src/controllers/gateway/gateway-context-assembler';

describe('v0.35 Phase 5: AI Gateway & Task Controller Full Coverage', () => {
  describe('ai-task.controller: normalizeTasksEndpoint & AiTaskControllerBase', () => {
    it('normalizeTasksEndpoint handles various path formats', () => {
      expect(normalizeTasksEndpoint('')).toBe('ai-agent/tasks');
      expect(normalizeTasksEndpoint('   ')).toBe('ai-agent/tasks');
      expect(normalizeTasksEndpoint('/ai-agent/chat/')).toBe('ai-agent/tasks');
      expect(normalizeTasksEndpoint('chat')).toBe('tasks');
      expect(normalizeTasksEndpoint('/custom/endpoint/')).toBe('custom/endpoint');
    });

    it('AiTaskControllerBase.handleGetTask handles missing task, authorization, tombstone and fallback user keys', async () => {
      const mockCancellation = {};
      const mockTaskStorage = {
        getTaskRun: vi.fn(async (_c, id) => {
          if (id === 'task-exists') {
            return {
              id: 'task-exists',
              tenantId: 'tenant-1',
              userId: 'user-1',
              status: TaskStatus.RUNNING,
            };
          }
          if (id === 'task-other-user') {
            return {
              id: 'task-other-user',
              tenantId: 'tenant-1',
              userId: 'user-2', // different user
              status: TaskStatus.RUNNING,
            };
          }
          return null;
        }),
      };
      const mockTaskRegistry = {
        verifyOwnership: vi.fn(),
        getTask: vi.fn((id) => {
          if (id === 'task-registry-only') {
            return {
              record: { status: TaskStatus.WAITING_APPROVAL, data: { streamEpoch: 2 } },
            };
          }
          if (id === 'task-tombstone-only') {
            return {
              tombstone: { status: TaskStatus.FAILED },
            };
          }
          return null;
        }),
      };

      const ctrl = new AiTaskControllerBase(
        mockCancellation as any,
        mockTaskStorage as any,
        mockTaskRegistry as any,
      );

      const validReq: any = {
        user: { tenantId: 'tenant-1', id: 'user-1' },
      };

      // Missing user
      await expect(ctrl.handleGetTask('task-1', {} as any)).rejects.toThrow(
        'Authentication required',
      );

      // Missing taskId
      await expect(ctrl.handleGetTask('', validReq)).rejects.toThrow('Missing taskId');

      // Found in storage
      const res1 = await ctrl.handleGetTask('task-exists', validReq);
      expect((res1 as any).data.id).toBe('task-exists');

      // Forbidden access to other user's task
      await expect(ctrl.handleGetTask('task-other-user', validReq)).rejects.toThrow(
        'Cannot access task owned by another user',
      );

      // Fallback to taskRegistry record
      const resRegistry = await ctrl.handleGetTask('task-registry-only', validReq);
      expect((resRegistry as any).data.id).toBe('task-registry-only');
      expect((resRegistry as any).data.streamEpoch).toBe(2);

      // Fallback to taskRegistry tombstone
      const resTombstone = await ctrl.handleGetTask('task-tombstone-only', validReq);
      expect((resTombstone as any).data.status).toBe(TaskStatus.FAILED);

      // Fallback user keys: userId and default tenantId
      const reqFallbackUser: any = {
        user: { userId: 'user-uid-only' }, // no tenantId, no id
      };
      mockTaskStorage.getTaskRun.mockResolvedValueOnce({
        id: 'task-fallback-user',
        tenantId: 'default',
        userId: 'user-uid-only',
        status: TaskStatus.RUNNING,
      } as any);
      const resFallback = await ctrl.handleGetTask('task-fallback-user', reqFallbackUser);
      expect((resFallback as any).data.tenantId).toBe('default');

      // Not found anywhere
      await expect(ctrl.handleGetTask('task-404', validReq)).rejects.toThrow('not found');

      // Cancellation and HITL guards
      await expect(ctrl.handleCancelTask('', {}, validReq)).rejects.toThrow(
        'Missing taskId for cancellation',
      );
      await expect(ctrl.handleRefreshHitlTicket('t1', {}, validReq)).rejects.toThrow(
        'HITL gateway delegate is not initialized',
      );
      await expect(ctrl.handleHitlDecision('t1', {}, validReq)).rejects.toThrow(
        'HITL gateway delegate is not initialized',
      );
    });

    it('createAiTaskController caches controller class and invokes routing methods', async () => {
      const { createAiTaskController } = await import('../src/controllers/ai-task.controller');
      const Class1 = createAiTaskController('my-team/custom-tasks');
      const Class2 = createAiTaskController('my-team/custom-tasks');
      expect(Class1).toBe(Class2); // tests taskControllerCache hit

      const mockCancellation = {
        cancelTask: vi.fn(async () => ({ success: true, taskId: 't1' })),
      };
      const mockTaskStorage = {
        getTaskRun: vi.fn(async () => ({
          id: 'task-100',
          tenantId: 'tenant-1',
          userId: 'user-1',
          status: TaskStatus.RUNNING,
        })),
      };
      const mockDelegate = {
        handleRefreshHitlTicket: vi.fn(async () => ({ refreshed: true })),
        handleHitlDecision: vi.fn(async () => ({ decision: 'APPROVE' })),
      };
      const mockActionTicket = {
        getHitlDelegate: vi.fn(() => mockDelegate),
      };

      const inst = new Class1(
        mockCancellation as any,
        mockTaskStorage as any,
        undefined,
        undefined,
        mockActionTicket as any,
      );

      const req: any = { user: { tenantId: 'tenant-1', id: 'user-1' } };
      const res: any = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      };

      await inst.getTask('task-100', res, req);
      expect(res.json).toHaveBeenCalled();

      await inst.cancelTask('task-100', {}, res, req);
      expect(res.json).toHaveBeenCalled();

      await inst.refreshHitlTicket('task-100', {}, res, req);
      expect(res.json).toHaveBeenCalled();

      await inst.hitlDecision('task-100', {}, res, req);
      expect(res.json).toHaveBeenCalled();
    });
  });

  describe('gateway-protocol.utils edge cases', () => {
    it('filterWriteToolsForRegenerate filters write tools and keeps read tools', () => {
      const tools = {
        read_tool: { executionMode: ExecutionMode.AUTONOMOUS },
        write_tool: { executionMode: ExecutionMode.AUTONOMOUS, writeProtocol: 'intra_db_transaction' },
      };
      const filtered = filterWriteToolsForRegenerate(tools);
      expect(filtered.read_tool).toBeDefined();
      expect(filtered.write_tool).toBeUndefined();
    });

    it('parseCanonicalStepNumber handles string and numbers', () => {
      expect(parseCanonicalStepNumber('step_3')).toBe(3);
      expect(parseCanonicalStepNumber(4)).toBe(4);
      expect(parseCanonicalStepNumber('invalid')).toBeUndefined();
    });

    it('formatStepAckKey', () => {
      expect(formatStepAckKey(2)).toBe('step_2');
      expect(formatStepAckKey('3')).toBe('step_3');
    });

    it('mergeServerToolResults combines client and server results', () => {
      const incoming = [{ toolCallId: 'call-1', output: 'v1' }];
      const latest = [
        { toolCallId: 'call-1', output: 'v2', extraField: true },
        { toolCallId: 'call-2', output: 'new' },
      ];
      const merged = mergeServerToolResults(incoming, latest);
      expect(merged.length).toBe(2);
      const call1 = merged.find((m) => m.toolCallId === 'call-1');
      expect(call1.output).toBe('v2');
      expect(call1.extraField).toBe(true);
    });

    it('lookupStepAck resolves by direct key, canonical key, or fallback', () => {
      const acks = {
        step_2: { approved: true },
        '3': { approved: false },
      };
      expect(lookupStepAck(acks, 'step_2', 1)).toEqual({ approved: true });
      expect(lookupStepAck(acks, 2, 1)).toEqual({ approved: true });
      expect(lookupStepAck(acks, '3', 1)).toEqual({ approved: false });
      expect(lookupStepAck(acks, 'step_99', 1)).toBeUndefined();
      expect(lookupStepAck(undefined, 'step_2', 1)).toBeUndefined();
    });

    it('stableJsonSerialize creates deterministic sorted JSON string', () => {
      expect(stableJsonSerialize(null)).toBe('null');
      expect(stableJsonSerialize('text')).toBe('"text"');
      expect(stableJsonSerialize([2, 1])).toBe('[2,1]');

      const obj1 = { b: 2, a: 1 };
      const obj2 = { a: 1, b: 2 };
      expect(stableJsonSerialize(obj1)).toBe(stableJsonSerialize(obj2));
      expect(stableJsonSerialize(obj1)).toBe('{"a":1,"b":2}');
    });

    it('normalizeToolsForAiSdk and reasoning / dangling helpers', () => {
      expect(normalizeToolsForAiSdk(undefined)).toBeUndefined();

      // reasoning delta
      const msg: any = { role: 'assistant', parts: [] };
      appendReasoningDelta(msg, 'Thinking step 1... ');
      appendReasoningDelta(msg, 'Thinking step 2...');
      expect(msg.reasoning).toContain('Thinking step 1... Thinking step 2...');

      // dangling tool invocations sanitizer
      const dangling = [
        {
          role: 'assistant',
          toolInvocations: [{ toolCallId: 'c1', toolName: 'test', state: 'call' }],
        },
      ];
      const sanitized = sanitizeDanglingToolInvocations(dangling);
      expect(sanitized![0].toolInvocations[0].state).toBe('result');
      expect(sanitized![0].toolInvocations[0].result.aborted).toBe(true);
    });
  });

  describe('gateway-context-assembler edge cases', () => {
    it('assembleChatRequestContext with viewport, attachments, regenerate lock and prompt parts', async () => {
      const mockReq: any = {
        headers: { 'x-tenant-id': 'tenant-test', 'x-member-id': 'member-test' },
        user: { tenantId: 'tenant-test', membershipId: 'member-test' },
      };

      const baseParams = {
        context: { toolRegistry: undefined } as any,
        storageCtxForChat: { tenantId: 'tenant-test', memberId: 'member-test' },
        buildMergedTools: () => ({}),
        taskId: 'task-100',
        taskRef: { record: {} as any },
      };

      // 1. excessive attachments throws AI_TOOL_VALIDATION_FAILED
      const tooManyAttachments = Array.from({ length: 15 }, (_, i) => ({
        kind: 'document',
        name: `doc-${i}.txt`,
        extractedText: 'sample text',
      }));

      expect(() =>
        assembleChatRequestContext({
          ...baseParams,
          body: { attachments: tooManyAttachments, messages: [{ role: 'user', content: 'hello' }] },
          req: mockReq,
        }),
      ).toThrow('单条消息最多附加');

      // 2. valid viewport, system, attachments and regenerate
      const context: any = await assembleChatRequestContext({
        ...baseParams,
        body: {
          system: 'Custom Base System Prompt',
          viewport: { width: 1920, height: 1080 },
          regenerate: { disableWriteTools: true },
          attachments: [
            { kind: 'image', dataUrl: 'data:image/png;base64,iVBORw0KGgo' },
            { kind: 'document', name: 'guide.txt', extractedText: 'Guide content' },
          ],
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Analyze this guide' },
              ],
            },
          ],
        },
        req: mockReq,
      });

      expect(context.composedSystemPrompt).toContain('Custom Base System Prompt');
      expect(context.composedSystemPrompt).toContain('重新生成防重锁');
      expect(context.preparedMessages).toBeDefined();
    });
  });

  describe('gateway-continuation-hitl: HITL & continuation state machine', () => {
    it('runHandleClientTools parameter validation, conflicts and idempotency', async () => {
      const {
        runHandleClientTools,
        runEnsureHitlTaskRecord,
        runHandleRefreshHitlTicket,
        runHandleHitlDecision,
      } = await import('../src/controllers/gateway/gateway-continuation-hitl');

      const mockDeps: any = {
        resolveMemberId: () => 'user-1',
        taskRegistry: {
          verifyOwnership: vi.fn(),
          getTask: vi.fn((taskId: string) => {
            if (taskId === 'task-tombstone') {
              return { tombstone: { status: TaskStatus.CANCELLED, stepSubmissionAcks: {} } };
            }
            if (taskId === 'task-ack-exists') {
              return {
                record: {
                  status: TaskStatus.RUNNING,
                  data: {
                    stepCount: 1,
                    stepSubmissionAcks: { step_1: { acknowledgedAt: '2026-01-01', status: 'ACKNOWLEDGED' } },
                  },
                },
              };
            }
            if (taskId === 'task-wrong-status') {
              return { record: { status: TaskStatus.COMPLETED, data: {} } };
            }
            if (taskId === 'task-running') {
              return {
                record: {
                  status: TaskStatus.RUNNING,
                  data: { stepCount: 1 },
                },
              };
            }
            return null;
          }),
        },
        hasPendingHitlTools: vi.fn().mockReturnValue(false),
      };

      // 1. Missing taskId
      await expect(
        runHandleClientTools(mockDeps, { taskId: '', toolResults: [] }),
      ).rejects.toThrow('Missing taskId for client tools submission');

      // 2. Task not found
      await expect(
        runHandleClientTools(mockDeps, { taskId: 'task-not-found', toolResults: [{ toolCallId: 'c1' }] }),
      ).rejects.toThrow('not found or ownership not registered');

      // 3. Existing ACK returns immediately
      const ackRes = await runHandleClientTools(mockDeps, {
        taskId: 'task-ack-exists',
        stepId: 'step_1',
        toolResults: [{ toolCallId: 'c1' }],
      });
      expect(ackRes.code).toBe('SUCCESS');
      expect((ackRes.data as any).status).toBe('ACKNOWLEDGED');

      // 4. Task in tombstone throws conflict
      await expect(
        runHandleClientTools(mockDeps, {
          taskId: 'task-tombstone',
          stepId: 'step_2',
          toolResults: [{ toolCallId: 'c1' }],
        }),
      ).rejects.toThrow('is already in terminal state');

      // 5. Task in wrong status throws conflict
      await expect(
        runHandleClientTools(mockDeps, {
          taskId: 'task-wrong-status',
          toolResults: [{ toolCallId: 'c1' }],
        }),
      ).rejects.toThrow();

      // 6. runEnsureHitlTaskRecord tombstone conflict and aggregation init
      const mockAgg = {
        getState: vi.fn().mockReturnValue(null),
        initTask: vi.fn(),
      };
      const mockHitlDeps: any = {
        buildStorageContext: (ctx: any) => ({ tenantId: ctx.tenantId || 't1', memberId: ctx.user?.id || 'u1' }),
        resolveLiveExecutionContext: vi.fn().mockResolvedValue({ permissions: [] }),
        ensureHitlTaskRecord: vi.fn().mockResolvedValue({
          id: 't-1',
          status: TaskStatus.WAITING_APPROVAL,
          data: {
            stepCount: 1,
            pendingTools: [{ toolCallId: 'c-1', toolName: 'test_tool', args: {} }],
          },
        }),
        serverToolRegistry: {
          getTool: vi.fn().mockReturnValue(undefined),
        },
        buildRecoveryContext: vi.fn().mockReturnValue({}),
        persistTaskCheckpoint: vi.fn().mockResolvedValue({}),
        persistAssistantProgress: vi.fn().mockResolvedValue({}),
        taskRegistry: {
          verifyOwnership: vi.fn(),
          getTask: vi.fn((id: string) => {
            if (id === 'hitl-tombstone') {
              return { tombstone: { status: TaskStatus.CANCELLED } };
            }
            if (id === 'hitl-waiting') {
              return {
                record: {
                  status: TaskStatus.WAITING_APPROVAL,
                  data: { pendingTools: [{ toolCallId: 'call-1', requiresApproval: true }] },
                },
              };
            }
            return null;
          }),
        },
        aggregation: mockAgg,
        taskStorage: {
          getTaskRun: vi.fn().mockResolvedValue({
            id: 'hitl-storage',
            status: TaskStatus.WAITING_APPROVAL,
            data: {},
          }),
        },
      };

      await expect(
        runEnsureHitlTaskRecord(mockHitlDeps, { tenantId: 't1', memberId: 'm1' } as any, 'hitl-tombstone'),
      ).rejects.toThrow('is already in terminal state');

      const hitlRec = await runEnsureHitlTaskRecord(
        mockHitlDeps,
        { tenantId: 't1', memberId: 'm1' } as any,
        'hitl-waiting',
      );
      expect(hitlRec.status).toBe(TaskStatus.WAITING_APPROVAL);
      expect(mockAgg.initTask).toHaveBeenCalledWith('hitl-waiting', true);

      // 7. runHandleRefreshHitlTicket validation and service check
      await expect(
        runHandleRefreshHitlTicket(mockHitlDeps, '', { taskId: '', toolCallId: '' } as any),
      ).rejects.toThrow('Missing taskId or toolCallId');

      await expect(
        runHandleRefreshHitlTicket(mockHitlDeps, 't-1', { toolCallId: 'c-1' } as any),
      ).rejects.toThrow('ActionTicketService is required');

      const mockTicketService = {
        refreshTicket: vi.fn().mockReturnValue({
          ticket: 'new-ticket-token',
          expiresAt: new Date(Date.now() + 60000).toISOString(),
          proposalVersion: 1,
          payload: { nonce: 'nonce-1', argsHash: 'hash-1' },
        }),
      };
      const refreshRes = await runHandleRefreshHitlTicket(
        { ...mockHitlDeps, actionTicketService: mockTicketService },
        't-1',
        { toolCallId: 'c-1' } as any,
        { headers: {}, user: { tenantId: 't1', id: 'u1' } } as any,
      );
      expect(refreshRes.code).toBe(ErrorCode.SUCCESS);
      expect(refreshRes.data.actionTicket).toBe('new-ticket-token');

      // 8. runHandleHitlDecision payload validation, status check and missing toolCall
      await expect(
        runHandleHitlDecision(mockHitlDeps, 't-1', { toolCallId: 'c-1', decision: 'invalid' as any }),
      ).rejects.toThrow('Invalid HITL decision payload');

      const mockDecisionDeps: any = {
        resolveMemberId: () => 'u1',
        resolveStorageContext: () => ({ tenantId: 't1', memberId: 'u1' }),
        buildStorageContext: (ctx: any) => ({ tenantId: ctx.tenantId || 't1', memberId: ctx.user?.id || 'u1' }),
        resolveLiveExecutionContext: vi.fn().mockResolvedValue({ permissions: [] }),
        persistTaskTransition: vi.fn().mockResolvedValue({}),
        persistAssistantProgress: vi.fn().mockResolvedValue({}),
        collectExpectedHitlToolIds: vi.fn().mockReturnValue([]),
        collectExpectedClientToolIds: vi.fn().mockReturnValue([]),
        hasPendingHitlTools: vi.fn().mockReturnValue(false),
        serverToolRegistry: {
          executeTool: vi.fn().mockResolvedValue({ status: 200, data: 'tool_ok' }),
          getTool: vi.fn().mockReturnValue(undefined),
        },
        ensureHitlTaskRecord: vi.fn(async (_s, id) => {
          if (id === 'task-not-waiting') return { status: TaskStatus.RUNNING };
          if (id === 'task-no-tool') return { status: TaskStatus.WAITING_APPROVAL, data: { pendingTools: [] } };
          return {
            status: TaskStatus.WAITING_APPROVAL,
            data: {
              stepCount: 1,
              pendingTools: [
                { toolCallId: 'call-approve', toolName: 'write_file', args: {}, actionTicket: 'ticket-approve' },
                { toolCallId: 'call-reject', toolName: 'delete_file', args: {}, actionTicket: 'ticket-reject' },
              ],
            },
          };
        }),
        actionTicketService: {
          issueTicket: vi.fn().mockResolvedValue({ ticket: 'approved-ticket' }),
          preVerifyTicket: vi.fn(),
          revokeTicket: vi.fn(),
          revokeTaskTickets: vi.fn(),
        },
        taskRegistry: {
          updateTaskRecord: vi.fn(),
          setTaskStatus: vi.fn(),
          getTask: vi.fn().mockReturnValue({ record: { status: TaskStatus.WAITING_APPROVAL, data: {} } }),
        },
        appendGatewayEvent: vi.fn(),
        advanceLoopOrTerminate: vi.fn().mockResolvedValue(undefined),
        finalizeTaskLifecycle: vi.fn().mockResolvedValue({}),
      };

      const mockHitlReq: any = { headers: {}, user: { tenantId: 't1', id: 'u1' } };

      await expect(
        runHandleHitlDecision(mockDecisionDeps, 'task-not-waiting', { toolCallId: 'call-approve', decision: 'approve' } as any, mockHitlReq),
      ).rejects.toThrow('expected waiting_approval');

      await expect(
        runHandleHitlDecision(mockDecisionDeps, 'task-no-tool', { toolCallId: 'call-missing', decision: 'approve' } as any, mockHitlReq),
      ).rejects.toThrow('not found in task');

      // Approve decision
      const approveRes = await runHandleHitlDecision(
        mockDecisionDeps,
        'task-valid',
        { toolCallId: 'call-approve', decision: 'approve' } as any,
        mockHitlReq,
      );
      expect(approveRes.code).toBe(ErrorCode.SUCCESS);
      expect(approveRes.data.decision).toBe('approve');

      // Reject decision
      const rejectRes = await runHandleHitlDecision(
        mockDecisionDeps,
        'task-valid',
        { toolCallId: 'call-reject', decision: 'reject', reason: 'User denied' } as any,
        mockHitlReq,
      );
      expect(rejectRes.code).toBe(ErrorCode.SUCCESS);
      expect(rejectRes.data.decision).toBe('reject');
    });
  });
});
