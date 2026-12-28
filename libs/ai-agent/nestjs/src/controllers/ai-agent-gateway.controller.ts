import {
  Controller,
  Post,
  Get,
  HttpCode,
  HttpStatus,
  Body,
  Query,
  Res,
  Req,
  UseFilters,
  UseGuards,
  CanActivate,
  Inject,
  Optional,
  Injectable,
  Type,
  Logger,
} from '@nestjs/common';
import type { Response, Request } from 'express';
import { streamText, type LanguageModel } from 'ai';
import {
  convertGatewayMessagesToModelMessages,
  createLegacyFramedDataStream,
  normalizeV7Usage,
} from '../utils/ai-sdk-bridge';
import {
  SkillRouterService,
  type ActivatedSkillSummary,
} from '../skills/skill-router.service';
import {
  formatAiErrorPayloadString,
  serializeAiStreamError,
  deserializeAiStreamError,
  BusinessException,
  ErrorCode,
  ExecutionMode,
  isHumanOnlyMode,
  TaskStatus,
  TERMINAL_TASK_STATUSES,
  isValidTaskStatusTransition,
  newAiTaskId,
  newAiSessionId,
  AgentTaskSnapshot,
  formatViewportSystemPrompt,
  formatLanguageSystemPrompt,
  normalizeLocaleCode,
  STORAGE_PROVIDER_TOKEN,
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  MAX_ATTACHMENTS_PER_MESSAGE,
  DEFAULT_ATTACHMENT_TOKEN_BUDGET,
  type AiStorageProvider,
  type AiTaskStorageProvider,
  type AiStorageRequestContext,
  type AiPersistedMessage,
  type ToolExecutionContext,
  type AgentToolCallRecord,
  type TaskCheckpoint,
  type TaskRecoveryContext,
  type HitlDecisionRequest,
  type HitlDecisionResponse,
  type HitlTicketRefreshRequest,
  type HitlTicketRefreshResponse,
  type ToolOutputDeniedPayload,
} from '@supertoolmarket/ai-agent-core';
import { AiExceptionFilter } from '../filters/ai-exception.filter';
import { DynamicAiAgentGuard } from '../guards/dynamic-ai-agent.guard';
import { TaskRegistryService } from '../services/task-registry.service';
import { RingChunkBufferService, type ChunkItem } from '../services/ring-chunk-buffer.service';
import { TaskEventBuffer } from '../runtime/task-event-buffer';
import { TaskAggregationService } from '../services/task-aggregation.service';
import { ModelCapabilityRegistryService } from '../services/model-capability-registry.service';
import { ServerToolRegistry, TRUSTED_PRE_VALIDATED_TOOL_TOKEN } from '../tools/server-tool.registry';
import { ToolExecutionGateway, clampRepairAttempts } from '../gateways/tool-execution.gateway';
import { RunAbortManager } from '../runtime/run-abort-manager';
import { AgentLoopController, TokenBudgetTracker } from '../runtime/agent-loop-controller';
import { AgentRunner } from '../runtime/agent-runner';
import type { AgentExitReason, AgentStepResult } from '@supertoolmarket/ai-agent-core';
import { normalizeProviderError } from '../utils/normalize-provider-error';
import { upgradeAiSdkSchemaWithValidator } from '../utils/json-schema-validator';
import { AI_MODEL_OPTIONS_TOKEN, type AiModelModuleOptions } from '../tokens/ai-model.tokens';
import { TaskStateService } from '../task/task-state.service';
import { TaskFallbackService } from '../task/fallback.service';
import { SagasCoordinator } from '../task/sagas.coordinator';
import { ToolSearchService } from '../tools/tool-search.service';
import { ToolMarketplaceService } from '../tools/tool-marketplace.service';
import { AiAuditService } from '../audit/ai-audit.service';
import { McpClientService } from '../mcp/mcp-client.service';
import { TokenCounterService } from '../telemetry/token-counter';
import { AiMetricsCollectorService } from '../telemetry/metrics.interceptor';
import { OtelTracingService } from '../telemetry/otel-tracing';
import { TenantQuotaService } from '../quota/rate-limiter.guard';
import { BudgetEnforcerService } from '../quota/budget-enforcer.service';
import { AI_AGENT_CONTEXT_RESOLVER } from '../constants';
import {
  ActionTicketService,
  normalizeHitlSubmissionArgs,
} from '../security/action-ticket.service';
import { HumanPresenceGuard } from '../security/human-presence.guard';
import { PiiMaskerService } from '../security/pii-masker';
import { PromptGuardService } from '../security/prompt-guard';
import { estimateAttachmentTokens } from '../services/attachment-parser.service';
import { UserMemoryService } from '../memory/user-memory.service';
import { HybridSearchService } from '../knowledge/hybrid-search.service';
import { ContextCompressorService } from '../runtime/context-compressor';

import {
  estimateRequestInputTokens,
  isValidTokenNumber,
  isUsageValidAndAvailable,
  isStepUsageComplete,
  accumulateUsage,
  settleDanglingToolInvocationsOnMessage,
  sanitizeDanglingToolInvocations,
  appendReasoningDelta,
  appendRedactedReasoning,
  appendReasoningSignature,
  AI_AGENT_MODEL_FACTORY,
  buildToolExecutionContext,
  filterWriteToolsForRegenerate,
  parseCanonicalStepNumber,
  formatStepAckKey,
  mergeServerToolResults,
  lookupStepAck,
  stableJsonSerialize,
  normalizeToolsForAiSdk,
  DefaultAiAgentModelFactory,
  resolveStructuredOutputSpec,
  buildStructuredOutputOptions,
  normalizeToolResultsList,
  normalizeEndpoint,
  type AiAgentChatContext,
  type AiAgentModelFactory,
} from './gateway/gateway-protocol.utils';

export * from './gateway/gateway-protocol.utils';
export * from './gateway/gateway-stream-helpers';
export * from './gateway/gateway-context-assembler';
export * from './gateway/gateway-continuation-hitl';
export * from './gateway/gateway-capability-modules';

import { SessionLoadedModulesStore } from './gateway/gateway-capability-modules';

import {
  runHandleClientTools,
  runAdvanceLoopOrTerminate,
  runHandleToolCallsStepFinish,
  runContinueModelStep,
  runEnsureHitlTaskRecord,
  runHandleRefreshHitlTicket,
  runHandleHitlDecision,
} from './gateway/gateway-continuation-hitl';

import {
  assembleChatRequestContext,
} from './gateway/gateway-context-assembler';

import {
  commitStepUsageOnTaskRecord,
  settleStepUsageOnFinish,
  attachStreamSafePromiseCatchers,
  wrapGatewayResponseStream,
  consumeDataStreamReader,
} from './gateway/gateway-stream-helpers';

/**
 * AI 网关控制器基类 (承载真实 SDK 管道逻辑、任务注册、环形缓冲续流与双向工具聚合)
 */
export class AiAgentGatewayControllerBase {
  protected readonly logger = new Logger(AiAgentGatewayControllerBase.name);
  protected readonly sessionLoadedModules = new SessionLoadedModulesStore();

  constructor(
    @Inject(AI_AGENT_MODEL_FACTORY)
    protected readonly modelFactory: AiAgentModelFactory,
    @Optional()
    @Inject(AI_AGENT_CONTEXT_RESOLVER)
    protected readonly contextResolver?: (req: any) => any | Promise<any>,
    @Optional()
    @Inject(TaskRegistryService)
    protected readonly taskRegistry?: TaskRegistryService,
    @Optional()
    @Inject(RingChunkBufferService)
    protected readonly chunkBuffer?: RingChunkBufferService,
    @Optional()
    @Inject(TaskAggregationService)
    protected readonly aggregation?: TaskAggregationService,
    @Optional()
    @Inject(ModelCapabilityRegistryService)
    protected readonly capabilityRegistry?: ModelCapabilityRegistryService,
    @Optional()
    @Inject(AI_MODEL_OPTIONS_TOKEN)
    protected readonly modelOptions?: AiModelModuleOptions,
    @Optional()
    @Inject(ServerToolRegistry)
    protected readonly serverToolRegistry?: ServerToolRegistry,
    @Optional()
    @Inject(ToolExecutionGateway)
    protected readonly toolExecutionGateway?: ToolExecutionGateway,
    @Optional()
    @Inject(RunAbortManager)
    protected runAbortManager?: RunAbortManager,
    @Optional()
    @Inject(AgentLoopController)
    protected loopController?: AgentLoopController,
    @Optional()
    @Inject(AgentRunner)
    protected agentRunner?: AgentRunner,
    @Optional()
    @Inject(TaskEventBuffer)
    protected eventBuffer?: TaskEventBuffer,
    @Optional()
    @Inject(STORAGE_PROVIDER_TOKEN)
    protected storageProvider?: AiStorageProvider,
    @Optional()
    @Inject(AI_TASK_STORAGE_PROVIDER_TOKEN)
    protected taskStorage?: AiTaskStorageProvider,
    @Optional()
    @Inject(TaskStateService)
    protected readonly taskStateService?: TaskStateService,
    @Optional()
    @Inject(ActionTicketService)
    protected readonly actionTicketService?: ActionTicketService,
    @Optional()
    @Inject(TaskFallbackService)
    protected readonly taskFallbackService?: TaskFallbackService,
    @Optional()
    @Inject(AiAuditService)
    protected readonly aiAuditService?: AiAuditService,
    @Optional()
    @Inject(PiiMaskerService)
    protected readonly piiMasker?: PiiMaskerService,
    @Optional()
    @Inject(PromptGuardService)
    protected readonly promptGuard?: PromptGuardService,
    @Optional()
    @Inject(UserMemoryService)
    protected readonly userMemoryService?: UserMemoryService,
    @Optional()
    @Inject(HybridSearchService)
    protected readonly hybridSearchService?: HybridSearchService,
    @Optional()
    @Inject(ContextCompressorService)
    protected readonly contextCompressor?: ContextCompressorService,
    @Optional()
    @Inject(SkillRouterService)
    protected readonly skillRouter?: SkillRouterService,
    @Optional()
    @Inject(McpClientService)
    protected readonly mcpClientService?: McpClientService,
    @Optional()
    @Inject(TokenCounterService)
    protected readonly tokenCounterService?: TokenCounterService,
    @Optional()
    @Inject(TenantQuotaService)
    protected readonly tenantQuotaService?: TenantQuotaService,
    @Optional()
    @Inject(SagasCoordinator)
    protected readonly sagasCoordinator?: SagasCoordinator,
    @Optional()
    @Inject(ToolSearchService)
    protected readonly toolSearchService?: ToolSearchService,
    @Optional()
    @Inject(ToolMarketplaceService)
    protected readonly toolMarketplaceService?: ToolMarketplaceService,
    @Optional()
    @Inject(BudgetEnforcerService)
    protected readonly budgetEnforcer?: BudgetEnforcerService,
    @Optional()
    @Inject(OtelTracingService)
    protected readonly otelTracing?: OtelTracingService,
    @Optional()
    @Inject(AiMetricsCollectorService)
    protected readonly metricsCollector?: AiMetricsCollectorService,
    @Optional()
    @Inject('AI_AGENT_MODULE_OPTIONS')
    protected readonly moduleOptions?: { persistence?: { enabled?: boolean; required?: boolean } },
  ) {
    // Explicitly disable chat/task persistence when persistence.enabled is false (e.g. zero-DB standalone hosts)
    if (this.moduleOptions?.persistence?.enabled === false) {
      this.storageProvider = undefined;
      this.taskStorage = undefined;
    }
    this.actionTicketService?.registerHitlDelegate(this);
    this.runAbortManager = this.runAbortManager || new RunAbortManager();
    this.loopController = this.loopController || new AgentLoopController();
    this.agentRunner =
      this.agentRunner || new AgentRunner(this.runAbortManager, this.loopController);
    if (!this.eventBuffer && this.chunkBuffer) {
      this.eventBuffer = new TaskEventBuffer();
    }

    if (this.taskRegistry) {
      this.taskRegistry.setOnPurgeCallback((taskId) => {
        this.chunkBuffer?.clearTask(taskId);
        this.eventBuffer?.clearTask(taskId);
        this.aggregation?.clearTask(taskId);
      });
    }
  }

  protected resolveMemberId(context?: AiAgentChatContext | { user?: any }): string {
    const user = context?.user;
    return user?.membershipId || user?.id || user?.userId || 'anonymous';
  }

  protected buildStorageContext(context?: AiAgentChatContext): AiStorageRequestContext {
    return {
      tenantId: context?.tenantId || 'default',
      memberId: this.resolveMemberId(context),
      accountId: context?.user?.accountId,
      isPlatformOperator: Boolean(context?.user?.isPlatformOperator),
    };
  }

  protected buildRecoveryContext(record: any, taskId: string, modelId?: string): TaskRecoveryContext {
    return {
      lastAssistantMessageId: record?.data?.assistantMessageId || `asst_${taskId}`,
      model: modelId || record?.data?.modelId || 'deepseek-chat',
      streamEpoch: record?.data?.streamEpoch ?? 1,
      messages: record?.data?.messages ?? [],
      pendingTools: record?.data?.pendingTools ?? [],
      locale: record?.data?.locale,
    };
  }

