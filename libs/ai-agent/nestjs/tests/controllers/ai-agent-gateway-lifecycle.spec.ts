import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  AiAgentGatewayControllerBase,
  type AiAgentModelFactory,
} from '../../src/controllers/ai-agent-gateway.controller';
import { TaskRegistryService } from '../../src/services/task-registry.service';
import { RingChunkBufferService } from '../../src/services/ring-chunk-buffer.service';
import { RunAbortManager } from '../../src/runtime/run-abort-manager';
import { AgentLoopController } from '../../src/runtime/agent-loop-controller';
import { AgentRunner } from '../../src/runtime/agent-runner';
import { TaskStatus } from '@supertoolmarket/ai-agent-core';

class TestGatewayController extends AiAgentGatewayControllerBase {
  public invokeFinalize(
    taskId: string,
    record: any,
    outcome: any,
  ) {
    return this.finalizeTaskLifecycle(taskId, record, outcome);
  }
}

describe('Gateway Lifecycle (GW-LC-01 ~ GW-LC-02)', () => {
  let controller: TestGatewayController;
  let taskRegistry: TaskRegistryService;
  let chunkBuffer: RingChunkBufferService;
  let abortManager: RunAbortManager;
  let loopController: AgentLoopController;
  let runner: AgentRunner;

  beforeEach(() => {
    taskRegistry = new TaskRegistryService();
    chunkBuffer = new RingChunkBufferService();
    abortManager = new RunAbortManager();
    loopController = new AgentLoopController();
    runner = new AgentRunner(abortManager, loopController);

    const mockFactory: AiAgentModelFactory = {
      createModel: vi.fn(),
    };

    controller = new TestGatewayController(
      mockFactory,
      undefined,
      taskRegistry,
      chunkBuffer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      abortManager,
      loopController,
      runner,
    );
  });

  it('GW-LC-01: 首轮无工具直接回答统一接入 finalizeTaskLifecycle (分流校验成功证据)', () => {
    const taskIdA = 'task-first-round-success';
    const taskRecordA = taskRegistry.createTask(taskIdA);
    abortManager.startRun({ taskId: taskIdA, totalTimeoutMs: 10_000 });

    // 场景 A: finishReason === 'stop' 且无待决工具 -> 正常完成
    controller.invokeFinalize(taskIdA, taskRecordA, {
      status: TaskStatus.COMPLETED,
      exitReason: 'natural_finish',
      finishReason: 'stop',
      stepResult: {
        step: 1,
        finishReason: 'stop',
        toolCalls: [],
      },
    });

    const taskA = taskRegistry.getTask(taskIdA);
    const snapshotA = taskA.tombstone?.snapshot || taskA.record?.data?.snapshot;
    expect(snapshotA?.status).toBe(TaskStatus.COMPLETED);
    expect(snapshotA?.exitReason).toBe('natural_finish');
    expect(typeof snapshotA?.durationMs).toBe('number');
    // RunAbortManager 已经清理
    expect(abortManager.getSignal(taskIdA)).toBeUndefined();

    // 场景 B: 模型异常以 'length' 截断终止 -> 强制纠偏为 FAILED + max_steps_exceeded
    const taskIdB = 'task-first-round-length';
    const taskRecordB = taskRegistry.createTask(taskIdB);
    abortManager.startRun({ taskId: taskIdB, totalTimeoutMs: 10_000 });

    controller.invokeFinalize(taskIdB, taskRecordB, {
      status: TaskStatus.COMPLETED,
      exitReason: 'natural_finish',
      finishReason: 'length',
      stepResult: {
        step: 1,
        finishReason: 'length',
        toolCalls: [],
      },
    });

    const taskB = taskRegistry.getTask(taskIdB);
    const snapshotB = taskB.tombstone?.snapshot || taskB.record?.data?.snapshot;
    expect(snapshotB?.status).toBe(TaskStatus.FAILED);
    expect(snapshotB?.exitReason).toBe('max_steps_exceeded');
  });

  it('GW-LC-02: 续步纯文本总结及 Force Settle 成功收口', () => {
    const taskId = 'task-force-settle';
    const taskRecord = taskRegistry.createTask(taskId);
    abortManager.startRun({ taskId, totalTimeoutMs: 10_000 });

    // 场景 A: 第 3 步 (Force Settle 步) 下发总结文本且 0 工具调用，finishReason === 'stop'
    controller.invokeFinalize(taskId, taskRecord, {
      status: TaskStatus.COMPLETED,
      exitReason: 'force_settle_success',
      finishReason: 'stop',
      stepResult: {
        step: 3,
        finishReason: 'stop',
        toolCalls: [],
      },
    });

    const task = taskRegistry.getTask(taskId);
    const snapshot = task.tombstone?.snapshot || task.record?.data?.snapshot;
    expect(snapshot?.status).toBe(TaskStatus.COMPLETED);
    expect(snapshot?.exitReason).toBe('force_settle_success');

    // 场景 B: 若模型在 Force Settle 步违约输出 finishReason === 'tool-calls' 或非 stop
    const taskIdBreach = 'task-fs-breach';
    const taskRecordBreach = taskRegistry.createTask(taskIdBreach);
    abortManager.startRun({ taskId: taskIdBreach, totalTimeoutMs: 10_000 });

    controller.invokeFinalize(taskIdBreach, taskRecordBreach, {
      status: TaskStatus.COMPLETED,
      exitReason: 'force_settle_success',
      finishReason: 'tool-calls',
      stepResult: {
        step: 3,
        finishReason: 'tool-calls',
        toolCalls: [{ toolCallId: 'bad_call', toolName: 'bad', args: {} }],
      },
    });

    const taskBreach = taskRegistry.getTask(taskIdBreach);
    const snapshotBreach = taskBreach.tombstone?.snapshot || taskBreach.record?.data?.snapshot;
    expect(snapshotBreach?.status).toBe(TaskStatus.FAILED);
    expect(snapshotBreach?.exitReason).toBe('max_steps_exceeded');
  });

  it('GW-LC-03: terminal_tool_called 统一归档校验 (包含 terminalToolNames 匹配)', () => {
    const taskId = 'task-term-success';
    const taskRecord = taskRegistry.createTask(taskId);
    taskRecord.data = {
      initialRequestBody: {
        terminalToolNames: ['submit_approval'],
      },
    };
    abortManager.startRun({ taskId, totalTimeoutMs: 10_000 });

    // 场景 A: terminalToolNames 匹配成功执行 (即使 toolResults.terminal 初始为 false，也能被名单匹配)
    controller.invokeFinalize(taskId, taskRecord, {
      status: TaskStatus.COMPLETED,
      exitReason: 'terminal_tool_called',
      stepResult: {
        step: 2,
        finishReason: 'tool-calls',
        toolResults: [
          {
            toolCallId: 'call-1',
            toolName: 'submit_approval',
            terminal: false,
            succeeded: true,
            isError: false,
          },
        ],
      },
    });

    const task = taskRegistry.getTask(taskId);
    const snapshot = task.tombstone?.snapshot || task.record?.data?.snapshot;
    expect(snapshot?.status).toBe(TaskStatus.COMPLETED);
    expect(snapshot?.exitReason).toBe('terminal_tool_called');

    // 场景 B: 终结工具执行报错
    const taskIdFail = 'task-term-fail';
    const taskRecordFail = taskRegistry.createTask(taskIdFail);
    taskRecordFail.data = {
      initialRequestBody: {
        terminalToolNames: ['submit_approval'],
      },
    };
    abortManager.startRun({ taskId: taskIdFail, totalTimeoutMs: 10_000 });

    controller.invokeFinalize(taskIdFail, taskRecordFail, {
      status: TaskStatus.COMPLETED,
      exitReason: 'terminal_tool_called',
      stepResult: {
        step: 2,
        finishReason: 'tool-calls',
        toolResults: [
          {
            toolCallId: 'call-2',
            toolName: 'submit_approval',
            terminal: true,
            succeeded: false,
            isError: true,
          },
        ],
      },
    });

    const taskFail = taskRegistry.getTask(taskIdFail);
    const snapshotFail = taskFail.tombstone?.snapshot || taskFail.record?.data?.snapshot;
    expect(snapshotFail?.status).toBe(TaskStatus.FAILED);
    expect(snapshotFail?.exitReason).toBe('error');
  });

  it('exercises onTimeout callback and getEstInputTokensForQuota in handleChat', async () => {
    let capturedOnTimeout: any;
    vi.spyOn(abortManager, 'startRun').mockImplementation((opts: any) => {
      capturedOnTimeout = opts.onTimeout;
      return {} as any;
    });

    const mockRes: any = {
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
      on: vi.fn(),
      flush: vi.fn(),
      status: vi.fn().mockReturnThis(),
    };
    const mockReq: any = {
      headers: {
        'x-agent-task-id': 'task-timeout-test',
        'x-agent-task-timestamp': String(Date.now()),
      },
      user: { tenantId: 'tenant-gw', id: 'user-gw' },
    };

    let closureTaskRecord: any;
    const mockModel: any = {
      specificationVersion: 'v1',
      modelId: 'test-model',
      provider: 'mock',
      defaultObjectGenerationMode: 'json',
      doStream: async () => {
        closureTaskRecord = taskRegistry.getTask('task-timeout-test')?.record;
        if (closureTaskRecord?.data) {
          delete closureTaskRecord.data.reservedQuotaTokens;
        }
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: 'text-delta', textDelta: 'Hello gateway' });
              controller.enqueue({
                type: 'finish',
                finishReason: 'stop',
                usage: { promptTokens: 10, completionTokens: 5 },
              });
              controller.close();
            },
          }),
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
    };
    const mockQuotaService = {
      checkAndReserve: vi.fn().mockResolvedValue({ allowed: true, quota: {} }),
      settleUsage: vi.fn().mockResolvedValue({}),
    };
    const mockTokenCounter = {
      computeUsageBreakdown: vi.fn().mockReturnValue({ promptTokens: 10, completionTokens: 5, totalTokens: 15 }),
    };
    (controller as any).tokenCounterService = mockTokenCounter;
    (controller as any).tenantQuotaService = mockQuotaService;
    (controller as any).modelFactory = { createModel: () => mockModel };

    await controller.handleChat({ prompt: 'Hello timeout test' }, mockRes, mockReq);
    expect(capturedOnTimeout).toBeDefined();
    // Allow stream to settle quota
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockQuotaService.settleUsage).toHaveBeenCalled();

    // 1. latestStatus is WAITING_APPROVAL -> pauseTimeout
    closureTaskRecord.status = TaskStatus.WAITING_APPROVAL;
    const pauseSpy = vi.spyOn(abortManager, 'pauseTimeout');
    await capturedOnTimeout('task-timeout-test');
    expect(pauseSpy).toHaveBeenCalledWith('task-timeout-test');

    // 2. latestStatus is RUNNING -> finalizeTaskLifecycle with timeout_exceeded
    delete closureTaskRecord.data.lifecycleFinalized;
    closureTaskRecord.status = TaskStatus.RUNNING;
    (taskRegistry as any).tombstones.delete('task-timeout-test');
    (taskRegistry as any).activeTasks.set('task-timeout-test', closureTaskRecord);
    await capturedOnTimeout('task-timeout-test');
    expect(
      taskRegistry.getTask('task-timeout-test')?.tombstone?.snapshot?.exitReason,
    ).toBe('timeout_exceeded');
  });
});
