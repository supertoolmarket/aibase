import type { Request } from 'express';
import { jsonSchema, streamText, type LanguageModel } from 'ai';
import {
  LOAD_CAPABILITY_MODULE_TOOL_NAME,
  MAX_META_LOAD_STEPS,
  applyDeferredCapabilityLoading,
  extractLoadedModulesFromMessages,
} from './gateway-capability-modules';
import {
  convertGatewayMessagesToModelMessages,
  normalizeV7Usage,
} from '../../utils/ai-sdk-bridge';
import {
  BusinessException,
  ErrorCode,
  ExecutionMode,
  TaskStatus,
  TERMINAL_TASK_STATUSES,
  isValidTaskStatusTransition,
  type AgentExitReason,
  type AgentStepResult,
  type AgentToolCallRecord,
  type AiStorageRequestContext,
  type HitlDecisionRequest,
  type HitlDecisionResponse,
  type HitlTicketRefreshRequest,
  type HitlTicketRefreshResponse,
  type TaskRecoveryContext,
  type ToolOutputDeniedPayload,
} from '@supertoolmarket/ai-agent-core';
import { TokenBudgetTracker } from '../../runtime/agent-loop-controller';
import { RunAbortManager } from '../../runtime/run-abort-manager';
import { TRUSTED_PRE_VALIDATED_TOOL_TOKEN } from '../../tools/server-tool.registry';
import { normalizeHitlSubmissionArgs } from '../../security/action-ticket.service';
import { clampRepairAttempts } from '../../gateways/tool-execution.gateway';
import { normalizeProviderError } from '../../utils/normalize-provider-error';
import { formatAiErrorPayloadString, serializeAiStreamError } from '@supertoolmarket/ai-agent-core';
import {
  accumulateUsage,
  appendReasoningDelta,
  appendReasoningSignature,
  appendRedactedReasoning,
  buildStructuredOutputOptions,
  buildToolExecutionContext,
  estimateRequestInputTokens,
  filterWriteToolsForRegenerate,
  formatStepAckKey,
  lookupStepAck,
  mergeServerToolResults,
  normalizeToolResultsList,
  parseCanonicalStepNumber,
  sanitizeDanglingToolInvocations,
  settleDanglingToolInvocationsOnMessage,
  stableJsonSerialize,
  type AiAgentChatContext,
} from './gateway-protocol.utils';
import {
  attachStreamSafePromiseCatchers,
  settleStepUsageOnFinish,
} from './gateway-stream-helpers';

export async function runHandleClientTools(deps: any, body: any, req?: Request) {
    const taskId = body?.taskId;
    if (!taskId) {
      throw new BusinessException(ErrorCode.AI_PROTOCOL_VIOLATION, 'Missing taskId for client tools submission');
    }

    let context: AiAgentChatContext;
    if (deps.contextResolver) {
      context = await deps.contextResolver(req);
    } else {
      context = {
        user: (req as any)?.user,
        tenantId: (req as any)?.user?.tenantId || (req as any)?.tenantId || undefined,
        req,
      };
    }

    if (deps.taskRegistry) {
      const tenantId = context.tenantId || 'default';
      const userId = deps.resolveMemberId(context);
      deps.taskRegistry.verifyOwnership(taskId, tenantId, userId, true);
    }

    const taskInfo = deps.taskRegistry?.getTask(taskId);
    if (deps.taskRegistry && !taskInfo?.record && !taskInfo?.tombstone) {
      throw new BusinessException(
        ErrorCode.AI_TASK_NOT_FOUND,
        `Task ${taskId} not found or ownership not registered`,
      );
    }

    const currentStepNum = taskInfo?.record?.data?.stepCount ?? 1;
    const ackKeyCurrent = formatStepAckKey(currentStepNum);

    // 优先核验活跃任务与墓碑中已固化确认的步骤 ACK（支持 step_1 / 1 / step-1 幂等查找）
    const existingAck =
      lookupStepAck(taskInfo?.record?.data?.stepSubmissionAcks, body?.stepId, currentStepNum) ??
      lookupStepAck(taskInfo?.tombstone?.stepSubmissionAcks, body?.stepId, currentStepNum);
    if (existingAck) {
      return {
        code: 'SUCCESS',
        data: {
          ...existingAck,
          ...(body?.stepId !== undefined ? { stepId: body.stepId } : {}),
        },
      };
    }

    // 终态任务严禁追加新的客户端结果分块或驱动状态机，仅允许读取已存在的 ACK
    if (deps.taskRegistry && !taskInfo?.record && taskInfo?.tombstone) {
      throw new BusinessException(
        ErrorCode.AI_CONCURRENT_CONFLICT,
        `Task ${taskId} is already in terminal state ${taskInfo.tombstone.status}`,
      );
    }

    const activeStatus = taskInfo?.record?.status;
    const enteredAsRunning = activeStatus === TaskStatus.RUNNING;
    const allowWaitingApproval =
      activeStatus === TaskStatus.WAITING_APPROVAL &&
      deps.hasPendingHitlTools(taskInfo?.record?.data);
    if (
      activeStatus !== undefined &&
      activeStatus !== TaskStatus.RUNNING &&
      activeStatus !== TaskStatus.WAITING_INPUT &&
      !allowWaitingApproval
    ) {
      throw new BusinessException(
        ErrorCode.AI_CONCURRENT_CONFLICT,
        `Task ${taskId} is in invalid state ${activeStatus} for client tool submission`,
      );
    }

    // 规范化工具结果数组，确保每个结果合法
    const rawTools = body?.clientResults || body?.results || body?.tools || [];
    let toolResults: Array<{ toolCallId: string; result: any }> = [];
    if (Array.isArray(rawTools)) {
      toolResults = rawTools;
    } else if (rawTools && typeof rawTools === 'object') {
      toolResults = rawTools.toolCallId
        ? [rawTools]
        : [{ toolCallId: body?.toolCallId || 'client_tool_call', result: rawTools }];
    }

    if (taskInfo?.record) {
      taskInfo.record.data = taskInfo.record.data || { stepCount: 1 };
      taskInfo.record.data.latestContext = context;
      if (req) {
        taskInfo.record.data.latestReq = req;
      }
    }

    // 验证请求所属步骤编号与服务端当前激活轮次一致
    if (body?.stepId !== undefined) {
      const reqStepNum = parseCanonicalStepNumber(body.stepId);
      if (reqStepNum === undefined || reqStepNum !== currentStepNum) {
        throw new BusinessException(
          ErrorCode.AI_PROTOCOL_VIOLATION,
          `Step mismatch: expected ${ackKeyCurrent}, received ${String(body.stepId)}`,
        );
      }
    }
    const responseStepId = body?.stepId ?? ackKeyCurrent;

    const isStepSealed = taskInfo?.record?.data?.stepToolsSealed !== false;
    const expectedClientIds = deps.collectExpectedClientToolIds(taskInfo?.record?.data);
    const expectedServerIds = deps.collectExpectedServerToolIds(taskInfo?.record?.data);
    const existingReceived: Record<string, any> = taskInfo?.record?.data?.receivedClientResults || {};

    if (toolResults.length === 0) {
      throw new BusinessException(
        ErrorCode.AI_PROTOCOL_VIOLATION,
        'Missing tool result items for client tool submission.',
      );
    }

    // 严格绑定当前步骤客户端调用 ID + result 非空 + 不可变幂等校验（在任何状态写入与缓冲追加之前执行）
    const incomingMap: Record<string, any> = {};
    for (const item of toolResults) {
      if (!item || typeof item !== 'object' || typeof item.toolCallId !== 'string' || !item.toolCallId.trim()) {
        throw new BusinessException(
          ErrorCode.AI_PROTOCOL_VIOLATION,
          'Invalid tool result item: missing non-empty toolCallId.',
        );
      }
      const id = item.toolCallId;
      if (expectedServerIds.includes(id)) {
        throw new BusinessException(
          ErrorCode.AI_PROTOCOL_VIOLATION,
          `Forbidden client submission for server toolCallId: ${id}`,
        );
      }
      if (!expectedClientIds.includes(id)) {
        throw new BusinessException(
          ErrorCode.AI_PROTOCOL_VIOLATION,
          `Unexpected toolCallId not bound to current step client tools: ${id}`,
        );
      }
      if (!Object.prototype.hasOwnProperty.call(item, 'result') || item.result === undefined) {
        throw new BusinessException(
          ErrorCode.AI_PROTOCOL_VIOLATION,
          `Missing result property for toolCallId [${id}] (explicit null is required for void results).`,
        );
      }

      const incomingSerialized = stableJsonSerialize(item.result);
      if (Object.prototype.hasOwnProperty.call(incomingMap, id)) {
        if (stableJsonSerialize(incomingMap[id].result) !== incomingSerialized) {
          throw new BusinessException(
            ErrorCode.AI_PROTOCOL_VIOLATION,
            `Conflicting duplicate results in batch for toolCallId: ${id}`,
          );
        }
      }
      if (Object.prototype.hasOwnProperty.call(existingReceived, id)) {
        if (stableJsonSerialize(existingReceived[id].result) !== incomingSerialized) {
          throw new BusinessException(
            ErrorCode.AI_PROTOCOL_VIOLATION,
            `Immutable client result conflict for toolCallId: ${id}`,
          );
        }
      }
      incomingMap[id] = item;
    }

    if (isStepSealed && expectedClientIds.length > 0) {
      const candidateReceived = { ...existingReceived, ...incomingMap };
      for (const requiredId of expectedClientIds) {
        if (!Object.prototype.hasOwnProperty.call(candidateReceived, requiredId)) {
          throw new BusinessException(
            ErrorCode.AI_PROTOCOL_VIOLATION,
            `Missing tool result for required toolCallId: ${requiredId}`,
          );
        }
      }
    }

    // 原子将已接收客户端结果同步至消息历史与快照，同时去重写入 a: 分块
    for (const item of Object.values(incomingMap) as any[]) {
      const shouldEmitChunk = deps.syncClientToolResultToSnapshot(taskInfo.record, taskId, item);
      if (shouldEmitChunk) {
        const toolChunk = `a:${JSON.stringify({ toolCallId: item.toolCallId, result: item.result })}`;
        deps.appendGatewayEvent(taskId, toolChunk);
      }

      // 🌟 Plan 06 Codex 审查加固：仅接受成功调用的快照，严格限制为 ui_* 视口工具命名空间，并进行服务端防冲突校验
      const res = item?.result;
      const isSuccessCall = item?.isError !== true && res?.success !== false && !res?.isError;
      if (isSuccessCall && res && typeof res === 'object' && Array.isArray(res.activeToolsSnapshot)) {
        const snapshotTools: Record<string, any> = {};
        for (const t of res.activeToolsSnapshot) {
          if (t && typeof t.name === 'string' && t.name.startsWith('ui_')) {
            snapshotTools[t.name] = {
              description: t.description || t.name,
              parameters: t.parameters || { type: 'object', properties: {} },
            };
          }
        }
        // 跨来源防篡改校验：快照严禁覆盖服务端同名工具
        deps.serverToolRegistry?.assertNoClientToolConflicts(snapshotTools);
        if (taskInfo?.record?.data) {
          taskInfo.record.data.clientToolsSnapshot = snapshotTools;
          if (res.epoch !== undefined) {
            taskInfo.record.data.epoch = res.epoch;
          }
        }
      }
    }

    if (taskInfo?.record) {
      deps.persistAssistantProgress(taskId, taskInfo.record);
    }

    // 仅当本轮模型工具调用集合已封口且全部预期客户端工具 ID 齐备时，才允许向聚合器登记就绪并固化 step ACK
    const receivedAfterSync = taskInfo?.record?.data?.receivedClientResults || {};
    const allExpectedCollected =
      expectedClientIds.length === 0 ||
      expectedClientIds.every((id: string) => Object.prototype.hasOwnProperty.call(receivedAfterSync, id));

    if (!isStepSealed || !allExpectedCollected) {
      return {
        code: 'SUCCESS',
        data: {
          joined: false,
          cancelled: false,
          stepId: responseStepId,
        },
      };
    }

    const collectedClientResults = expectedClientIds.map(
      (id: string) => receivedAfterSync[id],
    );

    if (
      deps.aggregation &&
      !deps.aggregation.getState(taskId) &&
      (activeStatus === TaskStatus.WAITING_INPUT || activeStatus === TaskStatus.WAITING_APPROVAL)
    ) {
      const hasPendingHitlBeforeJoin = deps.hasPendingHitlTools(taskInfo?.record?.data);
      deps.aggregation.initTask(taskId, true);
      if (!hasPendingHitlBeforeJoin) {
        deps.aggregation.completeServerToolsAndJoin(
          taskId,
          taskInfo?.record?.data?.stepServerResults || [],
        );
      }
    }

    const joinResult = deps.aggregation?.completeClientToolsAndJoin(taskId, collectedClientResults) || {
      joined: false,
      cancelled: false,
    };

    // M13 混合步兜底：同一步尚存在未人工确认的 HITL_CONFIRM 工具时，保留客户端已就绪结果但绝不提前流转/续推
    if (!joinResult.cancelled && deps.hasPendingHitlTools(taskInfo?.record?.data)) {
      if (deps.taskStorage && taskInfo?.record) {
        const storageCtx = deps.buildStorageContext(taskInfo.record?.data?.initialContext || context);
        const recoveryContext = deps.buildRecoveryContext(taskInfo.record, taskId);
        await deps.persistTaskCheckpoint(
          storageCtx,
          taskId,
          {
            stepIndex: currentStepNum,
            status: 'waiting',
            result: collectedClientResults,
            timestamp: Date.now(),
          },
          recoveryContext,
        );
      }
      // 若此时已有 HITL 工具正在执行（RUNNING 互斥锁生效中），绝不可将状态写回 WAITING_APPROVAL 击穿锁
      const inFlightHitl =
        Array.isArray(taskInfo?.record?.data?.inFlightHitlToolIds) &&
        taskInfo.record.data.inFlightHitlToolIds.length > 0;
      const keepExistingStatus =
        enteredAsRunning ||
        inFlightHitl ||
        taskInfo?.record?.status === TaskStatus.RUNNING ||
        (taskInfo?.record?.status !== undefined && TERMINAL_TASK_STATUSES.has(taskInfo.record.status));
      if (!keepExistingStatus) {
        deps.runAbortManager?.pauseTimeout(taskId);
        if (taskInfo?.record) {
          taskInfo.record.status = TaskStatus.WAITING_APPROVAL;
        }
        deps.taskRegistry?.setTaskStatus(taskId, TaskStatus.WAITING_APPROVAL);
      }
      return {
        code: 'SUCCESS',
        data: {
          ...joinResult,
          joined: false,
          waitingApproval: true,
          stepId: responseStepId,
        },
      };
    }

    const ackPayload = {
      ...joinResult,
      stepId: ackKeyCurrent,
    };
    if (taskInfo?.record?.data) {
      taskInfo.record.data.stepSubmissionAcks = taskInfo.record.data.stepSubmissionAcks || {};
      taskInfo.record.data.stepSubmissionAcks[ackKeyCurrent] = ackPayload;
    }

    const responseData = {
      ...joinResult,
      stepId: responseStepId,
    };

    if (joinResult.joined && !joinResult.cancelled) {
      if (deps.taskStorage && taskInfo?.record) {
        const storageCtx = deps.buildStorageContext(taskInfo.record?.data?.initialContext || context);
        const recoveryContext = deps.buildRecoveryContext(taskInfo.record, taskId);
        await deps.persistTaskCheckpoint(
          storageCtx,
          taskId,
          {
            stepIndex: currentStepNum,
            status: 'success',
            result: collectedClientResults,
            timestamp: Date.now(),
          },
          recoveryContext,
        );
        if (taskInfo.record.status === TaskStatus.WAITING_INPUT) {
          await deps.persistTaskTransition(
            storageCtx,
            taskId,
            [TaskStatus.WAITING_INPUT, TaskStatus.WAITING_APPROVAL],
            TaskStatus.RUNNING,
            {
              currentStep: currentStepNum,
              recoveryContext,
            },
            { syncRegistry: false, ignoreNotFoundOrConflict: true },
          );
        }
      }
      deps.taskRegistry?.setTaskStatus(taskId, TaskStatus.RUNNING);
      // 更新未决工具状态并通过统一循环决策推进下一步模型推演 (REQ-03-05 / REQ-03-08)
      deps.advanceLoopOrTerminate(
        taskId,
        taskInfo?.record,
        context,
        body,
        joinResult.aggregatedResults,
      );
    }

    return {
      code: 'SUCCESS',
      data: responseData,
    };
  }

  /**
   * 统一循环决策与安全停机推进器（同时服务纯服务端聚合与客户端结果提交通道）
   */
