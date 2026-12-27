import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  generateText,
  InvalidToolInputError,
  NoSuchToolError,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type ToolCallRepairFunction,
  type ToolSet,
} from 'ai';
import { normalizeV7Usage } from '../utils/ai-sdk-bridge';

type RepairedToolCall = NonNullable<Awaited<ReturnType<ToolCallRepairFunction<ToolSet>>>>;
import {
  BusinessException,
  ErrorCode,
  ExecutionMode,
  type ToolExecutionContext,
} from '@supertoolmarket/ai-agent-core';
import { RobustJsonParser } from '../parsers/robust-json.parser';
import { ModelCapabilityRegistryService } from '../services/model-capability-registry.service';
import { ActionTicketService } from '../security/action-ticket.service';
import {
  ServerToolRegistry,
  TRUSTED_PRE_VALIDATED_TOOL_TOKEN,
} from '../tools/server-tool.registry';
import {
  analyzeAndBuildZodExecutionSpec,
  formatZodErrorDiagnostics,
  getSinglePassAdapter,
  isAiSdkSchema,
  isZodSchema,
  type JSONSchema7,
  type SchemaValidationDiagnostic,
  type SinglePassZodAdapter,
  type ZodExecutionSpec,
} from '../utils/json-schema-validator';
import { awaitWithAbort, createAbortError, isAbortLikeError } from '../utils/abort-helpers';
import { estimateRequestInputTokens } from '../utils/token-estimator';
import { createUnknownUsageRecord, isStepUsageComplete } from '../utils/usage-accounting';

const MAX_REPAIR_ATTEMPTS_HARD_CAP = 3;
const DEFAULT_MAX_REPAIR_ATTEMPTS = 2;
const DEFAULT_REPAIR_MAX_TOKENS = 1024;
const MAX_HISTORY_MESSAGES = 6;
const MAX_HISTORY_CHARS = 6000;
const MAX_FAILED_ARGS_CHARS = 4000;

const TOOL_REPAIR_SYSTEM_PROMPT = [
  'You are a strict JSON & tool-call argument repair assistant.',
  'Given an allowed tool list, parameter JSON Schemas, recent context, the failed tool call, and validation diagnostics:',
  '1. Return ONLY a single valid JSON object matching: { "toolName": "<allowed_tool_name>", "arguments": { ... } }.',
  '2. toolName MUST be chosen strictly from the provided allowed tool names.',
  '3. Fix every missing required field, wrong type, enum/range mismatch, or semantic validation violation.',
  '4. Do NOT wrap output in markdown code fences or explanatory prose.',
].join('\n');

export interface ToolRepairAttemptEvent {
  toolCallId: string;
  originalToolName: string;
  resolvedToolName?: string;
  stage: 'deterministic' | 'model_reflection';
  attempt: number;
  success: boolean;
  stages?: string[];
  reason?: string;
}

export interface ToolCallRepairGatewayOptions {
  /** Model instance used for Stage-2 reflection repair */
  model?: LanguageModel;
  /** 模型标识，用于在每次反思前结合能力注册表重算真实上下文与剩余输出预算 */
  modelId?: string;
  providerId?: string;
  /** 最大模型反思次数：默认 2，0 表示仅保留 Stage-1 确定性修复；服务端硬上限 3 */
  maxModelRepairAttempts?: number;
  /** 单次反思最大输出 Token 预算（默认 1024） */
  repairMaxTokens?: number;
  /** 请求取消信号 */
  abortSignal?: AbortSignal;
  /** 反思轮次 Token 消耗即时上报回调（遵循未知用量语义，绝不伪造为 0） */
  onRepairUsage?: (usage: LanguageModelUsage, meta: { toolName: string; attempt: number }) => void;
  /** 可观测生命周期事件回调 */
  onRepairAttempt?: (event: ToolRepairAttemptEvent) => void;
  /** 内部测试注入钩子：仅用于单测验证写槽后异常中止时的隔离清理 */
  onAfterSlotCommitted?: (event: { toolCallId: string; toolName: string }) => void;
}

/**
 * M07 工具执行自愈网关
 * - Stage 1（Zero-Token）：白名单唯一工具名纠偏 + RobustJsonParser 清洗纠偏 + 无副作用结构/语义完整预检
 * - Stage 2（Bounded LLM Reflection）：严格隔离当次请求 tools 白名单、每轮重算完整输入与剩余预算、
 *   SinglePassZodAdapter 一次性交接保单次 .transform()、穿透 AbortSignal 与精确 Usage 记账
 */
