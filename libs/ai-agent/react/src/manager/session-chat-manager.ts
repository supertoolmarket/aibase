import {
  TaskStatus,
  ErrorCode,
  ExecutionMode,
  isToolOutputDenied,
  BusinessException,
  AgentTaskSnapshot,
  ToolExecutionMetadata,
  LanguageModelUsage,
  normalizeLanguageModelUsage,
  isUsageAvailable,
  type CancelStage,
  type ConfirmedWriteOperation,
} from '@supertoolmarket/ai-agent-core';

export interface TaskChatContext {
  taskId: string;
  messages: Array<any>;
  currentAssistantMessageId?: string;
  status: TaskStatus;
  isExplicitlyStopped: boolean;
  isCancelAcknowledged: boolean;
  lastSeq: number;
  version: number;
  stepCount: number;
  recoveryError: string | null;
  hasFatalError?: boolean;
  abortController: AbortController | null;
  pendingTools: Map<string, ToolExecutionMetadata>;
  clientRequiredTools: Set<string>;
  hitlRequiredTools: Set<string>;
  isStepFinished: boolean;
  toolResults: Map<string, { status: 'SUCCESS' | 'FAILED' | 'EXECUTING' | 'UNCERTAIN'; result?: any; error?: string; retryable?: boolean }>;
  activeToolPromises?: Map<string, Promise<{ result: any; isSuccess: boolean; errorCode?: number | string; errorMessage?: string; retryable?: boolean }>>;
  activeClientToolsPromise?: Promise<void>;
  needsClientToolsReschedule?: boolean;
  isExecutingClientTools?: boolean;
  onFinishCallbacks: Set<(message: any, meta: any) => void>;
  onErrorCallbacks: Set<(err: Error) => void>;
  epochId?: number;
  streamEpoch?: number;
  cancelStage?: CancelStage;
  confirmedOperations?: ConfirmedWriteOperation[];
  reconcileRequired?: boolean;
  tenantId?: string;
  memberId?: string;
}

export interface RequestToken {
  tenantId: string;
  memberId: string;
  sessionId: string;
  requestId: number;
}

export interface SwitchSessionOptions {
  tenantId?: string;
  memberId?: string;
  apiBaseUrl?: string;
  headers?: Record<string, string>;
  fetchFn?: typeof fetch;
  forceRefresh?: boolean;
}

export function mapPersistedMessagesToUi(persistedList: any[]): any[] {
  if (!Array.isArray(persistedList)) return [];
  return persistedList.map((m) => {
    const parts = Array.isArray(m.parts) ? [...m.parts] : [];
    const toolInvocations: any[] = [];

    for (const p of parts) {
      if (p?.type === 'tool-invocation' && p.toolInvocation) {
        toolInvocations.push({ ...p.toolInvocation });
      }
    }

    return {
      id: m.id,
      role: m.role,
      content: m.content || '',
      parts,
      toolInvocations: toolInvocations.length > 0 ? toolInvocations : undefined,
      usage: m.usage || m.modelUsage || undefined,
      modelUsage: m.modelUsage || undefined,
      annotations: Array.isArray(m.annotations) ? m.annotations : undefined,
      createdAt: m.createdAt ? new Date(m.createdAt) : undefined,
    };
  });
}

export class SessionChatManager {
  private static instances: Map<string, SessionChatManager> = new Map();

  public static getInstance(sessionId: string = 'default'): SessionChatManager {
    if (!SessionChatManager.instances.has(sessionId)) {
      SessionChatManager.instances.set(sessionId, new SessionChatManager(sessionId));
    }
    return SessionChatManager.instances.get(sessionId)!;
  }

  public static resetInstance(sessionId: string): void {
    const manager = SessionChatManager.instances.get(sessionId);
    if (manager) {
      manager.disconnectActiveConnection();
      SessionChatManager.instances.delete(sessionId);
    }
  }

  public static resetAll(): void {
    for (const manager of SessionChatManager.instances.values()) {
      manager.disconnectActiveConnection();
    }
    SessionChatManager.instances.clear();
  }

  public readonly sessionId: string;
  public subscriberCount: number = 0;
  private cleanupTimer: any = null;
  public activeTaskId: string | null = null;
  private taskContexts: Map<string, TaskChatContext> = new Map();
  public readonly sessionLatestTaskId: Map<string, string> = new Map();
  public connectionEstablishedCount: number = 0;
  public isConnected: boolean = false;