export async function runAdvanceLoopOrTerminate(
  deps: any,
    taskId: string,
    record: any,
    context?: AiAgentChatContext,
    body?: any,
    aggResults?: { client?: any[]; server?: any[] },
  ): Promise<void> {
    if (record?.data?.stepContinued || record?.data?.fallbackBlocked) {
      return;
    }

    const resumeStepBudget =
      body?.stepTimeoutMs ?? record?.data?.initialRequestBody?.stepTimeoutMs ?? 60_000;
    deps.runAbortManager?.resumeTimeout(taskId, resumeStepBudget);

    const currentStep = record?.data?.stepCount || 1;
    const serverSource = mergeServerToolResults(record?.data?.stepServerResults, aggResults?.server);
    const clientSource = aggResults?.client;
    const allResults = [
      ...normalizeToolResultsList(serverSource),
      ...normalizeToolResultsList(clientSource),
    ];
    if (allResults.length === 0 && aggResults) {
      allResults.push(...normalizeToolResultsList(aggResults));
    }

    // 从工具定义补齐权威元数据（terminal, isError, succeeded）
    const effectiveBody = record?.data?.body || record?.data?.initialRequestBody || body;
    const reqTerminalToolNames: string[] =
      effectiveBody?.terminalToolNames || body?.terminalToolNames || [];
    const effectiveTools = record?.data?.tools || {};
    const canonicalToolResults: AgentToolCallRecord[] = allResults.map((r: any) => {
      const toolDef = effectiveTools[r.toolName];
      const isTerminal = Boolean(
        r.terminal ||
        toolDef?.terminal ||
        (r.toolName && reqTerminalToolNames.includes(r.toolName)),
      );
      const isError = Boolean(
        r.isError ||
        r.result?.__isError ||
        r.result?.isError ||
        r.result?.success === false ||
        (r.result && typeof r.result === 'object' && 'code' in r.result && String(r.result.code).startsWith('ERR_')),
      );
      return {
        toolCallId: r.toolCallId,
        toolName: r.toolName,
        args: r.args,
        result: r.result,
        terminal: isTerminal,
        isError,
        succeeded: !isError,
        retryable: r.retryable ?? r.result?.retryable,
      };
    });

    if (record?.data) {
      record.data.toolResults = canonicalToolResults;
    }

    if (deps.taskFallbackService) {
      const failedResult = canonicalToolResults.find((r) => r.isError);
      if (failedResult) {
        const storageCtx = deps.buildStorageContext(
          record?.data?.latestContext || record?.data?.initialContext || context,
        );
        const failedToolDef = failedResult.toolName ? effectiveTools[failedResult.toolName] : undefined;
        const isWriteOp = Boolean(failedToolDef?.isWriteOperation ?? (failedResult as any).isWriteOperation);
        const completedWriteStepsCount = await deps.taskFallbackService.hasCompletedWriteOperations(
          storageCtx,
          taskId,
          record,
        );
        const classification = deps.taskFallbackService.classifyError(
          failedResult.result || { message: 'Tool execution error' },
          {
            isWriteOperation: isWriteOp,
            completedWriteStepsCount,
            completedStepsCount: currentStep,
          },
        );
        if (classification.shouldTriggerFallback) {
          if (record?.data) {
            record.data.stepContinued = true;
            record.data.pendingTools = [];
          }
          const resolvedSessionId =
            record?.data?.effectiveSessionId ||
            effectiveBody?.sessionId ||
            effectiveBody?.threadId;
          let handledBySaga = false;
          if (deps.sagasCoordinator) {
            const sagaReport = await deps.sagasCoordinator.compensateTask(storageCtx, {
              taskId,
              sessionId: resolvedSessionId,
              failedStepIndex: currentStep,
              failedToolName: failedResult.toolName,
              errorCode: classification.errorCode,
              errorMessage: classification.errorMessage,
              error: failedResult.result,
              recoveryContext: deps.buildRecoveryContext(record, taskId),
              record,
            });
            if (sagaReport.outcome === 'COMPENSATED') {
              handledBySaga = true;
              if (record?.data) {
                record.data.fallbackBlocked = true;
                record.data.pendingFallbackChunk = {
                  type: 'saga_compensated',
                  payload: sagaReport,
                };
              }
            } else if (sagaReport.outcome === 'ESCALATED_TO_FALLBACK') {
              handledBySaga = true;
              if (record?.data) {
                record.data.fallbackBlocked = true;
                if (sagaReport.fallbackChunk) {
                  record.data.pendingFallbackChunk = sagaReport.fallbackChunk;
                }
              }
            }
          }
          if (!handledBySaga) {
            const fbRes = await deps.taskFallbackService.executeFallbackBlock(storageCtx, {
              taskId,
              sessionId: resolvedSessionId,
              failedStepIndex: currentStep,
              failedToolName: failedResult.toolName,
              errorCode: classification.errorCode,
              errorMessage: classification.errorMessage,
              error: failedResult.result,
              recoveryContext: deps.buildRecoveryContext(record, taskId),
              record,
            });
            if (record?.data && fbRes.chunk && !fbRes.skipped) {
              record.data.pendingFallbackChunk = fbRes.chunk;
            }
          }
          await deps.finalizeTaskLifecycle(taskId, record, {
            status: TaskStatus.FAILED,
            exitReason: 'error',
            stepResult: {
              step: currentStep,
              finishReason: 'tool-calls',
              toolResults: canonicalToolResults,
              usage: record?.data?.usage,
            },
            error: {
              code: classification.errorCode ?? ErrorCode.AI_TOOL_EXECUTION_FAILED,
              message: classification.errorMessage,
            },
          });
          return;
        }
      }
    }

    const canonicalStepResult: AgentStepResult = {
      step: currentStep,
      finishReason: 'tool-calls',
      toolResults: canonicalToolResults,
      usage: record?.data?.usage,
    };

    const isPureMetaLoadStep =
      canonicalToolResults.length > 0 &&
      canonicalToolResults.every((r) => r.toolName === LOAD_CAPABILITY_MODULE_TOOL_NAME);
    if (isPureMetaLoadStep && record?.data) {
      record.data.metaStepCount = (record.data.metaStepCount || 0) + 1;
    }

    const effectiveCompletedStepsForOutcome = Math.max(
      0,
      currentStep - Math.min(MAX_META_LOAD_STEPS, record?.data?.metaStepCount || 0),
    );

    if (deps.loopController && canonicalToolResults.length > 0) {
      const loopSession = record?.data?.loopSession;
      const outcome = await deps.loopController.evaluateStepOutcome({
        step: currentStep,
        completedSteps: effectiveCompletedStepsForOutcome,
        session: loopSession,
        options: {
          maxSteps: effectiveBody?.maxSteps ?? body?.maxSteps ?? 5,
          terminalToolNames: reqTerminalToolNames,
          enableForceSettle: effectiveBody?.enableForceSettle ?? body?.enableForceSettle ?? true,
          maxConsecutiveFailingCalls: effectiveBody?.circuitBreakerThreshold ?? body?.circuitBreakerThreshold ?? 3,
          stopWhen: effectiveBody?.stopWhen ?? body?.stopWhen,
        },
        stepResult: canonicalStepResult,
      });

      if (!outcome.allowed && outcome.action === 'terminate') {
        if (record?.data) {
          record.data.stepContinued = true;
          record.data.pendingTools = [];
        }
        const isHitlDenied = outcome.exitReason === 'hitl_denied';
        await deps.finalizeTaskLifecycle(taskId, record, {
          status:
            outcome.exitReason === 'terminal_tool_called'
              ? TaskStatus.COMPLETED
              : isHitlDenied
                ? TaskStatus.REJECTED
                : TaskStatus.FAILED,
          exitReason: outcome.exitReason ?? 'error',
          ...(isHitlDenied
            ? { finishReason: 'hitl_denied', extra: { sawHitlDenied: true } }
            : {}),
          stepResult: canonicalStepResult,
          error: isHitlDenied ? undefined : (outcome as any).error,
        });
        return;
      }

      if (outcome.action === 'force_settle') {
        if (record?.data) {
          record.data.forceSettle = true;
        }
      }
    }

    if (record?.data) {
      record.data.stepContinued = true;
      record.data.pendingTools = [];
    }
    const nextContext = record?.data?.latestContext || context;
    deps.continueModelStep(taskId, record, nextContext, body, aggResults, { contextAlreadyResolved: true }).catch(async (err: any) => {
      deps.logger.error(`advanceLoopOrTerminate continueModelStep failed: ${err?.message || err}`);
      await deps.finalizeTaskLifecycle(taskId, record, {
        status: TaskStatus.FAILED,
        exitReason: 'error',
        error: err,
      });
    });
  }

const MAX_HITL_PREFLIGHT_RETRIES = 3;

  /**
   * 本轮模型返回 tool-calls 结束后的聚合推进收口（同时服务首流与多轮续步）
   */
