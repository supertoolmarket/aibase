import { Injectable, Logger } from '@nestjs/common';
import { TaskStatus } from '@supertoolmarket/ai-agent-core';

export interface AggregationJoinResult {
  joined: boolean;
  cancelled: boolean;
  aggregatedResults?: {
    client: any;
    server: any;
  };
}

export interface AggregationState {
  taskId: string;
  hasServerTools?: boolean;
  isClientReady: boolean;
  isServerReady: boolean;
  clientResults?: any;
  serverResults?: any;
  status: TaskStatus;
  hasAggregated?: boolean;
}

@Injectable()
export class TaskAggregationService {
  private readonly logger = new Logger(TaskAggregationService.name);

  // 模拟 taskLockMap 临界区锁状态
  private readonly lockMap = new Map<string, boolean>();
  private readonly states = new Map<string, AggregationState>();

  private acquireLock(taskId: string): boolean {
    if (this.lockMap.get(taskId)) {
      return false; // 锁已被占用
    }
    this.lockMap.set(taskId, true);
    return true;
  }

  private releaseLock(taskId: string): void {
    this.lockMap.delete(taskId);
  }

  public isLocked(taskId: string): boolean {
    return Boolean(this.lockMap.get(taskId));
  }

  public initTask(taskId: string, hasServerTools: boolean = true): void {
    this.states.set(taskId, {
      taskId,
      hasServerTools,
      isClientReady: false,
      isServerReady: !hasServerTools,
      status: TaskStatus.RUNNING,
      hasAggregated: false,
    });
  }

  public getState(taskId: string): AggregationState | undefined {
    return this.states.get(taskId);
  }

  /**
   * 通用原子聚合评估：核验取消熔断、双向就绪及单次聚合保证
   */
  private evaluateAggregation(state: AggregationState): AggregationJoinResult {
    // 原子核验状态：若已被取消则熔断
    if (state.status === TaskStatus.CANCELLED) {
      return { joined: false, cancelled: true };
    }

    // 双向均已就绪且尚未聚合过（保证仅单次推进）
    if (state.isClientReady && state.isServerReady && !state.hasAggregated) {
      state.hasAggregated = true;
      return {
        joined: true,
        cancelled: false,
        aggregatedResults: {
          client: state.clientResults,
          server: state.serverResults,
        },
      };
    }

    return { joined: false, cancelled: false };
  }

  /**
   * Phase 1: 锁内登记并即刻释放 (TC-V06-06)
   * 客户端续步到达后在临界区完成登记，随后立即释放锁，绝对不在锁内挂起等待服务端工具
   */
  public registerClientResults(taskId: string, results: any): boolean {
    const locked = this.acquireLock(taskId);
    if (!locked) return false;

    try {
      let state = this.states.get(taskId);
      if (!state) {
        state = { taskId, isClientReady: false, isServerReady: false, status: TaskStatus.RUNNING, hasAggregated: false };
        this.states.set(taskId, state);
      }
      state.isClientReady = true;
      state.clientResults = results;
      this.evaluateAggregation(state);
      return true;
    } finally {
      // 关键防死锁：立即释放临界区锁！
      this.releaseLock(taskId);
    }
  }

  /**
   * 客户端工具完成并尝试聚合（支持服务端先就绪场景）
   */
  public completeClientToolsAndJoin(taskId: string, clientResults: any): AggregationJoinResult {
    const locked = this.acquireLock(taskId);
    if (!locked) return { joined: false, cancelled: false };

    try {
      let state = this.states.get(taskId);
      if (!state) {
        return { joined: false, cancelled: false };
      }

      state.isClientReady = true;
      state.clientResults = clientResults;
      return this.evaluateAggregation(state);
    } finally {
      this.releaseLock(taskId);
    }
  }

  /**
   * 取消任务：因 Phase 1 锁已释放，取消请求能够瞬间获取锁并生效
   */
  public cancelTask(taskId: string): boolean {
    const locked = this.acquireLock(taskId);
    if (!locked) return false;

    try {
      const state = this.states.get(taskId);
      if (state) {
        state.status = TaskStatus.CANCELLED;
      }
      return true;
    } finally {
      this.releaseLock(taskId);
    }
  }

  /**
   * Phase 2: 双向就绪再入临界区推进 (TC-V06-06)
   * 服务端工具完成且客户端结果已登记时，重新获取锁，核验任务状态并聚合
   */
  public completeServerToolsAndJoin(
    taskId: string,
    serverResults: any
  ): AggregationJoinResult {
    const locked = this.acquireLock(taskId);
    if (!locked) return { joined: false, cancelled: false };

    try {
      const state = this.states.get(taskId);
      if (!state) {
        return { joined: false, cancelled: false };
      }

      state.isServerReady = true;
      state.serverResults = serverResults;
      return this.evaluateAggregation(state);
    } finally {
      this.releaseLock(taskId);
    }
  }

  /**
   * 重置任务的聚合状态（供跨 Step 多轮工具交互续步使用）
   * @param taskId 任务 ID
   * @param hasServerTools 当前步骤是否包含服务端工具，若不包含则服务端聚合状态立即就绪
   */
  public resetAggregation(taskId: string, hasServerTools: boolean = false): void {
    const existing = this.states.get(taskId);
    if (existing?.status === TaskStatus.CANCELLED) {
      return;
    }
    this.states.set(taskId, {
      taskId,
      hasServerTools,
      isClientReady: false,
      isServerReady: !hasServerTools,
      status: existing?.status ?? TaskStatus.RUNNING,
      hasAggregated: false,
      clientResults: undefined,
      serverResults: undefined,
    });
  }

  /**
   * 清理指定任务的聚合状态与锁
   */
  public clearTask(taskId: string): void {
    this.states.delete(taskId);
    this.lockMap.delete(taskId);
  }
}