  protected async persistTaskTransition(
    ctx: AiStorageRequestContext,
    taskId: string,
    expectedFrom: TaskStatus | TaskStatus[],
    targetState: TaskStatus,
    patch?: Record<string, any>,
    options?: { syncRegistry?: boolean; ignoreNotFoundOrConflict?: boolean },
  ): Promise<void> {
    if (!this.taskStorage && !this.taskStateService) {
      return;
    }
    try {
      if (this.taskStateService && this.taskStorage) {
        await this.taskStateService.transitionState(
          ctx,
          taskId,
          expectedFrom,
          targetState,
          patch,
          undefined,
          { syncRegistry: options?.syncRegistry },
        );
      } else if (this.taskStorage) {
        const fromStates = Array.isArray(expectedFrom) ? expectedFrom : [expectedFrom];
        if (!fromStates.some((from) => isValidTaskStatusTransition(from, targetState))) {
          throw new BusinessException(
            ErrorCode.AI_CONCURRENT_CONFLICT,
            `Invalid task state transition from [${fromStates.join(', ')}] to ${targetState}`,
          );
        }
        await this.taskStorage.transitionState(ctx, taskId, expectedFrom, targetState, patch);
        if (this.taskRegistry && options?.syncRegistry !== false) {
          this.taskRegistry.setTaskStatus(taskId, targetState);
        }
      }
    } catch (err: any) {
      if (
        options?.ignoreNotFoundOrConflict &&
        (err?.code === ErrorCode.AI_TASK_NOT_FOUND || err?.code === ErrorCode.AI_CONCURRENT_CONFLICT)
      ) {
        return;
      }
      throw err;
    }
  }

  protected async persistTaskCheckpoint(
    ctx: AiStorageRequestContext,
    taskId: string,
    checkpoint: TaskCheckpoint,
    recoveryContext?: TaskRecoveryContext,
  ): Promise<void> {
    try {
      if (this.taskStateService && this.taskStorage) {
        await this.taskStateService.appendCheckpoint(ctx, taskId, checkpoint, recoveryContext);
      } else if (this.taskStorage) {
        await this.taskStorage.appendCheckpoint(ctx, taskId, checkpoint, recoveryContext);
      }
    } catch (err: any) {
      this.logger.warn(`Failed to append checkpoint for task ${taskId}: ${err?.message}`);
    }
  }

  protected async failTaskBeforeStream(
    taskId: string,
    record: any,
    storageCtx: AiStorageRequestContext,
    err: any,
    normalizedError: any,
  ): Promise<void> {
    await this.persistTaskTransition(
      storageCtx,
      taskId,
      [TaskStatus.RUNNING, TaskStatus.WAITING_INPUT, TaskStatus.WAITING_APPROVAL],
      TaskStatus.FAILED,
      {
        errorCode: err?.code,
        errorMessage: normalizedError?.message || 'Task failed before stream',
        completedAt: new Date().toISOString(),
      },
      { syncRegistry: false, ignoreNotFoundOrConflict: true },
    );

    if (this.taskRegistry) {
      const failSnapshot: AgentTaskSnapshot = {
        isSnapshot: true,
        taskId,
        status: TaskStatus.FAILED,
        snapshotSeq: this.chunkBuffer?.getMaxSeq(taskId) ?? 0,
        streamEpoch: record?.data?.streamEpoch ?? 1,
        messages: record?.data?.messages || [],
        assistantMessageId: record?.data?.assistantMessageId || `asst_${taskId}`,
        error: normalizedError,
        isUsageAvailable: false,
        stepCount: record?.data?.stepCount ?? 1,
      };
      this.taskRegistry.setTaskStatus(taskId, TaskStatus.FAILED, {
        error: normalizedError,
        snapshot: failSnapshot,
      });
    }
    this.chunkBuffer?.finishTask(taskId);
    this.eventBuffer?.finishTask(taskId);
    this.runAbortManager?.dispose(taskId);
  }

  protected readonly persistenceQueues = new Map<string, Promise<any>>();

  /**
   * 单任务消息串行落库队列 (TC-STORAGE-005)
   * 确保推演步骤推进、工具回写与最终收口按序串行执行，发生异常时安全恢复，绝不死锁
   */
  public enqueuePersistence<T>(taskId: string, fn: () => Promise<T>): Promise<T> {
    const current = this.persistenceQueues.get(taskId) || Promise.resolve();

    // 1. 队列链条使用 settled 隔离：无论前序成功还是抛错，均不阻塞后续任务串行排队
    const queueHead = current.then(() => {}, () => {});

    // 2. 本次任务执行的真正 promise
    const taskPromise = queueHead.then(async () => {
      return await fn();
    });

    // 3. 存入队列的是 safe-settled promise，仅用于串行调度后序任务，保证队列绝不死锁
    const safeQueuePromise = taskPromise.then(() => {}, () => {});
    this.persistenceQueues.set(taskId, safeQueuePromise);

    safeQueuePromise.finally(() => {
      if (this.persistenceQueues.get(taskId) === safeQueuePromise) {
        this.persistenceQueues.delete(taskId);
      }
    });

    // 4. 为后台无 await 调用的场景提供安全的默认 catch，避免 Node 判定为全局 unhandledRejection；
    // 同时返回 taskPromise，这样显式 await 的调用方（如 finalizeTaskLifecycle）能准确接收到本次执行的异常或结果！
    taskPromise.catch((err) => {
      this.logger.warn(`[enqueuePersistence] Task ${taskId} operation failed: ${err?.message}`);
    });

    return taskPromise;
  }

  /**
   * 统一事件分发入口：同步写入 chunkBuffer 与 eventBuffer，确保序号与事件帧绝对一致
   */
  public appendGatewayEvent(taskId: string, raw: string, event?: string): ChunkItem {
    let item: ChunkItem = { seq: 0, raw };
    if (this.chunkBuffer) {
      item = this.chunkBuffer.append(taskId, raw);
    }
    if (this.eventBuffer) {
      this.eventBuffer.append(taskId, raw, event);
    }
    const rec = this.taskRegistry?.getTask(taskId)?.record;
    if (rec?.data) {
      rec.data.lastSeq = item.seq;
    }
    return item;
  }

  /**
   * 异步持久化助手推演进度（包含工具调用与结果状态）
   */
  public persistAssistantProgress(taskId: string, record: any, targetMessageId?: string): Promise<any> {
    const threadId =
      record?.data?.effectiveSessionId ||
      record?.data?.initialRequestBody?.threadId ||
      record?.data?.initialRequestBody?.sessionId ||
      record?.data?.body?.sessionId ||
      record?.data?.body?.threadId ||
      record?.data?.threadId;

    if (!this.storageProvider || !threadId) return Promise.resolve();

    const msgs = record?.data?.messages || [];
    const targetMsg = targetMessageId
      ? msgs.find((m: any) => m.id === targetMessageId)
      : msgs.slice().reverse().find((m: any) => m.role === 'assistant');
    if (!targetMsg) return Promise.resolve();

    const storageCtx = this.buildStorageContext(record?.data?.initialContext);

    return this.enqueuePersistence(taskId, async () => {
      try {
        const persistedMsg: AiPersistedMessage = {
          id: targetMsg.id || `asst_${taskId}`,
          sessionId: threadId,
          tenantId: storageCtx.tenantId,
          role: 'assistant',
          content: targetMsg.content || '',
          parts: targetMsg.parts || [],
          stepIndex: record?.data?.stepCount ?? 1,
          seq: 0,
          version: 1,
          modelUsage: record?.data?.usage || null,
        };
        let res = await this.storageProvider!.upsertMessages(storageCtx, threadId, [persistedMsg]);
        if (!res?.success && (!res?.conflict || !res.conflict.isTerminal)) {
          res = await this.storageProvider!.upsertMessages(storageCtx, threadId, [persistedMsg]);
        }
        if (!res?.success && (!res?.conflict || !res.conflict.isTerminal)) {
          const errMsg = `upsertMessages failed: ${res?.conflict ? 'conflict version ' + res.conflict.currentVersion : 'database write failed'}`;
          this.logger.warn(`Failed to persist assistant progress for task ${taskId}: ${errMsg}`);
          if (record?.data) {
            record.data.persistenceFailure = true;
            record.data.lastPersistenceError = errMsg;
          }
          return { success: false, error: errMsg, conflict: res?.conflict };
        }
        return res;
      } catch (e: any) {
        this.logger.warn(`Failed to persist assistant progress for task ${taskId}: ${e?.message}`);
        if (record?.data) {
          record.data.persistenceFailure = true;
          record.data.lastPersistenceError = e?.message;
        }
        return { success: false, error: e?.message };
      }
    });
  }

  /**
   * 实时解析执行期可信上下文，避免工具执行与续步阶段复用过期权限快照
   */
  private async resolveLiveExecutionContext(
    fallbackContext: AiAgentChatContext | undefined,
    getRecord: () => any,
    req?: Request,
  ): Promise<AiAgentChatContext | undefined> {
    const rec = getRecord();
    const targetReq = req || rec?.data?.latestReq || fallbackContext?.req;
    if (this.contextResolver) {
      const resolved = await this.contextResolver(targetReq);
      if (resolved) {
        if (rec?.data) {
          rec.data.latestContext = resolved;
          if (targetReq) {
            rec.data.latestReq = targetReq;
          }
        }
        return resolved;
      }
    }
    return rec?.data?.latestContext || fallbackContext;
  }