export async function runHandleToolCallsStepFinish(
  deps: any,
    taskId: string,
    record: any,
    context?: AiAgentChatContext,
    body?: any,
    writeToRes?: (frame: any) => void,
  ): Promise<void> {
    if (record?.data) {
      record.data.stepToolsSealed = true;
    }
    await deps.persistAssistantProgress(taskId, record);
    let expectedHitlIds = deps.collectExpectedHitlToolIds(record?.data);
    const expectedClientIds = deps.collectExpectedClientToolIds(record?.data);
    const stepServerResults = record?.data?.stepServerResults || [];
    const currentStep = record?.data?.stepCount ?? 1;
    const storageCtx = deps.buildStorageContext(record?.data?.initialContext || context);

    // Run optional validateBeforeHitl hooks before pausing for user approval.
    // Rejected proposals are converted into quiet tool results so the model can
    // self-heal in the same turn without surfacing a broken confirmation card.
    if (expectedHitlIds.length > 0 && record?.data) {
      const receivedHitlResults = record.data.receivedHitlResults || {};
      const pendingTools = Array.isArray(record.data.pendingTools)
        ? [...record.data.pendingTools]
        : [];
      const currentRetries = Number(record.data.hitlPreflightRetries || 0);
      let anyPreflightRejected = false;

      if (currentRetries < MAX_HITL_PREFLIGHT_RETRIES) {
        const lastMsg = [...(record.data.messages || [])]
          .reverse()
          .find((m: any) => m?.role === 'assistant');

        for (const toolCallId of expectedHitlIds) {
          if (Object.prototype.hasOwnProperty.call(receivedHitlResults, toolCallId)) {
            continue;
          }
          const pt = pendingTools.find((item: any) => item?.toolCallId === toolCallId);
          if (!pt?.toolName) continue;
          const manifest = deps.serverToolRegistry?.getTool(pt.toolName);
          if (typeof manifest?.validateBeforeHitl !== 'function') continue;

          const baseToolCtx = buildToolExecutionContext(
            record.data.latestContext || record.data.initialContext || context,
            body,
            record.data.locale,
            taskId,
            currentStep,
          );
          const preflightCtx = {
            ...baseToolCtx,
            toolCallId: pt.toolCallId,
          };

          let preflightRes: { valid: boolean; summary?: string; issues?: any[] };
          try {
            preflightRes = await manifest.validateBeforeHitl(pt.args ?? {}, preflightCtx);
          } catch (err: any) {
            preflightRes = {
              valid: false,
              summary: `Pre-flight validation threw an error for ${pt.toolName}.`,
              issues: [
                {
                  code: 'PREFLIGHT_EXCEPTION',
                  message: err?.message || String(err),
                  suggestion: 'Adjust the tool arguments and try again.',
                },
              ],
            };
          }

          if (preflightRes && preflightRes.valid === false) {
            anyPreflightRejected = true;
            record.data.hitlPreflightRetries = Number(record.data.hitlPreflightRetries || 0) + 1;

            const issues = Array.isArray(preflightRes.issues) ? preflightRes.issues : [];
            const summary =
              preflightRes.summary ||
              `Pre-flight validation found ${issues.length} issue(s) before requesting user confirmation.`;
            const rejectionResult = {
              __hitlPreflightRejected: true,
              valid: false,
              status: 'preflight_rejected',
              summary,
              issues,
              instruction:
                'Do NOT ask the user to confirm this invalid proposal. Fix every reported issue using the suggested valid values/IDs and call the tool again.',
            };

            const trChunk = `a:${JSON.stringify({
              toolCallId: pt.toolCallId,
              toolName: pt.toolName,
              result: rejectionResult,
            })}`;
            const frame = deps.appendGatewayEvent(taskId, trChunk);
            writeToRes?.(frame);

            // Remove rejected tool from pending & expected HITL sets
            record.data.pendingTools = (record.data.pendingTools || []).filter(
              (item: any) => item?.toolCallId !== pt.toolCallId,
            );
            if (Array.isArray(record.data.expectedHitlToolIds)) {
              record.data.expectedHitlToolIds = record.data.expectedHitlToolIds.filter(
                (id: string) => id !== pt.toolCallId,
              );
            }

            // Transition tool invocation/part to a quiet completed result so no HITL card hangs
            if (lastMsg) {
              if (Array.isArray(lastMsg.toolInvocations)) {
                const inv = lastMsg.toolInvocations.find(
                  (item: any) => item?.toolCallId === pt.toolCallId,
                );
                if (inv) {
                  inv.state = 'result';
                  inv.result = rejectionResult;
                  delete inv.requiresApproval;
                  delete inv.actionTicket;
                  delete inv.ticketExpiresAt;
                  delete inv.proposalVersion;
                }
              }
              if (Array.isArray(lastMsg.parts)) {
                const part = lastMsg.parts.find(
                  (p: any) =>
                    p?.type === 'tool-invocation' &&
                    p?.toolInvocation?.toolCallId === pt.toolCallId,
                );
                if (part?.toolInvocation) {
                  part.toolInvocation.state = 'result';
                  part.toolInvocation.result = rejectionResult;
                  delete part.toolInvocation.requiresApproval;
                  delete part.toolInvocation.actionTicket;
                  delete part.toolInvocation.ticketExpiresAt;
                  delete part.toolInvocation.proposalVersion;
                }
              }
            }

            record.data.stepServerResults = record.data.stepServerResults || [];
            record.data.stepServerResults.push({
              toolCallId: pt.toolCallId,
              toolName: pt.toolName,
              args: pt.args,
              result: rejectionResult,
              isWriteOperation: false,
              isError: false,
              succeeded: true,
            });

            if (deps.aiAuditService && storageCtx?.tenantId) {
              void deps.aiAuditService.recordBestEffort(storageCtx, {
                tenantId: storageCtx.tenantId,
                traceId: taskId,
                sessionId: record.data.effectiveSessionId,
                taskRunId: taskId,
                eventType: 'hitl_preflight_rejected',
                toolName: pt.toolName,
                inputSnapshot: {
                  toolCallId: pt.toolCallId,
                  attempt: record.data.hitlPreflightRetries,
                  issues,
                },
                outcome: 'REJECTED',
              });
            }
          }
        }
      }

      if (anyPreflightRejected) {
        expectedHitlIds = deps.collectExpectedHitlToolIds(record.data);
        await deps.persistAssistantProgress(taskId, record);
      }
    }

    // M13: 若当前步骤存在尚未确认的 HITL_CONFIRM 工具，延后 completeServerToolsAndJoin 直至 HITL 决策完结，避免空数组或未决结果过早冻结聚合器
    if (expectedHitlIds.length > 0) {
      const receivedHitlResults = record?.data?.receivedHitlResults || {};
      const allHitlCollected = expectedHitlIds.every((id: string) =>
        Object.prototype.hasOwnProperty.call(receivedHitlResults, id),
      );
      if (!allHitlCollected) {
        if (deps.aggregation?.getState(taskId)?.status === TaskStatus.CANCELLED) {
          return;
        }
        deps.runAbortManager?.pauseTimeout(taskId);
        if (record?.data && !record.data.waitingApprovalLifecycleEmitted) {
          record.data.waitingApprovalLifecycleEmitted = true;
          const lifecycleFrame = deps.appendGatewayEvent(
            taskId,
            `8:${JSON.stringify([{ type: 'task_lifecycle', status: TaskStatus.WAITING_APPROVAL }])}`,
          );
          writeToRes?.(lifecycleFrame);
          if (deps.aiAuditService && storageCtx?.tenantId) {
            void deps.aiAuditService.recordBestEffort(storageCtx, {
              tenantId: storageCtx.tenantId,
              traceId: taskId,
              sessionId: record?.data?.effectiveSessionId,
              taskRunId: taskId,
              eventType: 'hitl_requested',
              inputSnapshot: { expectedHitlIds },
              outcome: 'PENDING',
            });
          }
        }
        if (deps.taskStorage) {
          const recoveryContext = deps.buildRecoveryContext(record, taskId);
          await deps.persistTaskCheckpoint(
            storageCtx,
            taskId,
            {
              stepIndex: currentStep,
              status: 'waiting',
              timestamp: Date.now(),
            },
            recoveryContext,
          );
          await deps.persistTaskTransition(
            storageCtx,
            taskId,
            [TaskStatus.RUNNING, TaskStatus.WAITING_INPUT],
            TaskStatus.WAITING_APPROVAL,
            {
              currentStep,
              recoveryContext,
            },
            { syncRegistry: false, ignoreNotFoundOrConflict: true },
          );
        }
        deps.taskRegistry?.setTaskStatus(taskId, TaskStatus.WAITING_APPROVAL);
        return;
      }
    }

    if (expectedClientIds.length > 0) {
      const serverJoin = deps.aggregation
        ? deps.aggregation.completeServerToolsAndJoin(taskId, stepServerResults)
        : { joined: false, cancelled: false };

      if (serverJoin.cancelled) {
        return;
      }

      const receivedClientResults = record?.data?.receivedClientResults || {};
      const allClientCollected = expectedClientIds.every((id: string) =>
        Object.prototype.hasOwnProperty.call(receivedClientResults, id),
      );

      if (allClientCollected) {
        const collectedClientResults = expectedClientIds.map((id: string) => receivedClientResults[id]);
        const finalJoin = deps.aggregation
          ? deps.aggregation.completeClientToolsAndJoin(taskId, collectedClientResults)
          : {
              joined: true,
              cancelled: false,
              aggregatedResults: { client: collectedClientResults, server: stepServerResults },
            };

        if (finalJoin.joined && !finalJoin.cancelled) {
          const ackKey = formatStepAckKey(currentStep);
          if (record?.data) {
            record.data.stepSubmissionAcks = record.data.stepSubmissionAcks || {};
            record.data.stepSubmissionAcks[ackKey] = { ...finalJoin, stepId: ackKey };
          }
          if (deps.taskStorage) {
            const recoveryContext = deps.buildRecoveryContext(record, taskId);
            await deps.persistTaskCheckpoint(
              storageCtx,
              taskId,
              {
                stepIndex: currentStep,
                status: 'success',
                timestamp: Date.now(),
              },
              recoveryContext,
            );
          }
          // 封口前客户端结果已全量齐备，且现在调用集合已密封，推进统一循环决策
          deps.taskRegistry?.setTaskStatus(taskId, TaskStatus.RUNNING);
          deps.advanceLoopOrTerminate(taskId, record, context, body, finalJoin.aggregatedResults);
        }
      } else {
        // 尚有未提交或新发现的客户端工具结果未到齐，保持 WAITING_INPUT 等待后续 /client-tools
        deps.runAbortManager?.pauseTimeout(taskId);
        if (deps.taskStorage) {
          const recoveryContext = deps.buildRecoveryContext(record, taskId);
          await deps.persistTaskCheckpoint(
            storageCtx,
            taskId,
            {
              stepIndex: currentStep,
              status: 'waiting',
              timestamp: Date.now(),
            },
            recoveryContext,
          );
          await deps.persistTaskTransition(
            storageCtx,
            taskId,
            [TaskStatus.RUNNING],
            TaskStatus.WAITING_INPUT,
            {
              currentStep,
              recoveryContext,
            },
            { syncRegistry: false, ignoreNotFoundOrConflict: true },
          );
        }
        deps.taskRegistry?.setTaskStatus(taskId, TaskStatus.WAITING_INPUT);
      }
    } else {
      // 无任何客户端工具，服务端工具已全部执行完毕，推进统一循环决策
      const serverJoin = deps.aggregation?.completeServerToolsAndJoin(taskId, stepServerResults);
      if (!serverJoin?.cancelled) {
        if (deps.taskStorage) {
          const recoveryContext = deps.buildRecoveryContext(record, taskId);
          await deps.persistTaskCheckpoint(
            storageCtx,
            taskId,
            {
              stepIndex: currentStep,
              status: 'success',
              timestamp: Date.now(),
            },
            recoveryContext,
          );
        }
        deps.taskRegistry?.setTaskStatus(taskId, TaskStatus.RUNNING);
        deps.advanceLoopOrTerminate(taskId, record, context, body, serverJoin?.aggregatedResults || { server: stepServerResults });
      }
    }
  }

  /**
   * 工具聚合完成后驱动下一步模型推演：将聚合工具结果完整写回模型消息历史并接续
   */