@Injectable()
export class ToolExecutionGateway {
  private readonly logger = new Logger(ToolExecutionGateway.name);

  constructor(
    @Inject(RobustJsonParser)
    private readonly robustJsonParser: RobustJsonParser,
    @Optional()
    @Inject(ServerToolRegistry)
    private readonly serverToolRegistry?: ServerToolRegistry,
    @Optional()
    @Inject(ModelCapabilityRegistryService)
    private readonly capabilityRegistry?: ModelCapabilityRegistryService,
    @Optional()
    @Inject(ActionTicketService)
    private readonly actionTicketService?: ActionTicketService,
  ) {}

  /**
   * Build a repairToolCall handler compatible with AI SDK v7.
   */
  createAiSdkToolCallRepair<TOOLS extends ToolSet = ToolSet>(
    options: ToolCallRepairGatewayOptions = {},
  ): ToolCallRepairFunction<TOOLS> {
    const repairMaxTokens =
      typeof options.repairMaxTokens === 'number' && options.repairMaxTokens > 0
        ? options.repairMaxTokens
        : DEFAULT_REPAIR_MAX_TOKENS;
    const effectiveMaxAttempts = clampRepairAttempts(options.maxModelRepairAttempts);

    return async ({ instructions: _reqInstructions, messages, toolCall, tools, inputSchema, error }) => {
      if (options.abortSignal?.aborted) {
        throw createAbortError(options.abortSignal.reason);
      }

      const safeTools = (tools || {}) as Record<string, any>;
      const allowedNames = Object.keys(safeTools);
      const isAllowed = (name: string) =>
        Boolean(name) && Object.prototype.hasOwnProperty.call(safeTools, name);

      // Clear stale handoff slots from other unresolved tool calls before entering repair
      this.clearToolAdapters(safeTools, toolCall.toolCallId, true);

      const zodSpecCache = new Map<string, ZodExecutionSpec<any>>();
      const resolveJsonSchemaForTool = async (name: string): Promise<JSONSchema7> => {
        try {
          return (await inputSchema({ toolName: name })) as JSONSchema7;
        } catch {
          const p = safeTools[name]?.inputSchema ?? safeTools[name]?.parameters;
          return isAiSdkSchema(p) ? p.jsonSchema : {};
        }
      };

      const buildPreValidateOptions = async (targetName: string) => {
        const params = safeTools[targetName]?.inputSchema ?? safeTools[targetName]?.parameters;
        const wireSchema = safeTools[targetName]?.wireSchema;
        const singlePassAdapter = getSinglePassAdapter(params);
        let zodSpec: ZodExecutionSpec<any> | undefined;
        if (!singlePassAdapter && isZodSchema(params)) {
          zodSpec = zodSpecCache.get(targetName);
          if (!zodSpec) {
            zodSpec = analyzeAndBuildZodExecutionSpec(params, wireSchema);
            zodSpecCache.set(targetName, zodSpec);
          }
        }
        return {
          toolCallId: toolCall.toolCallId,
          aiSdkSchema: params,
          zodSpec,
          jsonSchema: zodSpec?.wireJsonSchema ?? (await resolveJsonSchemaForTool(targetName)),
        };
      };

      try {
        // ======================= Stage 1: Zero-Token deterministic repair =======================
        let stage1Diagnostics: SchemaValidationDiagnostic[] = [];
        let resolvedName: string | undefined;

        if (NoSuchToolError.isInstance(error)) {
          const uniqueMatch = resolveUniqueCanonicalToolName(toolCall.toolName, allowedNames);
          if (uniqueMatch) {
            resolvedName = uniqueMatch;
          } else {
            stage1Diagnostics = [
              {
                path: 'toolName',
                message: `Unknown tool "${toolCall.toolName}". Must pick exactly one from allowed tools: [${allowedNames.join(', ')}].`,
                code: 'no_such_tool',
              },
            ];
          }
        } else if (isAllowed(toolCall.toolName)) {
          resolvedName = toolCall.toolName;
        }

        const rawToolInput = toolCall.input;

        if (resolvedName && isAllowed(resolvedName)) {
          const preOpts = await buildPreValidateOptions(resolvedName);
          const stage1Res = await awaitWithAbort(
            this.robustJsonParser.preValidateStructural(rawToolInput, preOpts),
            options.abortSignal,
          );

          if (stage1Res.ok) {
            return this.commitRepairedToolCall({
              toolCall,
              resolvedName,
              stage: 'deterministic',
              attempt: 0,
              preValidateRes: stage1Res,
              options,
            });
          }

          stage1Diagnostics = stage1Res.diagnostics;
          options.onRepairAttempt?.({
            toolCallId: toolCall.toolCallId,
            originalToolName: toolCall.toolName,
            resolvedToolName: resolvedName,
            stage: 'deterministic',
            attempt: 0,
            success: false,
            stages: stage1Res.stages,
            reason: formatDiagnosticsInline(stage1Diagnostics),
          });
        } else if (stage1Diagnostics.length > 0) {
          options.onRepairAttempt?.({
            toolCallId: toolCall.toolCallId,
            originalToolName: toolCall.toolName,
            stage: 'deterministic',
            attempt: 0,
            success: false,
            reason: formatDiagnosticsInline(stage1Diagnostics),
          });
        }

        // ======================= Stage 2: Bounded LLM reflection loop =======================
        if (
          effectiveMaxAttempts <= 0 ||
          !options.model ||
          typeof (options.model as any).doGenerate !== 'function' ||
          allowedNames.length === 0
        ) {
          return null;
        }

        const focusToolNames =
          InvalidToolInputError.isInstance(error) && isAllowed(toolCall.toolName)
            ? [toolCall.toolName]
            : allowedNames;

        const toolSchemaSummary = await Promise.all(
          focusToolNames.map(async (name) => ({
            toolName: name,
            description: safeTools[name]?.description || '',
            parameters: await resolveJsonSchemaForTool(name),
          })),
        );
        const serializedSchemas = JSON.stringify(toolSchemaSummary);

        const truncatedHistory = truncateRecentMessages(messages, MAX_HISTORY_MESSAGES, MAX_HISTORY_CHARS);
        const truncatedRawArgs = truncateText(
          typeof rawToolInput === 'string' ? rawToolInput : JSON.stringify(rawToolInput),
          MAX_FAILED_ARGS_CHARS,
        );

        const initialIssueSummary = formatToolFailurePrompt(error, stage1Diagnostics);
        const repairConversation: ModelMessage[] = [
          {
            role: 'user',
            content: [
              truncatedHistory ? `Recent conversation summary:\n${truncatedHistory}\n` : '',
              `Allowed tools (${focusToolNames.join(', ')}):\n${serializedSchemas}`,
              `\nFailed tool call:\n- toolName: ${toolCall.toolName}\n- rawArguments: ${truncatedRawArgs}`,
              `\nValidation error details:\n${initialIssueSummary}`,
              '\nPlease return ONLY JSON: {"toolName":"...","arguments":{...}}',
            ]
              .filter(Boolean)
              .join('\n'),
          },
        ];

        for (let attempt = 1; attempt <= effectiveMaxAttempts; attempt += 1) {
          if (options.abortSignal?.aborted) {
            throw createAbortError(options.abortSignal.reason);
          }

          // Recompute input and remaining output budget before each reflection round
          const budget = this.computeReflectionRoundBudget({
            modelId: options.modelId,
            providerId: options.providerId,
            systemPrompt: TOOL_REPAIR_SYSTEM_PROMPT,
            messages: repairConversation,
            schemaText: serializedSchemas,
            requestedMaxTokens: repairMaxTokens,
          });

          if (!budget.allowed && repairConversation.length > 1) {
            // Retain the initial compact prompt and latest diagnostic when trimming
            const compactMsgs: ModelMessage[] = [
              repairConversation[0],
              repairConversation[repairConversation.length - 1],
            ];
            repairConversation.splice(0, repairConversation.length, ...compactMsgs);
          }

          const finalBudget = budget.allowed
            ? budget
            : this.computeReflectionRoundBudget({
                modelId: options.modelId,
                providerId: options.providerId,
                systemPrompt: TOOL_REPAIR_SYSTEM_PROMPT,
                messages: [
                  {
                    role: 'user',
                    content: `Allowed: ${serializedSchemas}\nFailed ${toolCall.toolName}(${truncateText(truncatedRawArgs, 800)})\nErrors: ${truncateText(initialIssueSummary, 1000)}\nReturn ONLY JSON: {"toolName":"...","arguments":{...}}`,
                  },
                ],
                schemaText: serializedSchemas,
                requestedMaxTokens: repairMaxTokens,
                replaceMessagesOut: repairConversation,
              });

          if (!finalBudget.allowed) {
            options.onRepairAttempt?.({
              toolCallId: toolCall.toolCallId,
              originalToolName: toolCall.toolName,
              stage: 'model_reflection',
              attempt,
              success: false,
              reason: 'context_budget_exceeded',
            });
            return null;
          }

          let genResult: any;
          try {
            genResult = await generateText({
              model: options.model,
              instructions: TOOL_REPAIR_SYSTEM_PROMPT,
              messages: repairConversation,
              maxOutputTokens: finalBudget.maxTokens,
              abortSignal: options.abortSignal,
            });
          } catch (genErr: any) {
            const errUsage = normalizeV7Usage(genErr?.usage);
            options.onRepairUsage?.(
              errUsage && isStepUsageComplete(errUsage)
                ? (errUsage as any)
                : (createUnknownUsageRecord() as any),
              {
                toolName: toolCall.toolName,
                attempt,
              },
            );
            const isAbort = isAbortLikeError(genErr) || Boolean(options.abortSignal?.aborted);
            options.onRepairAttempt?.({
              toolCallId: toolCall.toolCallId,
              originalToolName: toolCall.toolName,
              stage: 'model_reflection',
              attempt,
              success: false,
              reason: isAbort ? 'aborted' : (genErr instanceof Error ? genErr.message : String(genErr)),
            });
            if (isAbort) {
              throw genErr;
            }
            return null;
          }

          const normGenUsage = normalizeV7Usage(genResult?.usage);
          if (normGenUsage && isStepUsageComplete(normGenUsage)) {
            options.onRepairUsage?.(normGenUsage as any, { toolName: toolCall.toolName, attempt });
          } else {
            options.onRepairUsage?.(createUnknownUsageRecord() as any, {
              toolName: toolCall.toolName,
              attempt,
            });
          }

          if (options.abortSignal?.aborted) {
            throw createAbortError(options.abortSignal.reason);
          }

          const genText = genResult.text;
          const proposalParse = this.robustJsonParser.parseJson(genText, {
            expectType: 'object',
          });
          if (!proposalParse.ok || !proposalParse.value || typeof proposalParse.value !== 'object' || Array.isArray(proposalParse.value)) {
            repairConversation.push(
              { role: 'assistant', content: truncateText(genText, 1200) },
              {
                role: 'user',
                content: `Repair response was not a valid JSON object (${proposalParse.errorMessage || 'syntax error'}). Return ONLY JSON: {"toolName":"...","arguments":{...}}.`,
              },
            );
            options.onRepairAttempt?.({
              toolCallId: toolCall.toolCallId,
              originalToolName: toolCall.toolName,
              stage: 'model_reflection',
              attempt,
              success: false,
              reason: 'invalid_repair_json',
            });
            continue;
          }

          const proposal = proposalParse.value as Record<string, unknown>;
          const proposedNameRaw =
            typeof proposal.toolName === 'string' && proposal.toolName.trim()
              ? proposal.toolName.trim()
              : isAllowed(toolCall.toolName)
                ? toolCall.toolName
                : '';

          // 严格白名单拦截：绝不允许修复模型越权选择 allowedNames 之外的全局工具
          if (!isAllowed(proposedNameRaw)) {
            const feedback = `Tool "${proposedNameRaw}" is NOT allowed. You MUST choose one of: [${allowedNames.join(', ')}].`;
            repairConversation.push(
              { role: 'assistant', content: truncateText(genText, 1200) },
              { role: 'user', content: feedback },
            );
            options.onRepairAttempt?.({
              toolCallId: toolCall.toolCallId,
              originalToolName: toolCall.toolName,
              resolvedToolName: proposedNameRaw,
              stage: 'model_reflection',
              attempt,
              success: false,
              reason: 'tool_outside_whitelist',
            });
            continue;
          }

          const hasArgsEnvelope =
            Object.prototype.hasOwnProperty.call(proposal, 'arguments') ||
            Object.prototype.hasOwnProperty.call(proposal, 'args');
          const proposedArgs = Object.prototype.hasOwnProperty.call(proposal, 'arguments')
            ? proposal.arguments
            : Object.prototype.hasOwnProperty.call(proposal, 'args')
              ? proposal.args
              : proposal;

          if (!hasArgsEnvelope && isAllowed(toolCall.toolName) && 'toolName' in proposal) {
            // 如果有 toolName 但完全漏写 arguments/args 键，提示重新构造
            const feedback = 'Missing "arguments" object field. Return ONLY {"toolName":"...","arguments":{...}}.';
            repairConversation.push(
              { role: 'assistant', content: truncateText(genText, 1200) },
              { role: 'user', content: feedback },
            );
            options.onRepairAttempt?.({
              toolCallId: toolCall.toolCallId,
              originalToolName: toolCall.toolName,
              resolvedToolName: proposedNameRaw,
              stage: 'model_reflection',
              attempt,
              success: false,
              reason: 'missing_arguments_envelope',
            });
            continue;
          }

          const checkRes = await awaitWithAbort(
            this.robustJsonParser.preValidateStructural(
              proposedArgs,
              await buildPreValidateOptions(proposedNameRaw),
            ),
            options.abortSignal,
          );

          if (checkRes.ok) {
            return this.commitRepairedToolCall({
              toolCall,
              resolvedName: proposedNameRaw,
              stage: 'model_reflection',
              attempt,
              preValidateRes: checkRes,
              options,
            });
          }

          const issueText = formatDiagnosticsInline(checkRes.diagnostics);
          repairConversation.push(
            { role: 'assistant', content: truncateText(genText, 1200) },
            {
              role: 'user',
              content: `Proposed arguments for "${proposedNameRaw}" still failed validation:\n${issueText}\nFix ALL issues and return ONLY JSON: {"toolName":"${proposedNameRaw}","arguments":{...}}.`,
            },
          );
          options.onRepairAttempt?.({
            toolCallId: toolCall.toolCallId,
            originalToolName: toolCall.toolName,
            resolvedToolName: proposedNameRaw,
            stage: 'model_reflection',
            attempt,
            success: false,
            stages: checkRes.stages,
            reason: issueText,
          });
        }

        return null;
      } catch (err: any) {
        this.clearToolAdapters(safeTools, toolCall.toolCallId, false);
        throw err;
      }
    };
  }

