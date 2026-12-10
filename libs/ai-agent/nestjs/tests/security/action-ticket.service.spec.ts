import { describe, it, expect, afterEach, vi } from 'vitest';
import { type ExecutionContext } from '@nestjs/common';
import {
  ErrorCode,
  TaskStatus,
  ExecutionMode,
  type AiTaskRunSummary,
} from '@supertoolmarket/ai-agent-core';
import {
  ActionTicketService,
  HumanPresenceGuard,
  TaskRegistryService,
} from '../../src';

function decodeTicketPayload(ticket: string) {
  const parts = ticket.split('.');
  return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
}

describe('M13 防伪票据服务与真人在场守卫测试 (TC-M13-TICKET-001 ~ 006 & GUARD-001)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('【TC-M13-TICKET-001】七元组绑定、stableJsonSerialize 参数哈希确定性与 HMAC-SHA256 签发', () => {
    const svc = new ActionTicketService({ secret: 'test-secret-001', ttlMs: 300_000 });
    const args1 = { comment: '出差', assignee: 'xiaowang', taskId: 't_1' };
    const args2 = { taskId: 't_1', assignee: 'xiaowang', comment: '出差', extraUndefined: undefined };

    const issued = svc.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'mem_1',
      taskId: 'aitask_1',
      toolCallId: 'tc_1',
      toolName: 'approval_transfer_task',
      args: args1,
    });

    expect(issued.ticket).toMatch(/^at_v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const decoded = decodeTicketPayload(issued.ticket);
    expect(decoded.v).toBe(1);
    expect(decoded.nonce).toMatch(/^[a-f0-9]{32}$/);
    expect(decoded.proposalVersion).toBe(1);
    expect(decoded.expiresAt - decoded.issuedAt).toBe(300_000);
    expect(svc.computeArgsHash(args2)).toBe(decoded.argsHash);
    expect(decoded.argsHash).toHaveLength(64);

    const preChecked = svc.preVerifyTicket(issued.ticket, {
      tenantId: 'tnt_demo',
      memberId: 'mem_1',
      taskId: 'aitask_1',
      toolCallId: 'tc_1',
      toolName: 'approval_transfer_task',
      args: args2,
    });
    expect(preChecked.nonce).toBe(decoded.nonce);
    expect(svc.getTicketStatus(issued.ticket)).toBe('PENDING');
  });

  it('【TC-M13-TICKET-002】七步严格验签序之格式、签名、身份与槽位绑定阻断测试', () => {
    const svc = new ActionTicketService({ secret: 'test-secret-002' });
    const expectedBase = {
      tenantId: 'tnt_demo',
      memberId: 'mem_1',
      taskId: 'aitask_1',
      toolCallId: 'tc_1',
      toolName: 'approval_transfer_task',
      args: { taskId: 't_1', assignee: 'xiaowang' },
    };
    const { ticket } = svc.issueTicket(expectedBase);

    // 样本 A: 缺失或格式损坏 (428)
    for (const badTicket of ['', undefined, 'invalid_token', 'at_v1.only_two', 'at_v2.abc.def']) {
      for (const fn of [
        () => svc.preVerifyTicket(badTicket, expectedBase),
        () => svc.verifyAndConsumeTicket(badTicket, expectedBase),
      ]) {
        try {
          fn();
          expect.unreachable('should throw');
        } catch (err: any) {
          expect(err.code).toBe(ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED);
          expect(err.details?.hardGate).toBe(true);
          expect(['TICKET_MISSING', 'TICKET_MALFORMED']).toContain(err.details?.reason);
        }
      }
    }

    // 样本 B: 伪造/篡改签名 (403)
    const lastChar = ticket.slice(-1);
    const tamperedSigTicket = `${ticket.slice(0, -1)}${lastChar === 'A' ? 'B' : 'A'}`;
    const wrongKeySvc = new ActionTicketService({ secret: 'wrong-secret' });
    const wrongSigned = wrongKeySvc.issueTicket(expectedBase).ticket;
    for (const badSig of [tamperedSigTicket, wrongSigned, 'at_v1.bad_base64.sig']) {
      try {
        svc.verifyAndConsumeTicket(badSig, expectedBase);
        expect.unreachable('should throw');
      } catch (err: any) {
        expect(err.code).toBe(ErrorCode.AI_PERMISSION_DENIED);
        expect(err.details?.hardGate).toBe(true);
        expect(err.details?.reason).toBe('TICKET_SIGNATURE_INVALID');
      }
    }

    // 样本 C: 跨租户/跨成员盗用 (403)
    for (const identityAttack of [
      { ...expectedBase, tenantId: 'tnt_evil' },
      { ...expectedBase, memberId: 'mem_bob' },
    ]) {
      try {
        svc.verifyAndConsumeTicket(ticket, identityAttack);
        expect.unreachable('should throw');
      } catch (err: any) {
        expect(err.code).toBe(ErrorCode.AI_PERMISSION_DENIED);
        expect(err.details?.hardGate).toBe(true);
        expect(err.details?.reason).toBe('TICKET_IDENTITY_MISMATCH');
      }
    }

    // 样本 D: 跨任务/跨槽位/跨工具移花接木 (403)
    for (const contextAttack of [
      { ...expectedBase, taskId: 'aitask_other' },
      { ...expectedBase, toolCallId: 'tc_other' },
      { ...expectedBase, toolName: 'other_write_tool' },
    ]) {
      try {
        svc.verifyAndConsumeTicket(ticket, contextAttack);
        expect.unreachable('should throw');
      } catch (err: any) {
        expect(err.code).toBe(ErrorCode.AI_PERMISSION_DENIED);
        expect(err.details?.hardGate).toBe(true);
        expect(err.details?.reason).toBe('TICKET_CONTEXT_MISMATCH');
      }
    }

    // 原合法票据保持 PENDING
    expect(svc.getTicketStatus(ticket)).toBe('PENDING');
  });

  it('【TC-M13-TICKET-003】单次消费 CAS 状态机与并发重放攻击阻断测试', async () => {
    const svc = new ActionTicketService({ secret: 'test-secret-003' });
    const expected = {
      tenantId: 'tnt_demo',
      memberId: 'mem_1',
      taskId: 'aitask_1',
      toolCallId: 'tc_1',
      toolName: 'approval_transfer_task',
      args: { taskId: 't_1', assignee: 'xiaowang' },
    };
    const { ticket } = svc.issueTicket(expected);

    const results = await Promise.allSettled([
      Promise.resolve().then(() => svc.verifyAndConsumeTicket(ticket, expected)),
      Promise.resolve().then(() => svc.verifyAndConsumeTicket(ticket, expected)),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0].reason as any).code).toBe(ErrorCode.AI_CONCURRENT_CONFLICT);
    expect((rejected[0].reason as any).details?.reason).toBe('TICKET_ALREADY_CONSUMED');
    expect(svc.getTicketStatus(ticket)).toBe('CONSUMED');

    // 第 3 次重放同样拦截
    expect(() => svc.verifyAndConsumeTicket(ticket, expected)).toThrowError(
      expect.objectContaining({
        code: ErrorCode.AI_CONCURRENT_CONFLICT,
        details: expect.objectContaining({ reason: 'TICKET_ALREADY_CONSUMED' }),
      }),
    );
  });

  it('【TC-M13-TICKET-004】5 分钟 TTL 过期拦截与 refreshTicket 参数微调换绑测试', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-19T00:00:00.000Z'));

    const svc = new ActionTicketService({ secret: 'test-secret-004', ttlMs: 300_000 });
    const argsV1 = { assignee: 'xiaowang', comment: 'v1' };
    const v1 = svc.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'mem_1',
      taskId: 'aitask_1',
      toolCallId: 'tc_1',
      toolName: 'approval_transfer_task',
      args: argsV1,
    });

    vi.advanceTimersByTime(300_001);

    try {
      svc.verifyAndConsumeTicket(v1.ticket, {
        tenantId: 'tnt_demo',
        memberId: 'mem_1',
        taskId: 'aitask_1',
        toolCallId: 'tc_1',
        toolName: 'approval_transfer_task',
        args: argsV1,
      });
      expect.unreachable('should throw expired');
    } catch (err: any) {
      expect(err.code).toBe(ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED);
      expect(err.details).toMatchObject({ reason: 'TICKET_EXPIRED', refreshable: true });
    }

    const argsV2 = { assignee: 'lixiao', comment: '微调为李晓审批' };
    const v2 = svc.refreshTicket({
      tenantId: 'tnt_demo',
      memberId: 'mem_1',
      taskId: 'aitask_1',
      toolCallId: 'tc_1',
      toolName: 'approval_transfer_task',
      args: argsV2,
    });

    expect(v2.proposalVersion).toBe(2);
    expect(svc.getTicketStatus(v1.ticket)).toBe('SUPERSEDED');
    expect(v2.payload.argsHash).toBe(svc.computeArgsHash(argsV2));

    // 旧票不可再消费
    expect(() =>
      svc.verifyAndConsumeTicket(v1.ticket, {
        tenantId: 'tnt_demo',
        memberId: 'mem_1',
        taskId: 'aitask_1',
        toolCallId: 'tc_1',
        toolName: 'approval_transfer_task',
        args: argsV1,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: ErrorCode.AI_PERMISSION_DENIED,
        details: expect.objectContaining({ reason: 'TICKET_REVOKED_OR_SUPERSEDED' }),
      }),
    );

    // 新票配合新参数消费成功
    const consumed = svc.verifyAndConsumeTicket(v2.ticket, {
      tenantId: 'tnt_demo',
      memberId: 'mem_1',
      taskId: 'aitask_1',
      toolCallId: 'tc_1',
      toolName: 'approval_transfer_task',
      args: argsV2,
    });
    expect(consumed.proposalVersion).toBe(2);
  });

  it('【TC-M13-TICKET-005】参数篡改攻击硬拦截测试 (TICKET_ARGS_TAMPERED)', () => {
    const svc = new ActionTicketService({ secret: 'test-secret-005' });
    const args = { taskId: 't_1', assignee: 'xiaowang', comment: '正常转办' };
    const { ticket } = svc.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'mem_1',
      taskId: 'aitask_1',
      toolCallId: 'tc_1',
      toolName: 'approval_transfer_task',
      args,
    });

    const evilArgs = { taskId: 't_1', assignee: 'hacker_admin', comment: '正常转办' };
    expect(() =>
      svc.preVerifyTicket(ticket, {
        tenantId: 'tnt_demo',
        memberId: 'mem_1',
        taskId: 'aitask_1',
        toolCallId: 'tc_1',
        toolName: 'approval_transfer_task',
        args: evilArgs,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: ErrorCode.AI_PERMISSION_DENIED,
        details: expect.objectContaining({ reason: 'TICKET_ARGS_TAMPERED' }),
      }),
    );
  });

  it('【TC-M13-TICKET-006】任务级批量吊销与崩溃恢复 restorePendingTicketsFromRecovery', () => {
    const svc1 = new ActionTicketService({ secret: 'shared-secret-006' });
    const t1 = svc1.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'mem_1',
      taskId: 'aitask_1',
      toolCallId: 'tc_1',
      toolName: 'tool_a',
      args: { x: 1 },
    });
    const t2 = svc1.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'mem_1',
      taskId: 'aitask_1',
      toolCallId: 'tc_2',
      toolName: 'tool_b',
      args: { y: 2 },
    });

    svc1.revokeTaskTickets('aitask_1', 'TASK_CANCELLED');

    for (const [tcId, tName, ticket, args] of [
      ['tc_1', 'tool_a', t1.ticket, { x: 1 }],
      ['tc_2', 'tool_b', t2.ticket, { y: 2 }],
    ] as const) {
      expect(() =>
        svc1.preVerifyTicket(ticket, {
          tenantId: 'tnt_demo',
          memberId: 'mem_1',
          taskId: 'aitask_1',
          toolCallId: tcId,
          toolName: tName,
          args,
        }),
      ).toThrowError(
        expect.objectContaining({
          code: ErrorCode.AI_PERMISSION_DENIED,
          details: expect.objectContaining({ reason: 'TICKET_REVOKED_OR_SUPERSEDED' }),
        }),
      );
    }

    // 模拟重启恢复至全新实例
    const v2 = svc1.refreshTicket({
      tenantId: 'tnt_demo',
      memberId: 'mem_1',
      taskId: 'aitask_recover',
      toolCallId: 'tc_r1',
      toolName: 'approval_transfer_task',
      args: { taskId: 't_9', assignee: 'lixiao' },
      previousProposalVersion: 1,
    });

    const svc2 = new ActionTicketService({ secret: 'shared-secret-006' });
    const summary: AiTaskRunSummary = {
      id: 'aitask_recover',
      tenantId: 'tnt_demo',
      userId: 'mem_1',
      sessionId: 'aisess_1',
      prompt: 'recover',
      status: TaskStatus.WAITING_APPROVAL,
      streamEpoch: 2,
      currentStep: 1,
      maxSteps: 5,
      checkpoints: [],
      recoveryContext: {
        lastAssistantMessageId: 'asst_1',
        model: 'deepseek-chat',
        streamEpoch: 2,
        pendingTools: [
          {
            toolCallId: 'tc_r1',
            toolName: 'approval_transfer_task',
            args: { taskId: 't_9', assignee: 'lixiao' },
            executionMode: ExecutionMode.HITL_CONFIRM,
            requiresApproval: true,
            actionTicket: v2.ticket,
            ticketNonce: v2.payload.nonce,
            ticketExpiresAt: v2.expiresAt,
            proposalVersion: v2.proposalVersion,
            argsHash: v2.payload.argsHash,
          },
        ],
      },
      cancelRequested: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    expect(svc2.restorePendingTicketsFromRecovery(summary)).toBe(1);
    const consumed = svc2.verifyAndConsumeTicket(v2.ticket, {
      tenantId: 'tnt_demo',
      memberId: 'mem_1',
      taskId: 'aitask_recover',
      toolCallId: 'tc_r1',
      toolName: 'approval_transfer_task',
      args: { taskId: 't_9', assignee: 'lixiao' },
    });
    expect(consumed.proposalVersion).toBe(2);

    expect(() =>
      svc2.verifyAndConsumeTicket(v2.ticket, {
        tenantId: 'tnt_demo',
        memberId: 'mem_1',
        taskId: 'aitask_recover',
        toolCallId: 'tc_r1',
        toolName: 'approval_transfer_task',
        args: { taskId: 't_9', assignee: 'lixiao' },
      }),
    ).toThrowError(
      expect.objectContaining({
        code: ErrorCode.AI_CONCURRENT_CONFLICT,
        details: expect.objectContaining({ reason: 'TICKET_ALREADY_CONSUMED' }),
      }),
    );
  });

  it('【TC-M13-GUARD-001】HumanPresenceGuard 路由守卫双源提取与决策分流', async () => {
    const ticketSvc = new ActionTicketService({ secret: 'guard-secret' });
    const registry = new TaskRegistryService();
    registry.registerOwnership('aitask_g1', 'tnt_demo', 'un_alice', 'aisess_g1');
    const rec = registry.createTask('aitask_g1', TaskStatus.WAITING_APPROVAL);
    const args = { taskId: 't_1', assignee: 'xiaowang' };
    const { ticket } = ticketSvc.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'un_alice',
      taskId: 'aitask_g1',
      toolCallId: 'tc_g1',
      toolName: 'approval_transfer_task',
      args,
    });
    rec.data = {
      pendingTools: [
        {
          toolCallId: 'tc_g1',
          toolName: 'approval_transfer_task',
          args,
          executionMode: ExecutionMode.HITL_CONFIRM,
          requiresApproval: true,
        },
      ],
    };

    const guard = new HumanPresenceGuard(ticketSvc, undefined, registry);
    const makeExecCtx = (req: any): ExecutionContext =>
      ({
        switchToHttp: () => ({ getRequest: () => req }),
      }) as unknown as ExecutionContext;

    // 场景 A: Header x-action-ticket
    const reqHeader: any = {
      user: { membershipId: 'un_alice', tenantId: 'tnt_demo' },
      params: { id: 'aitask_g1' },
      headers: { 'x-action-ticket': ticket },
      body: { toolCallId: 'tc_g1', decision: 'approve', args },
    };
    expect(await guard.canActivate(makeExecCtx(reqHeader))).toBe(true);
    expect(reqHeader.verifiedActionTicket.taskId).toBe('aitask_g1');

    // 场景 B: Body actionTicket
    const reqBody: any = {
      user: { membershipId: 'un_alice', tenantId: 'tnt_demo' },
      params: { id: 'aitask_g1' },
      headers: {},
      body: { toolCallId: 'tc_g1', decision: 'approve', actionTicket: ticket, args },
    };
    expect(await guard.canActivate(makeExecCtx(reqBody))).toBe(true);
    expect(reqBody.verifiedActionTicket.toolName).toBe('approval_transfer_task');

    // 场景 C: 跨用户盗用 -> 403 / 无票 -> 428
    const reqCrossUser: any = {
      user: { membershipId: 'un_bob', tenantId: 'tnt_demo' },
      params: { id: 'aitask_g1' },
      headers: { 'x-action-ticket': ticket },
      body: { toolCallId: 'tc_g1', decision: 'approve', args },
    };
    await expect(guard.canActivate(makeExecCtx(reqCrossUser))).rejects.toMatchObject({
      code: ErrorCode.AI_PERMISSION_DENIED,
    });

    const reqNoTicket: any = {
      user: { membershipId: 'un_alice', tenantId: 'tnt_demo' },
      params: { id: 'aitask_g1' },
      headers: {},
      body: { toolCallId: 'tc_g1', decision: 'approve', args },
    };
    await expect(guard.canActivate(makeExecCtx(reqNoTicket))).rejects.toMatchObject({
      code: ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
    });

    // 场景 D: decision === 'reject' 即便无票或票据过期也免票放行，绝不死锁
    const reqRejectNoTicket: any = {
      user: { membershipId: 'un_alice', tenantId: 'tnt_demo' },
      params: { id: 'aitask_g1' },
      headers: {},
      body: { toolCallId: 'tc_g1', decision: 'reject', reason: '不再需要' },
    };
    expect(await guard.canActivate(makeExecCtx(reqRejectNoTicket))).toBe(true);

    // 场景 E: 未认证请求 -> 401；Array header 与 taskStorage 回退加载待决工具
    await expect(
      guard.canActivate(
        makeExecCtx({
          params: { id: 'aitask_g1' },
          headers: {},
          body: { decision: 'approve' },
        }),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.UNAUTHORIZED });

    const fakeTaskStorage: any = {
      getTaskRun: vi.fn(async () => ({
        id: 'aitask_storage_only',
        tenantId: 'tnt_demo',
        userId: 'un_alice',
        recoveryContext: {
          pendingTools: [
            {
              toolCallId: 'tc_s1',
              toolName: 'approval_transfer_task',
              args: { id: 1 },
            },
          ],
        },
      })),
    };
    const { ticket: storageTicket } = ticketSvc.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'un_alice',
      taskId: 'aitask_storage_only',
      toolCallId: 'tc_s1',
      toolName: 'approval_transfer_task',
      args: { id: 1 },
    });
    const guardWithStorage = new HumanPresenceGuard(ticketSvc, fakeTaskStorage, undefined);
    expect(
      await guardWithStorage.canActivate(
        makeExecCtx({
          user: { id: 'acct_a', membershipId: 'un_alice', tenantId: 'tnt_demo' },
          params: { id: 'aitask_storage_only' },
          headers: { 'x-action-ticket': [storageTicket] },
          body: { toolCallId: 'tc_s1', decision: 'approve' },
        }),
      ),
    ).toBe(true);

    const guardMissingSvc = new HumanPresenceGuard(undefined);
    await expect(
      guardMissingSvc.canActivate(
        makeExecCtx({
          user: { membershipId: 'un_alice', tenantId: 'tnt_demo' },
          headers: {},
          body: { decision: 'approve' },
        }),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.INTERNAL_ERROR });

    // 验证签名合法但编码非 JSON / 缺字段时返回 TICKET_MALFORMED
    const nonJsonB64 = Buffer.from('{not_json', 'utf8').toString('base64url');
    const nonJsonTicket = `at_v1.${nonJsonB64}.${(ticketSvc as any).signPayloadB64(nonJsonB64)}`;
    expect(() =>
      ticketSvc.preVerifyTicket(nonJsonTicket, {
        tenantId: 'tnt_demo',
        memberId: 'un_alice',
        taskId: 'aitask_g1',
        toolCallId: 'tc_g1',
        toolName: 'approval_transfer_task',
        args: {},
      }),
    ).toThrowError(
      expect.objectContaining({
        code: ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
        details: expect.objectContaining({ reason: 'TICKET_MALFORMED' }),
      }),
    );

    const incompleteB64 = Buffer.from(JSON.stringify({ v: 1 }), 'utf8').toString('base64url');
    const incompleteTicket = `at_v1.${incompleteB64}.${(ticketSvc as any).signPayloadB64(incompleteB64)}`;
    expect(() =>
      ticketSvc.preVerifyTicket(incompleteTicket, {
        tenantId: 'tnt_demo',
        memberId: 'un_alice',
        taskId: 'aitask_g1',
        toolCallId: 'tc_g1',
        toolName: 'approval_transfer_task',
        args: {},
      }),
    ).toThrowError(
      expect.objectContaining({
        code: ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
        details: expect.objectContaining({ reason: 'TICKET_MALFORMED' }),
      }),
    );

    // 触发 HumanPresenceGuard 默认 contextResolver 回退、默认 tenant/member/args 与 empty body 分支
    const fallbackGuard = new HumanPresenceGuard(ticketSvc);
    const { ticket: defaultTicket } = ticketSvc.issueTicket({
      tenantId: 'default',
      memberId: 'acct_only',
      taskId: 'aitask_def',
      toolCallId: 'tc_def',
      toolName: 't_def',
      args: {},
    });
    expect(
      await fallbackGuard.canActivate(
        makeExecCtx({
          user: { id: 'acct_only' },
          headers: { 'x-action-ticket': defaultTicket },
          body: { taskId: 'aitask_def', toolCallId: 'tc_def', toolName: 't_def' },
        }),
      ),
    ).toBe(true);
    await expect(
      fallbackGuard.canActivate(makeExecCtx({ user: { userId: 'u_only' } })),
    ).rejects.toMatchObject({ code: ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED });
  });

  it('【TC-M13-TICKET-007】边界与多分支补全：getTicketStatus、非恢复直消费防重放与 restorePendingTicketsFromRecovery 异常过滤', () => {
    const svc = new ActionTicketService({ secret: 'edge-secret' });
    const issued = svc.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'un_1',
      taskId: 'aitask_edge',
      toolCallId: 'tc_1',
      toolName: 't_write',
      args: { a: 1 },
    });

    expect(svc.getTicketStatus(issued.payload.nonce)).toBe('PENDING');
    expect(svc.getTicketStatus('nonexistent')).toBeUndefined();
    expect(svc.getTicketStatus('at_v1.not-valid-base64-json!.sig')).toBeUndefined();

    // 重新签发同槽位时旧票自动转 SUPERSEDED
    const secondIssue = svc.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'un_1',
      taskId: 'aitask_edge',
      toolCallId: 'tc_1',
      toolName: 't_write',
      args: { a: 2 },
    });
    expect(svc.getTicketStatus(issued.ticket)).toBe('SUPERSEDED');

    // 跨实例冷态直接消费未写入 ticketsByNonce 的合法票据，随后重放应拦截
    const peerSvc = new ActionTicketService({ secret: 'edge-secret' });
    const consumed = peerSvc.verifyAndConsumeTicket(secondIssue.ticket, {
      tenantId: 'tnt_demo',
      memberId: 'un_1',
      taskId: 'aitask_edge',
      toolCallId: 'tc_1',
      toolName: 't_write',
      args: { a: 2 },
    });
    expect(consumed.nonce).toBe(secondIssue.payload.nonce);
    expect(() =>
      peerSvc.verifyAndConsumeTicket(secondIssue.ticket, {
        tenantId: 'tnt_demo',
        memberId: 'un_1',
        taskId: 'aitask_edge',
        toolCallId: 'tc_1',
        toolName: 't_write',
        args: { a: 2 },
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.AI_CONCURRENT_CONFLICT }));

    // 非 WAITING_APPROVAL 或已被吊销任务 -> restorePendingTicketsFromRecovery 返回 0
    expect(
      svc.restorePendingTicketsFromRecovery({
        id: 'aitask_done',
        status: TaskStatus.COMPLETED,
      } as AiTaskRunSummary),
    ).toBe(0);

    svc.revokeTaskTickets('aitask_revoked_r', 'CANCELLED');
    expect(
      svc.restorePendingTicketsFromRecovery({
        id: 'aitask_revoked_r',
        status: TaskStatus.WAITING_APPROVAL,
      } as AiTaskRunSummary),
    ).toBe(0);

    // 恢复时跳过签名非法或槽位不匹配的条目，保留高版本条目
    const v1 = peerSvc.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'un_1',
      taskId: 'aitask_multi',
      toolCallId: 'tc_m',
      toolName: 't_write',
      args: { step: 1 },
    });
    const v2 = peerSvc.issueTicket({
      tenantId: 'tnt_demo',
      memberId: 'un_1',
      taskId: 'aitask_multi',
      toolCallId: 'tc_m',
      toolName: 't_write',
      args: { step: 2 },
      proposalVersion: 2,
    });
    const freshSvc = new ActionTicketService({ secret: 'edge-secret' });
    const restoredCount = freshSvc.restorePendingTicketsFromRecovery({
      id: 'aitask_multi',
      tenantId: 'tnt_demo',
      userId: 'un_1',
      sessionId: 'aisess_m',
      prompt: 'multi',
      status: TaskStatus.WAITING_APPROVAL,
      streamEpoch: 1,
      currentStep: 1,
      maxSteps: 5,
      checkpoints: [],
      recoveryContext: {
        lastAssistantMessageId: 'asst_m',
        model: 'deepseek-chat',
        streamEpoch: 1,
        pendingTools: [
          { toolCallId: 'tc_m', toolName: 't_write', args: {}, actionTicket: 'bad.ticket' },
          { toolCallId: 'tc_other', toolName: 't_write', args: {}, actionTicket: v1.ticket },
          { toolCallId: 'tc_m', toolName: 't_write', args: { step: 1 }, actionTicket: v1.ticket },
          { toolCallId: 'tc_m', toolName: 't_write', args: { step: 2 }, actionTicket: v2.ticket },
        ],
      },
      cancelRequested: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    expect(restoredCount).toBe(2);
    expect(freshSvc.getTicketStatus(v1.ticket)).toBe('SUPERSEDED');
    expect(freshSvc.getTicketStatus(v2.ticket)).toBe('PENDING');
  });

  it('【TC-M13-TICKET-007】超期票据与历史已吊销任务惰性 GC 回收，杜绝长稳运行内存累积泄漏', () => {
    const svc = new ActionTicketService({
      secret: 'gc-secret',
      ttlMs: 1_000,
      retentionMs: 2_000,
    });

    const t1 = svc.issueTicket({
      tenantId: 'tnt_gc',
      memberId: 'mem_1',
      taskId: 'aitask_gc_1',
      toolCallId: 'tc_1',
      toolName: 'transfer',
      args: { a: 1 },
    });
    svc.revokeTaskTickets('aitask_gc_1', 'DONE');

    expect(svc.getLedgerStats().tickets).toBe(1);
    expect(svc.getLedgerStats().revokedTasks).toBe(1);

    // 未超过 expiresAt + retentionMs 前保留以防止未到期重放
    const midTime = t1.expiresAt + 1_000;
    svc.pruneExpiredEntries(true, midTime);
    expect(svc.getLedgerStats().tickets).toBe(1);
    expect(svc.getLedgerStats().revokedTasks).toBe(1);

    // 超过 expiresAt + retentionMs 后强制与惰性触发均应完整清理台账与槽位映射
    const gcTime = t1.expiresAt + 3_000;
    svc.pruneExpiredEntries(true, gcTime);
    expect(svc.getLedgerStats()).toEqual({
      tickets: 0,
      slots: 0,
      revokedTasks: 0,
    });

    // 已吊销任务在保留期内禁止通过 issueTicket / refreshTicket 重签复活黑名单
    svc.issueTicket({
      tenantId: 'tnt_gc',
      memberId: 'mem_1',
      taskId: 'aitask_blacklisted',
      toolCallId: 'tc_b1',
      toolName: 'transfer',
      args: { a: 1 },
    });
    svc.revokeTaskTickets('aitask_blacklisted', 'USER_CANCEL');

    expect(() =>
      svc.refreshTicket({
        tenantId: 'tnt_gc',
        memberId: 'mem_1',
        taskId: 'aitask_blacklisted',
        toolCallId: 'tc_b1',
        toolName: 'transfer',
        args: { a: 2 },
      }),
    ).toThrowError(
      expect.objectContaining({
        code: ErrorCode.AI_PERMISSION_DENIED,
        details: expect.objectContaining({ reason: 'TICKET_TASK_REVOKED' }),
      }),
    );

    expect(() =>
      svc.issueTicket({
        tenantId: 'tnt_gc',
        memberId: 'mem_1',
        taskId: 'aitask_blacklisted',
        toolCallId: 'tc_b2',
        toolName: 'transfer',
        args: { b: 2 },
      }),
    ).toThrowError(
      expect.objectContaining({
        code: ErrorCode.AI_PERMISSION_DENIED,
        details: expect.objectContaining({ reason: 'TICKET_TASK_REVOKED' }),
      }),
    );
  });
});