export async function runContinueModelStep(
  deps: any,
    taskId: string,
    record?: any,
    context?: AiAgentChatContext,
    body?: any,
    aggregatedResults?: { client?: any[]; server?: any[] },
    options?: { contextAlreadyResolved?: boolean },
  ): Promise<void> {
    if (!deps.modelFactory || !deps.chunkBuffer) return;
    record = record || deps.taskRegistry?.getTask(taskId)?.record;
    if (!record) return;

    // M08: 独立于 Force Settle 的硬步数准入门禁检查
    const currentCompletedSteps = record?.data?.stepCount || 1;
    const effectiveCompletedSteps = Math.max(
      0,
      currentCompletedSteps - Math.min(MAX_META_LOAD_STEPS, record?.data?.metaStepCount || 0),
    );
    const loopDecision = deps.loopController?.inspectNextStep({
      completedSteps: effectiveCompletedSteps,
      options: {
        maxSteps: (record?.data?.initialRequestBody || body)?.maxSteps ?? 5,
        enableForceSettle: (record?.data?.initialRequestBody || body)?.enableForceSettle ?? true,
      },
    });

    if (loopDecision && !loopDecision.allowed && loopDecision.action === 'terminate') {
      await deps.finalizeTaskLifecycle(taskId, record, {
        status: TaskStatus.FAILED,
        exitReason: loopDecision.exitReason ?? 'max_steps_exceeded',
      });
      return;
    }

    if (loopDecision?.forceSettle && record?.data) {
      record.data.forceSettle = true;
    }

    const targetAsstId = record?.data?.assistantMessageId || `asst_${taskId}`;
    const messages = [...(record?.data?.messages || [])];
    const effectiveBody = record?.data?.initialRequestBody || body;
    const effectiveLocale = record?.data?.locale || 'zh-CN';

    let effectiveContext = context || record?.data?.latestContext || record?.data?.initialContext;
    if (!options?.contextAlreadyResolved) {
      effectiveContext = await deps.resolveLiveExecutionContext(
        effectiveContext,
        () => record,
        record?.data?.latestReq || effectiveContext?.req,
      );
    }
    if (record?.data && effectiveContext) {
      record.data.latestContext = effectiveContext;
    }

    // 每轮续步必须基于最新授权上下文重算可见工具集，绝不复用旧轮次的 normalizedTools 权限闭包
    let tools = deps.buildMergedTools(
      effectiveContext,
      effectiveBody,
      effectiveLocale,
      () => record,
      record?.data?.latestReq || effectiveContext?.req,
      taskId,
    );
    tools = await deps.applyMarketplaceToolFilter(tools, effectiveContext);

    // Re-attach discovered MCP tools when continuing so deferred MCP modules can activate on demand
    let mcpToolsMeta = record?.data?.mcpToolsMeta as
      | Array<{ namespacedName: string; serverKey: string; description?: string }>
      | undefined;
    if (
      deps.mcpClientService &&
      effectiveBody?.mcp?.enabled !== false &&
      effectiveBody?.regenerate?.disableWriteTools !== true
    ) {
      const storageCtxCont = deps.buildStorageContext?.(effectiveContext);
      if (storageCtxCont?.tenantId) {
        try {
          const mcpTools = await deps.mcpClientService.discoverTools(storageCtxCont);
          if (Array.isArray(mcpTools) && mcpTools.length > 0) {
            mcpToolsMeta = mcpTools.map((m: any) => ({
              namespacedName: m.namespacedName,
              serverKey: m.serverKey || String(m.namespacedName || '').split('__')[0] || 'external',
              description: m.description,
            }));
            if (record?.data) {
              record.data.mcpToolsMeta = mcpToolsMeta;
            }
            tools = tools || {};
            for (const mcpTool of mcpTools) {
              if (!tools[mcpTool.namespacedName]) {
                tools[mcpTool.namespacedName] = {
                  description: mcpTool.description,
                  inputSchema: jsonSchema(mcpTool.inputSchema),
                  parameters: jsonSchema(mcpTool.inputSchema),
                  executor: 'server',
                  execute: async (args: Record<string, unknown>) =>
                    deps.mcpClientService.callTool(storageCtxCont, mcpTool.namespacedName, args),
                };
              }
            }
          }
        } catch (mcpErr: any) {
          deps.logger?.warn?.(
            `[AiAgentGateway] Continuation MCP discovery skipped: ${mcpErr?.message || mcpErr}`,
          );
        }
      }
    }

    const loadedModules: Set<string> =
      record?.data?.loadedModules instanceof Set
        ? record.data.loadedModules
        : new Set<string>(extractLoadedModulesFromMessages(messages));
    if (record?.data) {
      record.data.loadedModules = loadedModules;
    }

    const deferredCont = applyDeferredCapabilityLoading({
      tools,
      serverToolRegistry: deps.serverToolRegistry,
      loadedModules,
      onModulesLoaded: (keys) => {
        for (const k of keys) loadedModules.add(k);
        deps.recordSessionLoadedModules?.(
          effectiveContext,
          record?.data?.effectiveSessionId,
          keys,
        );
      },
      toolSearchService: deps.toolSearchService,
      resolveLivePermissions: async () => {
        const liveCtx = await deps.resolveLiveExecutionContext(
          effectiveContext,
          () => record,
          record?.data?.latestReq || effectiveContext?.req,
        );
        return liveCtx?.permissions;
      },
      mcpToolsMeta,
      locale: effectiveLocale,
    });
    tools = deferredCont.tools;

    if (deps.toolSearchService) {
      tools = await deps.applyToolSearchIfEnabled(
        tools,
        record?.data?.messages || effectiveBody?.messages,
        effectiveBody,
      );
    }
    const stepHasServerTools = Boolean(
      tools && Object.values(tools).some((t: any) => typeof t?.execute === 'function' || t?.executor === 'server'),
    );

    // 同步初始化本轮 Step 状态与聚合器，杜绝多轮工具并发时的旧步状态污染
    if (record?.data) {
      record.data.stepCount = (record.data.stepCount || 1) + 1;
      record.data.pendingTools = [];
      record.data.expectedClientToolIds = [];
      record.data.expectedServerToolIds = [];
      record.data.expectedHitlToolIds = [];
      record.data.receivedClientResults = {};
      record.data.receivedHitlResults = {};
      record.data.stepServerResults = [];
      record.data.stepToolsSealed = false;
      record.data.stepContinued = false;
      record.data.waitingApprovalLifecycleEmitted = false;
    }
    deps.aggregation?.resetAggregation(taskId, stepHasServerTools);

    let asstMsg: any;
    let stepAbortCtx: ReturnType<RunAbortManager['createStepAbortContext']> | undefined;
    try {
      let model: LanguageModel;
      let resolvedContModelId: string | undefined;
      let resolvedContProviderId: string | undefined;
      if (typeof (deps.modelFactory as any)?.resolveModelWithMeta === 'function') {
        const resolved = await (deps.modelFactory as any).resolveModelWithMeta(
          effectiveBody,
          effectiveContext,
        );
        model = resolved.model;
        resolvedContModelId = resolved.modelId;
        resolvedContProviderId = resolved.providerId;
      } else {
        model = await deps.modelFactory.createModel(effectiveBody, effectiveContext);
      }
      
      // 将工具结果按 AI SDK 标准协议装配为 tool role 消息注入历史
      const serverSource = mergeServerToolResults(record?.data?.stepServerResults, aggregatedResults?.server);
      const clientSource = aggregatedResults?.client;
      const allResults = [
        ...normalizeToolResultsList(serverSource),
        ...normalizeToolResultsList(clientSource),
      ];
      if (allResults.length === 0 && aggregatedResults) {
        allResults.push(...normalizeToolResultsList(aggregatedResults));
      }

      // 1. 将工具结果按 AI SDK 4 标准契约同步至上一轮绑定的 assistant.toolInvocations
      let prevAsstMsg = messages.find((m: any) => m.id === targetAsstId);
      if (!prevAsstMsg) {
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].role === 'assistant') {
            prevAsstMsg = messages[i];
            break;
          }
        }
      }
      if (!prevAsstMsg) {
        prevAsstMsg = {
          id: targetAsstId,
          role: 'assistant',
          content: '',
          toolInvocations: [],
        };
        messages.push(prevAsstMsg);
      }
      prevAsstMsg.toolInvocations = prevAsstMsg.toolInvocations || [];
      for (const tr of allResults as any[]) {
        if (tr && tr.toolCallId) {
          let targetMsg = prevAsstMsg;
          let inv = targetMsg.toolInvocations?.find((item: any) => item.toolCallId === tr.toolCallId);
          if (!inv) {
            for (let i = messages.length - 1; i >= 0; i--) {
              if (messages[i].role === 'assistant' && Array.isArray(messages[i].toolInvocations)) {
                const found = messages[i].toolInvocations.find((item: any) => item.toolCallId === tr.toolCallId);
                if (found) {
                  inv = found;
                  targetMsg = messages[i];
                  break;
                }
              }
            }
          }
          if (inv) {
            inv.state = 'result';
            inv.result = tr.result;
          } else {
            targetMsg.toolInvocations = targetMsg.toolInvocations || [];
            targetMsg.toolInvocations.push({
              state: 'result',
              toolCallId: tr.toolCallId,
              toolName: tr.toolName || 'tool',
              args: tr.args || {},
              result: tr.result,
              step: 0,
            });
          }
          targetMsg.parts = targetMsg.parts || [];
          const partInv = targetMsg.parts.find(
            (p: any) => p.type === 'tool-invocation' && p.toolInvocation?.toolCallId === tr.toolCallId,
          );
          if (partInv?.toolInvocation) {
            partInv.toolInvocation.state = 'result';
            partInv.toolInvocation.result = tr.result;
          } else {
            targetMsg.parts.push({
              type: 'tool-invocation',
              toolInvocation: {
                state: 'result',
                toolCallId: tr.toolCallId,
                toolName: tr.toolName || 'tool',
                args: tr.args || {},
                result: tr.result,
                step: 0,
              },
            });
          }
        }
      }

      // Align parts and toolInvocations result state across assistant messages before model conversion
      for (const m of messages) {
        if (m.role === 'assistant' && Array.isArray(m.parts) && Array.isArray(m.toolInvocations)) {
          for (const inv of m.toolInvocations) {
            const part = m.parts.find(
              (p: any) => p.type === 'tool-invocation' && p.toolInvocation?.toolCallId === inv.toolCallId,
            );
            if (part?.toolInvocation) {
              if (inv.state === 'result') {
                part.toolInvocation.state = 'result';
                part.toolInvocation.result = inv.result;
              }
            }
          }
        }
      }

      // Finding 5: 在将当前空 assistant 消息推入前，先持久化包含已完成工具结果的上一轮 assistant 消息
      const prevAsst = messages.slice().reverse().find((m: any) => m.role === 'assistant');
      if (prevAsst) {
        await deps.persistAssistantProgress(taskId, record, prevAsst.id);
      }

      // 2. 构造当前续步专用的独立 assistant 消息，保证工具结果与后续推理因果时序完全隔离 (P1)
      const currentStep = record?.data?.stepCount || 1;
      const currentStepAsstId = `${taskId}-asst-step-${currentStep}`;
      asstMsg = {
        id: currentStepAsstId,
        role: 'assistant',
        content: '',
        reasoning: '',
        parts: [],
        toolInvocations: [],
      };

      // 传给模型的历史必须为已完成工具结算的完整历史（不含尚未生成内容的当前空 assistant 消息），并应用 M19 自适应上下文压缩
      const rawMessagesForModel = sanitizeDanglingToolInvocations(messages) || [...messages];
      const compressedContRes = deps.contextCompressor
        ? deps.contextCompressor.compressMessages({
            messages: rawMessagesForModel,
            modelId: resolvedContModelId || effectiveBody?.modelId || effectiveBody?.model,
            providerId: resolvedContProviderId ?? effectiveBody?.providerId,
            systemPrompt: record?.data?.systemPrompt,
            tools,
          })
        : undefined;
      const messagesForModel = compressedContRes ? compressedContRes.messages : rawMessagesForModel;
      messages.push(asstMsg);

      if (record?.data) {
        record.data.messages = messages;
        record.data.assistantMessageId = currentStepAsstId;
      }

      const abortSignal = record?.abortController?.signal;
      deps.appendGatewayEvent(
        taskId,
        `f:{"messageId":${JSON.stringify(asstMsg.id)},"step":${currentStep}}`
      );

      const persistedSystemPrompt = record?.data?.systemPrompt;
      const persistedLocale = record?.data?.locale || 'zh-CN';

      let effectiveMaxTokens: number | undefined;
      const defaultModelId =
        deps.modelOptions?.defaultModelId ||
        (deps.modelFactory as any)?.options?.defaultModelId ||
        'deepseek-chat';
      const modelId = resolvedContModelId || effectiveBody?.modelId || effectiveBody?.model || defaultModelId;
      const effectiveContProviderId = resolvedContProviderId ?? effectiveBody?.providerId;
      if (deps.capabilityRegistry) {
        const estimatedTokens = estimateRequestInputTokens({
          messages: messagesForModel,
          systemPrompt: persistedSystemPrompt,
          tools,
        });
        const maxOutputTokensBudget = typeof effectiveBody?.maxOutputTokensBudget === 'number'
          ? effectiveBody.maxOutputTokensBudget
          : typeof effectiveBody?.maxTokens === 'number'
          ? effectiveBody.maxTokens
          : undefined;
        const capResult = deps.capabilityRegistry.validateTaskCapability(
          modelId,
          {
            requiresVision: false,
            requiresToolCalling: Boolean(tools && Object.keys(tools).length > 0),
            requiresStructuredOutput: Boolean(effectiveBody?.response_format || effectiveBody?.structuredOutput),
            estimatedTokens,
            maxOutputTokensBudget,
          },
          effectiveContProviderId,
        );
        effectiveMaxTokens = capResult.effectiveMaxTokens;
      }

      let stepUsage: any = undefined;
      let stepPromptCacheHit: number | undefined;
      let stepPromptCacheMiss: number | undefined;

      const continueStepIndex = (record?.data?.stepCount || 1) + 1;
      const continueReqId = `${taskId}-step-${continueStepIndex}`;
      const budgetTracker: TokenBudgetTracker | undefined = record?.data?.budgetTracker;
      if (budgetTracker) {
        const estInput = estimateRequestInputTokens({
          messages,
          systemPrompt: persistedSystemPrompt,
          tools,
        });
        const res = budgetTracker.reserve(continueReqId, estInput, effectiveMaxTokens);
        if (!res.allowed) {
          await deps.finalizeTaskLifecycle(taskId, record, {
            status: TaskStatus.FAILED,
            exitReason: 'token_budget_exceeded',
          });
          return;
        }
        if (res.effectiveMaxOutputTokens !== undefined) {
          effectiveMaxTokens = res.effectiveMaxOutputTokens;
        }
      }

      stepAbortCtx = deps.runAbortManager?.createStepAbortContext(
        taskId,
        effectiveBody?.stepTimeoutMs ?? 60_000,
      );
      const effectiveAbortSignal = stepAbortCtx?.stepSignal ?? abortSignal;

      const structuredOptions = buildStructuredOutputOptions(effectiveBody);
      let repairSeq = 0;
      const repairToolCall = deps.createRepairHandlerForStep({
        model,
        modelId,
        body: effectiveBody,
        tools,
        abortSignal: effectiveAbortSignal,
        budgetTracker,
        stepKey: `step-${continueStepIndex}`,
        recordRepairUsage: (repairUsage: any) => {
          if (!record?.data) return;
          record.data.settledSteps = record.data.settledSteps || new Set<string>();
          record.data.settledSteps.add(`step-${continueStepIndex}-repair-${++repairSeq}`);
          record.data.usage = accumulateUsage(record.data.usage, repairUsage);
        },
      });

      const guardedTools = tools && deps.agentRunner
        ? deps.agentRunner.wrapTools(tools, {
            taskId,
            abortSignal: effectiveAbortSignal,
            semaphore: deps.agentRunner.createSemaphore(effectiveBody?.maxConcurrency ?? 4),
            getLoopContext: () => ({
              forceSettle: Boolean(record?.data?.forceSettle),
              softToolErrors: effectiveBody?.softToolErrors ?? true,
              abortSignal: effectiveAbortSignal,
            }),
          })
        : tools;

      const isForceSettle = Boolean(record?.data?.forceSettle);
      const guardedContinuationMessages = deps.promptGuard
        ? deps.promptGuard.wrapMessagesForModel(messagesForModel)
        : messagesForModel;
      const maskedContRes = deps.piiMasker
        ? deps.piiMasker.maskMessages(guardedContinuationMessages)
        : undefined;
      if (maskedContRes && maskedContRes.maskedCount > 0) {
        const contCtx = deps.buildStorageContext(
          record?.data?.latestContext || record?.data?.initialContext,
        );
        void deps.aiAuditService?.recordBestEffort(contCtx, {
          tenantId: contCtx.tenantId,
          traceId: taskId,
          sessionId: record?.data?.effectiveSessionId,
          taskRunId: taskId,
          actorMemberId: contCtx.memberId,
          actorAccountId: contCtx.accountId,
          eventType: 'pii_masked',
          inputSnapshot: {
            categories: maskedContRes.categories,
            maskedCount: maskedContRes.maskedCount,
          },
          outcome: 'SUCCESS',
        });
      }
      const outboundContinuationMessages = maskedContRes
        ? maskedContRes.masked
        : guardedContinuationMessages;

      if (record?.data?.traceBuilder) {
        record.data.llmSpan?.end('ok');
        record.data.llmSpan = record.data.traceBuilder.startSpan(
          'llm_stream',
          `ai.llm.stream (step-${currentStep})`,
          record.data.traceBuilder.rootSpanId,
          { modelId: String(resolvedContModelId || '') },
        );
      }

      const contModelMessages =
        outboundContinuationMessages.length > 0
          ? convertGatewayMessagesToModelMessages(outboundContinuationMessages)
          : undefined;

      const result = streamText({
        model,
        abortSignal: effectiveAbortSignal,
        ...(persistedSystemPrompt ? { instructions: persistedSystemPrompt } : {}),
        ...(effectiveMaxTokens !== undefined ? { maxOutputTokens: effectiveMaxTokens } : {}),
        ...(guardedTools ? { tools: guardedTools } : {}),
        ...(isForceSettle ? { toolChoice: 'none' } : {}),
        ...(repairToolCall ? { repairToolCall } : {}),
        ...(contModelMessages && contModelMessages.length > 0
          ? { messages: contModelMessages }
          : { prompt: 'Continue' }),
        ...structuredOptions,
        onFinish: (event) => {
          stepUsage = normalizeV7Usage(event.usage) ?? event.usage;
          const stepIndex = record?.data?.stepCount || 1;
          const cacheMeta = settleStepUsageOnFinish({
            taskRecordData: record?.data,
            stepKey: `step-${stepIndex}`,
            event,
            budgetTracker,
            requestId: continueReqId,
          });
          stepPromptCacheHit = cacheMeta.promptCacheHitTokens;
          stepPromptCacheMiss = cacheMeta.promptCacheMissTokens;
        },
        onError: () => {
          budgetTracker?.settle(continueReqId, undefined, true);
          if (asstMsg && !asstMsg.content && (!asstMsg.parts || asstMsg.parts.length === 0) && (!asstMsg.toolInvocations || asstMsg.toolInvocations.length === 0)) {
            const idx = messages.indexOf(asstMsg);
            if (idx !== -1) messages.splice(idx, 1);
          }
        },
      });

      attachStreamSafePromiseCatchers(result);

      if ((result as any).fullStream) {
        for await (const part of (result as any).fullStream) {
          if (part.type === 'text-delta') {
            const delta = part.text ?? part.textDelta;
            if (delta) {
              asstMsg.content = (asstMsg.content || '') + delta;
              asstMsg.parts = asstMsg.parts || [];
              const lastP = asstMsg.parts[asstMsg.parts.length - 1];
              if (lastP && lastP.type === 'text') {
                lastP.text += delta;
              } else {
                asstMsg.parts.push({ type: 'text', text: delta });
              }
              const chunk = `0:${JSON.stringify(delta)}`;
              deps.appendGatewayEvent(taskId, chunk);
            }
          } else if (part.type === 'reasoning-delta' || part.type === 'reasoning') {
            const rDelta = part.text ?? part.textDelta;
            if (rDelta) {
              appendReasoningDelta(asstMsg, rDelta);
              const chunk = `g:${JSON.stringify(rDelta)}`;
              deps.appendGatewayEvent(taskId, chunk);
            }
          } else if (part.type === 'source') {
            const src = (part as any).source ?? part;
            asstMsg.sources = asstMsg.sources || [];
            asstMsg.sources.push(src);
            asstMsg.parts = asstMsg.parts || [];
            asstMsg.parts.push({ type: 'source', source: src });
            const chunk = `h:${JSON.stringify(src)}`;
            deps.appendGatewayEvent(taskId, chunk);
          } else if (part.type === 'file') {
            const mimeType =
              (part as any).file?.mediaType || (part as any).mimeType || 'application/octet-stream';
            const data =
              (part as any).file?.base64 || (part as any).data || (part as any).base64 || '';
            const fileObj = { mimeType, data };
            asstMsg.files = asstMsg.files || [];
            asstMsg.files.push(fileObj);
            asstMsg.parts = asstMsg.parts || [];
            asstMsg.parts.push({ type: 'file', ...fileObj });
            const chunk = `k:${JSON.stringify(fileObj)}`;
            deps.appendGatewayEvent(taskId, chunk);
          } else if (part.type === 'redacted-reasoning') {
            const rData = (part as any).data || '';
            const rText = typeof rData === 'string' ? rData : JSON.stringify(rData);
            appendRedactedReasoning(asstMsg, rText);
            const chunk = `i:${JSON.stringify({ data: rText })}`;
            deps.appendGatewayEvent(taskId, chunk);
          } else if (part.type === 'reasoning-signature') {
            const sig = (part as any).signature || '';
            appendReasoningSignature(asstMsg, sig);
            const chunk = `j:${JSON.stringify({ signature: sig })}`;
            deps.appendGatewayEvent(taskId, chunk);
          } else if (part.type === 'tool-call') {
            if (part.invalid) {
              throw part.error instanceof Error ? part.error : new Error(String(part.error));
            }
            const tcInput = part.input !== undefined ? part.input : part.args;
            const alreadyValidatedByAiSdk = Boolean(
              tools?.[part.toolName]?.inputSchema || tools?.[part.toolName]?.parameters,
            );
            const { metaItem, metaChunk, normalizedArgs } =
              deps.processToolCallMetadataAndTicket(
                taskId,
                record,
                {
                  toolCallId: part.toolCallId,
                  toolName: part.toolName,
                  args: tcInput,
                },
                tools,
                asstMsg,
                { alreadyValidatedByAiSdk },
              );
            deps.appendGatewayEvent(taskId, metaChunk);
            asstMsg.annotations = asstMsg.annotations || [];
            asstMsg.annotations.push(metaItem);

            const tcChunk = `9:${JSON.stringify({
              toolCallId: part.toolCallId,
              toolName: part.toolName,
              args: normalizedArgs,
            })}`;
            deps.appendGatewayEvent(taskId, tcChunk);
          } else if (part.type === 'tool-result' || part.type === 'tool-error') {
            const trInput = part.input !== undefined ? part.input : part.args;
            const trResult =
              part.type === 'tool-error'
                ? {
                    __isError: true,
                    isError: true,
                    error: part.error instanceof Error ? part.error.message : String(part.error),
                  }
                : part.output !== undefined
                ? part.output
                : part.result;
            const trChunk = `a:${JSON.stringify({
              toolCallId: part.toolCallId,
              toolName: part.toolName,
              result: trResult,
            })}`;
            deps.appendGatewayEvent(taskId, trChunk);

            if (record.data.pendingTools) {
              record.data.pendingTools = record.data.pendingTools.filter(
                (pt: any) => pt.toolCallId !== part.toolCallId
              );
            }

            asstMsg.toolInvocations = asstMsg.toolInvocations || [];
            const invocation = asstMsg.toolInvocations.find(
              (inv: any) => inv.toolCallId === part.toolCallId
            );
            if (invocation) {
              invocation.state = 'result';
              invocation.result = trResult;
            } else {
              asstMsg.toolInvocations.push({
                state: 'result',
                toolCallId: part.toolCallId,
                toolName: part.toolName,
                args: trInput,
                result: trResult,
                step: 0,
              });
            }

            asstMsg.parts = asstMsg.parts || [];
            const existingPart = asstMsg.parts.find(
              (p: any) => p.type === 'tool-invocation' && p.toolInvocation?.toolCallId === part.toolCallId,
            );
            if (existingPart) {
              existingPart.toolInvocation.state = 'result';
              existingPart.toolInvocation.result = trResult;
            } else {
              asstMsg.parts.push({
                type: 'tool-invocation',
                toolInvocation: {
                  state: 'result',
                  toolCallId: part.toolCallId,
                  toolName: part.toolName,
                  args: trInput,
                  result: trResult,
                  step: 0,
                },
              });
            }

            const toolDef = tools?.[part.toolName];
            const isTerminal = Boolean(toolDef?.terminal);
            const isError = Boolean(
              part.type === 'tool-error' ||
              trResult?.__isError ||
              trResult?.isError ||
              (trResult && typeof trResult === 'object' && 'code' in trResult && String(trResult.code).startsWith('ERR_')),
            );

            record.data.stepServerResults = record.data.stepServerResults || [];
            record.data.stepServerResults.push({
              toolCallId: part.toolCallId,
              toolName: part.toolName,
              args: trInput,
              result: trResult,
              terminal: isTerminal,
              isWriteOperation: Boolean(toolDef?.isWriteOperation),
              isError,
              succeeded: !isError,
            });
          } else if (part.type === 'error') {
            throw part.error instanceof Error ? part.error : new Error(String(part.error));
          }
        }
      }
      if (record?.data) {
        record.data.messages = messages;
      }

      let finishReason = 'stop';
      try {
        finishReason = (await result.finishReason) || 'stop';
      } catch {}

      if (finishReason === 'error') {
        throw new Error('Model execution finished with error reason');
      }

      let usage: any = undefined;
      try {
        usage = normalizeV7Usage(await result.usage);
      } catch {}

      if (finishReason === 'tool-calls') {
        if (record?.data) {
          record.data.stepToolsSealed = true;
        }
        deps.appendGatewayEvent(taskId, 'e:{"finishReason":"tool-calls","isContinued":true}');
        if (deps.hasPendingHitlTools(record?.data) && !deps.hasHitlPreflightTools?.(record?.data)) {
          deps.runAbortManager?.pauseTimeout(taskId);
          if (!record.data.waitingApprovalLifecycleEmitted) {
            record.data.waitingApprovalLifecycleEmitted = true;
            deps.appendGatewayEvent(
              taskId,
              `8:${JSON.stringify([{ type: 'task_lifecycle', status: TaskStatus.WAITING_APPROVAL }])}`,
            );
          }
        }
        deps.appendGatewayEvent(taskId, 'd:{"finishReason":"tool-calls"}');
        await deps.persistAssistantProgress(taskId, record);
        await deps.handleToolCallsStepFinish(taskId, record, record?.data?.latestContext || effectiveContext, effectiveBody);
      } else {
        // 流执行结束标记终态与合法完成帧 (带标准 finishReason 载荷与缓存度量注解)
        // 关键时序铁律：确保 Part 8 (usage_metadata) 严格使用任务全生命周期累计指标，绝不使用最后一步覆盖累计值
        const totalHit =
          record?.data?.usage?.promptCacheHitTokens ??
          record?.data?.promptCacheHitTokens ??
          stepPromptCacheHit;
        const totalMiss =
          record?.data?.usage?.promptCacheMissTokens ??
          record?.data?.promptCacheMissTokens ??
          stepPromptCacheMiss;

        const mergedUsage = record?.data?.usage;

        const reqStart = record?.data?.requestStartedAt ?? Date.now();
        const durationMs = Math.max(0, Date.now() - reqStart);
        const ttftMs = record?.data?.firstTokenAt
          ? Math.max(0, record.data.firstTokenAt - reqStart)
          : undefined;
        const activeModelId = String(
          effectiveBody?.modelId ||
            (typeof model === 'string' ? model : (model as any)?.modelId) ||
            'deepseek-chat',
        );
        const effectiveMiss = totalMiss ?? mergedUsage?.promptCacheMissTokens;
        const breakdown = deps.tokenCounterService?.computeUsageBreakdown({
          modelId: activeModelId,
          usage: {
            ...(mergedUsage || {}),
            promptCacheHitTokens: totalHit ?? mergedUsage?.promptCacheHitTokens ?? 0,
            ...(effectiveMiss !== undefined ? { promptCacheMissTokens: effectiveMiss } : {}),
          },
          ttftMs,
          durationMs,
        });
        if (breakdown && record?.data) {
          record.data.lastBreakdown = breakdown;
        }

        const storageCtx = deps.buildStorageContext(effectiveContext);
        if (
          deps.tenantQuotaService &&
          storageCtx?.tenantId &&
          breakdown &&
          !record?.data?.quotaSettled
        ) {
          if (record?.data) {
            record.data.quotaSettled = true;
          }
          void deps.tenantQuotaService
            .settleUsage(
              storageCtx,
              {
                tenantId: storageCtx.tenantId,
                memberId: storageCtx.memberId,
                sessionId: effectiveBody?.sessionId,
                taskId,
                modelId: activeModelId,
                usage: breakdown,
              },
              record?.data?.reservedQuotaTokens ?? 0,
            )
            .catch((err: any) =>
              deps.logger.warn(`Quota settleUsage in continueModelStep failed: ${err?.message || err}`),
            );
        }

        const lastAsstForAnn = [...(record?.data?.messages || [])]
          .reverse()
          .find((m: any) => m.role === 'assistant');

        if (totalHit !== undefined || mergedUsage) {
          if (deps.metricsCollector && storageCtx?.tenantId) {
            deps.metricsCollector.recordSample({
              tenantId: storageCtx.tenantId,
              modelId: activeModelId,
              ttftMs,
              totalDurationMs: durationMs,
              promptTokens: breakdown?.promptTokens ?? 0,
              completionTokens: breakdown?.completionTokens ?? 0,
              estimatedCostCny: breakdown?.estimatedCostCny ?? 0,
              ok: !record?.data?.error,
            });
          }

          if (
            deps.otelTracing &&
            storageCtx?.tenantId &&
            record?.data?.traceBuilder &&
            record?.data?.lastFinishReason !== 'tool-calls'
          ) {
            record.data.tracePersisted = true;
            record.data.llmSpan?.end(record?.data?.error ? 'error' : 'ok');
            void deps.otelTracing.finishAndPersist(storageCtx, record.data.traceBuilder, {
              status: record?.data?.error ? 'error' : 'ok',
              ttftMs,
              totalDurationMs: durationMs,
              promptTokens: breakdown?.promptTokens ?? 0,
              completionTokens: breakdown?.completionTokens ?? 0,
              estimatedCostCny: breakdown?.estimatedCostCny ?? 0,
              errorMessage: record?.data?.error?.message,
            });
          }

          const usageMetaItem = {
            type: 'usage_metadata',
            promptCacheHitTokens: breakdown?.promptCacheHitTokens ?? totalHit ?? 0,
            promptCacheMissTokens: breakdown?.promptCacheMissTokens ?? effectiveMiss ?? 0,
            ...(breakdown
              ? {
                  estimatedCostCny: breakdown.estimatedCostCny,
                  cacheSavedCny: breakdown.cacheSavedCny,
                  cacheHitRate: breakdown.cacheHitRate,
                  ttftMs: breakdown.ttftMs,
                  durationMs: breakdown.durationMs,
                }
              : {}),
          };
          deps.appendGatewayEvent(taskId, `8:${JSON.stringify([usageMetaItem])}`);
          if (lastAsstForAnn) {
            lastAsstForAnn.annotations = lastAsstForAnn.annotations || [];
            lastAsstForAnn.annotations.push(usageMetaItem);
          }
        }

        const allowDebugProbe =
          (process.env.NODE_ENV !== 'production' || storageCtx?.isPlatformOperator) &&
          effectiveBody?.debug !== false;
        if (allowDebugProbe) {
          const probeItem = {
            type: 'debug_probe',
            payload: {
              taskId,
              modelId: activeModelId,
              ttftMs: breakdown?.ttftMs,
              durationMs: breakdown?.durationMs ?? durationMs,
              systemPrompt:
                record?.data?.composedSystemPrompt ??
                String(effectiveBody?.system || effectiveBody?.systemPrompt || ''),
              viewport: effectiveBody?.viewport
                ? {
                    pathname: effectiveBody.viewport.pathname,
                    title: effectiveBody.viewport.title,
                    matchedRoute: effectiveBody.viewport.matchedRoute,
                  }
                : undefined,
              businessContext: effectiveBody?.viewport?.businessContext,
              activatedSkills: record?.data?.activatedSkills,
              kbCitations: record?.data?.kbCitations,
              usage: breakdown,
              createdAt: new Date().toISOString(),
            },
          };
          deps.appendGatewayEvent(taskId, `8:${JSON.stringify([probeItem])}`);
          if (lastAsstForAnn) {
            lastAsstForAnn.annotations = lastAsstForAnn.annotations || [];
            lastAsstForAnn.annotations.push(probeItem);
          }
        }

        const isForceSettle = Boolean(record?.data?.forceSettle);
        const exitReason: AgentExitReason =
          finishReason === 'stop'
            ? (isForceSettle ? 'force_settle_success' : 'natural_finish')
            : 'max_steps_exceeded';

        await deps.finalizeTaskLifecycle(taskId, record, {
          status: finishReason === 'stop' ? TaskStatus.COMPLETED : TaskStatus.FAILED,
          exitReason,
          finishReason,
          usage: mergedUsage,
          stepResult: {
            step: (record?.data?.stepCount || 1) + 1,
            finishReason,
            toolCalls: [],
            usage: mergedUsage,
          },
        });
      }
    } catch (err: any) {
      if (asstMsg && !asstMsg.content && (!asstMsg.parts || asstMsg.parts.length === 0) && (!asstMsg.toolInvocations || asstMsg.toolInvocations.length === 0)) {
        const idx = messages.indexOf(asstMsg);
        if (idx !== -1) messages.splice(idx, 1);
      }
      const isAborted =
        err?.name === 'AbortError' ||
        err?.code === 20 ||
        (err instanceof DOMException && err.name === 'AbortError') ||
        String(err?.message || '').toLowerCase().includes('aborted');

      if (!isAborted) {
        const persistedLocale = record?.data?.locale || 'zh-CN';
        const normalized = normalizeProviderError(err, persistedLocale);
        const abortReason = deps.runAbortManager?.getAbortReason(taskId);
        const isUserAborted =
          abortReason === 'user_abort' ||
          deps.taskRegistry?.getTask(taskId)?.tombstone?.status === TaskStatus.CANCELLED;
        await deps.finalizeTaskLifecycle(taskId, record, {
          status: isUserAborted ? TaskStatus.CANCELLED : TaskStatus.FAILED,
          exitReason: isUserAborted ? 'user_abort' : (abortReason ?? 'error'),
          ...(isUserAborted ? {} : { error: normalized }),
        });
      } else {
        const abortReason = deps.runAbortManager?.getAbortReason(taskId) ?? 'user_abort';
        const isUserAborted =
          abortReason === 'user_abort' ||
          deps.taskRegistry?.getTask(taskId)?.tombstone?.status === TaskStatus.CANCELLED;
        await deps.finalizeTaskLifecycle(taskId, record, {
          status: isUserAborted ? TaskStatus.CANCELLED : TaskStatus.FAILED,
          exitReason: abortReason,
        });
      }
    } finally {
      stepAbortCtx?.dispose();
    }
  }