  /**
   * 构建当前步骤融合工具集（按即时上下文裁剪，并注入物理执行前实时二次鉴权解析器）
   */
  private extractRecentToolNames(messages: any[] | undefined, maxTurns = 2): string[] {
    if (!Array.isArray(messages) || messages.length === 0) return [];
    const seen = new Set<string>();
    let userTurnCount = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m) continue;
      if (m.role === 'assistant') {
        if (Array.isArray(m.toolInvocations)) {
          for (const inv of m.toolInvocations) {
            if (inv?.toolName && typeof inv.toolName === 'string') {
              seen.add(inv.toolName);
            }
          }
        }
        if (Array.isArray(m.parts)) {
          for (const p of m.parts) {
            if (p?.type === 'tool-invocation' && p.toolInvocation?.toolName) {
              seen.add(String(p.toolInvocation.toolName));
            }
          }
        }
      } else if (m.role === 'user') {
        userTurnCount++;
        if (userTurnCount >= maxTurns) break;
      }
    }
    return Array.from(seen);
  }

  protected recordSessionLoadedModules(
    context: AiAgentChatContext | undefined,
    sessionId: string | undefined,
    keys: readonly string[],
  ): void {
    if (!sessionId || !keys || keys.length === 0) return;
    const storageCtx = this.buildStorageContext(context);
    const cacheKey = `${storageCtx.tenantId}:${storageCtx.memberId}:${sessionId}`;
    this.sessionLoadedModules.record(cacheKey, keys);
  }

  private async applyMarketplaceToolFilter(
    tools: Record<string, any> | undefined,
    context: AiAgentChatContext | undefined,
  ): Promise<Record<string, any> | undefined> {
    if (!this.toolMarketplaceService || !tools || Object.keys(tools).length === 0) {
      return tools;
    }
    const storageCtx = this.buildStorageContext(context);
    if (!storageCtx?.tenantId) return tools;
    try {
      const disabled = await this.toolMarketplaceService.getDisabledManagedToolNames(storageCtx);
      if (disabled.size === 0) return tools;
      const filtered: Record<string, any> = {};
      for (const [k, v] of Object.entries(tools)) {
        if (!disabled.has(k)) {
          filtered[k] = v;
        }
      }
      return Object.keys(filtered).length > 0 ? filtered : undefined;
    } catch (err: any) {
      this.logger.warn(`[AiAgentGateway] ToolMarketplace filter skipped: ${err?.message || err}`);
      return tools;
    }
  }

  private async applyToolSearchIfEnabled(
    tools: Record<string, any> | undefined,
    messages: any[] | undefined,
    body: any,
  ): Promise<Record<string, any> | undefined> {
    if (
      !this.toolSearchService ||
      !tools ||
      Object.keys(tools).length === 0 ||
      body?.toolSearch?.enabled === false
    ) {
      return tools;
    }
    try {
      const msgList = Array.isArray(messages) ? messages : [];
      const recentUserTexts = msgList
        .filter((m: any) => m?.role === 'user')
        .slice(-3)
        .map((m: any) =>
          typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? ''),
        )
        .filter(Boolean);
      const fallbackPrompt =
        typeof body?.prompt === 'string'
          ? body.prompt
          : body?.prompt
            ? JSON.stringify(body.prompt)
            : '';
      const queryText =
        recentUserTexts.length > 0 ? recentUserTexts.join('\n') : fallbackPrompt;
      const preserveToolNames = this.extractRecentToolNames(msgList, 2);
      const searchRes = await this.toolSearchService.selectToolsForQuery(queryText, tools, {
        topK: body?.toolSearch?.topK,
        forceActivate: body?.toolSearch?.enabled === true,
        preserveToolNames,
      });
      if (searchRes.result.activated && searchRes.tools) {
        return searchRes.tools;
      }
    } catch (err: any) {
      this.logger.warn(`[AiAgentGateway] ToolSearch skipped: ${err?.message || err}`);
    }
    return tools;
  }

  private buildMergedTools(
    context: AiAgentChatContext | undefined,
    body: any,
    locale: string,
    getRecord: () => any,
    req?: Request,
    taskId?: string,
  ): Record<string, any> | undefined {
    const getStepIndex = () => {
      const stepCount = getRecord()?.data?.stepCount;
      return typeof stepCount === 'number' && stepCount > 0 ? stepCount - 1 : 0;
    };
    const toolCtx = buildToolExecutionContext(context, body, locale, taskId, getStepIndex());
    const serverTools =
      this.serverToolRegistry?.toAiSdkTools(toolCtx, async () => {
        const latestCtx = await this.resolveLiveExecutionContext(context, getRecord, req);
        return buildToolExecutionContext(latestCtx, body, locale, taskId, getStepIndex());
      }) || {};
    const baseClientTools = normalizeToolsForAiSdk(body?.tools) || {};
    let clientTools = baseClientTools;
    const snapshot = getRecord()?.data?.clientToolsSnapshot;
    if (snapshot && typeof snapshot === 'object') {
      const filteredBase: Record<string, any> = {};
      for (const [k, v] of Object.entries(baseClientTools)) {
        if (!k.startsWith('ui_')) {
          filteredBase[k] = v;
        }
      }
      // 🌟 Plan 06 Codex 审查加固：仅接受 ui_* 命名空间，经过服务端防冲突与规范化 Schema 处理
      const sanitizedSnapshot: Record<string, any> = {};
      for (const [k, v] of Object.entries(snapshot)) {
        if (k.startsWith('ui_')) {
          sanitizedSnapshot[k] = v;
        }
      }
      this.serverToolRegistry?.assertNoClientToolConflicts(sanitizedSnapshot);
      const normalizedSnapshot = normalizeToolsForAiSdk(sanitizedSnapshot) || {};
      clientTools = { ...filteredBase, ...normalizedSnapshot };
    }
    const mergedTools = { ...serverTools, ...clientTools };
    if (body?.regenerate?.disableWriteTools === true) {
      const readOnlyTools = filterWriteToolsForRegenerate(
        mergedTools,
        (name) => this.serverToolRegistry?.getTool(name),
      );
      return Object.keys(readOnlyTools).length > 0 ? readOnlyTools : undefined;
    }
    return Object.keys(mergedTools).length > 0 ? mergedTools : undefined;
  }

  /**
   * Build the shared M07 repairToolCall handler for handleChat and continueModelStep.
   */
  private createRepairHandlerForStep(params: {
    model: LanguageModel;
    modelId: string;
    body?: any;
    tools?: Record<string, any>;
    abortSignal?: AbortSignal;
    budgetTracker?: TokenBudgetTracker;
    stepKey?: string;
    recordRepairUsage?: (usage: any) => void;
  }) {
    if (!this.toolExecutionGateway || !params.tools || Object.keys(params.tools).length === 0) {
      return undefined;
    }
    const reqRepair = params.body?.toolCallRepair;
    const modRepair = this.modelOptions?.toolCallRepair;
    if (reqRepair?.enabled === false || (reqRepair?.enabled !== true && modRepair?.enabled === false)) {
      return undefined;
    }
    const maxModelRepairAttempts = clampRepairAttempts(
      reqRepair?.maxModelAttempts ?? modRepair?.maxModelAttempts,
    );
    const repairMaxTokens = reqRepair?.repairMaxTokens ?? modRepair?.repairMaxTokens;

    let subRepairSeq = 0;
    return this.toolExecutionGateway.createAiSdkToolCallRepair({
      model: params.model,
      modelId: params.modelId,
      providerId: params.body?.providerId,
      maxModelRepairAttempts,
      repairMaxTokens,
      abortSignal: params.abortSignal,
      onRepairUsage: (usage) => {
        const repairReqId = `${params.stepKey || 'step'}-repair-${++subRepairSeq}`;
        params.budgetTracker?.settle(repairReqId, usage);
        params.recordRepairUsage?.(usage);
      },
    });
  }

  /**
   * 登记本步已输出的客户端/服务端 toolCallId，供封口校验与严格 ID 隔离比对
   */
  private recordExpectedToolCallId(
    data: any,
    toolCallId: string | undefined,
    executor: 'server' | 'client',
  ): void {
    if (!data || !toolCallId) return;
    if (executor === 'client') {
      data.expectedClientToolIds ??= [];
      if (!data.expectedClientToolIds.includes(toolCallId)) {
        data.expectedClientToolIds.push(toolCallId);
      }
    } else {
      data.expectedServerToolIds ??= [];
      if (!data.expectedServerToolIds.includes(toolCallId)) {
        data.expectedServerToolIds.push(toolCallId);
      }
    }
  }

  /**
   * 收集当前步骤完整的预期客户端工具调用 ID 集合
   */
  private collectExpectedClientToolIds(data: any): string[] {
    if (!data) return [];
    const expected = data.expectedClientToolIds ?? [];
    const pendingClientIds = (data.pendingTools ?? [])
      .filter(
        (pt: any) =>
          pt?.executor !== 'server' &&
          !pt?.requiresApproval &&
          pt?.executionMode !== ExecutionMode.HITL_CONFIRM &&
          pt?.toolCallId,
      )
      .map((pt: any) => pt.toolCallId);
    return Array.from(new Set<string>([...expected, ...pendingClientIds]));
  }

  private recordExpectedHitlToolCallId(data: any, toolCallId: string | undefined): void {
    if (!data || !toolCallId) return;
    data.expectedHitlToolIds ??= [];
    if (!data.expectedHitlToolIds.includes(toolCallId)) {
      data.expectedHitlToolIds.push(toolCallId);
    }
  }

  private collectExpectedHitlToolIds(data: any): string[] {
    if (!data) return [];
    const expected = data.expectedHitlToolIds ?? [];
    const pendingHitlIds = (data.pendingTools ?? [])
      .filter(
        (pt: any) =>
          (pt?.requiresApproval === true || pt?.executionMode === ExecutionMode.HITL_CONFIRM) &&
          pt?.toolCallId,
      )
      .map((pt: any) => pt.toolCallId);
    return Array.from(new Set<string>([...expected, ...pendingHitlIds]));
  }

  private hasPendingHitlTools(data: any): boolean {
    const expectedHitlIds = this.collectExpectedHitlToolIds(data);
    if (expectedHitlIds.length === 0) return false;
    const received = data?.receivedHitlResults || {};
    return expectedHitlIds.some((id) => !Object.prototype.hasOwnProperty.call(received, id));
  }

  private hasHitlPreflightTools(data: any): boolean {
    const expectedHitlIds = this.collectExpectedHitlToolIds(data);
    if (expectedHitlIds.length === 0) return false;
    const received = data?.receivedHitlResults || {};
    const pendingTools = Array.isArray(data?.pendingTools) ? data.pendingTools : [];
    return expectedHitlIds.some((id) => {
      if (Object.prototype.hasOwnProperty.call(received, id)) return false;
      const pt = pendingTools.find((item: any) => item?.toolCallId === id);
      const manifest = pt?.toolName ? this.serverToolRegistry?.getTool(pt.toolName) : undefined;
      return typeof manifest?.validateBeforeHitl === 'function';
    });
  }

  /**
   * M13 统一处理流式 9: tool-call 元数据装配与 HITL 防伪票据自动签发
   */
  private processToolCallMetadataAndTicket(
    taskId: string,
    taskRecord: any,
    tc: { toolCallId: string; toolName: string; args?: any },
    tools: Record<string, any> | undefined,
    lastMsg: any,
    options?: { alreadyValidatedByAiSdk?: boolean },
  ): {
    metaItem: Record<string, any>;
    metaChunk: string;
    executor: 'server' | 'client';
    normalizedArgs: Record<string, any>;
  } {
    const toolDef = tools?.[tc.toolName] || this.serverToolRegistry?.getTool(tc.toolName);
    const isHitlConfirm = toolDef?.executionMode === ExecutionMode.HITL_CONFIRM;
    const isServerTool = Boolean(
      isHitlConfirm || typeof toolDef?.execute === 'function' || toolDef?.executor === 'server',
    );
    const executor: 'server' | 'client' = isServerTool ? 'server' : 'client';
    const toolLabel = toolDef?.label || tc.toolName;

    let normalizedArgs = (tc.args ?? {}) as Record<string, any>;
    const manifestForNormalize =
      this.serverToolRegistry?.getTool(tc.toolName) || toolDef;
    // AI SDK streamText 管道下工具入参已由 doParseToolCall 完成单次校验与 .transform()；
    // 仅对非 AI SDK 托管路径补做单次安全归一化，防止双倍 .transform()
    if (
      isHitlConfirm &&
      !options?.alreadyValidatedByAiSdk &&
      manifestForNormalize?.parameters &&
      typeof manifestForNormalize.parameters.safeParse === 'function'
    ) {
      try {
        const parsed = manifestForNormalize.parameters.safeParse(normalizedArgs);
        if (parsed.success && parsed.data && typeof parsed.data === 'object') {
          normalizedArgs = parsed.data;
        }
      } catch {
        // 异步 schema 回退原始参数
      }
    }

    let issuedTicket:
      | { ticket: string; payload: { nonce: string; argsHash: string }; expiresAt: number; proposalVersion: number }
      | undefined;

    if (isHitlConfirm) {
      this.recordExpectedHitlToolCallId(taskRecord?.data, tc.toolCallId);
      const storageCtx = this.buildStorageContext(
        taskRecord?.data?.latestContext || taskRecord?.data?.initialContext,
      );
      issuedTicket = this.actionTicketService?.issueTicket({
        tenantId: storageCtx.tenantId,
        memberId: storageCtx.memberId,
        taskId,
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        args: normalizedArgs,
      });
    } else {
      this.recordExpectedToolCallId(taskRecord?.data, tc.toolCallId, executor);
    }

    const hitlProps = isHitlConfirm
      ? {
          executionMode: ExecutionMode.HITL_CONFIRM,
          requiresApproval: true,
          toolLabel,
          ...(issuedTicket
            ? {
                actionTicket: issuedTicket.ticket,
                ticketExpiresAt: issuedTicket.expiresAt,
                proposalVersion: issuedTicket.proposalVersion,
              }
            : {}),
        }
      : {
          ...(toolDef?.executionMode ? { executionMode: toolDef.executionMode } : {}),
          ...(toolDef?.label ? { toolLabel: toolDef.label } : {}),
        };

    if (taskRecord?.data) {
      taskRecord.data.pendingTools = taskRecord.data.pendingTools || [];
      taskRecord.data.pendingTools.push({
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        args: normalizedArgs,
        executor,
        status: isHitlConfirm ? 'WAITING_APPROVAL' : 'PENDING',
        ...hitlProps,
        ...(issuedTicket
          ? {
              ticketNonce: issuedTicket.payload.nonce,
              argsHash: issuedTicket.payload.argsHash,
            }
          : {}),
      });
    }

    if (lastMsg) {
      const currentStepIdx = 0;
      const invocationPayload = {
        state: 'call',
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        args: normalizedArgs,
        step: currentStepIdx,
        ...hitlProps,
      };
      lastMsg.toolInvocations = lastMsg.toolInvocations || [];
      lastMsg.toolInvocations.push({ ...invocationPayload });
      lastMsg.parts = lastMsg.parts || [];
      lastMsg.parts.push({
        type: 'tool-invocation',
        toolInvocation: { ...invocationPayload },
      });
    }

    const metaItem: Record<string, any> = {
      type: 'tool_metadata',
      toolCallId: tc.toolCallId,
      toolName: tc.toolName,
      executor,
      stepId: formatStepAckKey(taskRecord?.data?.stepCount || 1),
      ...(isHitlConfirm ? { args: normalizedArgs } : {}),
      ...hitlProps,
    };
    const metaChunk = `8:${JSON.stringify([metaItem])}`;
    return { metaItem, metaChunk, executor, normalizedArgs };
  }

  /**
   * 收集当前步骤已知服务端工具调用 ID 集合（防止客户端回传伪造服务端结果）
   */
  private collectExpectedServerToolIds(data: any): string[] {
    if (!data) return [];
    const expected = data.expectedServerToolIds ?? [];
    const pendingServerIds = (data.pendingTools ?? [])
      .filter((pt: any) => pt?.executor === 'server' && pt?.toolCallId)
      .map((pt: any) => pt.toolCallId);
    const completedServerIds = (data.stepServerResults ?? [])
      .filter((sr: any) => sr?.toolCallId)
      .map((sr: any) => sr.toolCallId);
    return Array.from(new Set<string>([...expected, ...pendingServerIds, ...completedServerIds]));
  }

  /**
   * 原子将客户端提交的工具结果同步到消息历史与快照待决队列（防止刷新或重连重复触发副作用）
   */
  private syncClientToolResultToSnapshot(
    record: any,
    taskId: string,
    item: {
      toolCallId: string;
      result: any;
      toolName?: string;
      args?: any;
      isError?: boolean;
      errorCode?: string | number;
      errorMessage?: string;
      retryable?: boolean;
    },
  ): boolean {
    if (!record?.data || !item?.toolCallId) {
      return false;
    }
    const receivedMap: Record<string, any> = (record.data.receivedClientResults =
      record.data.receivedClientResults || {});
    const isNewResult = !Object.prototype.hasOwnProperty.call(receivedMap, item.toolCallId);

    const pendingMatch = Array.isArray(record.data.pendingTools)
      ? record.data.pendingTools.find((p: any) => p.toolCallId === item.toolCallId)
      : undefined;

    const msgs: any[] | undefined = record.data.messages;
    let invMatch: any;
    if (Array.isArray(msgs)) {
      const targetAsstId = record.data.assistantMessageId || `asst_${taskId}`;
      let asstMsg = msgs.find((m: any) => m.id === targetAsstId);
      if (asstMsg?.toolInvocations) {
        invMatch = asstMsg.toolInvocations.find((inv: any) => inv.toolCallId === item.toolCallId);
      }
      if (!invMatch) {
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (msgs[i]?.role === 'assistant' && Array.isArray(msgs[i].toolInvocations)) {
            const found = msgs[i].toolInvocations.find((inv: any) => inv.toolCallId === item.toolCallId);
            if (found) {
              invMatch = found;
              asstMsg = msgs[i];
              break;
            }
          }
        }
      }
      if (!asstMsg) {
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (msgs[i]?.role === 'assistant') {
            asstMsg = msgs[i];
            break;
          }
        }
      }
      if (!asstMsg) {
        asstMsg = {
          id: targetAsstId,
          role: 'assistant',
          content: '',
          toolInvocations: [],
          annotations: [],
        };
        msgs.push(asstMsg);
      }
      asstMsg.toolInvocations = asstMsg.toolInvocations || [];
      if (!invMatch) {
        invMatch = asstMsg.toolInvocations.find((inv: any) => inv.toolCallId === item.toolCallId);
      }
      if (invMatch) {
        invMatch.state = 'result';
        invMatch.result = item.result;
      } else {
        asstMsg.toolInvocations.push({
          state: 'result',
          toolCallId: item.toolCallId,
          toolName: item.toolName || pendingMatch?.toolName || 'tool',
          args: item.args ?? pendingMatch?.args ?? {},
          result: item.result,
        });
      }
      if (Array.isArray(asstMsg.parts)) {
        const partInv = asstMsg.parts.find(
          (p: any) => p.type === 'tool-invocation' && p.toolInvocation?.toolCallId === item.toolCallId,
        );
        if (partInv?.toolInvocation) {
          partInv.toolInvocation.state = 'result';
          partInv.toolInvocation.result = item.result;
        } else {
          asstMsg.parts.push({
            type: 'tool-invocation',
            toolInvocation: {
              state: 'result',
              toolCallId: item.toolCallId,
              toolName: item.toolName || 'tool',
              args: item.args ?? {},
              result: item.result,
              step: 0,
            },
          });
        }
      }
    }

    receivedMap[item.toolCallId] = {
      toolCallId: item.toolCallId,
      toolName: item.toolName || invMatch?.toolName || 'tool',
      args: item.args ?? invMatch?.args ?? {},
      result: item.result,
      isError: item.isError,
      errorCode: item.errorCode,
      errorMessage: item.errorMessage,
      retryable: item.retryable,
    };

    if (Array.isArray(record.data.pendingTools)) {
      record.data.pendingTools = record.data.pendingTools.filter(
        (pt: any) => pt.toolCallId !== item.toolCallId,
      );
    }

    return isNewResult;
  }

  /**
   * 对话流式接入端点
   * 严格接入 Vercel AI SDK 4 result.pipeDataStreamToResponse(res, { getErrorMessage }) 真实管道
   */
  /**
   * M08: 全生命周期统一终态收口函数
   * 负责核验成功证据、分流退出归因、落盘最终快照、清理全局/单步超时句柄及对账释放
   */
  protected async finalizeTaskLifecycle(
    taskId: string,
    record: any,
    outcome: {
      status: TaskStatus;
      exitReason: AgentExitReason;
      finishReason?: string;
      error?: any;
      usage?: any;
      stepResult?: AgentStepResult;
      extra?: { sawHitlDenied?: boolean };
    },
    onFrame?: (frame: ChunkItem) => void,
  ): Promise<void> {
    if (record?.data?.lifecycleFinalized) {
      return;
    }
    if (record?.data) {
      record.data.lifecycleFinalized = true;
    }

    let finalStatus = outcome.status;
    let finalExitReason = outcome.exitReason;

    // 成功证据严格分流校验 (REQ-03-05)
    if (finalExitReason === 'natural_finish' || finalExitReason === 'force_settle_success') {
      const isStop = outcome.finishReason === 'stop' || outcome.stepResult?.finishReason === 'stop';
      const hasTools = (outcome.stepResult?.toolCalls && outcome.stepResult.toolCalls.length > 0) || false;
      if (!isStop || hasTools || outcome.error) {
        finalStatus = TaskStatus.FAILED;
        finalExitReason =
          finalExitReason === 'force_settle_success' || outcome.finishReason === 'length'
            ? 'max_steps_exceeded'
            : 'error';
      }
    } else if (finalExitReason === 'terminal_tool_called') {
      const toolResults = outcome.stepResult?.toolResults || [];
      const effectiveBody = record?.data?.body || record?.data?.initialRequestBody;
      const reqTerminalToolNames: string[] = effectiveBody?.terminalToolNames || [];
      const hasSuccess = toolResults.some(
        (tr: any) =>
          (tr.terminal === true || (tr.toolName && reqTerminalToolNames.includes(tr.toolName))) &&
          (tr.succeeded === true || !tr.isError),
      );
      if (!hasSuccess) {
        finalStatus = TaskStatus.FAILED;
        finalExitReason = 'error';
      }
    }

    const asstId = record?.data?.assistantMessageId || `asst_${taskId}`;
    const createdAt = record?.createdAt ?? Date.now();
    const durationMs =
      Date.now() - (typeof createdAt === 'number' ? createdAt : Date.now());
    const baseUsage = outcome.usage ?? record?.data?.usage;
    const finalUsage = record?.data?.lastBreakdown
      ? { ...(baseUsage || {}), ...record.data.lastBreakdown }
      : baseUsage;

    // 1. 先进行必要持久化落盘并等待排空 (Finding 4, 5, 6)
    // 关键修正 (问题 4)：在构造最终持久化消息前先确定前序中间步骤写入失败对终态的影响，
    // 确保落库字段、流式终态和墓碑使用同一份权威最终状态
    if (record?.data?.persistenceFailure && finalStatus === TaskStatus.COMPLETED) {
      finalStatus = TaskStatus.FAILED;
      finalExitReason = 'error';
      outcome.error = outcome.error || new Error(`Persistence failure: ${record.data.lastPersistenceError || 'Previous persistence failed'}`);
    }

    const threadId =
      record?.data?.effectiveSessionId ||
      record?.data?.body?.sessionId ||
      record?.data?.body?.threadId ||
      record?.data?.initialRequestBody?.threadId ||
      record?.data?.initialRequestBody?.sessionId ||
      record?.data?.threadId;

    if (this.storageProvider && threadId) {
      const msgs = record?.data?.messages || [];
      const lastAsst = msgs.slice().reverse().find((m: any) => m.role === 'assistant');
      const storageCtx = this.buildStorageContext(record?.data?.initialContext);

      if (lastAsst) {
        try {
          const persistRes: any = await this.enqueuePersistence(taskId, async () => {
            const persistedMsg: AiPersistedMessage = {
              id: lastAsst.id || asstId,
              sessionId: threadId,
              tenantId: storageCtx.tenantId,
              role: 'assistant',
              content: lastAsst.content || '',
              parts: lastAsst.parts || [],
              stepIndex: record?.data?.stepCount ?? 1,
              seq: 0,
              version: 1,
              modelUsage: finalUsage || null,
              finishReason:
                outcome.finishReason ||
                (finalExitReason === 'terminal_tool_called' ? 'stop' : (finalExitReason ?? 'stop')),
              exitReason: finalExitReason,
              isError: finalStatus === TaskStatus.FAILED,
              completedAt: new Date().toISOString(),
            };
            let res = await this.storageProvider!.upsertMessages(storageCtx, threadId, [persistedMsg]);
            if (!res?.success && (!res?.conflict || !res.conflict.isTerminal)) {
              res = await this.storageProvider!.upsertMessages(storageCtx, threadId, [persistedMsg]);
            }
            if (!res?.success && (!res?.conflict || !res.conflict.isTerminal)) {
              const errMsg = `upsertMessages final persistence failed: ${res?.conflict ? 'conflict version ' + res.conflict.currentVersion : 'database write failed'}`;
              throw new Error(errMsg);
            }
            return res;
          });

          // 严格校验持久化响应：禁止将 undefined 或未确认写入判定为成功 (问题 1)
          if (!persistRes || (!persistRes.success && (!persistRes.conflict || !persistRes.conflict.isTerminal))) {
            throw new Error(`upsertMessages final persistence unconfirmed: ${persistRes?.error || 'empty persistence response'}`);
          }
        } catch (err: any) {
          this.logger.error(`[finalizeTaskLifecycle] Persistence failure for task ${taskId}: ${err?.message}`);
          // 持久化失败时降级标记终态为 FAILED 并记录错误，严禁在丢数据时假装 COMPLETED (Finding 5)
          if (finalStatus === TaskStatus.COMPLETED) {
            finalStatus = TaskStatus.FAILED;
            finalExitReason = 'error';
            outcome.error = outcome.error || new Error(`Persistence failure: ${err?.message}`);
          }
        }
      }
    }

    // Await queued persistence tasks before final disposal (Finding 4, 5, 6)
    const pendingPersistence = this.persistenceQueues.get(taskId);
    if (pendingPersistence) {
      try {
        await pendingPersistence;
      } catch (err: any) {
        this.logger.error(`[finalizeTaskLifecycle] Persistence failure for task ${taskId}: ${err?.message}`);
        // 持久化失败时降级标记终态为 FAILED 并记录错误，严禁在丢数据时假装 COMPLETED (Finding 5)
        if (finalStatus === TaskStatus.COMPLETED) {
          finalStatus = TaskStatus.FAILED;
          finalExitReason = 'error';
          outcome.error = outcome.error || new Error(`Persistence failure: ${err?.message}`);
        }
      }
    }

    // 2. 持久化完成后，再发布标准错误、生命周期注解、结束帧与设置任务墓碑 (Finding 2 & 4)
    const emitFrame = (raw: string, event?: string): ChunkItem => {
      const item = this.appendGatewayEvent(taskId, raw, event);
      if (onFrame) {
        try {
          onFrame(item);
        } catch {
          // ignore write errors to disconnected client
        }
      }
      return item;
    };

    if (finalStatus === TaskStatus.FAILED && this.taskFallbackService && !record?.data?.fallbackBlocked) {
      try {
        const dbCtx = this.buildStorageContext(
          record?.data?.latestContext || record?.data?.initialContext,
        );
        const toolResults =
          outcome.stepResult?.toolResults || record?.data?.toolResults || record?.data?.stepServerResults || [];
        const failedTool = [...toolResults].reverse().find((r: any) => r?.isError || r?.succeeded === false);
        const effectiveTools = record?.data?.tools || {};
        const failedToolName =
          failedTool?.toolName ||
          outcome.error?.details?.toolName ||
          outcome.error?.data?.toolName ||
          outcome.error?.error?.details?.toolName;
        const failedToolDef = failedToolName ? effectiveTools[failedToolName] : undefined;
        const isWriteOp = Boolean(failedTool?.isWriteOperation ?? failedToolDef?.isWriteOperation);
        const completedWriteStepsCount = await this.taskFallbackService.hasCompletedWriteOperations(
          dbCtx,
          taskId,
          record,
        );
        const classification = this.taskFallbackService.classifyError(
          outcome.error || failedTool?.result || { message: 'Task execution failed' },
          {
            isWriteOperation: isWriteOp,
            completedWriteStepsCount,
            completedStepsCount: record?.data?.stepCount ?? 1,
            repairExhausted: finalExitReason === 'circuit_breaker_loop' || finalExitReason === 'max_steps_exceeded',
          },
        );
        if (classification.shouldTriggerFallback) {
          let handledBySaga = false;
          if (this.sagasCoordinator) {
            const sagaReport = await this.sagasCoordinator.compensateTask(dbCtx, {
              taskId,
              sessionId: threadId,
              failedStepIndex: record?.data?.stepCount ?? 1,
              failedToolName,
              errorCode: classification.errorCode,
              errorMessage: classification.errorMessage,
              error: outcome.error,
              recoveryContext: this.buildRecoveryContext(record, taskId),
              record,
            });
            if (sagaReport.outcome === 'COMPENSATED') {
              handledBySaga = true;
              if (record?.data) {
                record.data.fallbackBlocked = true;
              }
              emitFrame(`8:${JSON.stringify([{ type: 'saga_compensated', payload: sagaReport }])}`);
            } else if (sagaReport.outcome === 'ESCALATED_TO_FALLBACK') {
              handledBySaga = true;
              if (record?.data) {
                record.data.fallbackBlocked = true;
              }
              if (sagaReport.fallbackChunk) {
                emitFrame(`8:${JSON.stringify([sagaReport.fallbackChunk])}`);
              }
            }
          }
          if (!handledBySaga) {
            const fbRes = await this.taskFallbackService.executeFallbackBlock(dbCtx, {
              taskId,
              sessionId: threadId,
              failedStepIndex: record?.data?.stepCount ?? 1,
              failedToolName,
              errorCode: classification.errorCode,
              errorMessage: classification.errorMessage,
              error: outcome.error,
              recoveryContext: this.buildRecoveryContext(record, taskId),
              record,
            });
            if (fbRes.chunk && !fbRes.skipped) {
              emitFrame(`8:${JSON.stringify([fbRes.chunk])}`);
            }
          }
        }
      } catch (fbErr: any) {
        this.logger.warn(
          `[finalizeTaskLifecycle] Fallback block execution failed for ${taskId}: ${fbErr?.message || fbErr}`,
        );
      }
    } else if (record?.data?.pendingFallbackChunk && !record?.data?.fallbackChunkEmitted) {
      record.data.fallbackChunkEmitted = true;
      emitFrame(`8:${JSON.stringify([record.data.pendingFallbackChunk])}`);
    }

    if (finalStatus === TaskStatus.FAILED || (outcome.error && finalStatus !== TaskStatus.CANCELLED)) {
      let normalizedErr: any;
      if (outcome.error && typeof outcome.error === 'object' && outcome.error.code !== undefined && outcome.error.message !== undefined) {
        normalizedErr = outcome.error;
      } else {
        normalizedErr = outcome.error
          ? normalizeProviderError(outcome.error)
          : {
              code: finalExitReason === 'timeout_exceeded' ? ErrorCode.AI_TASK_TIMEOUT : ErrorCode.AI_TOOL_EXECUTION_FAILED,
              message: finalExitReason === 'timeout_exceeded' ? 'Task execution timed out' : 'Task execution failed',
            };
      }
      const errStr = serializeAiStreamError(normalizedErr);
      emitFrame(`3:${JSON.stringify(errStr)}`);
    }
    const finalFinishReason =
      outcome.finishReason ||
      (finalExitReason === 'terminal_tool_called' ? 'stop' : (finalExitReason ?? 'stop'));
    emitFrame(
      `e:{"finishReason":"${finalFinishReason}","isContinued":false}`
    );
    emitFrame(
      `8:${JSON.stringify([{ type: 'task_lifecycle', status: finalStatus, exitReason: finalExitReason }])}`,
    );
    emitFrame(
      `d:${JSON.stringify({
        finishReason: finalFinishReason,
        usage: finalUsage,
      })}`,
    );

    if (
      this.otelTracing &&
      record?.data?.traceBuilder &&
      !record?.data?.traceFailurePersisted &&
      (finalStatus === TaskStatus.FAILED || outcome.error)
    ) {
      record.data.tracePersisted = true;
      record.data.traceFailurePersisted = true;
      record.data.llmSpan?.end(
        outcome.error?.code === ErrorCode.AI_QUOTA_EXCEEDED ? 'blocked' : 'error',
        undefined,
        outcome.error?.message,
      );
      const traceCtx = this.buildStorageContext(
        record?.data?.latestContext || record?.data?.initialContext,
      );
      if (traceCtx?.tenantId) {
        void this.otelTracing.finishAndPersist(traceCtx, record.data.traceBuilder, {
          status: outcome.error?.code === ErrorCode.AI_QUOTA_EXCEEDED ? 'blocked' : 'error',
          ttftMs: record?.data?.firstTokenAt
            ? Math.max(0, record.data.firstTokenAt - (record.data.startedAt || Date.now()))
            : undefined,
          totalDurationMs: durationMs,
          errorMessage: outcome.error?.message || String(outcome.error || 'Task failed'),
        });
      }
    }

    const finalSnapshot: AgentTaskSnapshot = {
      isSnapshot: true,
      taskId,
      status: finalStatus,
      snapshotSeq: this.chunkBuffer?.getMaxSeq(taskId) ?? 0,
      streamEpoch: record?.data?.streamEpoch ?? 1,
      messages: record?.data?.messages || [],
      assistantMessageId: asstId,
      isUsageAvailable: isUsageValidAndAvailable(finalUsage),
      usage: finalUsage,
      stepCount: record?.data?.stepCount ?? 1,
      pendingTools: [],
      exitReason: finalExitReason,
      durationMs,
      error: outcome.error,
    };

    if (this.taskStorage && TERMINAL_TASK_STATUSES.has(finalStatus)) {
      try {
        const dbCtx = this.buildStorageContext(
          record?.data?.latestContext || record?.data?.initialContext,
        );
        await this.persistTaskTransition(
          dbCtx,
          taskId,
          [TaskStatus.RUNNING, TaskStatus.WAITING_INPUT, TaskStatus.WAITING_APPROVAL],
          finalStatus,
          {
            completedAt: new Date().toISOString(),
            recoveryContext: {
              ...this.buildRecoveryContext(record, taskId),
              pendingTools: [],
            },
            ...(outcome.error ? { errorMessage: outcome.error?.message || String(outcome.error) } : {}),
          },
          { syncRegistry: false, ignoreNotFoundOrConflict: true },
        );
      } catch (err: any) {
        this.logger.warn(
          `[finalizeTaskLifecycle] persistTaskTransition failed for task ${taskId}: ${err?.message || err}`,
        );
      }
    }

    this.taskRegistry?.setTaskStatus(taskId, finalStatus, {
      snapshot: finalSnapshot,
      usage: finalUsage,
      error: outcome.error,
    });
    if (record?.data && outcome.error) {
      record.data.error = outcome.error;
    }

    // 资源对账与句柄清理：结算在途 Token 预算与释放计时器
    if (record?.data?.budgetTracker) {
      record.data.budgetTracker.settle(`${taskId}-final`, finalUsage);
    }
    this.runAbortManager?.dispose(taskId);
    this.chunkBuffer?.finishTask(taskId);
    this.eventBuffer?.finishTask(taskId);

    const auditCtx = this.buildStorageContext(
      record?.data?.latestContext || record?.data?.initialContext,
    );
    if (finalStatus === TaskStatus.COMPLETED && this.aiAuditService && auditCtx?.tenantId) {
      void this.aiAuditService.recordBestEffort(auditCtx, {
        tenantId: auditCtx.tenantId,
        traceId: taskId,
        sessionId: threadId,
        taskRunId: taskId,
        eventType: 'chat_turn_completed',
        inputSnapshot: {
          stepCount: record?.data?.stepCount ?? 1,
          modelId: record?.data?.modelId,
        },
        outputSnapshot: {
          status: finalStatus,
          exitReason: finalExitReason,
          usage: finalUsage,
        },
        outcome: 'SUCCESS',
        durationMs,
      });
    }
  }

  async handleChat(body: any, res: Response, req?: Request) {
    let context: AiAgentChatContext;
    if (this.contextResolver) {
      context = await this.contextResolver(req);
    } else {
      context = {
        user: (req as any)?.user,
        tenantId: (req as any)?.user?.tenantId || (req as any)?.tenantId || undefined,
        req,
      };
    }

    const taskId =
      (req?.headers?.['x-agent-task-id'] as string) ||
      body?.taskId ||
      body?.id ||
      newAiTaskId();

    const timestampHeader =
      (req?.headers?.['x-agent-task-timestamp'] as string) ||
      (req?.headers?.['x-agent-timestamp'] as string) ||
      body?.timestamp;

    const activeReq = req || context?.req;
    const storageCtxForChat = this.buildStorageContext(context);
    const explicitSessionKeyId =
      (typeof body?.sessionId === 'string' && body.sessionId.trim()) ||
      (typeof body?.threadId === 'string' && body.threadId.trim()) ||
      '';
    const sessionCacheKey = explicitSessionKeyId
      ? `${storageCtxForChat.tenantId}:${storageCtxForChat.memberId}:${explicitSessionKeyId}`
      : '';
    const initialLoadedModules =
      sessionCacheKey && this.sessionLoadedModules
        ? this.sessionLoadedModules.get(sessionCacheKey)
        : [];
    const onModulesLoaded = (keys: string[]) => {
      if (sessionCacheKey && this.sessionLoadedModules) {
        this.sessionLoadedModules.record(sessionCacheKey, keys);
      }
      if (taskRef.record?.data) {
        const set: Set<string> =
          taskRef.record.data.loadedModules instanceof Set
            ? taskRef.record.data.loadedModules
            : new Set<string>();
        for (const k of keys) set.add(k);
        taskRef.record.data.loadedModules = set;
      }
    };
    const taskRef: { record?: any } = {};
    const assembledOrPromise = assembleChatRequestContext({
      body,
      res,
      req,
      taskId,
      context,
      storageCtxForChat,
      taskRef,
      modelFactory: this.modelFactory,
      modelOptions: this.modelOptions,
      serverToolRegistry: this.serverToolRegistry,
      toolMarketplaceService: this.toolMarketplaceService,
      mcpClientService: this.mcpClientService,
      toolSearchService: this.toolSearchService,
      userMemoryService: this.userMemoryService,
      promptGuard: this.promptGuard,
      skillRouter: this.skillRouter,
      hybridSearchService: this.hybridSearchService,
      contextCompressor: this.contextCompressor,
      capabilityRegistry: this.capabilityRegistry,
      aiAuditService: this.aiAuditService,
      logger: this.logger,
      initialLoadedModules,
      onModulesLoaded,
      resolveLivePermissions: async () => {
        const liveCtx = await this.resolveLiveExecutionContext(
          context,
          () => taskRef.record,
          activeReq,
        );
        return liveCtx?.permissions;
      },
      buildMergedTools: (ctx, b, loc, getRec, r, tid) =>
        this.buildMergedTools(ctx, b, loc, getRec, r, tid),
      applyMarketplaceToolFilter: (t, ctx) => this.applyMarketplaceToolFilter(t, ctx),
      applyToolSearchIfEnabled: (t, msgs, b) => this.applyToolSearchIfEnabled(t, msgs, b),
    });
    const assembled =
      assembledOrPromise && typeof (assembledOrPromise as Promise<any>).then === 'function'
        ? await assembledOrPromise
        : (assembledOrPromise as any);
    let {
      modelId,
      effectiveProviderId,
      locale,
      tools,
      clientTools,
      serverToolsCount,
      composedSystemPrompt,
      effectiveMaxTokens,
      preparedMessages,
      preparedPrompt,
      hasAttachmentImages,
      explicitSessionId,
      effectiveSessionId,
      latestUserText,
      activeSkillsForStream,
      kbCitationsForStream,
      kbSearchErrorForStream,
      loadedModules,
      mcpToolsMeta,
    } = assembled;

    let taskRecord: any;
    if (this.taskRegistry) {
      // 无条件校验时间戳，无论是否存在（缺失、非法、超期均直接拦截）
      this.taskRegistry.verifyRequestTimestamp(timestampHeader, taskId);

      const tenantId = storageCtxForChat.tenantId;
      const userId = storageCtxForChat.memberId;
      this.taskRegistry.registerOwnership(taskId, tenantId, userId, effectiveSessionId);
      taskRecord = this.taskRegistry.createTask(taskId);
      taskRef.record = taskRecord;

      // 重复创建仍会再次启动模型修复：若任务已存在（并发重发），直接复用现有流，不重复启动模型推演
      if (taskRecord.isExisting) {
        return this.handleResume({ taskId, lastEventId: `${taskId}:0` }, res, req);
      }

      if (this.runAbortManager) {
        const totalTimeoutMs = body?.totalTimeoutMs || body?.timeoutMs || 180_000;

        // 会话抢占清理：对被抢占的前序活跃任务进行终态快照归档与资源清理 (REQ-03-08)
        if (explicitSessionId && body?.supersedePreviousRun !== false) {
          const oldTaskId = this.runAbortManager.getActiveRunForThread(
            tenantId,
            userId,
            explicitSessionId,
          );
          if (oldTaskId && oldTaskId !== taskId) {
            const oldTask = this.taskRegistry.getTask(oldTaskId);
            const oldRecord = oldTask?.record;
            if (oldRecord) {
              this.actionTicketService?.revokeTaskTickets(oldTaskId, 'SESSION_SUPERSEDED');
              const cancelSnapshot: AgentTaskSnapshot = {
                isSnapshot: true,
                taskId: oldTaskId,
                status: TaskStatus.CANCELLED,
                snapshotSeq: this.chunkBuffer?.getMaxSeq(oldTaskId) ?? 0,
                messages: oldRecord.data?.messages || [],
                assistantMessageId: oldRecord.data?.assistantMessageId || `asst_${oldTaskId}`,
                isUsageAvailable: false,
                stepCount: oldRecord.data?.stepCount ?? 1,
                pendingTools: [],
                exitReason: 'user_abort',
                durationMs: Date.now() - ((oldRecord as any).createdAt ?? oldRecord.data?.createdAt ?? Date.now()),
              };
              await this.persistTaskTransition(
                storageCtxForChat,
                oldTaskId,
                [TaskStatus.RUNNING, TaskStatus.WAITING_INPUT, TaskStatus.WAITING_APPROVAL],
                TaskStatus.CANCELLED,
                {
                  cancelRequested: true,
                  cancelReason: 'Superseded by newer task in same session',
                  cancelStage: 'pre_execution',
                  completedAt: new Date().toISOString(),
                },
                { syncRegistry: false, ignoreNotFoundOrConflict: true },
              );
              this.taskRegistry.setTaskStatus(oldTaskId, TaskStatus.CANCELLED, {
                snapshot: cancelSnapshot,
              });
              this.chunkBuffer?.finishTask(oldTaskId);
              this.eventBuffer?.finishTask(oldTaskId);
            }
          }
        }

        this.runAbortManager.startRun({
          taskId,
          tenantId,
          userId,
          threadId: explicitSessionId,
          abortController: taskRecord.abortController,
          totalTimeoutMs,
          supersedePreviousRun: body?.supersedePreviousRun !== false,
          onTimeout: async (tid) => {
            const latestStatus = taskRecord?.status ?? this.taskRegistry?.getTask(tid)?.record?.status;
            if (
              latestStatus === TaskStatus.WAITING_APPROVAL ||
              latestStatus === TaskStatus.WAITING_INPUT ||
              (latestStatus && TERMINAL_TASK_STATUSES.has(latestStatus))
            ) {
              this.runAbortManager?.pauseTimeout(tid);
              return;
            }
            await this.finalizeTaskLifecycle(tid, taskRecord, {
              status: TaskStatus.FAILED,
              exitReason: 'timeout_exceeded',
            });
          },
        });
      }
      const hasServerTools = Boolean(
        body?.hasServerTools ||
        serverToolsCount > 0 ||
        Object.values(clientTools).some((t: any) => t?.executor === 'server')
      );
      this.aggregation?.initTask(taskId, hasServerTools);
    }

    const initialMessages = Array.isArray(body?.messages)
      ? [...body.messages]
      : body?.prompt
      ? [{ id: `msg_${Date.now()}`, role: 'user', content: body.prompt }]
      : [];

    const persistedSessionId = explicitSessionId || (this.taskStorage ? effectiveSessionId : undefined);

    if (this.taskStorage) {
      try {
        if (this.storageProvider) {
          await this.storageProvider.ensureSessionExists?.(storageCtxForChat, effectiveSessionId, {
            model: modelId,
          });
        }
        const promptText =
          typeof body?.prompt === 'string'
            ? body.prompt
            : Array.isArray(initialMessages) && initialMessages.length > 0
              ? String(initialMessages[initialMessages.length - 1]?.content || '')
              : '';
        await this.taskStorage.createTaskRun(storageCtxForChat, {
          id: taskId,
          sessionId: effectiveSessionId,
          prompt: promptText,
          status: TaskStatus.RUNNING,
          streamEpoch: 1,
          currentStep: 0,
          maxSteps: body?.maxSteps ?? 5,
          recoveryContext: {
            lastAssistantMessageId: `asst_${taskId}`,
            model: modelId,
            streamEpoch: 1,
            messages: initialMessages,
            pendingTools: [],
            locale,
          },
        });
      } catch (persistInitErr: any) {
        if (this.taskRegistry) {
          this.taskRegistry.setTaskStatus(taskId, TaskStatus.FAILED, {
            error: normalizeProviderError(persistInitErr, locale),
          });
        }
        this.runAbortManager?.dispose(taskId);
        this.aggregation?.cancelTask(taskId);
        this.chunkBuffer?.finishTask(taskId);
        this.eventBuffer?.finishTask(taskId);
        throw persistInitErr;
      }
    } else if (this.storageProvider && explicitSessionId) {
      await this.storageProvider.ensureSessionExists?.(storageCtxForChat, explicitSessionId, {
        model: modelId,
      });
    }

    if (this.storageProvider && persistedSessionId) {
      const userMsgs = initialMessages.filter((m: any) => m.role === 'user');
      if (userMsgs.length > 0) {
        this.enqueuePersistence(taskId, async () => {
          try {
            const persistedUserMsgs: AiPersistedMessage[] = userMsgs.map((um: any) => ({
              id: um.id || `msg_${Date.now()}`,
              sessionId: persistedSessionId,
              tenantId: storageCtxForChat.tenantId,
              role: 'user',
              content: typeof um.content === 'string' ? um.content : JSON.stringify(um.content || ''),
              parts: Array.isArray(um.parts)
                ? um.parts
                : [{ type: 'text', text: typeof um.content === 'string' ? um.content : '' }],
              stepIndex: 0,
              seq: 0,
              version: 1,
            }));
            await this.storageProvider!.upsertMessages(storageCtxForChat, persistedSessionId, persistedUserMsgs);
          } catch (e: any) {
            this.logger.warn(`Failed to persist user messages for task ${taskId}: ${e?.message}`);
          }
        });
      }
    }

    if (taskRecord) {
      const maxTotalTokens = body?.maxTotalTokens ?? body?.maxTokensHardLimit;
      const budgetPolicy = body?.budgetPolicy ?? 'fail_closed';
      const budgetTracker = new TokenBudgetTracker(maxTotalTokens, budgetPolicy);
      const loopSession = this.loopController
        ? this.loopController.createSession({
            maxSteps: body?.maxSteps ?? 5,
            enableForceSettle: body?.enableForceSettle ?? true,
            maxConsecutiveFailingCalls: body?.circuitBreakerThreshold ?? 3,
          })
        : undefined;

      taskRecord.data = {
        messages: initialMessages,
        coreMessages: initialMessages,
        stepCount: 1,
        streamEpoch: 1,
        modelId,
        effectiveSessionId: persistedSessionId,
        hasSeenStepFrame: false,
        pendingTools: [],
        expectedClientToolIds: [],
        expectedServerToolIds: [],
        expectedHitlToolIds: [],
        receivedClientResults: {},
        receivedHitlResults: {},
        stepServerResults: [],
        stepToolsSealed: false,
        stepContinued: false,
        waitingApprovalLifecycleEmitted: false,
        body,
        initialRequestBody: body,
        initialContext: context,
        latestContext: context,
        latestReq: activeReq,
        systemPrompt: composedSystemPrompt,
        locale,
        viewport: body?.viewport,
        budgetTracker,
        loopSession,
        tools,
        loadedModules: loadedModules instanceof Set ? loadedModules : new Set<string>(),
        metaStepCount: 0,
        mcpToolsMeta,
      };
    }

    const commitStepUsage = (
      stepKey: string,
      usage: any,
      cacheMeta?: { promptCacheHitTokens?: number; promptCacheMissTokens?: number }
    ) => commitStepUsageOnTaskRecord(taskRecord?.data, stepKey, usage, cacheMeta);

    if (typeof res.setHeader === 'function') {
      res.setHeader('x-agent-task-id', taskId);
    }

    if (req && typeof req.on === 'function') {
      req.on('close', () => {
        if (!res.writableEnded) {
          this.taskRegistry?.disconnectSubscriber(taskId);
        }
      });
    }

    const requestStartedAt = Date.now();
    if (taskRecord?.data) {
      taskRecord.data.requestStartedAt = requestStartedAt;
      taskRecord.data.composedSystemPrompt = composedSystemPrompt;
      taskRecord.data.activatedSkills = activeSkillsForStream;
      taskRecord.data.kbCitations = kbCitationsForStream;
    }
    wrapGatewayResponseStream({
      res,
      taskId,
      taskRecord,
      body,
      getModel: () => model,
      tools,
      requestStartedAt,
      getEstInputTokensForQuota: () => estInputTokensForQuota,
      storageCtxForChat,
      context,
      composedSystemPrompt,
      activeSkillsForStream,
      kbCitationsForStream,
      chunkBuffer: this.chunkBuffer,
      tokenCounterService: this.tokenCounterService,
      tenantQuotaService: this.tenantQuotaService,
      metricsCollector: this.metricsCollector,
      otelTracing: this.otelTracing,
      logger: this.logger,
      appendGatewayEvent: (id, raw) => this.appendGatewayEvent(id, raw),
      processToolCallMetadataAndTicket: (id, rec, tc, toolMap, lastMsg, opts) =>
        this.processToolCallMetadataAndTicket(id, rec, tc, toolMap, lastMsg, opts),
      collectExpectedClientToolIds: (data) => this.collectExpectedClientToolIds(data),
      collectExpectedHitlToolIds: (data) => this.collectExpectedHitlToolIds(data),
      hasHitlPreflightTools: (data) => this.hasHitlPreflightTools(data),
    });

    if (typeof res.on === 'function') {
      res.on('finish', async () => {
        // 关键门禁：若响应状态码异常 (如 4xx/5xx)，将 RUNNING 任务标记为 FAILED
        try {
          if (res.statusCode >= 400) {
            const taskInfo = this.taskRegistry?.getTask(taskId);
            if (taskInfo?.record && taskInfo.record.status === TaskStatus.RUNNING && !taskInfo.record.data?.lifecycleFinalized) {
              const errObj = taskInfo.record.data?.error || {
                code: ErrorCode.INTERNAL_ERROR,
                message: `HTTP ${res.statusCode} ${res.statusMessage || 'Request terminated before stream completion'}`,
              };
              await this.finalizeTaskLifecycle(taskId, taskInfo.record, {
                status: TaskStatus.FAILED,
                exitReason: 'error',
                error: errObj,
              });
            }
          }
        } catch (err: any) {
          this.logger.warn(
            `[AiAgentGateway] finish listener failed for task ${taskId}: ${err?.message || err}`,
          );
        }
      });
      // 必须注册传输层 error 监听器，防止 Node.js 触发 unhandled 'error' event 崩溃进程 (问题 1)
      // 传输异常仅记录日志并标记连接不可用，不将后台运行任务标记为 FAILED (支持断点续流)
      res.on('error', (err: any) => {
        this.logger.debug(`[AiAgentGateway] Response transport error for task ${taskId}: ${err?.message || err}`);
        if (taskRecord?.data) {
          taskRecord.data.transportDisconnected = true;
        }
      });
      res.on('close', () => {
        if (taskRecord?.data) {
          taskRecord.data.transportDisconnected = true;
        }
      });
    }

    let model: LanguageModel;
    try {
      model = await this.modelFactory.createModel(body, context);
    } catch (err: any) {
      const normalized = normalizeProviderError(err, locale);
      await this.failTaskBeforeStream(taskId, taskRecord, storageCtxForChat, err, normalized);
      throw err;
    }

    const abortSignal = taskRecord?.abortController?.signal;

    // 单步超时控制与级联 Signal (REQ-03-08)
    const stepTimeoutMs = body?.stepTimeoutMs ?? 60_000;
    const stepAbortCtx = this.runAbortManager
      ? this.runAbortManager.createStepAbortContext(taskId, stepTimeoutMs)
      : undefined;
    const effectiveAbortSignal = stepAbortCtx?.stepSignal ?? abortSignal;

    // 在途 Token 预算硬上限预占 (REQ-03-08) & M23 租户配额与 TPM/RPM 门禁 (REQ-09-07)
    const estInputTokensForQuota = estimateRequestInputTokens({
      messages: preparedMessages,
      prompt: preparedPrompt,
      systemPrompt: composedSystemPrompt,
      tools,
      baseEstimatedTokens: body?.estimatedTokens,
    });
    if (taskRecord?.data) {
      taskRecord.data.reservedQuotaTokens = estInputTokensForQuota;
    }
    if (this.tenantQuotaService && storageCtxForChat?.tenantId) {
      const quotaCheck = await this.tenantQuotaService.checkAndReserve(
        storageCtxForChat,
        estInputTokensForQuota,
      );
      if (!quotaCheck.allowed) {
        if (quotaCheck.retryAfterSeconds && res && !res.headersSent) {
          res.setHeader('Retry-After', String(quotaCheck.retryAfterSeconds));
        }
        const isHard =
          quotaCheck.reason === 'daily_quota_exceeded' ||
          quotaCheck.reason === 'monthly_quota_exceeded';
        const quotaErr = new BusinessException(
          isHard ? ErrorCode.AI_QUOTA_EXCEEDED : ErrorCode.AI_RATE_LIMITED,
          quotaCheck.message || '请求触发租户配额或频率限制',
          { retryAfterSeconds: quotaCheck.retryAfterSeconds, reason: quotaCheck.reason },
        );
        await this.failTaskBeforeStream(
          taskId,
          taskRecord,
          storageCtxForChat,
          quotaErr,
          normalizeProviderError(quotaErr, locale),
        );
        throw quotaErr;
      }
    }

    if (this.otelTracing && storageCtxForChat?.tenantId && taskRecord?.data) {
      const tb = this.otelTracing.startTrace(storageCtxForChat, {
        traceId: taskId,
        sessionId: explicitSessionId,
        taskId,
        modelId,
      });
      taskRecord.data.traceBuilder = tb;
    }

    if (this.budgetEnforcer && storageCtxForChat?.tenantId) {
      const budgetSpan = taskRecord?.data?.traceBuilder?.startSpan(
        'budget_check',
        'ai.budget.check',
      );
      try {
        const budgetRes = await this.budgetEnforcer.enforceBudget(storageCtxForChat);
        budgetSpan?.end('ok', { status: budgetRes.status });
        if (budgetRes.status === 'warning' && taskRecord?.data) {
          taskRecord.data.pendingBudgetWarning = budgetRes;
        }
      } catch (budgetErr: any) {
        budgetSpan?.end('blocked', undefined, budgetErr?.message);
        if (
          this.otelTracing &&
          storageCtxForChat?.tenantId &&
          taskRecord?.data?.traceBuilder &&
          !taskRecord.data.traceFailurePersisted
        ) {
          taskRecord.data.tracePersisted = true;
          taskRecord.data.traceFailurePersisted = true;
          void this.otelTracing.finishAndPersist(storageCtxForChat, taskRecord.data.traceBuilder, {
            status: 'blocked',
            errorMessage: budgetErr?.message,
          });
        }
        await this.failTaskBeforeStream(
          taskId,
          taskRecord,
          storageCtxForChat,
          budgetErr,
          normalizeProviderError(budgetErr, locale),
        );
        throw budgetErr;
      }
    }

    if (taskRecord?.data?.traceBuilder) {
      const tb = taskRecord.data.traceBuilder;
      taskRecord.data.llmSpan = tb.startSpan('llm_stream', 'ai.llm.stream (step-1)', tb.rootSpanId, {
        modelId: String(modelId || ''),
      });
    }

    const step1ReqId = `${taskId}-step-1`;
    const budgetTracker: TokenBudgetTracker | undefined = taskRecord?.data?.budgetTracker;
    if (budgetTracker) {
      const res = budgetTracker.reserve(step1ReqId, estInputTokensForQuota, effectiveMaxTokens);
      if (!res.allowed) {
        const budgetErr = new BusinessException(
          ErrorCode.AI_CIRCUIT_BROKEN,
          'Token budget exceeded before step 1 initiation',
          { exitReason: 'token_budget_exceeded' },
        );
        await this.failTaskBeforeStream(
          taskId,
          taskRecord,
          storageCtxForChat,
          budgetErr,
          normalizeProviderError(budgetErr, locale),
        );
        throw budgetErr;
      }
      if (res.effectiveMaxOutputTokens !== undefined) {
        effectiveMaxTokens = res.effectiveMaxOutputTokens;
      }
    }

    // 多轮发送历史消息继承支持（已前置融合 M17 多模态图片/文档附件与 M19 上下文压缩，出境前应用 XML 边界隔离与 PII 脱敏）
    const rawMessages = sanitizeDanglingToolInvocations(preparedMessages);
    const effectiveRawPrompt = rawMessages ? undefined : preparedPrompt;
    const guardedMessages = rawMessages && this.promptGuard
      ? this.promptGuard.wrapMessagesForModel(rawMessages)
      : rawMessages;
    const maskedMessagesRes = guardedMessages && this.piiMasker
      ? this.piiMasker.maskMessages(guardedMessages)
      : undefined;
    const messages = maskedMessagesRes ? maskedMessagesRes.masked : guardedMessages;
    const guardedPrompt = effectiveRawPrompt && this.promptGuard
      ? this.promptGuard.wrapUntrustedContent(effectiveRawPrompt, 'untrusted_user_input')
      : effectiveRawPrompt;
    const maskedPromptRes = guardedPrompt && this.piiMasker
      ? this.piiMasker.maskText(guardedPrompt)
      : undefined;
    const prompt = maskedPromptRes ? maskedPromptRes.masked : guardedPrompt;

    const piiHitCategories = Array.from(
      new Set([
        ...(maskedMessagesRes?.categories || []),
        ...(maskedPromptRes?.categories || []),
      ]),
    );
    const piiMaskedCount =
      (maskedMessagesRes?.maskedCount || 0) + (maskedPromptRes?.maskedCount || 0);
    if (piiMaskedCount > 0) {
      void this.aiAuditService?.recordBestEffort(storageCtxForChat, {
        tenantId: storageCtxForChat.tenantId,
        traceId: taskId,
        sessionId: effectiveSessionId,
        taskRunId: taskId,
        actorMemberId: storageCtxForChat.memberId,
        actorAccountId: storageCtxForChat.accountId,
        eventType: 'pii_masked',
        inputSnapshot: {
          categories: piiHitCategories,
          maskedCount: piiMaskedCount,
        },
        outcome: 'SUCCESS',
      });
    }

    const structuredOptions = buildStructuredOutputOptions(body);
    let repairSeq = 0;
    const repairToolCall = this.createRepairHandlerForStep({
      model,
      modelId,
      body,
      tools,
      abortSignal: effectiveAbortSignal,
      budgetTracker,
      stepKey: 'step-1',
      recordRepairUsage: (repairUsage) => {
        if (!taskRecord?.data) return;
        taskRecord.data.settledSteps = taskRecord.data.settledSteps || new Set<string>();
        taskRecord.data.settledSteps.add(`repair-${++repairSeq}`);
        taskRecord.data.usage = accumulateUsage(taskRecord.data.usage, repairUsage);
      },
    });

    const guardedTools = tools && this.agentRunner
      ? this.agentRunner.wrapTools(tools, {
          taskId,
          abortSignal: effectiveAbortSignal,
          semaphore: this.agentRunner.createSemaphore(body?.maxConcurrency ?? 4),
          getLoopContext: () => ({
            forceSettle: Boolean(taskRecord?.data?.forceSettle),
            softToolErrors: body?.softToolErrors ?? true,
            abortSignal: effectiveAbortSignal,
          }),
        })
      : tools;

    const modelMessages = messages ? convertGatewayMessagesToModelMessages(messages) : undefined;
    const result = streamText({
      model,
      abortSignal: effectiveAbortSignal,
      ...(composedSystemPrompt ? { instructions: composedSystemPrompt } : {}),
      ...(effectiveMaxTokens !== undefined ? { maxOutputTokens: effectiveMaxTokens } : {}),
      ...(guardedTools ? { tools: guardedTools } : {}),
      ...(repairToolCall ? { repairToolCall } : {}),
      ...(modelMessages ? { messages: modelMessages } : { prompt }),
      ...structuredOptions,
      onFinish: (event) => {
        settleStepUsageOnFinish({
          taskRecordData: taskRecord?.data,
          stepKey: 'step-0',
          event,
          budgetTracker,
          requestId: step1ReqId,
        });
      },
      onError: () => {
        budgetTracker?.settle(step1ReqId, undefined, true);
      },
    });

    // Attach catchers to derived stream promises to prevent unhandled rejections on abort
    attachStreamSafePromiseCatchers(result);

    Promise.resolve(result.usage)
      .then((u) => {
        if (u && taskRecord?.data) {
          const normalized = normalizeV7Usage(u);
          const hit =
            taskRecord.data.promptCacheHitTokens ??
            normalized?.promptCacheHitTokens ??
            (u as any).promptCacheHitTokens ??
            (u as any).cachedPromptTokens;
          const miss =
            taskRecord.data.promptCacheMissTokens ??
            normalized?.promptCacheMissTokens ??
            (u as any).promptCacheMissTokens;

          commitStepUsage('step-0', normalized ?? u, { promptCacheHitTokens: hit, promptCacheMissTokens: miss });
        }
      })
      .catch(() => {});

    (result as any).providerMetadata
      ?.then((meta: any) => {
        if (meta && taskRecord?.data) {
          const deepseekMeta = meta.deepseek || meta.openai;
          const hit = deepseekMeta?.promptCacheHitTokens ?? deepseekMeta?.prompt_cache_hit_tokens;
          const miss = deepseekMeta?.promptCacheMissTokens ?? deepseekMeta?.prompt_cache_miss_tokens;
          if (hit !== undefined) taskRecord.data.promptCacheHitTokens = hit;
          if (miss !== undefined) taskRecord.data.promptCacheMissTokens = miss;
        }
      })
      .catch(() => {});

    // Bridge AI SDK v7 fullStream into the framed protocol consumed by SessionChatManager
    const dataStream = createLegacyFramedDataStream(result, {
      sendReasoning: true,
      sendSources: true,
      getErrorMessage: (err) => {
        const effectiveLocale = taskRecord?.data?.locale || locale;
        const normalized = normalizeProviderError(err, effectiveLocale);
        return serializeAiStreamError(normalized);
      },
    });

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('X-Vercel-AI-Data-Stream', 'v1');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    res.writeHead(200, undefined, {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Vercel-AI-Data-Stream': 'v1',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });

    if (activeSkillsForStream.length > 0 && !res.writableEnded) {
      res.write(`8:${JSON.stringify([{ type: 'active_skills', skills: activeSkillsForStream }])}\n`);
    }
    if (kbCitationsForStream.length > 0 && !res.writableEnded) {
      res.write(`8:${JSON.stringify([{ type: 'kb_citations', citations: kbCitationsForStream }])}\n`);
    }
    if (kbSearchErrorForStream && !res.writableEnded) {
      res.write(`8:${JSON.stringify([{ type: 'kb_search_error', message: kbSearchErrorForStream }])}\n`);
    }
    if (taskRecord?.data?.pendingBudgetWarning && !res.writableEnded) {
      res.write(
        `8:${JSON.stringify([{ type: 'budget_warning', payload: taskRecord.data.pendingBudgetWarning }])}\n`,
      );
      taskRecord.data.pendingBudgetWarning = undefined;
    }

    void consumeDataStreamReader({
      dataStream,
      res,
      taskId,
      taskRecord,
      context,
      body,
      stepAbortCtx,
      taskRegistry: this.taskRegistry,
      runAbortManager: this.runAbortManager,
      chunkBuffer: this.chunkBuffer,
      eventBuffer: this.eventBuffer,
      logger: this.logger,
      collectExpectedClientToolIds: (data) => this.collectExpectedClientToolIds(data),
      collectExpectedHitlToolIds: (data) => this.collectExpectedHitlToolIds(data),
      finalizeTaskLifecycle: (id, rec, outcome, writeFn) =>
        this.finalizeTaskLifecycle(id, rec, outcome, writeFn),
      persistAssistantProgress: (id, rec) => this.persistAssistantProgress(id, rec),
      handleToolCallsStepFinish: (id, rec, ctx, b, writeFn) =>
        this.handleToolCallsStepFinish(id, rec, ctx, b, writeFn),
    }).catch((streamErr) => {
      this.logger.debug(`[AiAgentGateway] Stream wrapper caught: ${streamErr?.message || streamErr}`);
    });
  }

  /**
   * 续流断点补发端点：基于 Last-Event-ID 从任务私有环形缓冲补齐缺失分块并无缝衔接实时流 (M11)
   */
  async handleResume(body: any, res: Response, req?: Request) {
    const lastEventId =
      (req?.headers?.['last-event-id'] as string) ||
      (req?.headers?.['x-last-event-id'] as string) ||
      body?.lastEventId;

    const taskId =
      (req?.headers?.['x-agent-task-id'] as string) ||
      body?.taskId;

    let context: AiAgentChatContext;
    if (this.contextResolver) {
      context = await this.contextResolver(req);
    } else {
      context = {
        user: (req as any)?.user,
        tenantId: (req as any)?.user?.tenantId || (req as any)?.tenantId || undefined,
        req,
      };
    }

    // 1. 未认证请求拦截 (401 Unauthorized)
    if (!context.user) {
      throw new BusinessException(ErrorCode.UNAUTHORIZED, 'Authentication required for resume');
    }

    const eventLedger = this.eventBuffer;
    if (!eventLedger) {
      throw new BusinessException(ErrorCode.AI_PROVIDER_ERROR, 'Chunk buffer not configured');
    }

    // 2. 解析与严格格式校验 Last-Event-ID (<taskId>:<seq>)
    // 若请求显式传入 taskId 且与游标不一致，抛出 TASK_ID_MISMATCH (400 Bad Request)
    const { seq, taskId: parsedTaskId } = eventLedger.parseAndValidateLastEventId(
      lastEventId,
      taskId
    );

    // 3. 租户与成员所有权核验 (防内存嗅探与同租户/跨租户越权访问)
    const storageCtxForResume = this.buildStorageContext(context);
    if (this.taskRegistry) {
      this.taskRegistry.verifyOwnership(
        parsedTaskId,
        storageCtxForResume.tenantId,
        storageCtxForResume.memberId,
      );
    }

    // 4. 任务存活与 5 分钟 TTL 过期判定
    const taskInfo = this.taskRegistry?.getTask(parsedTaskId);
    const hasTask = Boolean(taskInfo?.record || taskInfo?.tombstone);
    const hasBuffer = eventLedger.hasTask(parsedTaskId);

    if (!hasTask && !hasBuffer) {
      throw new BusinessException(
        ErrorCode.SESSION_RESUME_EXPIRED,
        `Session resume expired for task ${parsedTaskId}`
      );
    }

    // 5. 游标高低水位与流代际恢复检查
    const query = eventLedger.getFramesAfter(parsedTaskId, seq);

    let taskStreamEpoch = taskInfo?.record?.data?.streamEpoch;
    if (taskStreamEpoch === undefined && this.taskStorage) {
      const dbTask = await this.taskStorage.getTaskRun(storageCtxForResume, parsedTaskId).catch(() => null);
      if (dbTask?.streamEpoch !== undefined) {
        taskStreamEpoch = dbTask.streamEpoch;
      }
    }
    const effectiveStreamEpoch = typeof taskStreamEpoch === 'number' ? taskStreamEpoch : 1;

    const rawClientEpoch =
      body?.streamEpoch ?? req?.headers?.['x-agent-stream-epoch'];
    const clientStreamEpoch =
      rawClientEpoch !== undefined && rawClientEpoch !== ''
        ? Number(rawClientEpoch)
        : undefined;
    const isEpochMismatch =
      clientStreamEpoch !== undefined &&
      Number.isFinite(clientStreamEpoch) &&
      clientStreamEpoch < effectiveStreamEpoch;
    const isRecoveredEmptyBuffer =
      hasTask && query.maxSeq === 0 && seq > 0;

    // 边界 B / 节点重启代际变更 / 恢复态空缓冲：优先于 isFutureCursor 触发 snapshot_reset 全量水合
    if (isEpochMismatch || isRecoveredEmptyBuffer || query.isOverrun) {
      if (typeof res.status === 'function') {
        res.status(200);
      }
      if (typeof res.setHeader === 'function') {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Vercel-AI-Data-Stream', 'v1');
        res.setHeader('x-agent-task-id', parsedTaskId);
      }

      const rec = taskInfo?.record;
      const tomb = taskInfo?.tombstone;
      const snapshot: AgentTaskSnapshot = tomb?.snapshot || rec?.data?.snapshot || {
        isSnapshot: true,
        taskId: parsedTaskId,
        status: rec?.status || tomb?.status || TaskStatus.RUNNING,
        snapshotSeq: query.maxSeq,
        streamEpoch: effectiveStreamEpoch,
        messages: rec?.data?.messages || [],
        assistantMessageId: rec?.data?.assistantMessageId || `asst_${parsedTaskId}`,
        isUsageAvailable: Boolean(rec?.data?.usage || tomb?.usage),
        usage: rec?.data?.usage || tomb?.usage || {},
        stepCount: rec?.data?.stepCount ?? 1,
        pendingTools: rec?.data?.pendingTools || [],
        exitReason: rec?.data?.exitReason || tomb?.error?.code,
        durationMs: Date.now() - ((rec as any)?.createdAt ?? rec?.data?.createdAt ?? Date.now()),
      };

      snapshot.isSnapshot = true;
      snapshot.snapshotSeq = query.maxSeq;
      snapshot.streamEpoch = effectiveStreamEpoch;

      const resetFrameData = JSON.stringify({
        type: 'snapshot_reset',
        taskId: parsedTaskId,
        streamEpoch: effectiveStreamEpoch,
        resetSeq: query.maxSeq,
        snapshotSeq: query.maxSeq,
        snapshot,
      });

      res.write(`event: snapshot_reset\nid: ${parsedTaskId}:${query.maxSeq}\ndata: ${resetFrameData}\n\n`);

      const isLive =
        taskInfo?.record &&
        (taskInfo.record.status === TaskStatus.RUNNING || taskInfo.record.status === TaskStatus.WAITING_INPUT);

      if (isLive) {
        const unsubscribe = eventLedger.subscribe(
          parsedTaskId,
          (frame) => {
            if (frame.seq > query.maxSeq && !res.writableEnded) {
              res.write(`id: ${frame.id || `${parsedTaskId}:${frame.seq}`}\n${frame.event ? `event: ${frame.event}\n` : ''}data: ${frame.raw}\n\n`);
            }
          },
          () => {
            if (!res.writableEnded) {
              res.end();
            }
          }
        );
        req?.on?.('close', () => {
          unsubscribe();
        });
      } else {
        res.end();
      }
      return;
    }

    // 边界 D: 同代际非恢复态游标超前最高水位 (协议错误未来游标，400 Bad Request)
    if (query.isFutureCursor) {
      throw new BusinessException(
        ErrorCode.AI_PROTOCOL_VIOLATION,
        `Future cursor ${seq} is greater than maxSeq ${query.maxSeq}`
      );
    }

    // 7. 正常窗口续流：差量补发与实时流衔接
    if (typeof res.status === 'function') {
      res.status(200);
    }
    if (typeof res.setHeader === 'function') {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Vercel-AI-Data-Stream', 'v1');
      res.setHeader('x-agent-task-id', parsedTaskId);
    }

    const isLive =
      taskInfo?.record &&
      (taskInfo.record.status === TaskStatus.RUNNING || taskInfo.record.status === TaskStatus.WAITING_INPUT);

    if (isLive) {
      const { frames, unsubscribe } = eventLedger.subscribeAndGetFramesAfter(
        parsedTaskId,
        seq,
        (frame) => {
          if (!res.writableEnded) {
            res.write(`id: ${frame.id || `${parsedTaskId}:${frame.seq}`}\n${frame.event ? `event: ${frame.event}\n` : ''}data: ${frame.raw}\n\n`);
          }
        },
        () => {
          if (!res.writableEnded) {
            res.end();
          }
        }
      );

      for (const frame of frames) {
        res.write(`id: ${frame.id || `${parsedTaskId}:${frame.seq}`}\n${frame.event ? `event: ${frame.event}\n` : ''}data: ${frame.raw}\n\n`);
      }

      req?.on?.('close', () => {
        unsubscribe();
      });
    } else {
      for (const frame of query.frames) {
        res.write(`id: ${frame.id || `${parsedTaskId}:${frame.seq}`}\n${frame.event ? `event: ${frame.event}\n` : ''}data: ${frame.raw}\n\n`);
      }
      res.end();
    }
  }

  /**
   * 获取任务当前快照状态
   */
  async handleSnapshot(taskId: string, req?: Request) {
    if (!taskId) {
      throw new BusinessException(ErrorCode.AI_PROTOCOL_VIOLATION, 'Missing taskId for snapshot query');
    }

    let context: AiAgentChatContext;
    if (this.contextResolver) {
      context = await this.contextResolver(req);
    } else {
      context = {
        user: (req as any)?.user,
        tenantId: (req as any)?.user?.tenantId || (req as any)?.tenantId || undefined,
        req,
      };
    }

    if (this.taskRegistry) {
      const tenantId = context.tenantId || 'default';
      const userId = this.resolveMemberId(context);
      this.taskRegistry.verifyOwnership(taskId, tenantId, userId, true);
    }

    const taskInfo = this.taskRegistry?.getTask(taskId);
    const status = (taskInfo?.record?.status || taskInfo?.tombstone?.status || TaskStatus.COMPLETED) as TaskStatus;
    const tombstoneSnapshot = taskInfo?.tombstone?.snapshot;

    const messages = taskInfo?.record?.data?.messages || tombstoneSnapshot?.messages || [];
    const pendingTools = taskInfo?.record?.data?.pendingTools || tombstoneSnapshot?.pendingTools || [];
    const usage = taskInfo?.record?.data?.usage || tombstoneSnapshot?.usage || taskInfo?.tombstone?.usage;
    const snapshotSeq = this.chunkBuffer?.getMaxSeq(taskId) ?? tombstoneSnapshot?.snapshotSeq ?? 0;

    const error =
      taskInfo?.record?.data?.error ||
      tombstoneSnapshot?.error ||
      taskInfo?.tombstone?.error;

    const snapshot: AgentTaskSnapshot = {
      isSnapshot: true,
      taskId,
      status,
      snapshotSeq,
      streamEpoch: taskInfo?.record?.data?.streamEpoch ?? tombstoneSnapshot?.streamEpoch ?? 1,
      messages,
      assistantMessageId:
        taskInfo?.record?.data?.assistantMessageId || tombstoneSnapshot?.assistantMessageId || `asst_${taskId}`,
      isUsageAvailable: isUsageValidAndAvailable(usage),
      usage,
      stepCount: taskInfo?.record?.data?.stepCount ?? tombstoneSnapshot?.stepCount ?? 1,
      pendingTools,
      ...(tombstoneSnapshot?.exitReason ? { exitReason: tombstoneSnapshot.exitReason } : {}),
      ...(error ? { error } : {}),
    };

    return {
      code: 'SUCCESS',
      data: snapshot,
    };
  }

  /**
   * 客户端本地工具执行结果回传与双向聚合
   */
  async handleClientTools(body: any, req?: Request) {
    return runHandleClientTools(this, body, req);
  }

  private async advanceLoopOrTerminate(
    taskId: string,
    record: any,
    context: AiAgentChatContext,
    body: any,
    aggregatedResults: Record<string, any>,
  ) {
    return runAdvanceLoopOrTerminate(this, taskId, record, context, body, aggregatedResults);
  }

  private async handleToolCallsStepFinish(
    taskId: string,
    record: any,
    context: AiAgentChatContext,
    body: any,
    writeToRes?: (frame: any) => void,
  ) {
    return runHandleToolCallsStepFinish(this, taskId, record, context, body, writeToRes);
  }

  private async continueModelStep(
    taskId: string,
    record: any,
    context: AiAgentChatContext,
    body: any,
    aggregatedResults: Record<string, any>,
    options?: { contextAlreadyResolved?: boolean },
  ) {
    return runContinueModelStep(this, taskId, record, context, body, aggregatedResults, options);
  }

  private async ensureHitlTaskRecord(
    storageCtx: AiStorageRequestContext,
    taskId: string,
  ): Promise<any> {
    return runEnsureHitlTaskRecord(this, storageCtx, taskId);
  }

  public async handleRefreshHitlTicket(
    taskId: string,
    body: HitlTicketRefreshRequest,
    req?: Request,
  ): Promise<any> {
    return runHandleRefreshHitlTicket(this, taskId, body, req);
  }

  public async handleHitlDecision(
    taskId: string,
    body: HitlDecisionRequest,
    req?: Request,
  ): Promise<any> {
    return runHandleHitlDecision(this, taskId, body, req);
  }

  /**
   * 拉取系统当前可用模型列表及其能力元数据
   */
  async handleCapabilities() {
    const models = this.capabilityRegistry ? this.capabilityRegistry.listModels() : [];
    return {
      code: ErrorCode.SUCCESS,
      data: models,
      message: 'Success',
    };
  }
}

let defaultAiAgentGatewayController: Type<any> | undefined;

/**
 * 动态控制器工厂：依据 endpoint 配置与 guards 动态决定路由路径与守卫
 * 并在类级别绑定 AiExceptionFilter，确保控制器级过滤器严格优先于宿主全局过滤器
 */
export function createAiAgentGatewayController(
  endpoint: string = 'ai-agent/chat',
  guards: (Type<CanActivate> | CanActivate | string | symbol | any)[] = [],
): Type<any> {
  const cleanPath = normalizeEndpoint(endpoint);
  if (cleanPath === 'ai-agent/chat' && guards.length === 0 && defaultAiAgentGatewayController) {
    return defaultAiAgentGatewayController;
  }

  @Controller(cleanPath)
  @UseFilters(AiExceptionFilter)
  @UseGuards(DynamicAiAgentGuard)
  class DynamicAiAgentGatewayController extends AiAgentGatewayControllerBase {
    @Post()
    async chat(@Body() body: any, @Res() res: Response, @Req() req: Request) {
      await this.handleChat(body, res, req);
    }

    @Get('capabilities')
    async capabilities(@Res() res: Response) {
      const data = await this.handleCapabilities();
      res.json(data);
    }

    @Post('resume')
    async resume(@Body() body: any, @Res() res: Response, @Req() req: Request) {
      await this.handleResume(body, res, req);
    }

    @Get('snapshot')
    async snapshot(@Query('taskId') taskId: string, @Res() res: Response, @Req() req: Request) {
      const data = await this.handleSnapshot(taskId, req);
      res.json(data);
    }

    @Post('client-tools')
    async clientTools(@Body() body: any, @Res() res: Response, @Req() req: Request) {
      const data = await this.handleClientTools(body, req);
      res.json(data);
    }

    @Post('hitl-ticket')
    @HttpCode(HttpStatus.OK)
    async hitlTicket(@Body() body: any, @Res() res: Response, @Req() req: Request) {
      const data = await this.handleRefreshHitlTicket(body?.taskId, body, req);
      res.status(HttpStatus.OK).json(data);
    }

    @Post('hitl-decision')
    @HttpCode(HttpStatus.OK)
    @UseGuards(HumanPresenceGuard)
    async hitlDecision(@Body() body: any, @Res() res: Response, @Req() req: Request) {
      const data = await this.handleHitlDecision(body?.taskId, body, req);
      res.status(HttpStatus.OK).json(data);
    }
  }

  // 显式命名以便调试与 Swagger 反射
  Object.defineProperty(DynamicAiAgentGatewayController, 'name', {
    value: `AiAgentGatewayController_${cleanPath.replace(/[^a-zA-Z0-9]/g, '_')}`,
  });

  if (cleanPath === 'ai-agent/chat' && guards.length === 0 && !defaultAiAgentGatewayController) {
    defaultAiAgentGatewayController = DynamicAiAgentGatewayController;
  }

  return DynamicAiAgentGatewayController;
}

/**
 * 默认路径控制器单例 (默认挂载于 'ai-agent/chat')
 */
export const AiAgentGatewayController = createAiAgentGatewayController('ai-agent/chat');
export type AiAgentGatewayController = InstanceType<typeof AiAgentGatewayController>;
