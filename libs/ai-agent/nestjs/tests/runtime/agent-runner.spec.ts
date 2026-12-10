import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  AgentRunner,
  AsyncSemaphore,
  isSecurityOrHardGateException,
} from '../../src/runtime/agent-runner';
import { RunAbortManager } from '../../src/runtime/run-abort-manager';
import { AgentLoopController } from '../../src/runtime/agent-loop-controller';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';

describe('AgentRunner (AR-01 ~ AR-04)', () => {
  let runner: AgentRunner;
  let abortManager: RunAbortManager;
  let loopController: AgentLoopController;

  beforeEach(() => {
    abortManager = new RunAbortManager();
    loopController = new AgentLoopController();
    runner = new AgentRunner(abortManager, loopController);
  });

  it('AR-01: AsyncSemaphore 仅在底层 Promise 物理 settle 后释放许可 (超时提前 reject 绝不释放)', async () => {
    const semaphore = new AsyncSemaphore(1);

    let toolBStarted = false;
    let toolAFinished = false;

    // 工具 A：底层执行耗时 200ms
    const slowToolA = {
      execute: async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        toolAFinished = true;
        return { ok: true };
      },
    };

    // 工具 B
    const toolB = {
      execute: async () => {
        toolBStarted = true;
        return { toolB: true };
      },
    };

    // 启动工具 A，单工具超时设为 50ms (外层提前超时)
    const runAPromise = runner.executeToolWithGuard({
      toolName: 'slowToolA',
      toolCallId: 'call-a',
      args: {},
      tool: slowToolA,
      toolTimeoutMs: 50,
      semaphore,
      softToolErrors: true,
    });

    // 稍微延迟 10ms 启动工具 B 排队
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(semaphore.getActiveCount()).toBe(1);
    expect(semaphore.getWaitingCount()).toBe(0);

    const acB = new AbortController();
    const runBPromise = runner.executeToolWithGuard({
      toolName: 'toolB',
      toolCallId: 'call-b',
      args: {},
      tool: toolB,
      semaphore,
      abortSignal: acB.signal,
    });

    expect(semaphore.getWaitingCount()).toBe(1);

    // 等待工具 A 超时发生 (耗时 50ms)
    const resultA = await runAPromise;
    expect(resultA.isError).toBe(true);
    expect(resultA.errorCode).toBe(ErrorCode.AI_TASK_TIMEOUT);

    // 在 80ms 时，虽然 A 已对外超时，但由于 A 底层 Promise 需 200ms，信号量绝不释放，B 绝未开始
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(toolBStarted).toBe(false);
    expect(toolAFinished).toBe(false);

    // 推进直至 220ms，底层 A 物理 settle，B 获得许可并完成
    const resultB = await runBPromise;
    expect(toolAFinished).toBe(true);
    expect(toolBStarted).toBe(true);
    expect(resultB.result).toEqual({ toolB: true });
    expect(semaphore.getActiveCount()).toBe(0);
  });

  it('AR-02: 信号量排队期间响应中断取消 (直接拒绝出队，绝不在后续空闲时启动)', async () => {
    const semaphore = new AsyncSemaphore(1);
    const releaseInitial = await semaphore.acquire();

    expect(semaphore.getActiveCount()).toBe(1);

    const controller = new AbortController();
    let toolCStarted = false;
    const toolC = {
      execute: async () => {
        toolCStarted = true;
        return { c: true };
      },
    };

    // 排队等待信号量
    const runCPromise = runner.executeToolWithGuard({
      toolName: 'toolC',
      toolCallId: 'call-c',
      args: {},
      tool: toolC,
      semaphore,
      abortSignal: controller.signal,
    });

    expect(semaphore.getWaitingCount()).toBe(1);

    // 触发取消
    controller.abort(new Error('User cancelled'));

    await expect(runCPromise).rejects.toThrow();
    expect(semaphore.getWaitingCount()).toBe(0);

    // 释放初始许可，验证 toolC 绝对没有被启动
    releaseInitial();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(toolCStarted).toBe(false);
    expect(semaphore.getActiveCount()).toBe(0);
  });

  it('AR-03: Force Settle 硬禁调桩物理阻断违规工具调用', async () => {
    const dummyTool = {
      execute: async () => ({ status: 'should_not_run' }),
    };

    await expect(
      runner.executeToolWithGuard({
        toolName: 'any_tool',
        toolCallId: 'call-fs',
        args: {},
        tool: dummyTool,
        forceSettle: true,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.AI_PROTOCOL_VIOLATION,
      details: { hardGate: true },
    });
  });

  it('AR-04: 软错误收敛过滤 (保留安全门禁与 AbortLikeError 严禁吞并)', async () => {
    // 1. 瞬时网络错误 -> 包装为软错误
    const networkFailTool = {
      execute: async () => {
        throw new Error('FetchError: ECONNRESET');
      },
    };

    const res1 = await runner.executeToolWithGuard({
      toolName: 'networkTool',
      toolCallId: 'call-1',
      args: {},
      tool: networkFailTool,
      softToolErrors: true,
    });
    expect(res1.isError).toBe(true);
    expect(res1.retryable).toBe(true);
    expect(res1.succeeded).toBe(false);
    expect((res1.result as any).status).toBe('error');

    // 2. 权限拒绝 AI_PERMISSION_DENIED -> 严禁吞并，直接抛出
    const permFailTool = {
      execute: async () => {
        throw new BusinessException(ErrorCode.AI_PERMISSION_DENIED, 'Forbidden action');
      },
    };
    await expect(
      runner.executeToolWithGuard({
        toolName: 'permTool',
        toolCallId: 'call-2',
        args: {},
        tool: permFailTool,
        softToolErrors: true,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.AI_PERMISSION_DENIED,
    });

    // 3. 中断错误 AbortError -> 严禁吞并
    const abortFailTool = {
      execute: async () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      },
    };
    await expect(
      runner.executeToolWithGuard({
        toolName: 'abortTool',
        toolCallId: 'call-3',
        args: {},
        tool: abortFailTool,
        softToolErrors: true,
      }),
    ).rejects.toThrow('The operation was aborted');

    // 4. HITL 门禁硬阻断 -> 严禁吞并
    const hitlFailTool = {
      execute: async () => {
        throw new BusinessException(
          ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
          'Human must confirm',
          { hardGate: true },
        );
      },
    };
    await expect(
      runner.executeToolWithGuard({
        toolName: 'hitlTool',
        toolCallId: 'call-4',
        args: {},
        tool: hitlFailTool,
        softToolErrors: true,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
    });

    // 5. softToolErrors: false 时常规错误也直接抛出
    const genericFailTool = {
      execute: async () => {
        throw new Error('Generic failure');
      },
    };
    await expect(
      runner.executeToolWithGuard({
        toolName: 'failTool',
        toolCallId: 'call-5',
        args: {},
        tool: genericFailTool,
        softToolErrors: false,
      }),
    ).rejects.toThrow('Generic failure');
  });

  it('AR-05: 补充边界与异常路径覆盖 (已中止信号/无效并发/安全谓词判定)', async () => {
    // 1. 已中止信号直接拦截
    const preAborted = new AbortController();
    preAborted.abort(new Error('Pre-aborted'));
    await expect(
      runner.executeToolWithGuard({
        toolName: 'testTool',
        toolCallId: 'call-pre',
        args: {},
        tool: { execute: async () => ({}) },
        abortSignal: preAborted.signal,
      }),
    ).rejects.toThrow('Pre-aborted');

    // 2. 构造默认信号量与非法信号量
    expect(() => new AsyncSemaphore(0)).toThrow();
    const defaultSem = runner.createSemaphore();
    expect(defaultSem.maxConcurrency).toBe(4);
    await expect(defaultSem.acquire(preAborted.signal)).rejects.toThrow();

    // 释放函数防重入覆盖
    const relTest = await defaultSem.acquire();
    relTest();
    relTest();

    const semWaitRel = new AsyncSemaphore(1);
    const holdRel = await semWaitRel.acquire();
    const queuedAcquire = semWaitRel.acquire();
    holdRel();
    const waiterRel = await queuedAcquire;
    waiterRel();
    waiterRel();

    // 3. 终结型工具执行成功标志
    const termSuccess = await runner.executeToolWithGuard({
      toolName: 'termTool',
      toolCallId: 'call-term',
      args: {},
      tool: { execute: async () => ({ status: 'success' }) },
      terminal: true,
    });
    expect(termSuccess.terminal).toBe(true);
    expect(termSuccess.succeeded).toBe(true);

    // 4. isSecurityOrHardGateException 边界分支
    expect(isSecurityOrHardGateException(null)).toBe(false);
    expect(isSecurityOrHardGateException('string error')).toBe(false);
    expect(isSecurityOrHardGateException({ hardGate: true })).toBe(true);
    expect(
      isSecurityOrHardGateException(
        new Error('any'),
        (() => {
          const c = new AbortController();
          c.abort();
          return c.signal;
        })(),
      ),
    ).toBe(true);
    expect(isSecurityOrHardGateException({ code: ErrorCode.UNAUTHORIZED })).toBe(true);
    expect(isSecurityOrHardGateException({ code: ErrorCode.AI_HUMAN_ONLY_ACTION })).toBe(true);
    expect(isSecurityOrHardGateException({ code: ErrorCode.AI_TOOL_OUTPUT_VALIDATION_FAILED })).toBe(
      true,
    );

    // 5. 信号量获取后若信号已中止，释放许可并抛出
    const postAcquireAc = new AbortController();
    const mockSem = {
      acquire: async () => {
        postAcquireAc.abort(new Error('Post-acquire-aborted'));
        return () => {};
      },
    };
    await expect(
      runner.executeToolWithGuard({
        toolName: 'testPostAcquire',
        toolCallId: 'call-post-acq',
        args: {},
        tool: { execute: async () => ({}) },
        semaphore: mockSem as any,
        abortSignal: postAcquireAc.signal,
      }),
    ).rejects.toThrow('Post-acquire-aborted');

    // 5. 同步抛错覆盖 rawExecPromise 为空的 releaseSemaphore 分支
    const syncThrowTool = {
      execute: () => {
        throw new Error('sync tool error');
      },
    };
    const sem = runner.createSemaphore(1);
    const syncRes = await runner.executeToolWithGuard({
      toolName: 'syncThrowTool',
      toolCallId: 'call-sync-throw',
      args: {},
      tool: syncThrowTool as any,
      semaphore: sem,
    });
    expect(syncRes.succeeded).toBe(false);
    expect(sem.getActiveCount()).toBe(0);
  });

  it('AR-06: 父信号在工具执行期间触发取消及 wrapTools 边界覆盖', async () => {
    // 1. 父级信号在工具执行期间触发 abort，触发 onParentAbort 分支
    const parentController = new AbortController();
    let innerSignalAborted = false;
    const longRunningTool = {
      execute: async (_args: any, ctx: any) => {
        return new Promise((resolve) => {
          ctx.abortSignal.addEventListener('abort', () => {
            innerSignalAborted = true;
            resolve({ aborted: true });
          });
        });
      },
    };

    const guardPromise = runner.executeToolWithGuard({
      toolName: 'longTool',
      toolCallId: 'call-long',
      args: {},
      tool: longRunningTool,
      abortSignal: parentController.signal,
      softToolErrors: true,
    });

    await new Promise((r) => setTimeout(r, 10));
    parentController.abort(new Error('Parent aborted mid-execution'));
    await guardPromise;
    expect(innerSignalAborted).toBe(true);

    // 2. wrapTools 针对非函数与空对象透传
    const toolsMap = {
      nonFn: { description: 'not a function' },
      nullTool: null as any,
      realTool: {
        execute: async (args: any) => ({ doubled: args.num * 2 }),
      },
    };
    const wrapped = runner.wrapTools(toolsMap, {
      taskId: 'task-wrap',
      forceSettle: false,
    });
    expect(wrapped.nonFn).toBe(toolsMap.nonFn);
    expect(wrapped.nullTool).toBeNull();
    const realResult = await wrapped.realTool.execute({ num: 5 });
    expect(realResult).toEqual({ doubled: 10 });

    // 3. wrapTools 动态 getLoopContext forceSettle 拦截
    const wrappedFs = runner.wrapTools(toolsMap, {
      taskId: 'task-wrap-fs',
      getLoopContext: () => ({ forceSettle: true }),
    });
    await expect(wrappedFs.realTool.execute({ num: 5 })).rejects.toMatchObject({
      code: ErrorCode.AI_PROTOCOL_VIOLATION,
    });
  });

  it('AR-07: AgentRunner 无参或 DI 缺省入参时自动回退兜底，执行工具不抛 isToolResultError 未定义异常', async () => {
    // 模拟 NestJS DI 容器因无 metadata 注入 undefined 入参的真实场景
    const diRunner = new AgentRunner(undefined as any, undefined as any);

    const normalTool = {
      execute: async () => ({ success: true, count: 42 }),
    };

    const res = await diRunner.executeToolWithGuard({
      toolName: 'testNormalTool',
      toolCallId: 'call-di-test',
      args: {},
      tool: normalTool,
    });

    expect(res.succeeded).toBe(true);
    expect(res.isError).toBe(false);
    expect(res.result).toEqual({ success: true, count: 42 });
  });
});