  /**
   * 编程式服务端工具直调自愈网关入口：
   * - 经 Stage-1 / 可选 Stage-2 校验修复后，统一保障 .transform() 仅执行 1 次；
   * - 通过 ServerToolRegistry.executePreValidatedTool 跳过重复输入解析，并保留完整动态鉴权、HITL 门禁与 outputSchema 强校验。
   */
  async executeTool<TOutput = any>(
    name: string,
    rawArgs: unknown,
    ctx: ToolExecutionContext,
    repairOptions: Omit<ToolCallRepairGatewayOptions, 'onAfterSlotCommitted'> = {},
  ): Promise<TOutput> {
    if (!this.serverToolRegistry) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_NOT_FOUND,
        `ServerToolRegistry is unavailable; cannot execute tool [${name}].`,
      );
    }

    const tool = this.serverToolRegistry.getTool(name);
    if (!tool) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_NOT_FOUND,
        `Server tool [${name}] not found.`,
      );
    }

    // 前置安全与模式检查：无权 / 人工排他 / HITL 阻断直接拦截，绝不先消耗反思 Token
    if (!ctx?.userId || !ctx?.tenantId) {
      throw new BusinessException(ErrorCode.UNAUTHORIZED, 'Authentication required to execute server tool');
    }
    const perms = new Set(ctx.permissions || []);
    if (tool.requiredOpCode && !perms.has('*') && !perms.has(tool.requiredOpCode)) {
      throw new BusinessException(ErrorCode.AI_PERMISSION_DENIED, `Permission denied for tool: ${tool.name}`);
    }
    if (tool.executionMode === ExecutionMode.HUMAN_ONLY) {
      throw new BusinessException(
        ErrorCode.AI_HUMAN_ONLY_ACTION,
        `Tool [${tool.name}] is human-only and cannot be executed by AI.`,
        {
          hardGate: true,
          toolName: tool.name,
          toolLabel: tool.label,
          executionMode: ExecutionMode.HUMAN_ONLY,
          manualActionGuide: `操作「${tool.label}」属于高危或合规排他动作，严禁 AI 代签或代执行，仅限人工在业务界面手动完成。`,
        },
      );
    }
    if (tool.executionMode === ExecutionMode.HITL_CONFIRM) {
      if (!ctx.actionTicket) {
        throw new BusinessException(
          ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
          `Tool [${tool.name}] requires human-in-the-loop confirmation (valid actionTicket) before execution.`,
          {
            hardGate: true,
            toolName: tool.name,
            toolLabel: tool.label,
            executionMode: ExecutionMode.HITL_CONFIRM,
          },
        );
      }
      const memberId = ctx.extra?.rawContext?.user?.membershipId || ctx.userId;
      this.actionTicketService?.preVerifyTicketWithoutArgs(ctx.actionTicket, {
        tenantId: ctx.tenantId,
        memberId,
        taskId: ctx.taskId || '',
        toolCallId: ctx.toolCallId || '',
        toolName: tool.name,
      });
    }

    if (repairOptions.abortSignal?.aborted) {
      throw createAbortError(repairOptions.abortSignal.reason);
    }

    const zodSpec = analyzeAndBuildZodExecutionSpec(tool.parameters, tool.wireSchema);
    // 对已绑定 argsHash 的 HITL_CONFIRM 工具严禁走 Stage-2 模型参数修改自愈，避免无意义 Token 消耗与篡改票据签名
    const maxAttempts =
      tool.executionMode === ExecutionMode.HITL_CONFIRM
        ? 0
        : clampRepairAttempts(repairOptions.maxModelRepairAttempts);
    const repairMaxTokens =
      typeof repairOptions.repairMaxTokens === 'number' && repairOptions.repairMaxTokens > 0
        ? repairOptions.repairMaxTokens
        : DEFAULT_REPAIR_MAX_TOKENS;

    // 情况 A/B/preprocess(先过 wire)/C 统一单次转换解析辅助
    const tryValidateSinglePass = async (
      candidateRaw: unknown,
    ): Promise<{ ok: true; validated: any } | { ok: false; diagnostics: SchemaValidationDiagnostic[] }> => {
      const preRes = await awaitWithAbort(
        this.robustJsonParser.preValidateStructural(candidateRaw, { zodSpec }),
        repairOptions.abortSignal,
      );
      if (!preRes.ok) {
        return { ok: false, diagnostics: preRes.diagnostics };
      }
      // preValidateStructural 已用 driverSchema(含前置 .refine) 筛查了无效结构；现在运行唯一 1 次 userSchema.safeParseAsync
      const finalParsed = await awaitWithAbort(
        tool.parameters.safeParseAsync(preRes.normalizedRawValue),
        repairOptions.abortSignal,
      );
      if (!finalParsed.success) {
        return { ok: false, diagnostics: formatZodErrorDiagnostics(finalParsed.error) };
      }
      return { ok: true, validated: finalParsed.data };
    };

    let validation = await tryValidateSinglePass(rawArgs);

    if (!validation.ok && maxAttempts > 0 && repairOptions.model && typeof (repairOptions.model as any).doGenerate === 'function') {
      const serializedSchema = JSON.stringify(zodSpec.wireJsonSchema);
      const rawTextPreview = truncateText(
        typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs),
        MAX_FAILED_ARGS_CHARS,
      );
      const reflectionConversation: ModelMessage[] = [
        {
          role: 'user',
          content: `Tool: ${tool.name} (${tool.description})\nJSON Schema:\n${serializedSchema}\nFailed arguments:\n${rawTextPreview}\nValidation errors:\n${formatDiagnosticsInline(validation.diagnostics)}\nReturn ONLY repaired JSON object matching schema.`,
        },
      ];

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const budget = this.computeReflectionRoundBudget({
          modelId: repairOptions.modelId,
          providerId: repairOptions.providerId,
          systemPrompt: 'Return ONLY a valid JSON object matching the provided tool parameter schema.',
          messages: reflectionConversation,
          schemaText: serializedSchema,
          requestedMaxTokens: repairMaxTokens,
        });
        if (!budget.allowed) {
          break;
        }

        let genRes: any;
        try {
          genRes = await generateText({
            model: repairOptions.model,
            instructions: 'Return ONLY a valid JSON object matching the provided tool parameter schema.',
            messages: reflectionConversation,
            maxOutputTokens: budget.maxTokens,
            abortSignal: repairOptions.abortSignal,
          });
        } catch (genErr: any) {
          const errUsage = normalizeV7Usage(genErr?.usage);
          repairOptions.onRepairUsage?.(
            errUsage && isStepUsageComplete(errUsage)
              ? (errUsage as any)
              : (createUnknownUsageRecord() as any),
            { toolName: tool.name, attempt },
          );
          const isAbort = isAbortLikeError(genErr) || Boolean(repairOptions.abortSignal?.aborted);
          repairOptions.onRepairAttempt?.({
            toolCallId: `direct-${Date.now()}`,
            originalToolName: tool.name,
            resolvedToolName: tool.name,
            stage: 'model_reflection',
            attempt,
            success: false,
            reason: isAbort ? 'aborted' : (genErr instanceof Error ? genErr.message : String(genErr)),
          });
          throw genErr;
        }

        const normGenUsage = normalizeV7Usage(genRes?.usage);
        if (normGenUsage && isStepUsageComplete(normGenUsage)) {
          repairOptions.onRepairUsage?.(normGenUsage as any, { toolName: tool.name, attempt });
        } else {
          repairOptions.onRepairUsage?.(createUnknownUsageRecord() as any, {
            toolName: tool.name,
            attempt,
          });
        }

        if (repairOptions.abortSignal?.aborted) {
          throw createAbortError(repairOptions.abortSignal.reason);
        }

        validation = await tryValidateSinglePass(genRes.text);
        if (validation.ok) {
          repairOptions.onRepairAttempt?.({
            toolCallId: `direct-${Date.now()}`,
            originalToolName: tool.name,
            resolvedToolName: tool.name,
            stage: 'model_reflection',
            attempt,
            success: true,
          });
          break;
        }

        reflectionConversation.push(
          { role: 'assistant', content: truncateText(genRes.text, 1200) },
          {
            role: 'user',
            content: `Validation errors:\n${formatDiagnosticsInline(validation.diagnostics)}\nReturn ONLY valid JSON object.`,
          },
        );
      }
    }

    if (!validation.ok) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `Tool [${tool.name}] input validation failed: ${formatDiagnosticsInline(validation.diagnostics)}`,
        {
          toolName: tool.name,
          diagnostics: validation.diagnostics,
        },
      );
    }

    if (repairOptions.abortSignal?.aborted) {
      throw createAbortError(repairOptions.abortSignal.reason);
    }

    if (tool.executionMode === ExecutionMode.HITL_CONFIRM) {
      const memberId = ctx.extra?.rawContext?.user?.membershipId || ctx.userId;
      this.actionTicketService?.preVerifyTicket(ctx.actionTicket, {
        tenantId: ctx.tenantId,
        memberId,
        taskId: ctx.taskId || '',
        toolCallId: ctx.toolCallId || '',
        toolName: tool.name,
        args: validation.validated,
      });
    }

    return await this.serverToolRegistry.executePreValidatedTool(
      tool.name,
      validation.validated,
      ctx,
      TRUSTED_PRE_VALIDATED_TOOL_TOKEN,
    );
  }

  private commitRepairedToolCall(params: {
    toolCall: { toolCallId: string; toolName: string };
    resolvedName: string;
    stage: 'deterministic' | 'model_reflection';
    attempt: number;
    preValidateRes: {
      normalizedRawValue?: unknown;
      stages: any;
      adapter?: SinglePassZodAdapter<any>;
      singlePassSettled?: { success: true; value: any; canonicalKey: string };
    };
    options: ToolCallRepairGatewayOptions;
  }): RepairedToolCall {
    const { toolCall, resolvedName, stage, attempt, preValidateRes, options } = params;
    const repairedCall: RepairedToolCall = {
      type: 'tool-call',
      toolCallId: toolCall.toolCallId,
      toolName: resolvedName,
      input: JSON.stringify(preValidateRes.normalizedRawValue),
    };
    options.onRepairAttempt?.({
      toolCallId: toolCall.toolCallId,
      originalToolName: toolCall.toolName,
      resolvedToolName: resolvedName,
      stage,
      attempt,
      success: true,
      stages: preValidateRes.stages,
    });
    if (options.abortSignal?.aborted) {
      throw createAbortError(options.abortSignal.reason);
    }
    this.finalizeHandoffSlot(
      preValidateRes.adapter,
      preValidateRes.singlePassSettled,
      toolCall.toolCallId,
      resolvedName,
      options.onAfterSlotCommitted,
    );
    return repairedCall;
  }

  private finalizeHandoffSlot(
    adapter: SinglePassZodAdapter<any> | undefined,
    settled: { success: true; value: any; canonicalKey: string } | undefined,
    toolCallId: string,
    resolvedName: string,
    onAfterSlotCommitted?: (event: { toolCallId: string; toolName: string }) => void,
  ): void {
    if (adapter && settled) {
      adapter.commitPendingHandoff(toolCallId, settled.canonicalKey, {
        success: true,
        value: settled.value,
      });
      onAfterSlotCommitted?.({ toolCallId, toolName: resolvedName });
    }
  }

  private clearToolAdapters(
    tools: Record<string, any>,
    toolCallId: string,
    onlyOtherIds: boolean,
  ): void {
    for (const toolDef of Object.values(tools)) {
      const adapter = getSinglePassAdapter(toolDef?.inputSchema ?? toolDef?.parameters);
      if (adapter) {
        if (onlyOtherIds) {
          // 如果属于其他失败未清算旧槽位，通过 preValidateForRepair 自动替代或在全局切入前清理
          adapter.clearPendingHandoff();
        } else {
          adapter.clearPendingHandoff(toolCallId);
        }
      }
    }
  }

  private computeReflectionRoundBudget(params: {
    modelId?: string;
    providerId?: string;
    systemPrompt: string;
    messages: ModelMessage[];
    schemaText: string;
    requestedMaxTokens: number;
    replaceMessagesOut?: ModelMessage[];
  }): { allowed: boolean; maxTokens: number } {
    if (params.replaceMessagesOut) {
      params.replaceMessagesOut.splice(0, params.replaceMessagesOut.length, ...params.messages);
    }
    const estimatedTokens = estimateRequestInputTokens({
      systemPrompt: params.systemPrompt,
      messages: params.messages,
      schemaText: params.schemaText,
    });

    if (this.capabilityRegistry && params.modelId) {
      try {
        const capResult = this.capabilityRegistry.validateTaskCapability(
          params.modelId,
          {
            requiresVision: false,
            requiresToolCalling: false,
            requiresStructuredOutput: false,
            estimatedTokens,
            maxOutputTokensBudget: params.requestedMaxTokens,
          },
          params.providerId,
        );
        return {
          allowed: true,
          maxTokens: Math.min(params.requestedMaxTokens, capResult.effectiveMaxTokens),
        };
      } catch (err: any) {
        this.logger.warn(
          `Tool repair reflection blocked by context budget (${params.modelId}, estimated=${estimatedTokens}): ${err?.message || err}`,
        );
        return { allowed: false, maxTokens: 0 };
      }
    }

    return { allowed: true, maxTokens: params.requestedMaxTokens };
  }
}