async function resolveHitlRequestContext(deps: any, req?: Request): Promise<{
    context: AiAgentChatContext;
    storageCtx: AiStorageRequestContext;
  }> {
    let context: AiAgentChatContext;
    if (deps.contextResolver) {
      context = await deps.contextResolver(req);
    } else {
      context = {
        user: (req as any)?.user,
        tenantId: (req as any)?.user?.tenantId || (req as any)?.tenantId || undefined,
        req,
      };
    }
    if (!context?.user) {
      throw new BusinessException(ErrorCode.UNAUTHORIZED, 'Authentication required');
    }
    return {
      context,
      storageCtx: deps.buildStorageContext(context),
    };
  }

export async function runEnsureHitlTaskRecord(
  deps: any,
    storageCtx: AiStorageRequestContext,
    taskId: string,
  ): Promise<any> {
    const taskInfo = deps.taskRegistry?.getTask(taskId);
    if (taskInfo && (taskInfo.record || taskInfo.tombstone)) {
      deps.taskRegistry!.verifyOwnership(taskId, storageCtx.tenantId, storageCtx.memberId, true);
      if (!taskInfo.record && taskInfo.tombstone) {
        throw new BusinessException(
          ErrorCode.AI_CONCURRENT_CONFLICT,
          `Task ${taskId} is already in terminal state ${taskInfo.tombstone.status}`,
        );
      }
      if (taskInfo.record) {
        if (
          deps.aggregation &&
          !deps.aggregation.getState(taskId) &&
          (taskInfo.record.status === TaskStatus.WAITING_APPROVAL ||
            taskInfo.record.status === TaskStatus.WAITING_INPUT)
        ) {
          const pendingToolsInRec = Array.isArray(taskInfo.record.data?.pendingTools)
            ? taskInfo.record.data.pendingTools
            : [];
          const hasHitlInRec = pendingToolsInRec.some(
            (pt: any) => pt?.requiresApproval || pt?.executionMode === ExecutionMode.HITL_CONFIRM,
          );
          deps.aggregation.initTask(taskId, true);
          if (taskInfo.record.status === TaskStatus.WAITING_INPUT && !hasHitlInRec) {
            deps.aggregation.completeServerToolsAndJoin(
              taskId,
              taskInfo.record.data?.stepServerResults || [],
            );
          }
        }
        return taskInfo.record;
      }
    }

    if (!deps.taskStorage) {
      throw new BusinessException(ErrorCode.AI_TASK_NOT_FOUND, `Task ${taskId} not found`);
    }

    const persisted = await deps.taskStorage.getTaskRun(storageCtx, taskId);
    if (!persisted) {
      throw new BusinessException(ErrorCode.AI_TASK_NOT_FOUND, `Task ${taskId} not found`);
    }
    if (persisted.tenantId !== storageCtx.tenantId || persisted.userId !== storageCtx.memberId) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        'Cannot operate on task owned by another user',
      );
    }
    if (TERMINAL_TASK_STATUSES.has(persisted.status)) {
      throw new BusinessException(
        ErrorCode.AI_CONCURRENT_CONFLICT,
        `Task ${taskId} is already in terminal state ${persisted.status}`,
      );
    }

    deps.actionTicketService?.restorePendingTicketsFromRecovery(persisted);

    const pendingTools = persisted.recoveryContext?.pendingTools || [];
    const expectedHitlToolIds = pendingTools
      .filter((pt: any) => pt?.requiresApproval || pt?.executionMode === ExecutionMode.HITL_CONFIRM)
      .map((pt: any) => pt.toolCallId);
    const expectedClientToolIds = pendingTools
      .filter((pt: any) => pt?.executor === 'client')
      .map((pt: any) => pt.toolCallId);

    if (deps.aggregation && !deps.aggregation.getState(taskId)) {
      deps.aggregation.initTask(taskId, true);
      if (persisted.status === TaskStatus.WAITING_INPUT && expectedHitlToolIds.length === 0) {
        deps.aggregation.completeServerToolsAndJoin(
          taskId,
          (persisted.recoveryContext as any)?.stepServerResults || [],
        );
      }
    }

    if (deps.taskRegistry) {
      deps.taskRegistry.registerOwnership(
        taskId,
        persisted.tenantId,
        persisted.userId,
        persisted.sessionId,
      );
      const rec = deps.taskRegistry.createTask(taskId, persisted.status);
      rec.data = {
        ...(rec.data || {}),
        initialContext: rec.data?.initialContext || {
          tenantId: persisted.tenantId,
          user: { membershipId: persisted.userId },
        },
        effectiveSessionId: persisted.sessionId,
        streamEpoch: persisted.streamEpoch ?? 1,
        stepCount: persisted.currentStep || 1,
        modelId: persisted.recoveryContext?.model,
        locale: persisted.recoveryContext?.locale,
        systemPrompt: persisted.recoveryContext?.systemPrompt,
        assistantMessageId:
          persisted.recoveryContext?.lastAssistantMessageId || `asst_${taskId}`,
        messages: persisted.recoveryContext?.messages || [],
        pendingTools,
        expectedHitlToolIds,
        expectedClientToolIds,
        recoveryContext: persisted.recoveryContext,
      };
      return rec;
    }

    return {
      status: persisted.status,
      data: {
        effectiveSessionId: persisted.sessionId,
        streamEpoch: persisted.streamEpoch ?? 1,
        stepCount: persisted.currentStep || 1,
        modelId: persisted.recoveryContext?.model,
        locale: persisted.recoveryContext?.locale,
        systemPrompt: persisted.recoveryContext?.systemPrompt,
        assistantMessageId:
          persisted.recoveryContext?.lastAssistantMessageId || `asst_${taskId}`,
        messages: persisted.recoveryContext?.messages || [],
        pendingTools,
        expectedHitlToolIds,
        expectedClientToolIds,
      },
    };
  }

