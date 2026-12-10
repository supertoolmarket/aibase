import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import {
  TaskStatus,
  ErrorCode,
  BusinessException,
} from '@supertoolmarket/ai-agent-core';

export interface TaskRecord {
  taskId: string;
  status: TaskStatus;
  abortController: AbortController;
  subscriberCount: number;
  isExisting?: boolean;
  data?: any;
}

export interface TaskTombstone {
  taskId: string;
  status: TaskStatus;
  expiredAt: number;
  isPreCreate?: boolean;
  snapshot?: any;
  usage?: any;
  error?: any;
  stepSubmissionAcks?: Record<string, any>;
  data?: any;
}

export interface TaskOwnership {
  tenantId: string;
  userId: string;
  sessionId?: string;
  createdAt: number;
}

@Injectable()
export class TaskRegistryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TaskRegistryService.name);

  // 终态任务与预置取消墓碑保留 5 分钟 (对齐 TaskEventBuffer 5 分钟 SLA)
  public readonly TOMBSTONE_TTL = 300_000; // 300s (5min)
  public readonly REQUEST_MAX_AGE = 30_000; // 30s 时效门禁
  public readonly CLOCK_SKEW_TOLERANCE = 5_000; // 5s 未来时钟容差

  // 活跃任务永久保留，绝对不设 TTL (RUNNING, WAITING_INPUT, WAITING_APPROVAL)
  private readonly activeTasks = new Map<string, TaskRecord>();

  // 终态任务与预置取消墓碑保留 5 分钟
  private readonly tombstones = new Map<string, TaskTombstone>();

  // 全局任务属主表 (物理隔离跨租户访问)
  private readonly taskOwnershipMap = new Map<string, TaskOwnership>();

  private cleanupInterval: any = null;
  private onPurgeCallback?: (taskId: string) => void;

  public setOnPurgeCallback(cb: (taskId: string) => void): void {
    this.onPurgeCallback = cb;
  }

  onModuleInit() {
    this.cleanupInterval = setInterval(() => {
      this.cleanExpiredTombstones();
    }, 10_000);
  }

  onModuleDestroy() {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
  }

  /**
   * 注册任务属主：原子核验与幂等防护
   * 若任务已有属主，核验必须与原有属主完全一致，严禁跨租户或跨用户覆盖 (P1 属主防篡改)
   */
  public registerOwnership(taskId: string, tenantId: string, userId: string, sessionId?: string): void {
    const existing = this.taskOwnershipMap.get(taskId);
    if (existing) {
      if (existing.tenantId !== tenantId || existing.userId !== userId) {
        throw new BusinessException(
          ErrorCode.AI_PERMISSION_DENIED,
          `Task ownership collision: Task ${taskId} is already owned by tenant ${existing.tenantId}, user ${existing.userId}`
        );
      }
      if (sessionId && !existing.sessionId) {
        existing.sessionId = sessionId;
      }
      return;
    }
    this.taskOwnershipMap.set(taskId, {
      tenantId,
      userId,
      sessionId,
      createdAt: Date.now(),
    });
  }

  /**
   * 按会话 ID 查询用户拥有的当前活跃任务快照
   */
  public getActiveTaskBySession(
    sessionId: string,
    tenantId: string,
    userId: string
  ): any | null {
    if (!sessionId) return null;

    for (const [taskId, record] of this.activeTasks.entries()) {
      const owner = this.taskOwnershipMap.get(taskId);
      if (
        owner &&
        owner.sessionId === sessionId &&
        owner.tenantId === tenantId &&
        owner.userId === userId
      ) {
        const msgs = record.data?.messages || [];
        return {
          isSnapshot: true,
          taskId,
          status: record.status,
          snapshotSeq: record.data?.lastSeq ?? 0,
          messages: msgs,
          assistantMessageId: record.data?.assistantMessageId || `asst_${taskId}`,
          isUsageAvailable: Boolean(record.data?.usage),
          usage: record.data?.usage,
          stepCount: record.data?.stepCount ?? 1,
          pendingTools: record.data?.pendingTools || [],
          exitReason: record.data?.exitReason,
          durationMs: Date.now() - ((record as any).createdAt ?? record.data?.createdAt ?? Date.now()),
        };
      }
    }
    return null;
  }

  /**
   * 属主鉴权：跨租户或非属主用户访问返回 403 Forbidden (TC-V06-10)
   * 支持可选 requireExists：对未知未注册任务拒绝放行，直接返回 404 (P1 属主防篡改与幽灵访问拦截)
   */
  public verifyOwnership(
    taskId: string,
    tenantId: string,
    userId: string,
    requireExists: boolean = false
  ): boolean {
    const record = this.taskOwnershipMap.get(taskId);
    if (!record) {
      if (requireExists) {
        throw new BusinessException(
          ErrorCode.AI_TASK_NOT_FOUND,
          `Task ${taskId} not found or ownership not registered`
        );
      }
      return true;
    }
    if (record.tenantId !== tenantId || record.userId !== userId) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        `Task ownership verification failed: Task ${taskId} belongs to tenant ${record.tenantId}, user ${record.userId}`
      );
    }
    return true;
  }

  /**
   * 请求时效门禁核验：有效数字检验、双向时钟偏差与预置墓碑拦截 (TC-V06-11)
   */
  public verifyRequestTimestamp(timestampHeader?: string | number, taskId?: string): void {
    if (timestampHeader === undefined || timestampHeader === null || timestampHeader === '') {
      throw new BusinessException(
        ErrorCode.AI_REQUEST_TIMEOUT,
        'Missing request timestamp: Timestamp header is required'
      );
    }

    const ts = typeof timestampHeader === 'string' ? Number(timestampHeader) : timestampHeader;
    if (!Number.isFinite(ts)) {
      throw new BusinessException(
        ErrorCode.AI_REQUEST_TIMEOUT,
        `Invalid request timestamp: "${timestampHeader}" is not a finite number`
      );
    }

    const now = Date.now();
    // 双向时钟校验：不能晚于当前时间超过 5s 容差，且不能早于当前时间 30s 门禁
    if (ts > now + this.CLOCK_SKEW_TOLERANCE || now - ts > this.REQUEST_MAX_AGE) {
      throw new BusinessException(
        ErrorCode.AI_REQUEST_TIMEOUT,
        `Request expired or clock skew: Timestamp ${ts} is outside the valid 30s window (now: ${now})`
      );
    }

    if (taskId && this.hasCancelTombstone(taskId)) {
      throw new BusinessException(
        ErrorCode.AI_REQUEST_TIMEOUT,
        `Request blocked: Task ${taskId} has pre-created cancel tombstone`
      );
    }
  }

  /**
   * 创建或登记活跃任务：原子幂等复用与终态不可逆防护
   */
  public createTask(taskId: string, initialStatus: TaskStatus = TaskStatus.RUNNING): TaskRecord {
    if (this.hasCancelTombstone(taskId)) {
      throw new BusinessException(
        ErrorCode.AI_REQUEST_TIMEOUT,
        `Task ${taskId} was cancelled before initialization`
      );
    }

    // 若任务已处于终态墓碑中，拒绝重复创建
    const existingTombstone = this.tombstones.get(taskId);
    if (existingTombstone) {
      throw new BusinessException(
        ErrorCode.AI_CONCURRENT_CONFLICT,
        `Task ${taskId} is already terminated with status ${existingTombstone.status}`
      );
    }

    // 幂等防护：若已有活跃记录，复用既有任务并将订阅者计数递增
    const existing = this.activeTasks.get(taskId);
    if (existing) {
      existing.subscriberCount++;
      existing.isExisting = true;
      return existing;
    }

    const record: TaskRecord = {
      taskId,
      status: initialStatus,
      abortController: new AbortController(),
      subscriberCount: 1,
      isExisting: false,
    };
    this.activeTasks.set(taskId, record);
    return record;
  }

  /**
   * 获取活跃任务或终态墓碑
   */
  public getTask(taskId: string): { record?: TaskRecord; tombstone?: TaskTombstone } {
    const record = this.activeTasks.get(taskId);
    if (record) return { record };

    const tombstone = this.tombstones.get(taskId);
    if (tombstone) return { tombstone };

    return {};
  }

  /**
   * 状态迁移与生命周期保留规约：终态不可逆与墓碑保护 (TC-V06-07)
   * 进入终态（COMPLETED/FAILED/CANCELLED/REJECTED）时，完整保留最终快照、用量与错误信息至墓碑
   */
  public setTaskStatus(
    taskId: string,
    status: TaskStatus,
    metadata?: { snapshot?: any; usage?: any; error?: any }
  ): void {
    const isTerminal =
      status === TaskStatus.COMPLETED ||
      status === TaskStatus.FAILED ||
      status === TaskStatus.CANCELLED ||
      status === TaskStatus.REJECTED;

    const existingTombstone = this.tombstones.get(taskId);
    if (existingTombstone) {
      // 终态不可逆：一旦进入终态墓碑，严禁再次被改写
      if (existingTombstone.status !== status) {
        this.logger.warn(
          `Task ${taskId} is already in terminal state ${existingTombstone.status}, transition to ${status} rejected`
        );
      }
      return;
    }

    const existing = this.activeTasks.get(taskId);
    if (isTerminal) {
      const snapshot = metadata?.snapshot || existing?.data?.snapshot;
      const usage = metadata?.usage || existing?.data?.usage;
      const error = metadata?.error || existing?.data?.error;
      const stepSubmissionAcks = existing?.data?.stepSubmissionAcks
        ? { ...existing.data.stepSubmissionAcks }
        : undefined;

      if (existing) {
        existing.status = status;
        this.activeTasks.delete(taskId);
      }
      this.tombstones.set(taskId, {
        taskId,
        status,
        expiredAt: Date.now() + this.TOMBSTONE_TTL,
        snapshot,
        usage,
        error,
        stepSubmissionAcks,
        data: existing?.data,
      });
    } else {
      if (existing) {
        existing.status = status;
      }
    }
  }

  /**
   * 网络被动断连仅退订：任务状态严禁置为 CANCELLED，保持 RUNNING 继续计算 (TC-V06-01)
   */
  public disconnectSubscriber(taskId: string): void {
    const record = this.activeTasks.get(taskId);
    if (record) {
      record.subscriberCount = Math.max(0, record.subscriberCount - 1);
      // 保持 status = TaskStatus.RUNNING，继续在服务端运行
    }
  }

  /**
   * 显式取消 POST 请求：级联中断与置为 CANCELLED，进入 60s 墓碑 (TC-V06-02)
   * 终态不可逆：若任务已是 COMPLETED 等终态，保持既有终态，拒绝覆盖改写
   * 提前取消属主绑定：若任务尚未就绪且携带属主身份，原子登记调用者属主以防幽灵篡改 (P1)
   */
  public cancelTask(taskId: string, tenantId?: string, userId?: string): void {
    if (tenantId && userId) {
      this.registerOwnership(taskId, tenantId, userId);
    }

    const existingTombstone = this.tombstones.get(taskId);
    if (existingTombstone) {
      // 既有终态不可逆
      return;
    }

    const record = this.activeTasks.get(taskId);
    if (record) {
      try {
        record.abortController.abort();
      } catch (abortErr: any) {
        // AbortController.abort 触发的 AbortError/DOMException 属于预期中断异常，安全捕获，防止逃逸导致服务崩溃
        this.logger.debug(`Task ${taskId} abortController.abort handled safely: ${abortErr?.message || abortErr}`);
      }
      this.setTaskStatus(taskId, TaskStatus.CANCELLED);
    } else {
      // 任务尚未就绪时预置取消墓碑 (TC-V06-11 Scene B)
      this.tombstones.set(taskId, {
        taskId,
        status: TaskStatus.CANCELLED,
        expiredAt: Date.now() + this.TOMBSTONE_TTL,
        isPreCreate: true,
      });
    }
  }

  public hasCancelTombstone(taskId: string): boolean {
    const tombstone = this.tombstones.get(taskId);
    return Boolean(tombstone && tombstone.status === TaskStatus.CANCELLED);
  }

  /**
   * 清理过期墓碑与对应属主映射，并级联清理关联的环形缓冲和聚合状态 (P2)
   */
  public cleanExpiredTombstones(now: number = Date.now()): number {
    let purged = 0;
    for (const [taskId, tombstone] of this.tombstones.entries()) {
      if (tombstone.expiredAt <= now) {
        this.tombstones.delete(taskId);
        this.taskOwnershipMap.delete(taskId);
        try {
          this.onPurgeCallback?.(taskId);
        } catch {
          // 容错处理
        }
        purged++;
      }
    }
    return purged;
  }
}