  private static requestCounter: number = 0;
  public activeToken: RequestToken | null = null;
  private hydrationAbortController: AbortController | null = null;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
  }

  /**
   * 租约管理：组件挂载时调用，增加引用计数；取消 50ms 清理定时器并无缝复用已有连接
   */
  public acquire(): void {
    if (this.cleanupTimer) {
      clearTimeout(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    this.subscriberCount++;
  }

  /**
   * 租约管理：组件卸载时调用，减少引用计数；计数归零时启动 50ms 防抖定时器
   */
  public release(): void {
    this.subscriberCount = Math.max(0, this.subscriberCount - 1);
    if (this.subscriberCount === 0) {
      this.cleanupTimer = setTimeout(() => {
        if (this.subscriberCount === 0) {
          this.disconnectActiveConnection();
        }
      }, 50);
    }
  }

  /**
   * 使当前正在进行的历史水合请求失效（例如用户发送了新消息或发起了新任务）
   */
  public invalidateHydration(): void {
    if (this.hydrationAbortController) {
      this.hydrationAbortController.abort();
      this.hydrationAbortController = null;
    }
    this.activeToken = null;
  }

  /**
   * 记录会话到其最新活跃/已完成任务的映射 (Finding 2)
   */
  public recordSessionTask(sessionId: string, taskId: string): void {
    if (!sessionId || sessionId === 'default') return;
    this.sessionLatestTaskId.set(sessionId, taskId);
  }

  /**
   * 同步任务消息至会话级上下文缓存，防止会话切换重新激活旧快照时发生内容丢失 (Finding 2)
   */
  public syncTaskToSession(sessionId: string, taskId: string): void {
    if (!sessionId || sessionId === 'default') return;
    this.sessionLatestTaskId.set(sessionId, taskId);
    const task = this.taskContexts.get(taskId);
    if (task) {
      const sess = this.getOrCreateTaskContext(sessionId);
      sess.messages = [...task.messages];
      sess.tenantId = task.tenantId;
      sess.memberId = task.memberId;
    }
  }

  /**
   * 历史会话切换与深度水合 (TC-REACT-001 ~ TC-REACT-003)
   * 1. 分配独立的 requestToken，利用 AbortController 取消前序飞线请求；
   * 2. 严格核验代际匹配性，丢弃迟到响应；
   * 3. 完整解析 UIMessage 与活跃任务状态。
   */
  public async switchSession(targetSessionId: string, options?: SwitchSessionOptions): Promise<{ hasActiveTask?: boolean } | void> {
    const requestId = ++SessionChatManager.requestCounter;
    const token: RequestToken = {
      tenantId: options?.tenantId || 'default',
      memberId: options?.memberId || 'default',
      sessionId: targetSessionId,
      requestId,
    };
    this.activeToken = token;

    if (this.hydrationAbortController) {
      this.hydrationAbortController.abort();
      this.hydrationAbortController = null;
    }
    this.hydrationAbortController = new AbortController();
    const signal = this.hydrationAbortController.signal;

    this.disconnectActiveConnection();

    // 维护会话到最新任务的映射，防止直接激活已过期的会话上下文缓存 (Finding 2)
    const latestTaskId = this.sessionLatestTaskId.get(targetSessionId) || targetSessionId;
    const targetContext = this.taskContexts.get(latestTaskId) || this.taskContexts.get(targetSessionId);

    // 内存已存在上下文时，必须核验租户与成员身份，防止跨身份串台
    if (targetContext) {
      if (
        targetContext.tenantId &&
        targetContext.memberId &&
        targetContext.tenantId === token.tenantId &&
        targetContext.memberId === token.memberId
      ) {
        if (
          targetContext.status === TaskStatus.RUNNING ||
          targetContext.status === TaskStatus.WAITING_INPUT ||
          targetContext.status === TaskStatus.WAITING_APPROVAL
        ) {
          this.setActiveTask(targetContext.taskId);
          return { hasActiveTask: true };
        }
        if (targetContext.messages.length > 0 && !options?.forceRefresh) {
          this.setActiveTask(targetContext.taskId);
          const sessionTask = this.getOrCreateTaskContext(targetSessionId);
          sessionTask.messages = [...targetContext.messages];
          sessionTask.status = targetContext.status;
          sessionTask.tenantId = token.tenantId;
          sessionTask.memberId = token.memberId;
          return { hasActiveTask: false };
        }
      }
    }

    const fetchImpl = options?.fetchFn || fetch;

    const baseUrl = options?.apiBaseUrl || '/api';
    const targetUrl = `${baseUrl.replace(/\/+$/, '')}/ai-agent/sessions/${encodeURIComponent(targetSessionId)}/messages`;

    try {
      const res = await fetchImpl(targetUrl, {
        method: 'GET',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': token.tenantId,
          ...(options?.headers || {}),
        },
      });

      if (!res.ok) {
        const err = new Error(`Failed to hydrate session history: HTTP ${res.status}`);
        const task = this.getOrCreateTaskContext(targetSessionId);
        task.recoveryError = err.message;
        for (const cb of task.onErrorCallbacks) {
          try {
            cb(err);
          } catch {}
        }
        return;
      }
      const json = await res.json();

      // 代际丢弃与防串台校验 (TC-REACT-003)
      if (
        !this.activeToken ||
        this.activeToken.requestId !== token.requestId ||
        this.activeToken.sessionId !== token.sessionId ||
        this.activeToken.tenantId !== token.tenantId ||
        this.activeToken.memberId !== token.memberId
      ) {
        return; // 物理丢弃迟到响应
      }

      const payload =
        json?.data && (json.data.messages !== undefined || json.data.activeTask !== undefined)
          ? json.data
          : json;
      const { messages, activeTask } = payload || {};
      const mappedMessages = mapPersistedMessagesToUi(messages || []);

      if (activeTask) {
        // 如果当前已有正在 RUNNING / WAITING_APPROVAL 的其它任务，禁止被迟到的 activeTask 切走
        if (
          this.activeTaskId &&
          this.activeTaskId !== activeTask.taskId &&
          (this.activeTask?.status === TaskStatus.RUNNING ||
            this.activeTask?.status === TaskStatus.WAITING_APPROVAL)
        ) {
          return;
        }

        // 活动任务接管 (TC-REACT-002)
        const taskId = activeTask.taskId || targetSessionId;
        const task = this.getOrCreateTaskContext(taskId);
        task.tenantId = token.tenantId;
        task.memberId = token.memberId;
        task.status = activeTask.status || TaskStatus.WAITING_INPUT;
        task.stepCount = activeTask.stepCount || 1;
        task.lastSeq = activeTask.snapshotSeq ?? activeTask.lastSeq ?? 0;
        task.currentAssistantMessageId = activeTask.assistantMessageId;

        // 先原子切换目标任务身份，再水合快照 (TC-REACT-002, 解决身份门禁误丢弃)
        this.setActiveTask(taskId);

        if (Array.isArray(activeTask.messages) && activeTask.messages.length > 0) {
          const hydrateRes = this.hydrateSnapshot(activeTask);
          if (!hydrateRes.success && !task.messages.length) {
            task.messages = mappedMessages;
          }
        } else {
          task.messages = mappedMessages;
        }

        task.pendingTools.clear();
        task.clientRequiredTools.clear();
        task.hitlRequiredTools.clear();

        if (Array.isArray(activeTask.pendingTools)) {
          for (const pt of activeTask.pendingTools) {
            if (pt?.toolCallId) {
              const executor = pt.executor || 'client';
              const state = pt.state || pt.status || 'call';
              const isHitl =
                pt.executionMode === ExecutionMode.HITL_CONFIRM || pt.requiresApproval === true;
              task.pendingTools.set(pt.toolCallId, {
                toolCallId: pt.toolCallId,
                toolName: pt.toolName || '',
                toolLabel: pt.toolLabel,
                args: pt.args || {},
                executor: executor as any,
                executionMode: pt.executionMode,
                requiresApproval: Boolean(pt.requiresApproval || isHitl),
                actionTicket: pt.actionTicket,
                ticketExpiresAt: pt.ticketExpiresAt,
                proposalVersion: pt.proposalVersion,
                stepId: pt.stepId || `step_${task.stepCount}`,
                status:
                  state === 'result'
                    ? 'SUCCESS'
                    : isHitl
                      ? 'WAITING_APPROVAL'
                      : (pt.status || 'EXECUTING'),
              });
              if (state !== 'result') {
                if (isHitl) {
                  task.hitlRequiredTools.add(pt.toolCallId);
                  this.syncHitlMetaToMessages(task.messages, pt);
                } else if (executor === 'client') {
                  task.clientRequiredTools.add(pt.toolCallId);
                }
              }
            }
          }
        }
        return { hasActiveTask: true };
      } else {
        // 如果在水合期间用户已在当前或其它任务处于 RUNNING / WAITING_APPROVAL，禁止被切走
        if (
          this.activeTaskId &&
          this.activeTaskId !== targetSessionId &&
          this.activeTaskId !== latestTaskId &&
          (this.activeTask?.status === TaskStatus.RUNNING ||
            this.activeTask?.status === TaskStatus.WAITING_APPROVAL)
        ) {
          return { hasActiveTask: false };
        }

        const task = this.getOrCreateTaskContext(latestTaskId);
        task.tenantId = token.tenantId;
        task.memberId = token.memberId;
        const isActivelyRunning =
          (task.status === TaskStatus.RUNNING ||
            task.status === TaskStatus.WAITING_INPUT ||
            task.status === TaskStatus.WAITING_APPROVAL) &&
          task.messages.length > 0;
        const preservedStatuses = new Set<TaskStatus>([
          TaskStatus.WAITING_APPROVAL,
          TaskStatus.WAITING_INPUT,
          TaskStatus.REJECTED,
          TaskStatus.FAILED,
          TaskStatus.CANCELLED,
        ]);
        if (!isActivelyRunning) {
          if (mappedMessages.length > 0 || task.messages.length === 0) {
            task.messages = mappedMessages;
          }
          if (!preservedStatuses.has(task.status)) {
            task.status = TaskStatus.COMPLETED;
          }
          const sessTask = this.getOrCreateTaskContext(targetSessionId);
          sessTask.messages = task.messages;
          sessTask.status = task.status;
          sessTask.tenantId = token.tenantId;
          sessTask.memberId = token.memberId;
        }
        this.setActiveTask(latestTaskId);
        return {
          hasActiveTask:
            task.status === TaskStatus.RUNNING ||
            task.status === TaskStatus.WAITING_INPUT ||
            task.status === TaskStatus.WAITING_APPROVAL,
        };
      }
    } catch (err: any) {
      if (err.name === 'AbortError') return;
      const task = this.getOrCreateTaskContext(targetSessionId);
      task.recoveryError = err?.message || String(err);
      for (const cb of task.onErrorCallbacks) {
        try {
          cb(err);
        } catch {}
      }
    }
  }

  /**
   * 断开当前活跃连接，安全持久化核心状态
   */
  public disconnectActiveConnection(): void {
    this.isConnected = false;
    if (this.activeTaskId) {
      const task = this.taskContexts.get(this.activeTaskId);
      if (task?.abortController) {
        task.abortController.abort();
        task.abortController = null;
      }
    }
  }

  /**
   * 获取或初始化任务级私有上下文
   */
  public getOrCreateTaskContext(taskId: string): TaskChatContext {
    if (!this.taskContexts.has(taskId)) {
      this.taskContexts.set(taskId, {
        taskId,
        messages: [],
        status: TaskStatus.RUNNING,
        isExplicitlyStopped: false,
        isCancelAcknowledged: false,
        lastSeq: 0,
        streamEpoch: 1,
        version: 1,
        stepCount: 0,
        recoveryError: null,
        hasFatalError: false,
        abortController: new AbortController(),
        pendingTools: new Map(),
        clientRequiredTools: new Set(),
        hitlRequiredTools: new Set(),
        isStepFinished: false,
        toolResults: new Map(),
        activeToolPromises: new Map(),
        isExecutingClientTools: false,
        onFinishCallbacks: new Set(),
        onErrorCallbacks: new Set(),
      });
    }
    return this.taskContexts.get(taskId)!;
  }

  public setActiveTask(taskId: string): TaskChatContext {
    this.activeTaskId = taskId;
    if (this.sessionId && this.sessionId !== 'default' && taskId !== this.sessionId) {
      this.sessionLatestTaskId.set(this.sessionId, taskId);
    }
    return this.getOrCreateTaskContext(taskId);
  }

  public get activeTask(): TaskChatContext | null {
    if (!this.activeTaskId) return null;
    return this.taskContexts.get(this.activeTaskId) || null;
  }

  /**
   * 获取当前会话最近的消息列表快照
   */
  public getMessages(): Array<any> {
    return this.activeTask?.messages ? [...this.activeTask.messages] : [];
  }

  /**
   * 派生加载状态：严格基于标准 TaskStatus 枚举与本地停止意图
   * isCurrentLoading = activeTask?.status === TaskStatus.RUNNING && !activeTask?.isExplicitlyStopped
   */
  public get isCurrentLoading(): boolean {
    const task = this.activeTask;
    if (!task) return false;
    return task.status === TaskStatus.RUNNING && !task.isExplicitlyStopped;
  }

  /**
   * 用户本地停止操作：瞬时置 isExplicitlyStopped = true，解开 loading 动画
   * 权威状态依然保持 TaskStatus.RUNNING 直至服务端确认
   */
  public userStop(taskId?: string): void {
    const targetId = taskId || this.activeTaskId;
    if (!targetId) return;
    const task = this.taskContexts.get(targetId);
    if (!task) return;

    task.isExplicitlyStopped = true;
    if (task.abortController) {
      task.abortController.abort();
      task.abortController = null;
    }
  }

  /**
   * 服务端确认取消后，原子收口为 TaskStatus.CANCELLED 并同步两态取消回执
   */
  public acknowledgeCancel(
    taskId: string,
    meta?: {
      cancelStage?: CancelStage;
      confirmedOperations?: ConfirmedWriteOperation[];
      reconcileRequired?: boolean;
    },
  ): void {
    const task = this.taskContexts.get(taskId);
    if (!task) return;
    task.isCancelAcknowledged = true;
    task.status = TaskStatus.CANCELLED;
    if (meta) {
      if (meta.cancelStage !== undefined) task.cancelStage = meta.cancelStage;
      if (meta.confirmedOperations !== undefined) {
        task.confirmedOperations = meta.confirmedOperations;
      }
      if (meta.reconcileRequired !== undefined) {
        task.reconcileRequired = meta.reconcileRequired;
      }
    }
  }

  /**
   * 确保当前任务的最新 assistant 消息存在
   */
  private getOrCreateAssistantMessage(task: TaskChatContext): any {
    if (task.currentAssistantMessageId) {
      const target = task.messages.find((m: any) => m.id === task.currentAssistantMessageId);
      if (target) {
        if (!target.parts) target.parts = [];
        if (!target.toolInvocations) target.toolInvocations = [];
        if (!target.annotations) target.annotations = [];
        if (!target.sources) target.sources = [];
        if (!target.files) target.files = [];
        return target;
      }
    }
    let lastMsg = task.messages[task.messages.length - 1];
    if (!lastMsg || lastMsg.role !== 'assistant') {
      const newId = task.currentAssistantMessageId || `msg_asst_${task.taskId}_${Date.now()}`;
      lastMsg = {
        id: newId,
        role: 'assistant',
        content: '',
        reasoning: '',
        sources: [],
        toolInvocations: [],
        parts: [],
        annotations: [],
        files: [],
      };
      task.messages.push(lastMsg);
      task.currentAssistantMessageId = newId;
    } else {
      if (!lastMsg.parts) lastMsg.parts = [];
      if (!lastMsg.toolInvocations) lastMsg.toolInvocations = [];
      if (!lastMsg.annotations) lastMsg.annotations = [];
      if (!lastMsg.sources) lastMsg.sources = [];
      if (!lastMsg.files) lastMsg.files = [];
    }
    return lastMsg;
  }

  /**
   * 处理分块推送：连续序号强校验 (draft.newSeq === current.lastSeq + 1)
   * 严格遵循先校验完整应用后再提交游标，失败绝不推进游标 (P1)
   * 完整支持 0: 文本、g: 思考链、h: 来源、8: 注解、9: 工具调用、a: 工具结果、d: 完成帧、e: 步骤结束等协议分块 (P1)
   */
  public processChunk(
    taskId: string,
    chunk: { seq: number; type: string; payload: any; raw?: string }
  ): { success: boolean; needReconnect?: boolean } {
    const task = this.taskContexts.get(taskId);
    if (!task) return { success: false };

    // 连续序号强校验：若序号不连续，坚决不跳跃推进游标，断开当前连接触发以 lastSeq 重连
    if (chunk.seq !== task.lastSeq + 1) {
      this.disconnectActiveConnection();
      return { success: false, needReconnect: true };
    }

    const chunkType = chunk.type;

    // 先应用分块与因果屏障校验；若校验失败抛错，游标保持不变
    if (chunkType === '0:' || chunkType === 'text_delta') {
      const msg = this.getOrCreateAssistantMessage(task);
      const text = typeof chunk.payload === 'string' ? chunk.payload : JSON.stringify(chunk.payload);
      msg.content += text;
      const lastPart = msg.parts[msg.parts.length - 1];
      if (lastPart && lastPart.type === 'text') {
        lastPart.text += text;
      } else {
        msg.parts.push({ type: 'text', text });
      }
    } else if (chunkType === 'g:' || chunkType === 'reasoning_delta' || chunkType === 'reasoning') {
      // g: 真实思考链增量 (Reasoning - AI SDK 4 details 契约)
      const msg = this.getOrCreateAssistantMessage(task);
      const text = typeof chunk.payload === 'string' ? chunk.payload : chunk.payload?.text || JSON.stringify(chunk.payload);
      const signature = typeof chunk.payload === 'object' ? chunk.payload?.signature : undefined;
      const redacted = typeof chunk.payload === 'object' ? chunk.payload?.redacted : undefined;

      msg.reasoning = (msg.reasoning || '') + text;
      const lastPart = msg.parts[msg.parts.length - 1];
      if (lastPart && lastPart.type === 'reasoning') {
        lastPart.reasoning += text;
        if (redacted) {
          lastPart.details.push({ type: 'redacted', data: redacted });
        } else {
          const lastDetail = lastPart.details[lastPart.details.length - 1];
          if (lastDetail && lastDetail.type === 'text' && !lastDetail.signature) {
            lastDetail.text += text;
            if (signature) lastDetail.signature = signature;
          } else {
            lastPart.details.push({ type: 'text', text, ...(signature ? { signature } : {}) });
          }
        }
      } else {
        const details = redacted
          ? [{ type: 'redacted' as const, data: redacted }]
          : [{ type: 'text' as const, text, ...(signature ? { signature } : {}) }];
        msg.parts.push({
          type: 'reasoning',
          reasoning: text,
          details,
        });
      }
    } else if (chunkType === 'f:' || chunkType === 'start_step') {
      // f: 步骤开始 (Start Step) - 更新单次推演状态与权威步骤编号
      task.isStepFinished = false;
      const stepNum = chunk.payload?.step;
      if (typeof stepNum === 'number') {
        task.stepCount = stepNum;
      } else {
        task.stepCount++;
      }
      const msgId = chunk.payload?.messageId;
      if (msgId) {
        task.currentAssistantMessageId = msgId;
        let targetMsg = task.messages.find((m: any) => m.id === msgId);
        if (!targetMsg) {
          const lastMsg = task.messages[task.messages.length - 1];
          if (
            lastMsg &&
            lastMsg.role === 'assistant' &&
            !lastMsg.content &&
            !lastMsg.reasoning &&
            (!lastMsg.parts || lastMsg.parts.length === 0) &&
            (!lastMsg.toolInvocations || lastMsg.toolInvocations.length === 0)
          ) {
            lastMsg.id = msgId;
          } else {
            targetMsg = {
              id: msgId,
              role: 'assistant',
              content: '',
              reasoning: '',
              sources: [],
              toolInvocations: [],
              parts: [],
              annotations: [],
            };
            task.messages.push(targetMsg);
          }
        }
      }
    } else if (chunkType === 'h:' || chunkType === 'source_part') {
      const msg = this.getOrCreateAssistantMessage(task);
      msg.sources.push(chunk.payload);
    } else if (chunkType === '8:' || chunkType === 'message_annotation') {
      const annotations = Array.isArray(chunk.payload) ? chunk.payload : [chunk.payload];
      for (const ann of annotations) {
        if (ann.type === 'tool_metadata' && ann.toolCallId) {
          const isHitl =
            ann.executionMode === ExecutionMode.HITL_CONFIRM || ann.requiresApproval === true;
          const meta: ToolExecutionMetadata = {
            toolCallId: ann.toolCallId,
            toolName: ann.toolName || '',
            toolLabel: ann.toolLabel,
            args: ann.args || {},
            executor: ann.executor || 'server',
            executionMode: ann.executionMode,
            requiresApproval: Boolean(ann.requiresApproval || isHitl),
            actionTicket: ann.actionTicket,
            ticketExpiresAt: ann.ticketExpiresAt,
            proposalVersion: ann.proposalVersion,
            stepId: ann.stepId || `step_${task.stepCount}`,
            status: isHitl ? 'WAITING_APPROVAL' : 'EXECUTING',
          };

          task.pendingTools.set(ann.toolCallId, meta);
          if (isHitl) {
            task.hitlRequiredTools.add(ann.toolCallId);
            task.clientRequiredTools.delete(ann.toolCallId);
          } else if (meta.executor === 'client') {
            task.clientRequiredTools.add(ann.toolCallId);
          }
        } else if (ann.type === 'task_lifecycle') {
          if (ann.status === TaskStatus.WAITING_APPROVAL) {
            task.status = TaskStatus.WAITING_APPROVAL;
          } else if (ann.status === TaskStatus.REJECTED) {
            task.status = TaskStatus.REJECTED;
          }
        } else if (ann.type === 'task_failed_blocked') {
          const msg = this.getOrCreateAssistantMessage(task);
          if (!msg.annotations.some((a: any) => a?.type === 'task_failed_blocked' && a?.ticketId === ann.ticketId)) {
            msg.annotations.push(ann);
          }
        } else if (ann.type === 'kb_citations' && Array.isArray(ann.citations)) {
          const msg = this.getOrCreateAssistantMessage(task);
          if (!msg.annotations.some((a: any) => a?.type === 'kb_citations')) {
            msg.annotations.push(ann);
          }
        } else if (ann.type === 'ui_card' && ann.payload) {
          const msg = this.getOrCreateAssistantMessage(task);
          const cardId = ann.payload.cardId || `${ann.payload.variant || 'card'}_${Date.now()}`;
          if (!msg.annotations.some((a: any) => a?.type === 'ui_card' && a?.payload?.cardId === cardId)) {
            msg.annotations.push(ann);
          }
        } else if (ann.type === 'mcp_elicitation' && ann.payload) {
          const msg = this.getOrCreateAssistantMessage(task);
          const elicId = ann.payload.elicitationId;
          if (!msg.annotations.some((a: any) => a?.type === 'mcp_elicitation' && a?.payload?.elicitationId === elicId)) {
            msg.annotations.push(ann);
          }
        } else if (ann.type === 'mcp_oauth_required' && ann.payload) {
          const msg = this.getOrCreateAssistantMessage(task);
          const srvKey = ann.payload.serverKey;
          if (!msg.annotations.some((a: any) => a?.type === 'mcp_oauth_required' && a?.payload?.serverKey === srvKey)) {
            msg.annotations.push(ann);
          }
        } else if (ann.type === 'debug_probe' && ann.payload) {
          const msg = this.getOrCreateAssistantMessage(task);
          const existingIdx = msg.annotations.findIndex(
            (a: any) => a?.type === 'debug_probe' && a?.payload?.taskId === ann.payload.taskId,
          );
          if (existingIdx >= 0) {
            msg.annotations[existingIdx] = ann;
          } else {
            msg.annotations.push(ann);
          }
        } else if (ann.type === 'artifact' && ann.payload) {
          const msg = this.getOrCreateAssistantMessage(task);
          const artifactId = ann.payload.id;
          const existingIdx = artifactId
            ? msg.annotations.findIndex(
                (a: any) => a?.type === 'artifact' && a?.payload?.id === artifactId,
              )
            : -1;
          if (existingIdx >= 0) {
            msg.annotations[existingIdx] = ann;
          } else {
            msg.annotations.push(ann);
          }
        } else if (ann.type === 'usage_metadata') {
          const msg = this.getOrCreateAssistantMessage(task);
          msg.usage = msg.usage || ({} as any);
          if (ann.promptCacheHitTokens !== undefined) {
            (msg.usage as any).promptCacheHitTokens = ann.promptCacheHitTokens;
          }
          if (ann.promptCacheMissTokens !== undefined) {
            (msg.usage as any).promptCacheMissTokens = ann.promptCacheMissTokens;
          }
          if (ann.estimatedCostCny !== undefined) {
            (msg.usage as any).estimatedCostCny = ann.estimatedCostCny;
          }
          if (ann.cacheSavedCny !== undefined) {
            (msg.usage as any).cacheSavedCny = ann.cacheSavedCny;
          }
          if (ann.cacheHitRate !== undefined) {
            (msg.usage as any).cacheHitRate = ann.cacheHitRate;
          }
          if (ann.ttftMs !== undefined) {
            (msg.usage as any).ttftMs = ann.ttftMs;
          }
          if (ann.durationMs !== undefined) {
            (msg.usage as any).durationMs = ann.durationMs;
          }
        }
      }
    } else if (chunkType === 'b:' || chunkType === 'tool_call_streaming_start') {
      // b: 工具调用流开始 (Tool Call Streaming Start)
      const toolCallId = chunk.payload?.toolCallId;
      const toolName = chunk.payload?.toolName;
      // 独立 assistant 消息内工具调用统一使用 step: 0 (P1)
      const stepIndex = 0;
      const msg = this.getOrCreateAssistantMessage(task);
      let inv = msg.toolInvocations.find((item: any) => item.toolCallId === toolCallId);
      if (!inv) {
        inv = {
          state: 'call',
          toolCallId,
          toolName,
          args: '',
          step: stepIndex,
          executor: task.pendingTools.get(toolCallId)?.executor || (toolName?.startsWith('ui_') || toolName?.startsWith('client_') ? 'client' : 'server'),
        };
        msg.toolInvocations.push(inv);
      }
      let part = msg.parts.find((p: any) => p.type === 'tool-invocation' && p.toolInvocation?.toolCallId === toolCallId);
      if (!part) {
        msg.parts.push({
          type: 'tool-invocation',
          toolInvocation: inv,
        });
      }
    } else if (chunkType === 'c:' || chunkType === 'tool_call_delta') {
      // c: 工具参数增量 (Tool Call Delta)
      const toolCallId = chunk.payload?.toolCallId;
      const argsTextDelta = chunk.payload?.argsTextDelta || '';
      const msg = this.getOrCreateAssistantMessage(task);
      const inv = msg.toolInvocations?.find((item: any) => item.toolCallId === toolCallId);
      if (inv) {
        inv.args = (inv.args || '') + argsTextDelta;
      }
    } else if (chunkType === '9:' || chunkType === 'tool_call') {
      const toolCallId = chunk.payload?.toolCallId;
      // 检查元数据因果屏障：若无元数据，抛出 PROTOCOL_VIOLATION 异常（此时游标尚未推进）
      if (!task.pendingTools.has(toolCallId)) {
        throw new BusinessException(
          ErrorCode.AI_PROTOCOL_VIOLATION,
          `Protocol violation: Tool call ${toolCallId} arrived before 8: tool_metadata annotation`
        );
      }
      const msg = this.getOrCreateAssistantMessage(task);
      // 独立 assistant 消息内工具调用统一使用 step: 0 (P1)
      const stepIndex = 0;
      const meta = task.pendingTools.get(toolCallId)!;
      if (chunk.payload?.args !== undefined) {
        meta.args = chunk.payload.args;
      }
      const effectiveExecutor = meta.executor;
      let inv = msg.toolInvocations.find((item: any) => item.toolCallId === toolCallId);
      const hitlFields = {
        ...(meta?.toolLabel ? { toolLabel: meta.toolLabel } : {}),
        ...(meta?.executionMode ? { executionMode: meta.executionMode } : {}),
        ...(meta?.requiresApproval ? { requiresApproval: true } : {}),
        ...(meta?.actionTicket ? { actionTicket: meta.actionTicket } : {}),
        ...(meta?.ticketExpiresAt !== undefined ? { ticketExpiresAt: meta.ticketExpiresAt } : {}),
        ...(meta?.proposalVersion !== undefined ? { proposalVersion: meta.proposalVersion } : {}),
      };
      if (inv) {
        inv.toolName = chunk.payload?.toolName ?? inv.toolName;
        inv.args = chunk.payload?.args !== undefined ? chunk.payload.args : inv.args;
        if (!inv.executor) {
          inv.executor = effectiveExecutor;
        }
        if (inv.step === undefined) {
          inv.step = stepIndex;
        }
        Object.assign(inv, hitlFields);
      } else {
        inv = {
          state: 'call',
          toolCallId,
          toolName: chunk.payload?.toolName,
          args: chunk.payload?.args,
          step: stepIndex,
          executor: effectiveExecutor,
          ...hitlFields,
        };
        msg.toolInvocations.push(inv);
      }

      const part = msg.parts.find((p: any) => p.type === 'tool-invocation' && p.toolInvocation?.toolCallId === toolCallId);
      if (!part) {
        msg.parts.push({
          type: 'tool-invocation',
          toolInvocation: inv,
        });
      }
    } else if (chunkType === 'a:' || chunkType === 'tool_result') {
      const toolCallId = chunk.payload?.toolCallId;
      const result = chunk.payload?.result;
      const isDenied = isToolOutputDenied(result);
      const isError =
        !isDenied &&
        Boolean(chunk.payload?.isError || (result && typeof result === 'object' && 'error' in result));
      const existing = task.toolResults.get(toolCallId);
      const finalStatus = existing?.status === 'FAILED' || isError ? 'FAILED' : 'SUCCESS';
      task.toolResults.set(toolCallId, {
        status: finalStatus,
        result,
        error: isError ? (result?.error || 'Tool execution failed') : undefined,
      });
      task.pendingTools.delete(toolCallId);
      task.clientRequiredTools.delete(toolCallId);
      task.hitlRequiredTools.delete(toolCallId);

      // 跨步骤遍历查找归属消息与调用记录 (P1)
      let invocation: any;
      let targetMsg: any;
      for (let i = task.messages.length - 1; i >= 0; i--) {
        const m = task.messages[i];
        if (m?.role === 'assistant' && Array.isArray(m.toolInvocations)) {
          const found = m.toolInvocations.find((inv: any) => inv.toolCallId === toolCallId);
          if (found) {
            invocation = found;
            targetMsg = m;
            break;
          }
        }
      }
      if (!invocation) {
        targetMsg = this.getOrCreateAssistantMessage(task);
        invocation = targetMsg.toolInvocations?.find((inv: any) => inv.toolCallId === toolCallId);
      }
      if (invocation) {
        invocation.state = 'result';
        invocation.result = result;
        if (!invocation.executor) {
          invocation.executor = (invocation.toolName?.startsWith('ui_') || invocation.toolName?.startsWith('client_')) ? 'client' : 'server';
        }
      }
      if (targetMsg?.parts) {
        const part = targetMsg.parts.find(
          (p: any) => p.type === 'tool-invocation' && p.toolInvocation?.toolCallId === toolCallId,
        );
        if (part?.toolInvocation) {
          part.toolInvocation.state = 'result';
          part.toolInvocation.result = result;
        }
      }
    } else if (chunkType === '3:' || chunkType === 'error') {
      // 3: 致命流错误 - 锁定 FAILED 终态并触发任务级 onErrorCallbacks
      task.hasFatalError = true;
      task.status = TaskStatus.FAILED;
      const errMsg = typeof chunk.payload === 'string' ? chunk.payload : chunk.payload?.message || 'Stream error';
      task.recoveryError = errMsg;
      const err = new Error(errMsg);
      task.onErrorCallbacks.forEach((cb) => {
        try {
          cb(err);
        } catch {}
      });
    } else if (chunkType === 'd:' || chunkType === 'finish_message') {
      // 检查当前任务是否已进入不可逆权威终态（致命错误、显式取消或人工拒绝），禁止逆转或覆写为 COMPLETED
      if (task.hasFatalError || task.status === TaskStatus.CANCELLED || task.status === TaskStatus.REJECTED) {
        task.isStepFinished = true;
        return { success: true };
      }
      task.recoveryError = null;
      task.isStepFinished = true;
      const finishReason = chunk.payload?.finishReason;
      if (finishReason === 'hitl_denied') {
        task.status = TaskStatus.REJECTED;
      } else if (finishReason === 'tool-calls') {
        if (task.hitlRequiredTools.size > 0) {
          task.status = TaskStatus.WAITING_APPROVAL;
        } else if (task.clientRequiredTools.size > 0) {
          task.status = TaskStatus.WAITING_INPUT;
        } else {
          // 仅有服务端工具，无客户端工具需要等待输入，任务保持 RUNNING 状态继续推演
          task.status = TaskStatus.RUNNING;
        }
      } else {
        task.status = TaskStatus.COMPLETED;
        const msg = this.getOrCreateAssistantMessage(task);
        if (chunk.payload?.usage) {
          msg.usage = {
            ...(msg.usage || {}),
            ...chunk.payload.usage,
          };
        }
        const effectiveUsage = msg.usage || chunk.payload?.usage;
        const available = isUsageAvailable(effectiveUsage);
        task.onFinishCallbacks.forEach((cb) => {
          try {
            cb(msg, {
              usage: effectiveUsage,
              isUsageAvailable: available,
            });
          } catch {}
        });
      }
    } else if (chunkType === 'e:' || chunkType === 'finish_step') {
      // 标记单次步骤结束，正式冻结集合
      task.isStepFinished = true;
    } else if (
      chunkType === '1:' ||
      chunkType === '2:' ||
      chunkType === '4:' ||
      chunkType === '5:' ||
      chunkType === '6:' ||
      chunkType === '7:' ||
      chunkType === 'i:' ||
      chunkType === 'j:' ||
      chunkType === 'k:' ||
      chunkType === 'redacted_reasoning' ||
      chunkType === 'reasoning_signature' ||
      chunkType === 'file_part'
    ) {
      // 合法元数据与上下文分块：安全入上下文，记录为 annotations 或扩展属性
      const msg = this.getOrCreateAssistantMessage(task);
      if (chunkType === 'k:' || chunkType === 'file_part') {
        msg.files.push(chunk.payload);
        msg.parts.push({ type: 'file', ...chunk.payload });
      } else if (chunkType === 'i:' || chunkType === 'redacted_reasoning') {
        const text = typeof chunk.payload === 'string' ? chunk.payload : (chunk.payload?.data || chunk.payload?.text || JSON.stringify(chunk.payload));
        msg.redactedReasoning = (msg.redactedReasoning || '') + text;
        const lastP = msg.parts[msg.parts.length - 1];
        let rPart: any;
        if (lastP && lastP.type === 'reasoning') {
          rPart = lastP;
        } else {
          rPart = { type: 'reasoning', reasoning: '', details: [] };
          msg.parts.push(rPart);
        }
        rPart.details.push({ type: 'redacted', data: text });
      } else if (chunkType === 'j:' || chunkType === 'reasoning_signature') {
        const sig = typeof chunk.payload === 'string' ? chunk.payload : (chunk.payload?.signature || String(chunk.payload));
        msg.reasoningSignature = sig;
        const p = msg.parts[msg.parts.length - 1];
        if (p && p.type === 'reasoning') {
          p.signature = sig;
          if (Array.isArray(p.details)) {
            let matched = false;
            for (let j = p.details.length - 1; j >= 0; j--) {
              if (p.details[j]?.type === 'text' && !p.details[j].signature) {
                p.details[j].signature = sig;
                matched = true;
                break;
              }
            }
            if (!matched) {
              for (let j = p.details.length - 1; j >= 0; j--) {
                if (p.details[j]?.type === 'text') {
                  p.details[j].signature = sig;
                  break;
                }
              }
            }
          }
        }
      }
      msg.annotations.push({ type: chunkType, payload: chunk.payload });
    } else {
      // 未知协议分块：阻断提交，绝不推进游标
      return { success: false };
    }

    // 分块完整应用成功后，原子推进游标与版本
    task.lastSeq = chunk.seq;
    task.version++;

    return { success: true };
  }

  /**
   * 快照水合协议：异任务身份门禁、并发版本冲突智能合并、对话顺序完整保留 (P2)
   */
  public hydrateSnapshot(
    snapshot: AgentTaskSnapshot,
    baseVersion?: number
  ): { success: boolean; discarded?: boolean; merged?: boolean } {
    // 异任务旧快照身份门禁：绝不上屏，绝不触碰新任务的消息数组、AbortController 与 isLoading，绝不触发新任务回调
    if (this.activeTaskId && snapshot.taskId !== this.activeTaskId) {
      const oldTask = this.taskContexts.get(snapshot.taskId);
      if (oldTask?.abortController) {
        oldTask.abortController.abort();
        oldTask.abortController = null;
      }
      return { success: false, discarded: true };
    }

    const task = this.getOrCreateTaskContext(snapshot.taskId);
    const hasConflict = baseVersion !== undefined && baseVersion !== task.version;

    const cloneMessage = (m: any) => ({
      ...m,
      parts: m.parts ? m.parts.map((p: any) => ({ ...p, toolInvocation: p.toolInvocation ? { ...p.toolInvocation } : undefined })) : undefined,
      toolInvocations: m.toolInvocations ? m.toolInvocations.map((inv: any) => ({ ...inv })) : undefined,
    });

    const hasSnapshotMessages = Array.isArray(snapshot.messages) && snapshot.messages.length > 0;
    const snapshotMsgs = Array.isArray(snapshot.messages) ? snapshot.messages : [];

    if (hasSnapshotMessages) {
      if (hasConflict) {
        // 保持历史对话顺序：以快照的权威历史记录为主，对齐任务答复；
        // 本地在快照生成后追加的新用户提问，按原有时间线先后顺序追加在末尾 (P2 修复打乱历史问答顺序)
        const snapshotMsgIds = new Set(snapshotMsgs.map((m) => m.id));
        const newLocalMessages = task.messages.filter(
          (m) => !snapshotMsgIds.has(m.id) && m.role === 'user'
        );
        task.messages = [...snapshotMsgs.map(cloneMessage), ...newLocalMessages];
      } else {
        task.messages = snapshotMsgs.map(cloneMessage);
      }
    } else if (snapshot.messages !== undefined && task.messages.length === 0) {
      task.messages = [];
    }

    task.status = snapshot.status;
    task.lastSeq = snapshot.snapshotSeq;
    if (snapshot.streamEpoch !== undefined) {
      task.streamEpoch = snapshot.streamEpoch;
    }
    if (snapshot.cancelStage !== undefined) {
      task.cancelStage = snapshot.cancelStage;
    }
    if (snapshot.confirmedOperations !== undefined) {
      task.confirmedOperations = snapshot.confirmedOperations;
    }
    if (snapshot.reconcileRequired !== undefined) {
      task.reconcileRequired = snapshot.reconcileRequired;
    }
    task.version++;

    if (snapshot.stepCount !== undefined && snapshot.stepCount !== null) {
      task.stepCount = snapshot.stepCount;
    }

    const lastAsst = task.messages.slice().reverse().find((m: any) => m.role === 'assistant');
    if (lastAsst) {
      task.currentAssistantMessageId = (snapshot as any).assistantMessageId || lastAsst.id;
    }

    if (snapshot.status !== TaskStatus.FAILED) {
      task.hasFatalError = false;
      task.recoveryError = null;
    }

    // 用量三态规范化
    const normalizedUsage: LanguageModelUsage = normalizeLanguageModelUsage(snapshot.usage);
    const usageAvailable = Boolean(snapshot.isUsageAvailable && isUsageAvailable(snapshot.usage));

    // 原子重建未决工具与客户端/HITL 执行集合：先清空旧集合，杜绝过期残留项
    task.pendingTools.clear();
    task.clientRequiredTools.clear();
    task.hitlRequiredTools.clear();
    if (Array.isArray(snapshot.pendingTools)) {
      for (const pt of snapshot.pendingTools) {
        if (pt && pt.toolCallId) {
          const executor = pt.executor || 'client';
          const isHitl =
            pt.executionMode === ExecutionMode.HITL_CONFIRM || pt.requiresApproval === true;
          task.pendingTools.set(pt.toolCallId, {
            toolCallId: pt.toolCallId,
            toolName: pt.toolName || '',
            toolLabel: pt.toolLabel,
            args: pt.args || {},
            executor: executor as any,
            executionMode: pt.executionMode,
            requiresApproval: Boolean(pt.requiresApproval || isHitl),
            actionTicket: pt.actionTicket,
            ticketExpiresAt: pt.ticketExpiresAt,
            proposalVersion: pt.proposalVersion,
            stepId: pt.stepId || `step_${task.stepCount}`,
            status: isHitl ? 'WAITING_APPROVAL' : 'EXECUTING',
          });
          if (isHitl) {
            task.hitlRequiredTools.add(pt.toolCallId);
            this.syncHitlMetaToMessages(task.messages, pt);
          } else if (executor === 'client') {
            task.clientRequiredTools.add(pt.toolCallId);
          }
        }
      }
    }

    // 精准定位 assistant 消息
    let targetAssistantMessage: any = null;
    if (snapshot.assistantMessageId) {
      targetAssistantMessage = task.messages.find((m) => m.id === snapshot.assistantMessageId);
    }

    // 回调精准触发（M13 HITL 人工拒绝且无 snapshot.error 时属于正常拒绝终态，不误触发 onErrorCallbacks；若显式携带 error 则兼容上抛）
    if (snapshot.status === TaskStatus.COMPLETED) {
      if (targetAssistantMessage) {
        for (const cb of task.onFinishCallbacks) {
          cb(targetAssistantMessage, {
            usage: normalizedUsage,
            isUsageAvailable: usageAvailable,
            finishReason: snapshot.finishReason || 'stop',
          });
        }
      }
    } else if (
      snapshot.status === TaskStatus.FAILED ||
      (snapshot.status === TaskStatus.REJECTED && Boolean(snapshot.error))
    ) {
      const errCode = snapshot.error?.code
        ? (Number(snapshot.error.code) as ErrorCode)
        : ErrorCode.AI_TASK_TIMEOUT;
      const errMsg = snapshot.error?.message || `Task ended with status ${snapshot.status}`;
      const errData = snapshot.error?.data ?? (snapshot.error as any)?.details;
      const err = new BusinessException(errCode, errMsg, errData);
      (err as any).data = errData;
      (err as any).details = errData;
      for (const cb of task.onErrorCallbacks) {
        cb(err);
      }
    }

    return { success: true, merged: hasConflict };
  }

  /**
   * 双重准入门禁断言：
   * 门禁 1（步骤完成标志已封口 isStepFinished === true）
   * 门禁 2（必需客户端工具全量终态）
   */
  private syncHitlMetaToMessages(messages: Array<any>, pt: any): void {
    if (!pt?.toolCallId) return;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m?.role !== 'assistant') continue;
      const inv = Array.isArray(m.toolInvocations)
        ? m.toolInvocations.find((item: any) => item?.toolCallId === pt.toolCallId)
        : undefined;
      const part = !inv && Array.isArray(m.parts)
        ? m.parts.find(
            (p: any) => p?.type === 'tool-invocation' && p.toolInvocation?.toolCallId === pt.toolCallId,
          )?.toolInvocation
        : undefined;
      const target = inv || part;
      if (target) {
        if (pt.args !== undefined) target.args = pt.args;
        if (pt.toolLabel) target.toolLabel = pt.toolLabel;
        if (pt.executionMode) target.executionMode = pt.executionMode;
        target.requiresApproval = true;
        if (pt.actionTicket) target.actionTicket = pt.actionTicket;
        if (pt.ticketExpiresAt !== undefined) target.ticketExpiresAt = pt.ticketExpiresAt;
        if (pt.proposalVersion !== undefined) target.proposalVersion = pt.proposalVersion;
        break;
      }
    }
  }

  public canTriggerStepContinuation(taskId: string): boolean {
    const task = this.taskContexts.get(taskId);
    if (!task) return false;
    if (!task.isStepFinished) return false;
    if (task.clientRequiredTools.size === 0) return true;

    for (const toolCallId of task.clientRequiredTools) {
      const res = task.toolResults.get(toolCallId);
      if (!res || (res.status !== 'SUCCESS' && res.status !== 'FAILED')) {
        return false;
      }
    }
    return true;
  }

  public updateHitlPendingArgs(
    taskId: string,
    toolCallId: string,
    patch: {
      args: Record<string, any>;
      actionTicket: string;
      ticketExpiresAt: number;
      proposalVersion?: number;
    },
  ): void {
    const task = this.taskContexts.get(taskId);
    if (!task) return;
    const meta = task.pendingTools.get(toolCallId);
    if (meta) {
      meta.args = patch.args;
      meta.actionTicket = patch.actionTicket;
      meta.ticketExpiresAt = patch.ticketExpiresAt;
      if (patch.proposalVersion !== undefined) {
        meta.proposalVersion = patch.proposalVersion;
      }
    }
    this.syncHitlMetaToMessages(task.messages, {
      toolCallId,
      ...patch,
    });
  }

  public settleHitlToolResult(
    taskId: string,
    toolCallId: string,
    params: {
      args?: Record<string, any>;
      result: any;
      nextStatus: TaskStatus;
    },
  ): void {
    const task = this.taskContexts.get(taskId);
    if (!task) return;
    task.hitlRequiredTools.delete(toolCallId);
    task.pendingTools.delete(toolCallId);
    if (params.nextStatus === TaskStatus.REJECTED) {
      task.hitlRequiredTools.clear();
      task.pendingTools.clear();
      task.clientRequiredTools.clear();
    }
    task.status = params.nextStatus;
    task.recoveryError = null;
    for (let i = task.messages.length - 1; i >= 0; i--) {
      const m = task.messages[i];
      if (m?.role !== 'assistant') continue;
      const inv = Array.isArray(m.toolInvocations)
        ? m.toolInvocations.find((item: any) => item?.toolCallId === toolCallId)
        : undefined;
      if (inv) {
        inv.state = 'result';
        if (params.args !== undefined) inv.args = params.args;
        inv.result = params.result;
      }
      const part = Array.isArray(m.parts)
        ? m.parts.find(
            (p: any) => p?.type === 'tool-invocation' && p.toolInvocation?.toolCallId === toolCallId,
          )
        : undefined;
      if (part?.toolInvocation) {
        part.toolInvocation.state = 'result';
        if (params.args !== undefined) part.toolInvocation.args = params.args;
        part.toolInvocation.result = params.result;
      }
      if (inv || part) break;
    }
  }

  /**
   * 记录工具执行结果
   */
  public recordToolResult(
    taskId: string,
    toolCallId: string,
    status: 'SUCCESS' | 'FAILED',
    result?: any,
    error?: string
  ): void {
    const task = this.taskContexts.get(taskId);
    if (!task) return;
    task.toolResults.set(toolCallId, { status, result, error });
  }

  /**
   * 检查重入时是否需要补偿取消请求
   */
  public needsCancelCompensation(taskId: string): boolean {
    const task = this.taskContexts.get(taskId);
    if (!task) return false;
    return task.isExplicitlyStopped && !task.isCancelAcknowledged;
  }

  /**
   * 超期结果未知保护处理
   */
  public handleCreateTimeout(taskId: string): void {
    const task = this.taskContexts.get(taskId);
    if (!task) return;
    task.recoveryError = 'TIMEOUT_UNKNOWN';
    // 权威状态绝对不改写，保持原样
  }
}