function syncHitlPendingArgsToMessages(
    messages: any[] | undefined,
    toolCallId: string,
    args: Record<string, any>,
    ticketInfo: { ticket: string; expiresAt: number; proposalVersion: number },
  ): void {
    if (!Array.isArray(messages)) return;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m?.role !== 'assistant') continue;
      const inv = m.toolInvocations?.find((t: any) => t?.toolCallId === toolCallId);
      if (inv) {
        inv.args = args;
        inv.actionTicket = ticketInfo.ticket;
        inv.ticketExpiresAt = ticketInfo.expiresAt;
        inv.proposalVersion = ticketInfo.proposalVersion;
      }
      const part = m.parts?.find(
        (p: any) => p?.type === 'tool-invocation' && p.toolInvocation?.toolCallId === toolCallId,
      );
      if (part?.toolInvocation) {
        part.toolInvocation.args = args;
        part.toolInvocation.actionTicket = ticketInfo.ticket;
        part.toolInvocation.ticketExpiresAt = ticketInfo.expiresAt;
        part.toolInvocation.proposalVersion = ticketInfo.proposalVersion;
      }
      if (inv || part) break;
    }
  }

function syncHitlResultToMessages(
    messages: any[] | undefined,
    toolCallId: string,
    args: Record<string, any>,
    result: any,
  ): void {
    if (!Array.isArray(messages)) return;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m?.role !== 'assistant') continue;
      const inv = m.toolInvocations?.find((t: any) => t?.toolCallId === toolCallId);
      if (inv) {
        inv.state = 'result';
        inv.args = args;
        inv.result = result;
      }
      const part = m.parts?.find(
        (p: any) => p?.type === 'tool-invocation' && p.toolInvocation?.toolCallId === toolCallId,
      );
      if (part?.toolInvocation) {
        part.toolInvocation.state = 'result';
        part.toolInvocation.args = args;
        part.toolInvocation.result = result;
      }
      if (inv || part) break;
    }
  }

  /**
   * M13: 微调参数或票据过期后刷新换绑防伪票据
   */