export function clampRepairAttempts(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_MAX_REPAIR_ATTEMPTS;
  }
  return Math.min(Math.max(Math.floor(raw), 0), MAX_REPAIR_ATTEMPTS_HARD_CAP);
}

function canonicalizeToolName(rawName: string): string {
  let cleaned = String(rawName || '').trim();
  cleaned = cleaned.replace(/^[`'"]+|[`'"]+$/g, '');
  if (cleaned.toLowerCase().startsWith('functions.')) {
    cleaned = cleaned.slice('functions.'.length);
  }
  return cleaned.replace(/[-_\s]/g, '').toLowerCase();
}

export function resolveUniqueCanonicalToolName(
  requestedName: string,
  allowedNames: string[],
): string | undefined {
  const targetCanonical = canonicalizeToolName(requestedName);
  if (!targetCanonical) return undefined;
  const matches = allowedNames.filter((candidate) => canonicalizeToolName(candidate) === targetCanonical);
  return matches.length === 1 ? matches[0] : undefined;
}

function truncateRecentMessages(
  messages: ModelMessage[] | undefined,
  maxMsgs: number,
  maxTotalChars: number,
): string {
  if (!Array.isArray(messages) || messages.length === 0) return '';
  const slice = messages.slice(-maxMsgs);
  const parts: string[] = [];
  let total = 0;

  for (let i = slice.length - 1; i >= 0; i -= 1) {
    const m = slice[i];
    const role = m?.role || 'user';
    const rawContent =
      typeof m?.content === 'string'
        ? m.content
        : Array.isArray(m?.content)
          ? m.content
              .map((c: any) =>
                c?.type === 'text'
                  ? c.text
                  : c?.type === 'tool-call'
                    ? `[tool-call:${c.toolName}]`
                    : `[${c?.type || 'part'}]`,
              )
              .join(' ')
          : JSON.stringify(m?.content ?? '');
    const line = `[${role}]: ${rawContent.replace(/\s+/g, ' ').trim()}`;
    const remaining = maxTotalChars - total;
    if (remaining <= 0) break;
    const clipped = line.length > remaining ? `${line.slice(0, Math.max(0, remaining - 3))}...` : line;
    parts.unshift(clipped);
    total += clipped.length + 1;
  }

  return parts.join('\n');
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 14))}...(truncated)`;
}

export function formatDiagnosticsInline(diagnostics: SchemaValidationDiagnostic[]): string {
  if (diagnostics.length === 0) return 'Unknown validation failure';
  return diagnostics.map((d) => `[${d.path}]: ${d.message}`).join('; ');
}

export function formatToolFailurePrompt(
  error: NoSuchToolError | InvalidToolInputError,
  diagnostics: SchemaValidationDiagnostic[],
): string {
  if (diagnostics.length > 0) {
    return diagnostics.map((d) => `- [${d.path}]: ${d.message}`).join('\n');
  }
  return error.message;
}
