import { describe, it, expect, beforeEach } from 'vitest';
import {
  AgentLoopController,
  TokenBudgetTracker,
} from '../../src/runtime/agent-loop-controller';

describe('AgentLoopController (ALC-01 ~ ALC-06)', () => {
  let controller: AgentLoopController;

  beforeEach(() => {
    controller = new AgentLoopController();
  });

  it('ALC-01: Token 预算在途预占 (reserve) 与额度计算', () => {
    const tracker = new TokenBudgetTracker(1000, 'fail_closed');

    // 主流 Step 1: 预占 estInput=300, maxOutput=400 (在途总额 700，可用余额 300)
    const r1 = tracker.reserve('req-1', 300, 400);
    expect(r1.allowed).toBe(true);
    expect(r1.effectiveMaxOutputTokens).toBe(400);
    expect(tracker.getActiveReservationsCount()).toBe(1);

    // 主流未结算时，M07 修复请求介入：estInput=200, maxOutput=400
    // 可用余额 = 1000 - 0 (settled) - 700 (reserved) = 300
    // 输出获批额度强制收窄为 min(400, 300 - 200) = 100
    const rRepair = tracker.reserve('req-repair', 200, 400);
    expect(rRepair.allowed).toBe(true);
    expect(rRepair.effectiveMaxOutputTokens).toBe(100);
    expect(tracker.getActiveReservationsCount()).toBe(2);

    // 若修复请求预估输入 350 > 300 (可用余额)，直接被硬预算拒绝
    const rOverflow = tracker.reserve('req-repair-overflow', 350, 400);
    expect(rOverflow.allowed).toBe(false);
    expect(rOverflow.exitReason).toBe('token_budget_exceeded');
  });

  it('ALC-02: 预占额度幂等结算 (settle) 与未知用量保真', () => {
    const tracker = new TokenBudgetTracker(1000, 'fail_closed');

    tracker.reserve('req-1', 300, 400);
    tracker.reserve('req-repair', 200, 100);

    // 结算 req-1 实际消耗 600
    tracker.settle('req-1', { totalTokens: 600 });
    expect(tracker.getActiveReservationsCount()).toBe(1);
    expect(tracker.getSettledConsumedTokens()).toBe(600);

    // 结算 req-repair 实际消耗 80
    tracker.settle('req-repair', { totalTokens: 80 });
    expect(tracker.getActiveReservationsCount()).toBe(0);
    expect(tracker.getSettledConsumedTokens()).toBe(680);

    // 此时剩余额度 1000 - 680 = 320
    const rNext = tracker.reserve('req-2', 150, 200);
    expect(rNext.allowed).toBe(true);
    expect(rNext.effectiveMaxOutputTokens).toBe(170); // 320 - 150 = 170

    // 某步抛错且标记 markUnknown=true
    tracker.settle('req-2', undefined, true);
    expect(tracker.getHasUnknownStep()).toBe(true);

    // 在 fail_closed 策略下，存在未知用量后续任何预占均直接拒绝
    const rBlocked = tracker.reserve('req-3', 50, 50);
    expect(rBlocked.allowed).toBe(false);
    expect(rBlocked.exitReason).toBe('token_budget_exceeded');

    // estimate_fallback 策略覆盖
    const fbTracker = new TokenBudgetTracker(1000, 'estimate_fallback');
    fbTracker.reserve('req-fb', 100, 200);
    // 1. 无 totalTokens 但有 promptTokens / completionTokens
    fbTracker.settle('req-fb', { promptTokens: 50, completionTokens: 50 });
    expect(fbTracker.getSettledConsumedTokens()).toBe(100);

    // 2. actualUsage 为空且 markUnknown 时按 reservation 估算回退
    fbTracker.reserve('req-fb2', 100, 200);
    fbTracker.settle('req-fb2', undefined, true);
    expect(fbTracker.getSettledConsumedTokens()).toBe(400); // 100 + 300

    // 3. actualUsage 存在但 totalTokens/promptTokens 均为空
    fbTracker.reserve('req-fb3', 50, 50);
    fbTracker.settle('req-fb3', {} as any);
    expect(fbTracker.getSettledConsumedTokens()).toBe(500); // 400 + 100

    // 4. reserve 时没有 maxTotalTokens 或 maxTotalTokens <= 0
    const unlimitedTracker = new TokenBudgetTracker(0);
    expect(unlimitedTracker.reserve('req-u', 100).allowed).toBe(true);

    // 5. reserve 时不传 requestedMaxOutput
    const defOutTracker = new TokenBudgetTracker(1000);
    const rDefOut = defOutTracker.reserve('req-def-out', 50);
    expect(rDefOut.allowed).toBe(true);
  });

  it('ALC-03: 独立于 Force Settle 的硬步数准入门禁 (max_steps_exceeded)', () => {
    // 场景 1: maxSteps = 3, enableForceSettle = false
    const decision = controller.inspectNextStep({
      completedSteps: 3,
      options: { maxSteps: 3, enableForceSettle: false },
    });
    expect(decision.allowed).toBe(false);
    expect(decision.exitReason).toBe('max_steps_exceeded');
    expect(decision.action).toBe('terminate');

    // 场景 2: maxSteps = 1
    const decisionSingle = controller.inspectNextStep({
      completedSteps: 1,
      options: { maxSteps: 1, enableForceSettle: false },
    });
    expect(decisionSingle.allowed).toBe(false);
    expect(decisionSingle.exitReason).toBe('max_steps_exceeded');
    expect(decisionSingle.action).toBe('terminate');
  });

  it('ALC-04: MD5 Signature Hash 连续失败熔断 (Layer 5)', async () => {
    const session = controller.createSession({
      maxConsecutiveFailingCalls: 3,
    });

    const sig = controller.computeToolCallSignature('query_user', { id: '999' });

    // 第 1 次失败
    let outcome = await controller.evaluateStepOutcome({
      step: 1,
      completedSteps: 1,
      options: session.options,
      session,
      stepResult: {
        step: 1,
        finishReason: 'tool-calls',
        toolResults: [
          {
            toolCallId: 'c1',
            toolName: 'query_user',
            args: { id: '999' },
            signature: sig,
            isError: true,
            retryable: true,
            result: { isError: true, message: 'timeout' },
          },
        ],
      },
    });
    expect(outcome.allowed).toBe(true);
    expect(session.circuitBreakerTripped).toBe(false);

    // 第 2 次失败 (不同参数不计入同参连续失败)
    const sigDifferent = controller.computeToolCallSignature('query_user', { id: '888' });
    outcome = await controller.evaluateStepOutcome({
      step: 2,
      completedSteps: 2,
      options: session.options,
      session,
      stepResult: {
        step: 2,
        finishReason: 'tool-calls',
        toolResults: [
          {
            toolCallId: 'c2',
            toolName: 'query_user',
            args: { id: '888' },
            signature: sigDifferent,
            isError: true,
            retryable: true,
            result: { isError: true, message: 'timeout' },
          },
        ],
      },
    });
    expect(outcome.allowed).toBe(true);
    expect(session.circuitBreakerTripped).toBe(false);

    // 第 3 次失败 (再次使用 999，累计第 2 次)
    await controller.evaluateStepOutcome({
      step: 3,
      completedSteps: 3,
      options: session.options,
      session,
      stepResult: {
        step: 3,
        finishReason: 'tool-calls',
        toolResults: [
          {
            toolCallId: 'c3',
            toolName: 'query_user',
            args: { id: '999' },
            signature: sig,
            isError: true,
            retryable: true,
            result: { isError: true, message: 'timeout' },
          },
        ],
      },
    });
    expect(session.circuitBreakerTripped).toBe(false);

    // 第 4 次失败 (再次使用 999，累计第 3 次 -> 触发熔断)
    outcome = await controller.evaluateStepOutcome({
      step: 4,
      completedSteps: 4,
      options: session.options,
      session,
      stepResult: {
        step: 4,
        finishReason: 'tool-calls',
        toolResults: [
          {
            toolCallId: 'c4',
            toolName: 'query_user',
            args: { id: '999' },
            signature: sig,
            isError: true,
            retryable: true,
            result: { isError: true, message: 'timeout' },
          },
        ],
      },
    });
    expect(outcome.allowed).toBe(false);
    expect(outcome.exitReason).toBe('circuit_breaker_loop');
    expect(session.circuitBreakerTripped).toBe(true);
  });

  it('ALC-05: 终结型工具判定严格要求执行成功 (Layer 2，不误判)', async () => {
    const session = controller.createSession({
      terminalToolNames: ['approve_order'],
    });

    // 场景 A: 终结型工具执行报错或返回 isError: true
    const outcomeA = await controller.evaluateStepOutcome({
      step: 1,
      completedSteps: 1,
      options: session.options,
      session,
      stepResult: {
        step: 1,
        finishReason: 'tool-calls',
        toolResults: [
          {
            toolCallId: 'c1',
            toolName: 'approve_order',
            terminal: true,
            args: { orderId: '101' },
            isError: true,
            result: { isError: true, status: 'error', message: 'DB down' },
          },
        ],
      },
    });
    // 绝不误报 terminal_tool_called
    expect(outcomeA.exitReason).not.toBe('terminal_tool_called');

    // 场景 B: 终结型工具返回 HITL denied
    const outcomeB = await controller.evaluateStepOutcome({
      step: 2,
      completedSteps: 2,
      options: session.options,
      session,
      stepResult: {
        step: 2,
        finishReason: 'tool-calls',
        toolResults: [
          {
            toolCallId: 'c2',
            toolName: 'approve_order',
            terminal: true,
            args: { orderId: '101' },
            result: { status: 'denied', reason: 'Manager rejected' },
          },
        ],
      },
    });
    expect(outcomeB.allowed).toBe(false);
    expect(outcomeB.exitReason).toBe('hitl_denied');

    // 场景 C: 终结型工具执行成功
    const outcomeC = await controller.evaluateStepOutcome({
      step: 3,
      completedSteps: 3,
      options: session.options,
      session,
      stepResult: {
        step: 3,
        finishReason: 'tool-calls',
        toolResults: [
          {
            toolCallId: 'c3',
            toolName: 'approve_order',
            terminal: true,
            args: { orderId: '101' },
            result: { status: 'success', approved: true },
          },
        ],
      },
    });
    expect(outcomeC.allowed).toBe(false);
    expect(outcomeC.exitReason).toBe('terminal_tool_called');
  });

  it('ALC-06: N-1 步 Force Settle 决策与工具轮廓保留', () => {
    const decision = controller.inspectNextStep({
      completedSteps: 2,
      options: { maxSteps: 3, enableForceSettle: true },
    });

    expect(decision.allowed).toBe(true);
    expect(decision.action).toBe('force_settle');
    expect(decision.forceSettle).toBe(true);
    expect(decision.toolChoice).toBe('none');
    expect(decision.keepToolSchemasForToolChoiceNone).toBe(true);
    expect(decision.blockToolExecution).toBe(true);
    expect(decision.injectedPrompt).toBeDefined();
  });

  it('ALC-07: validateCompletionEvidence 各种退出归因的分流校验覆盖', () => {
    // 1. natural_finish 正常 stop 且无工具调用
    const v1 = controller.validateCompletionEvidence('natural_finish', {
      step: 1,
      finishReason: 'stop',
      toolCalls: [],
    });
    expect(v1.isValid).toBe(true);
    expect(v1.normalizedExitReason).toBe('natural_finish');

    // natural_finish 非 stop
    const v2 = controller.validateCompletionEvidence('natural_finish', {
      step: 1,
      finishReason: 'length',
    });
    expect(v2.isValid).toBe(false);
    expect(v2.normalizedExitReason).toBe('max_steps_exceeded');

    // 2. terminal_tool_called 成功 vs 失败
    const vEmpty = controller.validateCompletionEvidence('terminal_tool_called', {
      step: 1,
      finishReason: 'tool-calls',
    });
    expect(vEmpty.isValid).toBe(false);
    expect(vEmpty.normalizedExitReason).toBe('error');

    const v3 = controller.validateCompletionEvidence('terminal_tool_called', {
      step: 1,
      toolResults: [
        {
          toolCallId: 't1',
          toolName: 'approve',
          terminal: true,
          succeeded: true,
          isError: false,
          args: {},
        },
      ],
    });
    expect(v3.isValid).toBe(true);
    expect(v3.normalizedExitReason).toBe('terminal_tool_called');

    const v4 = controller.validateCompletionEvidence('terminal_tool_called', {
      step: 1,
      toolResults: [
        {
          toolCallId: 't1',
          toolName: 'approve',
          terminal: true,
          succeeded: false,
          isError: true,
          args: {},
        },
      ],
    });
    expect(v4.isValid).toBe(false);
    expect(v4.normalizedExitReason).toBe('error');

    // 3. hitl_denied
    const v5 = controller.validateCompletionEvidence(
      'hitl_denied',
      { step: 1 },
      { sawHitlDenied: true },
    );
    expect(v5.isValid).toBe(true);
    expect(v5.normalizedExitReason).toBe('hitl_denied');

    const v6 = controller.validateCompletionEvidence(
      'hitl_denied',
      { step: 1 },
      { sawHitlDenied: false },
    );
    expect(v6.isValid).toBe(false);
    expect(v6.normalizedExitReason).toBe('error');

    // 4. 其他默认归因
    const v7 = controller.validateCompletionEvidence('timeout_exceeded', { step: 1 });
    expect(v7.isValid).toBe(true);
    expect(v7.normalizedExitReason).toBe('timeout_exceeded');
  });

  it('ALC-08: 连续同参调用熔断 (maxConsecutiveIdenticalCalls) 与自定义停机条件 (stopWhen)', async () => {
    const session = controller.createSession({
      maxConsecutiveIdenticalCalls: 3,
      stopWhen: [({ stepResult }) => stepResult.text === 'STOP_NOW'],
    });

    const sig = controller.computeToolCallSignature('get_weather', { city: 'Beijing' });

    // 记录连续同参调用
    expect(session.recordCallSignature(sig).tripsIdenticalBreaker).toBe(false);
    expect(session.recordCallSignature(sig).tripsIdenticalBreaker).toBe(false);
    expect(session.recordCallSignature(sig).tripsIdenticalBreaker).toBe(true);
    expect(session.circuitBreakerTripped).toBe(true);

    // 检查下一步准入被熔断拦截
    const nextDecision = controller.inspectNextStep({
      completedSteps: 1,
      options: session.options,
      session,
    });
    expect(nextDecision.allowed).toBe(false);
    expect(nextDecision.exitReason).toBe('circuit_breaker_loop');

    // 自定义停机条件
    const stopDecision = await controller.evaluateStepOutcome({
      step: 1,
      completedSteps: 1,
      options: session.options,
      session,
      stepResult: {
        step: 1,
        finishReason: 'stop',
        text: 'STOP_NOW',
      },
    });
    expect(stopDecision.allowed).toBe(false);
    expect(stopDecision.exitReason).toBe('natural_finish');
    expect(stopDecision.action).toBe('terminate');

    // 容错与 Force Settle 终结判定分支覆盖
    const faultyStopSession = controller.createSession({
      maxSteps: 3,
      enableForceSettle: true,
      stopWhen: [() => { throw new Error('eval error'); }],
    });
    const fsDecision = await controller.evaluateStepOutcome({
      step: 3,
      completedSteps: 3,
      options: faultyStopSession.options,
      session: faultyStopSession,
      stepResult: {
        step: 3,
        finishReason: 'stop',
        text: 'settled text',
      },
    });
    expect(fsDecision.allowed).toBe(false);
    expect(fsDecision.exitReason).toBe('force_settle_success');
    expect(fsDecision.action).toBe('terminate');

    // TokenBudgetTracker 剩余预算计算
    expect(session.budgetTracker.getRemainingTokens()).toBe(Number.POSITIVE_INFINITY);
    const limitedTracker = new TokenBudgetTracker(500);
    expect(limitedTracker.getRemainingTokens()).toBe(500);
    limitedTracker.reserve('r1', 100, 100);
    expect(limitedTracker.getRemainingTokens()).toBe(300);
  });
});