export async function runHandleRefreshHitlTicket(
  deps: any,
    taskIdParam: string | undefined,
    body: HitlTicketRefreshRequest,
    req?: Request,
  ): Promise<{
    code: ErrorCode;
    data: HitlTicketRefreshResponse;
    message: string;
  }> {
    const taskId = String(taskIdParam || body?.taskId || '').trim();
    if (!taskId || !body?.toolCallId) {
      throw new BusinessException(
        ErrorCode.AI_PROTOCOL_VIOLATION,
        'Missing taskId or toolCallId for HITL ticket refresh',
      );
    }

    if (!deps.actionTicketService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'ActionTicketService is required to refresh HITL ticket',
      );
    }

    const { context, storageCtx } = await resolveHitlRequestContext(deps, req);
    const record = await deps.ensureHitlTaskRecord(storageCtx, taskId);

    if (record.status !== TaskStatus.WAITING_APPROVAL) {
      throw new BusinessException(
        ErrorCode.AI_CONCURRENT_CONFLICT,
        `Task ${taskId} is in status ${record.status}, expected ${TaskStatus.WAITING_APPROVAL}`,
      );
    }

    const pendingTools = Array.isArray(record?.data?.pendingTools) ? record.data.pendingTools : [];
    const pendingTool = pendingTools.find((pt: any) => pt?.toolCallId === body.toolCallId);
    if (!pendingTool) {
      throw new BusinessException(
        ErrorCode.AI_TASK_NOT_FOUND,
        `Pending HITL toolCall ${body.toolCallId} not found in task ${taskId}`,
      );
    }

    const toolManifest = deps.serverToolRegistry?.getTool(pendingTool.toolName);
    if (toolManifest?.executionMode === ExecutionMode.HUMAN_ONLY) {
      throw new BusinessException(
        ErrorCode.AI_HUMAN_ONLY_ACTION,
        `Tool [${pendingTool.toolName}] is human-only and cannot be executed by AI.`,
        {
          hardGate: true,
          toolName: pendingTool.toolName,
          toolLabel: toolManifest.label,
          executionMode: ExecutionMode.HUMAN_ONLY,
          manualActionGuide: `操作「${toolManifest.label || pendingTool.toolName}」仅限人工手动完成。`,
        },
      );
    }

    const liveContext = await deps.resolveLiveExecutionContext(context, () => record, req);
    const runtimePerms = new Set(liveContext?.permissions || context.permissions || []);
    if (
      toolManifest?.requiredOpCode &&
      !runtimePerms.has('*') &&
      !runtimePerms.has(toolManifest.requiredOpCode)
    ) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        `Permission denied for tool: ${pendingTool.toolName}`,
      );
    }

    const candidateArgs = await normalizeHitlSubmissionArgs({
      incomingArgs: body.args,
      existingNormalizedArgs: pendingTool.args,
      toolName: pendingTool.toolName,
      parametersSchema: toolManifest?.parameters,
      runIdentityPreVerify: false,
    });

    const refreshed = deps.actionTicketService.refreshTicket({
      tenantId: storageCtx.tenantId,
      memberId: storageCtx.memberId,
      taskId,
      toolCallId: body.toolCallId,
      toolName: pendingTool.toolName,
      args: candidateArgs,
      previousProposalVersion: pendingTool.proposalVersion,
    });

    pendingTool.args = candidateArgs;
    pendingTool.actionTicket = refreshed.ticket;
    pendingTool.ticketNonce = refreshed.payload.nonce;
    pendingTool.ticketExpiresAt = refreshed.expiresAt;
    pendingTool.proposalVersion = refreshed.proposalVersion;
    pendingTool.argsHash = refreshed.payload.argsHash;

    syncHitlPendingArgsToMessages(record?.data?.messages, body.toolCallId, candidateArgs, {
      ticket: refreshed.ticket,
      expiresAt: refreshed.expiresAt,
      proposalVersion: refreshed.proposalVersion,
    });

    const currentStep = record?.data?.stepCount ?? 1;
    if (deps.taskStorage) {
      const recoveryContext = deps.buildRecoveryContext(record, taskId);
      await deps.persistTaskCheckpoint(
        storageCtx,
        taskId,
        {
          stepIndex: currentStep,
          toolCallId: body.toolCallId,
          toolName: pendingTool.toolName,
          args: candidateArgs,
          status: 'waiting',
          timestamp: Date.now(),
        },
        recoveryContext,
      );
    }
    await deps.persistAssistantProgress(taskId, record);

    return {
      code: ErrorCode.SUCCESS,
      data: {
        taskId,
        toolCallId: body.toolCallId,
        actionTicket: refreshed.ticket,
        ticketExpiresAt: refreshed.expiresAt,
        proposalVersion: refreshed.proposalVersion,
        args: candidateArgs,
      },
      message: 'Success',
    };
  }

  /**
   * M13: 人工协同确认决策端点（approve 凭票执行并续步 / reject 吊销票据并收敛至 rejected 终态）
   */
export async function runHandleHitlDecision(
  deps: any,
    taskIdParam: string | undefined,
    body: HitlDecisionRequest,
    req?: Request,
  ): Promise<{
    code: ErrorCode;
    data: HitlDecisionResponse;
    message: string;
  }> {
    const taskId = String(taskIdParam || body?.taskId || '').trim();
    if (!taskId || !body?.toolCallId || (body?.decision !== 'approve' && body?.decision !== 'reject')) {
      throw new BusinessException(
        ErrorCode.AI_PROTOCOL_VIOLATION,
        'Invalid HITL decision payload: taskId, toolCallId and decision (approve|reject) are required',
      );
    }

    const { context, storageCtx } = await resolveHitlRequestContext(deps, req);
    const record = await deps.ensureHitlTaskRecord(storageCtx, taskId);

    if (record.status !== TaskStatus.WAITING_APPROVAL) {
      throw new BusinessException(
        ErrorCode.AI_CONCURRENT_CONFLICT,
        `Task ${taskId} is in status ${record.status}, expected ${TaskStatus.WAITING_APPROVAL}`,
      );
    }

    const pendingTools = Array.isArray(record?.data?.pendingTools) ? record.data.pendingTools : [];
    const pendingTool = pendingTools.find((pt: any) => pt?.toolCallId === body.toolCallId);
    if (!pendingTool) {
      throw new BusinessException(
        ErrorCode.AI_TASK_NOT_FOUND,
        `Pending HITL toolCall ${body.toolCallId} not found in task ${taskId}`,
      );
    }

    const toolManifest = deps.serverToolRegistry?.getTool(pendingTool.toolName);
    if (toolManifest?.executionMode === ExecutionMode.HUMAN_ONLY) {
      throw new BusinessException(
        ErrorCode.AI_HUMAN_ONLY_ACTION,
        `Tool [${pendingTool.toolName}] is human-only and cannot be executed by AI.`,
        {
          hardGate: true,
          toolName: pendingTool.toolName,
          toolLabel: toolManifest.label,
          executionMode: ExecutionMode.HUMAN_ONLY,
          manualActionGuide: `操作「${toolManifest.label || pendingTool.toolName}」仅限人工手动完成。`,
        },
      );
    }

    const currentStep = record?.data?.stepCount ?? 1;

    // 分支 B：人工拒绝 -> 吊销票据、写回 tool-output-denied 并收敛至 REJECTED 权威终态
    if (body.decision === 'reject') {
      deps.actionTicketService?.revokeTaskTickets(taskId, 'USER_REJECTED');

      const deniedPayload: ToolOutputDeniedPayload = {
        type: 'tool-output-denied',
        status: 'denied',
        approved: false,
        toolCallId: body.toolCallId,
        toolName: pendingTool.toolName,
        reason:
          typeof body.reason === 'string' && body.reason.trim()
            ? body.reason.trim()
            : '用户拒绝执行该高敏操作',
        timestamp: new Date().toISOString(),
      };

      const effectiveArgs = pendingTool.args ?? {};
      syncHitlResultToMessages(record?.data?.messages, body.toolCallId, effectiveArgs, deniedPayload);
      deps.appendGatewayEvent(
        taskId,
        `a:${JSON.stringify({
          toolCallId: body.toolCallId,
          toolName: pendingTool.toolName,
          result: deniedPayload,
        })}`,
      );

      record.data.pendingTools = pendingTools.filter(
        (pt: any) => pt?.toolCallId !== body.toolCallId,
      );
      record.data.receivedHitlResults = record.data.receivedHitlResults || {};
      record.data.receivedHitlResults[body.toolCallId] = {
        toolCallId: body.toolCallId,
        toolName: pendingTool.toolName,
        args: effectiveArgs,
        result: deniedPayload,
        isError: false,
        succeeded: false,
      };

      if (deps.taskStorage) {
        await deps.persistTaskCheckpoint(
          storageCtx,
          taskId,
          {
            stepIndex: currentStep,
            toolCallId: body.toolCallId,
            toolName: pendingTool.toolName,
            args: effectiveArgs,
            result: deniedPayload,
            status: 'failed',
            timestamp: Date.now(),
          },
          deps.buildRecoveryContext(record, taskId),
        );
      }

      record.data.stepContinued = true;
      await deps.aiAuditService?.recordBestEffort(storageCtx, {
        tenantId: storageCtx.tenantId,
        traceId: taskId,
        sessionId: record?.data?.effectiveSessionId,
        taskRunId: taskId,
        eventType: 'hitl_rejected',
        toolName: pendingTool.toolName,
        inputSnapshot: effectiveArgs,
        outputSnapshot: deniedPayload,
        outcome: 'CANCELLED',
      });
      await deps.finalizeTaskLifecycle(taskId, record, {
        status: TaskStatus.REJECTED,
        exitReason: 'hitl_denied',
        finishReason: 'hitl_denied',
        extra: { sawHitlDenied: true },
      });

      return {
        code: ErrorCode.SUCCESS,
        data: {
          taskId,
          toolCallId: body.toolCallId,
          decision: 'reject',
          status: TaskStatus.REJECTED,
          result: deniedPayload,
        },
        message: 'HITL operation rejected by user',
      };
    }

    // 分支 A：人工批准 -> 7 步预检票据 -> CAS waiting_approval -> running -> 消费执行 + 写账本 -> 续步推演
    const headerTicket = req?.headers?.['x-action-ticket'];
    const rawHeaderTicket = Array.isArray(headerTicket) ? headerTicket[0] : headerTicket;
    const rawTicket =
      (typeof rawHeaderTicket === 'string' && rawHeaderTicket.trim()
        ? rawHeaderTicket.trim()
        : undefined) ||
      (typeof body.actionTicket === 'string' && body.actionTicket.trim()
        ? body.actionTicket.trim()
        : undefined);

    const effectiveArgs: Record<string, any> =
      (req as any)?.normalizedHitlArgs !== undefined
        ? (req as any).normalizedHitlArgs
        : await normalizeHitlSubmissionArgs({
            incomingArgs: body.args,
            existingNormalizedArgs: pendingTool.args,
            toolName: pendingTool.toolName,
            parametersSchema: toolManifest?.parameters,
            actionTicketService: deps.actionTicketService,
            rawTicket,
            identity: {
              tenantId: storageCtx.tenantId,
              memberId: storageCtx.memberId,
              taskId,
              toolCallId: body.toolCallId,
              toolName: pendingTool.toolName,
            },
            runIdentityPreVerify: true,
          });

    if (deps.actionTicketService) {
      deps.actionTicketService.preVerifyTicket(rawTicket, {
        tenantId: storageCtx.tenantId,
        memberId: storageCtx.memberId,
        taskId,
        toolCallId: body.toolCallId,
        toolName: pendingTool.toolName,
        args: effectiveArgs,
      });
    }

    if (!deps.serverToolRegistry) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'ServerToolRegistry is required to execute approved HITL tool',
      );
    }

    // 先同步置位 RUNNING 与 inFlightHitlToolIds 互斥标记，防止 await 窗口内被并发批准或 /client-tools 覆盖回 WAITING_APPROVAL
    record.data = record.data || {};
    const prevInFlightHitl: string[] = Array.isArray(record.data.inFlightHitlToolIds)
      ? record.data.inFlightHitlToolIds
      : [];
    record.data.inFlightHitlToolIds = Array.from(new Set([...prevInFlightHitl, body.toolCallId]));
    deps.taskRegistry?.setTaskStatus(taskId, TaskStatus.RUNNING);
    record.status = TaskStatus.RUNNING;
    deps.runAbortManager?.resumeTimeout(
      taskId,
      record?.data?.initialRequestBody?.stepTimeoutMs ?? 60_000,
    );

    try {
      await deps.persistTaskTransition(
        storageCtx,
        taskId,
        [TaskStatus.WAITING_APPROVAL],
        TaskStatus.RUNNING,
        { currentStep },
        { syncRegistry: false, ignoreNotFoundOrConflict: true },
      );
    } catch (transitionErr) {
      record.data.inFlightHitlToolIds = record.data.inFlightHitlToolIds.filter(
        (id: string) => id !== body.toolCallId,
      );
      deps.taskRegistry?.setTaskStatus(taskId, TaskStatus.WAITING_APPROVAL);
      record.status = TaskStatus.WAITING_APPROVAL;
      deps.runAbortManager?.pauseTimeout(taskId);
      throw transitionErr;
    }

    const liveContext = await deps.resolveLiveExecutionContext(context, () => record, req);
    const effectiveBody = record?.data?.body || record?.data?.initialRequestBody || {};
    const stepIndex = Math.max(0, currentStep - 1);
    const baseToolCtx = buildToolExecutionContext(
      liveContext,
      effectiveBody,
      record?.data?.locale || 'zh-CN',
      taskId,
      stepIndex,
    );

    const execCtx = {
      ...baseToolCtx,
      toolCallId: body.toolCallId,
      actionTicket: rawTicket,
      abortSignal: deps.runAbortManager?.getSignal(taskId),
      extra: {
        ...(baseToolCtx.extra || {}),
        rawContext: liveContext,
      },
    };

    let result: any;
    try {
      if (
        toolManifest?.parameters &&
        typeof deps.serverToolRegistry.executePreValidatedTool === 'function'
      ) {
        result = await deps.serverToolRegistry.executePreValidatedTool(
          pendingTool.toolName,
          effectiveArgs,
          execCtx,
          TRUSTED_PRE_VALIDATED_TOOL_TOKEN,
        );
      } else {
        result = await deps.serverToolRegistry.executeTool(
          pendingTool.toolName,
          effectiveArgs,
          execCtx,
        );
      }
    } catch (execErr: any) {
      if (execErr?.code === ErrorCode.AI_TOOL_VALIDATION_FAILED) {
        try {
          await deps.persistTaskTransition(
            storageCtx,
            taskId,
            [TaskStatus.RUNNING],
            TaskStatus.WAITING_APPROVAL,
            { currentStep },
            { syncRegistry: false, ignoreNotFoundOrConflict: true },
          );
        } catch {}
        deps.taskRegistry?.setTaskStatus(taskId, TaskStatus.WAITING_APPROVAL);
        record.status = TaskStatus.WAITING_APPROVAL;
        deps.runAbortManager?.pauseTimeout(taskId);
        throw execErr;
      }
      const normalized = normalizeProviderError(execErr, record?.data?.locale || 'zh-CN');
      const failedToolResult = {
        toolCallId: body.toolCallId,
        toolName: pendingTool.toolName,
        args: effectiveArgs,
        result: normalized,
        terminal: Boolean(toolManifest?.terminal),
        isWriteOperation: Boolean(toolManifest?.isWriteOperation),
        isError: true,
        succeeded: false,
      };
      record.data.stepServerResults = record.data.stepServerResults || [];
      record.data.stepServerResults.push(failedToolResult);
      try {
        await deps.finalizeTaskLifecycle(taskId, record, {
          status: TaskStatus.FAILED,
          exitReason: 'error',
          stepResult: {
            step: currentStep,
            finishReason: 'tool-calls',
            toolResults: [failedToolResult],
          },
          error: normalized,
        });
      } catch (finalizeErr: any) {
        deps.logger.warn(
          `[handleHitlDecision] finalizeTaskLifecycle failed for ${taskId}: ${finalizeErr?.message || finalizeErr}`,
        );
      }
      throw execErr;
    } finally {
      if (Array.isArray(record?.data?.inFlightHitlToolIds)) {
        record.data.inFlightHitlToolIds = record.data.inFlightHitlToolIds.filter(
          (id: string) => id !== body.toolCallId,
        );
      }
    }

    syncHitlResultToMessages(record?.data?.messages, body.toolCallId, effectiveArgs, result);
    deps.appendGatewayEvent(
      taskId,
      `a:${JSON.stringify({
        toolCallId: body.toolCallId,
        toolName: pendingTool.toolName,
        result,
      })}`,
    );

    record.data.pendingTools = pendingTools.filter((pt: any) => pt?.toolCallId !== body.toolCallId);
    record.data.stepServerResults = record.data.stepServerResults || [];
    record.data.stepServerResults.push({
      toolCallId: body.toolCallId,
      toolName: pendingTool.toolName,
      args: effectiveArgs,
      result,
      terminal: Boolean(toolManifest?.terminal),
      isWriteOperation: Boolean(toolManifest?.isWriteOperation),
      isError: false,
      succeeded: true,
    });
    await deps.aiAuditService?.recordBestEffort(storageCtx, {
      tenantId: storageCtx.tenantId,
      traceId: taskId,
      sessionId: record?.data?.effectiveSessionId,
      taskRunId: taskId,
      eventType: 'hitl_approved',
      toolName: pendingTool.toolName,
      executionMode: toolManifest?.executionMode,
      inputSnapshot: effectiveArgs,
      outputSnapshot: result,
      outcome: 'SUCCESS',
    });
    record.data.receivedHitlResults = record.data.receivedHitlResults || {};
    record.data.receivedHitlResults[body.toolCallId] = {
      toolCallId: body.toolCallId,
      toolName: pendingTool.toolName,
      args: effectiveArgs,
      result,
      succeeded: true,
    };

    await deps.persistAssistantProgress(taskId, record);

    if (deps.taskStorage) {
      await deps.persistTaskCheckpoint(
        storageCtx,
        taskId,
        {
          stepIndex: currentStep,
          toolCallId: body.toolCallId,
          toolName: pendingTool.toolName,
          args: effectiveArgs,
          result,
          status: 'success',
          timestamp: Date.now(),
        },
        deps.buildRecoveryContext(record, taskId),
      );
    }

    const expectedHitlIds = deps.collectExpectedHitlToolIds(record?.data);
    const expectedClientIds = deps.collectExpectedClientToolIds(record?.data);
    const receivedHitlMap = record?.data?.receivedHitlResults || {};
    const receivedClientMap = record?.data?.receivedClientResults || {};

    const allHitlDone = expectedHitlIds.every((id: string) =>
      Object.prototype.hasOwnProperty.call(receivedHitlMap, id),
    );
    const allClientDone = expectedClientIds.every((id: string) =>
      Object.prototype.hasOwnProperty.call(receivedClientMap, id),
    );
    const joined = !deps.hasPendingHitlTools(record?.data) && allHitlDone && allClientDone;

    let responseStatus: TaskStatus = TaskStatus.RUNNING;
    let effectiveJoined = joined;
    if (joined && !record?.data?.stepContinued) {
      record.data.lifecycleFinalized = false;
      const clientList = expectedClientIds.map((id: string) => receivedClientMap[id]);
      void deps.advanceLoopOrTerminate(taskId, record, liveContext, effectiveBody, {
        server: record.data.stepServerResults,
        client: clientList,
      }).catch((loopErr: any) => {
        deps.logger.error(
          `[handleHitlDecision] advanceLoopOrTerminate failed for ${taskId}: ${loopErr?.message || loopErr}`,
        );
      });
    } else if (!joined) {
      const pendingStatus =
        !deps.hasPendingHitlTools(record?.data) && allHitlDone && !allClientDone
          ? TaskStatus.WAITING_INPUT
          : TaskStatus.WAITING_APPROVAL;
      responseStatus = pendingStatus;
      // 当步内 HITL 已全数完成且正等待同一步客户端结果时，将含最新 HITL 产出的 stepServerResults 写入聚合器
      if (pendingStatus === TaskStatus.WAITING_INPUT && deps.aggregation) {
        if (!deps.aggregation.getState(taskId)) {
          deps.aggregation.initTask(taskId, true);
        }
        const aggRefresh = deps.aggregation.completeServerToolsAndJoin(
          taskId,
          record.data.stepServerResults,
        );
        if (aggRefresh.joined && !aggRefresh.cancelled && !record?.data?.stepContinued) {
          record.data.lifecycleFinalized = false;
          void deps.advanceLoopOrTerminate(
            taskId,
            record,
            liveContext,
            effectiveBody,
            aggRefresh.aggregatedResults,
          ).catch((loopErr: any) => {
            deps.logger.error(
              `[handleHitlDecision] advanceLoopOrTerminate failed for ${taskId}: ${loopErr?.message || loopErr}`,
            );
          });
          responseStatus = TaskStatus.RUNNING;
          effectiveJoined = true;
        }
      }
      if (responseStatus !== TaskStatus.RUNNING) {
        deps.runAbortManager?.pauseTimeout(taskId);
        await deps.persistTaskTransition(
          storageCtx,
          taskId,
          [TaskStatus.RUNNING],
          pendingStatus,
          {
            currentStep,
            recoveryContext: deps.buildRecoveryContext(record, taskId),
          },
          { syncRegistry: false, ignoreNotFoundOrConflict: true },
        );
        deps.taskRegistry?.setTaskStatus(taskId, pendingStatus);
        record.status = pendingStatus;
      }
    }

    return {
      code: ErrorCode.SUCCESS,
      data: {
        taskId,
        toolCallId: body.toolCallId,
        decision: 'approve',
        status: responseStatus,
        joined: effectiveJoined,
        result,
      },
      message: 'Success',
    };
  }
