import type { Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { jsonSchema } from 'ai';
import {
  BusinessException,
  DEFAULT_ATTACHMENT_TOKEN_BUDGET,
  ErrorCode,
  MAX_ATTACHMENTS_PER_MESSAGE,
  formatLanguageSystemPrompt,
  formatViewportSystemPrompt,
  newAiSessionId,
  normalizeLocaleCode,
  type AiStorageRequestContext,
} from '@supertoolmarket/ai-agent-core';
import type { SkillRouterService, ActivatedSkillSummary } from '../../skills/skill-router.service';
import type { ServerToolRegistry } from '../../tools/server-tool.registry';
import type { ToolMarketplaceService } from '../../tools/tool-marketplace.service';
import type { ToolSearchService } from '../../tools/tool-search.service';
import type { McpClientService } from '../../mcp/mcp-client.service';
import type { UserMemoryService } from '../../memory/user-memory.service';
import type { HybridSearchService } from '../../knowledge/hybrid-search.service';
import type { PromptGuardService } from '../../security/prompt-guard';
import type { ContextCompressorService } from '../../runtime/context-compressor';
import type { ModelCapabilityRegistryService } from '../../services/model-capability-registry.service';
import type { AiAuditService } from '../../audit/ai-audit.service';
import type { AiModelModuleOptions } from '../../tokens/ai-model.tokens';
import { estimateAttachmentTokens } from '../../services/attachment-parser.service';
import {
  applyDeferredCapabilityLoading,
  extractLoadedModulesFromMessages,
  type McpToolMeta,
} from './gateway-capability-modules';
import {
  estimateRequestInputTokens,
  normalizeToolsForAiSdk,
  type AiAgentChatContext,
  type AiAgentModelFactory,
} from './gateway-protocol.utils';

export interface AssembleChatContextParams {
  body: any;
  res: Response;
  req?: Request;
  taskId: string;
  context: AiAgentChatContext;
  storageCtxForChat: AiStorageRequestContext;
  taskRef: { record?: any };
  modelFactory?: AiAgentModelFactory;
  modelOptions?: AiModelModuleOptions;
  serverToolRegistry?: ServerToolRegistry;
  toolMarketplaceService?: ToolMarketplaceService;
  mcpClientService?: McpClientService;
  toolSearchService?: ToolSearchService;
  userMemoryService?: UserMemoryService;
  promptGuard?: PromptGuardService;
  skillRouter?: SkillRouterService;
  hybridSearchService?: HybridSearchService;
  contextCompressor?: ContextCompressorService;
  capabilityRegistry?: ModelCapabilityRegistryService;
  aiAuditService?: AiAuditService;
  logger: Logger;
  initialLoadedModules?: string[];
  onModulesLoaded?: (keys: string[]) => void;
  resolveLivePermissions?: () => Promise<string[] | undefined>;
  buildMergedTools: (
    context: AiAgentChatContext,
    body: any,
    locale: string,
    getTaskRecord: () => any,
    req?: Request,
    taskId?: string,
  ) => Record<string, any> | undefined;
  applyMarketplaceToolFilter: (
    tools: Record<string, any>,
    context: AiAgentChatContext,
  ) => Promise<Record<string, any> | undefined>;
  applyToolSearchIfEnabled: (
    tools: Record<string, any> | undefined,
    messages: any,
    body: any,
  ) => Promise<Record<string, any> | undefined>;
}

export interface AssembledChatContext {
  modelId: string;
  effectiveProviderId?: string;
  locale: string;
  tools: Record<string, any> | undefined;
  clientTools: Record<string, any>;
  serverToolsCount: number;
  composedSystemPrompt: string;
  effectiveMaxTokens?: number;
  preparedMessages: any[] | undefined;
  preparedPrompt: string | undefined;
  hasAttachmentImages: boolean;
  explicitSessionId?: string;
  effectiveSessionId: string;
  latestUserText: string;
  activeSkillsForStream: ActivatedSkillSummary[];
  kbCitationsForStream: any[];
  kbSearchErrorForStream: string | null;
  loadedModules: Set<string>;
  mcpToolsMeta?: McpToolMeta[];
}

/**
 * 校验并提取附件多模态内容（图象 / 文本），验证数量与单次 Token 上限
 */
function validateAndProcessAttachments(
  incomingAttachments: any[],
  promptGuard?: PromptGuardService,
): {
  attachmentImageParts: Array<{ type: 'image'; image: string }>;
  attachmentDocBlocks: string[];
  attachmentRawDocTexts: string[];
} {
  if (incomingAttachments.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `单条消息最多附加 ${MAX_ATTACHMENTS_PER_MESSAGE} 个文件（当前 ${incomingAttachments.length} 个）`,
    );
  }

  const attachmentRawDocTexts: string[] = [];
  const attachmentDocBlocks: string[] = [];
  const attachmentImageParts: Array<{ type: 'image'; image: string }> = [];
  let totalAttachmentDocTokens = 0;

  for (const att of incomingAttachments) {
    if (att?.kind === 'image' && typeof att?.dataUrl === 'string' && att.dataUrl.startsWith('data:image/')) {
      attachmentImageParts.push({ type: 'image', image: att.dataUrl });
    } else if (att?.kind === 'document' && typeof att?.extractedText === 'string' && att.extractedText.trim()) {
      const rawDoc = att.extractedText.trim();
      const docTokens = estimateAttachmentTokens(rawDoc);
      totalAttachmentDocTokens += docTokens;
      if (totalAttachmentDocTokens > DEFAULT_ATTACHMENT_TOKEN_BUDGET * 2) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_VALIDATION_FAILED,
          `附件文本总估算 Token (${totalAttachmentDocTokens}) 超出网关单次安全上限 (${DEFAULT_ATTACHMENT_TOKEN_BUDGET * 2})`,
        );
      }
      attachmentRawDocTexts.push(rawDoc);
      const safeName = String(att.name || 'document').replace(/[\r\n<>"]/g, '');
      const wrappedBlock = promptGuard
        ? promptGuard.wrapUntrustedContent(rawDoc, 'tool_output', {
            source: `attachment:${safeName}`,
          })
        : `<tool_output source="attachment:${safeName}">\n${rawDoc}\n</tool_output>`;
      attachmentDocBlocks.push(wrappedBlock);
    }
  }

  return { attachmentImageParts, attachmentDocBlocks, attachmentRawDocTexts };
}

/**
 * 融合附件至消息历史或单次 Prompt，并提取最新用户文本与 Session ID
 */
function prepareMessagesAndPrompt(
  body: any,
  attachmentDocBlocks: string[],
  attachmentImageParts: Array<{ type: 'image'; image: string }>,
): {
  preparedMessages: any[] | undefined;
  preparedPrompt: string | undefined;
  hasAttachmentImages: boolean;
  explicitSessionId?: string;
  effectiveSessionId: string;
  latestUserText: string;
} {
  let preparedMessages = Array.isArray(body?.messages) && body.messages.length > 0
    ? body.messages.map((m: any) => ({ ...m }))
    : undefined;
  const preparedRawPrompt = preparedMessages ? undefined : (body?.prompt || 'Hello');
  let preparedPrompt = preparedRawPrompt;
  const hasAttachmentImages = attachmentImageParts.length > 0;

  const rawSessionId = body?.threadId || body?.sessionId;
  const explicitSessionId =
    typeof rawSessionId === 'string' && rawSessionId.trim() && rawSessionId.trim() !== 'default'
      ? rawSessionId.trim()
      : undefined;
  const effectiveSessionId = explicitSessionId || newAiSessionId();

  if (attachmentDocBlocks.length > 0) {
    const fusedDocText = attachmentDocBlocks.join('\n\n');
    if (preparedMessages) {
      for (let i = preparedMessages.length - 1; i >= 0; i--) {
        if (preparedMessages[i]?.role === 'user') {
          const target = preparedMessages[i];
          const existingParts = Array.isArray(target.content)
            ? [...target.content]
            : [{ type: 'text', text: String(target.content || '') }];
          preparedMessages[i] = {
            ...target,
            content: [...existingParts, { type: 'text', text: fusedDocText }],
          };
          break;
        }
      }
    } else if (preparedPrompt) {
      preparedPrompt = `${preparedPrompt}\n\n${fusedDocText}`;
    }
  }

  if (hasAttachmentImages) {
    if (preparedMessages) {
      for (let i = preparedMessages.length - 1; i >= 0; i--) {
        if (preparedMessages[i]?.role === 'user') {
          const target = preparedMessages[i];
          const existingParts = Array.isArray(target.content)
            ? [...target.content]
            : [{ type: 'text', text: String(target.content || '') }];
          preparedMessages[i] = {
            ...target,
            content: [...existingParts, ...attachmentImageParts],
          };
          break;
        }
      }
    } else {
      preparedMessages = [
        {
          role: 'user',
          content: [
            ...(preparedPrompt ? [{ type: 'text', text: preparedPrompt }] : []),
            ...attachmentImageParts,
          ],
        },
      ];
      preparedPrompt = undefined;
    }
  }

  const latestUserMsg = Array.isArray(body?.messages)
    ? [...body.messages].reverse().find((m: any) => m?.role === 'user')
    : undefined;

  const latestUserText =
    typeof latestUserMsg?.content === 'string'
      ? latestUserMsg.content
      : Array.isArray(latestUserMsg?.content)
      ? latestUserMsg.content
          .filter((p: any) => p?.type === 'text' && typeof p.text === 'string')
          .map((p: any) => p.text)
          .join('\n')
      : typeof body?.prompt === 'string'
      ? body.prompt
      : '';

  return {
    preparedMessages,
    preparedPrompt,
    hasAttachmentImages,
    explicitSessionId,
    effectiveSessionId,
    latestUserText,
  };
}

/**
 * 校验输入 Prompt 注入风险并异步记入审计流水
 */
function checkPromptInjection(
  promptGuard: PromptGuardService | undefined,
  latestUserText: string,
  attachmentRawDocTexts: string[],
  aiAuditService: AiAuditService | undefined,
  storageCtxForChat: AiStorageRequestContext,
  taskId: string,
  effectiveSessionId: string,
  logger: Logger,
): void {
  if (!promptGuard) return;
  const combinedInspectionText = [latestUserText, ...attachmentRawDocTexts]
    .filter((s) => Boolean(s && s.trim()))
    .join('\n\n');
  if (combinedInspectionText) {
    const guardResult = promptGuard.inspectInput(combinedInspectionText);
    if (!guardResult.allowed) {
      void aiAuditService
        ?.recordBestEffort(storageCtxForChat, {
          tenantId: storageCtxForChat.tenantId,
          traceId: taskId,
          sessionId: effectiveSessionId,
          taskRunId: taskId,
          actorMemberId: storageCtxForChat.memberId,
          actorAccountId: storageCtxForChat.accountId,
          eventType: 'prompt_injection_blocked',
          inputSnapshot: { matches: guardResult.matches },
          outcome: 'BLOCKED',
          errorCode: ErrorCode.AI_PROMPT_INJECTION_BLOCKED,
          errorMessage: guardResult.reason || 'Prompt injection blocked',
        })
        .catch((err: any) => logger.warn(`Audit record failed: ${err?.message || err}`));
      throw new BusinessException(
        ErrorCode.AI_PROMPT_INJECTION_BLOCKED,
        guardResult.reason || 'Prompt injection or jailbreak attempt detected and blocked',
        { matches: guardResult.matches },
      );
    }
  }
}

/**
 * 格式化通用基础系统提示词
 */
function formatBaseSystemPromptParts(
  body: any,
  locale: string,
  promptGuard?: PromptGuardService,
): string[] {
  const parts: string[] = [];
  if (body?.system || body?.systemPrompt) {
    parts.push(String(body.system || body.systemPrompt));
  }
  if (body?.viewport) {
    parts.push(
      formatViewportSystemPrompt(body.viewport, locale, body.viewportOptions),
    );
  }
  parts.push(formatLanguageSystemPrompt(locale));
  if (promptGuard) {
    parts.push(promptGuard.buildSecurityBoundaryPrompt(locale));
  }
  if (body?.regenerate?.disableWriteTools === true) {
    parts.push(
      '【系统硬约束·重新生成防重锁】当前请求为历史回答的重新生成模式，前序回合中已执行的写操作工具已物理落库生效。严禁再次尝试调用任何写操作工具，仅基于已有上下文与结果重新组织自然语言阐述。',
    );
  }
  return parts;
}

/**
 * 校验模型结构化输出、估算 Token 预算并执行上下文压缩与能力窗口校验
 */
function compressAndValidateCapability(params: {
  preparedMessages: any[] | undefined;
  preparedPrompt: string | undefined;
  composedSystemPrompt: string;
  tools: Record<string, any> | undefined;
  body: any;
  modelId: string;
  effectiveProviderId?: string;
  contextCompressor?: ContextCompressorService;
  capabilityRegistry?: ModelCapabilityRegistryService;
  hasAttachmentImages: boolean;
}): { preparedMessages: any[] | undefined; effectiveMaxTokens?: number } {
  let { preparedMessages } = params;
  const {
    preparedPrompt,
    composedSystemPrompt,
    tools,
    body,
    modelId,
    effectiveProviderId,
    contextCompressor,
    capabilityRegistry,
    hasAttachmentImages,
  } = params;

  if (preparedMessages && contextCompressor) {
    const compressedPreCheck = contextCompressor.compressMessages({
      messages: preparedMessages,
      modelId,
      providerId: effectiveProviderId,
      systemPrompt: composedSystemPrompt,
      tools,
    });
    preparedMessages = compressedPreCheck.messages;
  }

  let effectiveMaxTokens: number | undefined;
  if (capabilityRegistry) {
    const hasVision =
      hasAttachmentImages ||
      (Array.isArray(preparedMessages) &&
        preparedMessages.some((m: any) => {
          if (Array.isArray(m?.content)) {
            return m.content.some((c: any) => c?.type === 'image' || c?.type === 'image_url');
          }
          return false;
        }));
    const hasTools = Boolean(tools && Object.keys(tools).length > 0);
    const hasStructuredOutput = Boolean(body?.response_format || body?.structuredOutput);

    if (body?.response_format) {
      const rfType = typeof body.response_format === 'object' ? body.response_format.type : body.response_format;
      if (rfType !== 'json_object' && rfType !== 'json_schema') {
        throw new BusinessException(
          ErrorCode.MODEL_CAPABILITY_MISMATCH,
          `Unsupported response_format: ${JSON.stringify(body.response_format)}. Supported types are 'json_object' and 'json_schema'.`,
        );
      }
    }

    const estimatedTokens = estimateRequestInputTokens({
      messages: preparedMessages,
      prompt: preparedPrompt,
      systemPrompt: composedSystemPrompt,
      tools,
      baseEstimatedTokens: body?.estimatedTokens,
    });

    const maxOutputTokensBudget = typeof body?.maxOutputTokensBudget === 'number'
      ? body.maxOutputTokensBudget
      : typeof body?.maxTokens === 'number'
      ? body.maxTokens
      : undefined;

    const capResult = capabilityRegistry.validateTaskCapability(
      modelId,
      {
        requiresVision: hasVision,
        requiresToolCalling: hasTools,
        requiresStructuredOutput: hasStructuredOutput,
        estimatedTokens,
        maxOutputTokensBudget,
      },
      effectiveProviderId,
    );
    effectiveMaxTokens = capResult.effectiveMaxTokens;
  }

  return { preparedMessages, effectiveMaxTokens };
}

/**
 * 组装 handleChat 所需的请求前序上下文：
 * 模型元信息解析 -> 工具集/MCP/搜索过滤 -> 系统提示词与记忆注入 -> 多模态附件融合
 * -> PromptGuard 防注入安检 -> M20 技能路由 -> M19 知识库检索 -> 上下文压缩 -> 能力窗口校验。
 * 当未启用异步扩展服务时保持同步返回，确保首 tick 即完成任务注册与响应事件绑定。
 */
export function assembleChatRequestContext(
  params: AssembleChatContextParams,
): AssembledChatContext | Promise<AssembledChatContext> {
  const {
    body,
    req,
    taskId,
    context,
    storageCtxForChat,
    taskRef,
    modelFactory,
    modelOptions,
    serverToolRegistry,
    toolMarketplaceService,
    mcpClientService,
    toolSearchService,
    userMemoryService,
    promptGuard,
    skillRouter,
    hybridSearchService,
    contextCompressor,
    capabilityRegistry,
    aiAuditService,
    logger,
    buildMergedTools,
  } = params;

  const defaultModelId =
    modelOptions?.defaultModelId ||
    (modelFactory as any)?.options?.defaultModelId ||
    'deepseek-chat';
  const modelId = body?.modelId || body?.model || defaultModelId;
  const effectiveProviderId: string | undefined = body?.providerId;

  const rawLocale =
    body?.locale ||
    (req?.headers?.['accept-language'] as string) ||
    undefined;
  const locale = normalizeLocaleCode(rawLocale);

  serverToolRegistry?.assertNoClientToolConflicts(body?.tools);
  const activeReq = req || context?.req;
  let tools = buildMergedTools(context, body, locale, () => taskRef.record, activeReq, taskId);
  const clientTools = normalizeToolsForAiSdk(body?.tools) || {};
  const loadedModules = new Set<string>([
    ...(params.initialLoadedModules || []),
    ...extractLoadedModulesFromMessages(body?.messages),
  ]);

  const baseSystemPromptParts = formatBaseSystemPromptParts(body, locale, promptGuard);

  const incomingAttachments = Array.isArray(body?.attachments) ? body.attachments : [];
  const { attachmentImageParts, attachmentDocBlocks, attachmentRawDocTexts } =
    validateAndProcessAttachments(incomingAttachments, promptGuard);

  const {
    preparedMessages: initMessages,
    preparedPrompt,
    hasAttachmentImages,
    explicitSessionId,
    effectiveSessionId,
    latestUserText,
  } = prepareMessagesAndPrompt(body, attachmentDocBlocks, attachmentImageParts);

  checkPromptInjection(
    promptGuard,
    latestUserText,
    attachmentRawDocTexts,
    aiAuditService,
    storageCtxForChat,
    taskId,
    effectiveSessionId,
    logger,
  );

  const hasAsyncModelMeta = typeof (modelFactory as any)?.resolveModelMeta === 'function';
  const hasAsyncMcp = Boolean(
    mcpClientService &&
      storageCtxForChat?.tenantId &&
      body?.mcp?.enabled !== false &&
      body?.regenerate?.disableWriteTools !== true,
  );
  const hasAsyncMemory = Boolean(
    userMemoryService &&
      storageCtxForChat?.tenantId &&
      storageCtxForChat?.memberId &&
      storageCtxForChat.memberId.toLowerCase() !== 'anonymous',
  );
  const hasAsyncSkill = Boolean(skillRouter && storageCtxForChat?.tenantId);
  const hasAsyncKb = Boolean(
    hybridSearchService &&
      storageCtxForChat?.tenantId &&
      (Boolean(body?.knowledgeBase?.enabled) ||
        (Array.isArray(body?.kbCategoryIds) && body.kbCategoryIds.length > 0)),
  );

  const needsAsync =
    hasAsyncModelMeta ||
    Boolean(toolMarketplaceService) ||
    hasAsyncMcp ||
    Boolean(toolSearchService) ||
    hasAsyncMemory ||
    hasAsyncSkill ||
    hasAsyncKb;

  if (!needsAsync) {
    const deferredSync = applyDeferredCapabilityLoading({
      tools,
      serverToolRegistry,
      loadedModules,
      onModulesLoaded: params.onModulesLoaded,
      resolveLivePermissions:
        params.resolveLivePermissions ?? (async () => context?.permissions),
      locale,
    });
    tools = deferredSync.tools;
    const syncPromptParts = [...baseSystemPromptParts];
    if (deferredSync.catalogPrompt) {
      syncPromptParts.push(deferredSync.catalogPrompt);
    }
    const composedSystemPrompt = syncPromptParts.join('\n\n');
    const serverToolsCount = tools
      ? Object.values(tools).filter((t: any) => typeof t?.execute === 'function' || t?.executor === 'server').length
      : 0;
    const { preparedMessages, effectiveMaxTokens } = compressAndValidateCapability({
      preparedMessages: initMessages,
      preparedPrompt,
      composedSystemPrompt,
      tools,
      body,
      modelId,
      effectiveProviderId,
      contextCompressor,
      capabilityRegistry,
      hasAttachmentImages,
    });

    return {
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
      activeSkillsForStream: [],
      kbCitationsForStream: [],
      kbSearchErrorForStream: null,
      loadedModules,
    };
  }

  return enrichChatRequestContextAsync({
    params,
    modelId,
    effectiveProviderId,
    locale,
    tools,
    clientTools,
    loadedModules,
    baseSystemPromptParts,
    initMessages,
    preparedPrompt,
    hasAttachmentImages,
    explicitSessionId,
    effectiveSessionId,
    latestUserText,
    activeReq,
  });
}

interface AsyncEnrichmentContext {
  params: AssembleChatContextParams;
  modelId: string;
  effectiveProviderId?: string;
  locale: string;
  tools: Record<string, any> | undefined;
  clientTools: Record<string, any>;
  loadedModules: Set<string>;
  baseSystemPromptParts: string[];
  initMessages: any[] | undefined;
  preparedPrompt: string | undefined;
  hasAttachmentImages: boolean;
  explicitSessionId?: string;
  effectiveSessionId: string;
  latestUserText: string;
  activeReq?: Request;
}

async function enrichChatRequestContextAsync(
  ctx: AsyncEnrichmentContext,
): Promise<AssembledChatContext> {
  const {
    params,
    locale,
    clientTools,
    loadedModules,
    baseSystemPromptParts,
    initMessages,
    hasAttachmentImages,
    explicitSessionId,
    effectiveSessionId,
    latestUserText,
    activeReq,
  } = ctx;

  let { modelId, effectiveProviderId, tools, preparedPrompt } = ctx;
  let preparedMessages = initMessages;

  const {
    body,
    res,
    taskId,
    context,
    storageCtxForChat,
    modelFactory,
    serverToolRegistry,
    toolMarketplaceService,
    mcpClientService,
    toolSearchService,
    userMemoryService,
    skillRouter,
    hybridSearchService,
    contextCompressor,
    capabilityRegistry,
    aiAuditService,
    logger,
    applyMarketplaceToolFilter,
    applyToolSearchIfEnabled,
  } = params;

  if (typeof (modelFactory as any)?.resolveModelMeta === 'function') {
    const resolvedMeta = await (modelFactory as any).resolveModelMeta(body, context);
    modelId = resolvedMeta.modelId || modelId;
    effectiveProviderId = resolvedMeta.providerId ?? effectiveProviderId;
  }

  if (toolMarketplaceService && tools) {
    tools = await applyMarketplaceToolFilter(tools, context);
  }

  let mcpToolsMeta: McpToolMeta[] = [];
  if (
    mcpClientService &&
    storageCtxForChat?.tenantId &&
    body?.mcp?.enabled !== false &&
    body?.regenerate?.disableWriteTools !== true
  ) {
    try {
      const mcpTools = await mcpClientService.discoverTools(storageCtxForChat);
      if (mcpTools.length > 0) {
        mcpToolsMeta = mcpTools.map((m: any) => ({
          namespacedName: m.namespacedName,
          serverKey: m.serverKey || String(m.namespacedName || '').split('__')[0] || 'external',
          description: m.description,
        }));
        tools = tools || {};
        for (const mcpTool of mcpTools) {
          if (!tools[mcpTool.namespacedName]) {
            tools[mcpTool.namespacedName] = {
              description: mcpTool.description,
              inputSchema: jsonSchema(mcpTool.inputSchema),
              parameters: jsonSchema(mcpTool.inputSchema),
              executor: 'server',
              execute: async (args: Record<string, unknown>) => {
                const result = await mcpClientService.callTool(
                  storageCtxForChat,
                  mcpTool.namespacedName,
                  args,
                );
                if (result?.__mcpElicitation && res && !res.writableEnded) {
                  res.write(
                    `8:${JSON.stringify([{ type: 'mcp_elicitation', payload: result.__mcpElicitation }])}\n`,
                  );
                } else if (result?.__mcpOAuthRequired && res && !res.writableEnded) {
                  res.write(
                    `8:${JSON.stringify([{ type: 'mcp_oauth_required', payload: result.__mcpOAuthRequired }])}\n`,
                  );
                }
                return result;
              },
            };
          }
        }
      }
    } catch (err: any) {
      logger.warn(`[AiAgentGateway] MCP tool discovery skipped: ${err?.message || err}`);
    }
  }

  let activeSkillsForStream: ActivatedSkillSummary[] = [];
  let skillBoundKbCategoryIds: string[] = [];
  let skillInstructionBlock = '';
  if (skillRouter && storageCtxForChat?.tenantId && latestUserText) {
    try {
      const normalizedRoleCodes = Array.isArray((context as any)?.roleCodes)
        ? (context as any).roleCodes
        : typeof (context as any)?.role === 'string'
        ? [(context as any).role]
        : Array.isArray((activeReq as any)?.user?.roles)
        ? (activeReq as any).user.roles
            .map((r: any) => (typeof r === 'string' ? r : r?.code))
            .filter(Boolean)
        : undefined;
      const skillPlan = await skillRouter.routeForTurn({
        ctx: storageCtxForChat,
        userText: latestUserText,
        sessionId: explicitSessionId,
        sessionOverrides:
          body?.skillOverrides && typeof body.skillOverrides === 'object'
            ? body.skillOverrides
            : undefined,
        explicitSkillIds: Array.isArray(body?.explicitSkillIds)
          ? body.explicitSkillIds
          : undefined,
        roleCodes: normalizedRoleCodes,
        isSuperAdmin: Boolean(
          (context as any)?.isSuperAdmin ||
            (context as any)?.isPlatformOperator ||
            (activeReq as any)?.user?.isSuperAdmin ||
            (activeReq as any)?.user?.isPlatformOperator,
        ),
      });
      if (skillPlan?.excludedToolNames && skillPlan.excludedToolNames.length > 0 && tools) {
        const filteredTools = { ...tools };
        for (const excludedName of skillPlan.excludedToolNames) {
          delete filteredTools[excludedName];
        }
        tools = filteredTools;
      }
      if (skillPlan?.instructionBlock) {
        skillInstructionBlock = skillPlan.instructionBlock;
      }
      if (skillPlan?.boundKbCategoryIds && skillPlan.boundKbCategoryIds.length > 0) {
        skillBoundKbCategoryIds = skillPlan.boundKbCategoryIds;
      }
      if (skillPlan?.activatedSkills && skillPlan.activatedSkills.length > 0) {
        activeSkillsForStream = skillPlan.activatedSkills;
        // Pre-warm capability modules only for explicit or mandatory skills (not passive keyword matches)
        if (serverToolRegistry && Array.isArray(skillPlan.resolvedSkills)) {
          const explicitWarmKeys: string[] = [];
          for (const activated of skillPlan.activatedSkills) {
            if (activated.reason !== 'explicit' && activated.reason !== 'mandatory') {
              continue;
            }
            const resolved = skillPlan.resolvedSkills.find((s) => s.id === activated.id);
            if (!resolved) continue;
            for (const reqTool of resolved.requiredTools || []) {
              const modKey = serverToolRegistry.getToolModuleKey(reqTool);
              if (modKey && !loadedModules.has(modKey)) {
                loadedModules.add(modKey);
                explicitWarmKeys.push(modKey);
              }
            }
          }
          if (explicitWarmKeys.length > 0) {
            params.onModulesLoaded?.(explicitWarmKeys);
          }
        }
        await aiAuditService?.recordBestEffort(storageCtxForChat, {
          tenantId: storageCtxForChat.tenantId,
          traceId: taskId,
          sessionId: effectiveSessionId,
          taskRunId: taskId,
          actorMemberId: storageCtxForChat.memberId,
          actorAccountId: storageCtxForChat.accountId,
          eventType: 'skill_activated',
          outputSnapshot: { skills: skillPlan.activatedSkills },
          outcome: 'SUCCESS',
        });
      }
    } catch (skillErr: any) {
      logger.warn(`[AiAgentGateway] Skill routing failed: ${skillErr?.message || skillErr}`);
    }
  }

  const deferredRes = applyDeferredCapabilityLoading({
    tools,
    serverToolRegistry,
    loadedModules,
    onModulesLoaded: params.onModulesLoaded,
    toolSearchService,
    resolveLivePermissions:
      params.resolveLivePermissions ?? (async () => context?.permissions),
    mcpToolsMeta,
    locale,
  });
  tools = deferredRes.tools;

  if (toolSearchService) {
    tools = await applyToolSearchIfEnabled(tools, body?.messages, body);
  }

  const serverToolsCount = tools
    ? Object.values(tools).filter((t: any) => typeof t?.execute === 'function' || t?.executor === 'server').length
    : 0;

  const systemPromptParts = [...baseSystemPromptParts];

  if (typeof serverToolRegistry?.getPromptFragmentsForPermissions === 'function') {
    const domainFragments = serverToolRegistry.getPromptFragmentsForPermissions(
      context?.permissions,
      deferredRes.hasDeferredModules ? { loadedModules } : undefined,
    );
    if (domainFragments.length > 0) {
      systemPromptParts.push(
        `【已装载业务模块能力指引】\n${domainFragments.map((f) => f.content).join('\n\n')}`,
      );
    }
  }

  if (deferredRes.catalogPrompt) {
    systemPromptParts.push(deferredRes.catalogPrompt);
  }

  if (
    userMemoryService &&
    storageCtxForChat?.tenantId &&
    storageCtxForChat?.memberId &&
    storageCtxForChat.memberId.toLowerCase() !== 'anonymous'
  ) {
    try {
      const memoryPromptBlock = await userMemoryService.buildMemoryPromptBlock(
        storageCtxForChat,
        locale,
      );
      if (memoryPromptBlock) {
        systemPromptParts.push(memoryPromptBlock);
      }
    } catch (memErr: any) {
      logger.warn(
        `[AiAgentGateway] Failed to build long-term memory block: ${memErr?.message || memErr}`,
      );
    }
  }

  let composedSystemPrompt = systemPromptParts.join('\n\n');
  if (skillInstructionBlock) {
    composedSystemPrompt = `${composedSystemPrompt}\n\n${skillInstructionBlock}`;
  }

  let kbCitationsForStream: any[] = [];
  let kbSearchErrorForStream: string | null = null;
  const kbEnabled =
    Boolean(body?.knowledgeBase?.enabled) ||
    (Array.isArray(body?.kbCategoryIds) && body.kbCategoryIds.length > 0) ||
    skillBoundKbCategoryIds.length > 0;
  if (
    kbEnabled &&
    hybridSearchService &&
    latestUserText &&
    storageCtxForChat?.tenantId
  ) {
    try {
      const reqKbCategoryIds = Array.isArray(body?.knowledgeBase?.categoryIds)
        ? body.knowledgeBase.categoryIds
        : Array.isArray(body?.kbCategoryIds)
        ? body.kbCategoryIds
        : undefined;
      const mergedKbCategoryIds = Array.from(
        new Set([...(reqKbCategoryIds || []), ...skillBoundKbCategoryIds]),
      );
      const kbCategoryIds = mergedKbCategoryIds.length > 0 ? mergedKbCategoryIds : undefined;
      const kbRes = await hybridSearchService.search(storageCtxForChat, {
        query: latestUserText,
        categoryIds: kbCategoryIds,
        topK: typeof body?.knowledgeBase?.topK === 'number' ? body.knowledgeBase.topK : undefined,
      });
      if (kbRes.grounded && kbRes.citations.length > 0) {
        kbCitationsForStream = kbRes.citations;
      }
      const kbPromptBlock = hybridSearchService.buildKnowledgePromptBlock(kbRes, {
        strictGrounded: Boolean(body?.knowledgeBase?.strictGrounded),
      });
      if (kbPromptBlock) {
        if (!preparedMessages) {
          preparedMessages = [
            {
              role: 'user',
              content: [
                { type: 'text', text: String(preparedPrompt || latestUserText) },
                { type: 'text', text: kbPromptBlock },
              ],
            },
          ];
        } else {
          for (let i = preparedMessages.length - 1; i >= 0; i--) {
            if (preparedMessages[i]?.role === 'user') {
              const target = preparedMessages[i];
              const existingParts = Array.isArray(target.content)
                ? [...target.content]
                : [{ type: 'text', text: String(target.content || '') }];
              preparedMessages[i] = {
                ...target,
                content: [...existingParts, { type: 'text', text: kbPromptBlock }],
              };
              break;
            }
          }
        }
      }
    } catch (kbErr: any) {
      const errMsg = kbErr?.message || String(kbErr);
      kbSearchErrorForStream = errMsg;
      logger.error(
        `[AiAgentGateway] Knowledge base hybrid search failed: ${errMsg}`,
        kbErr?.stack,
      );
      composedSystemPrompt = `${composedSystemPrompt}\n\n【系统提示】本次企业知识库检索执行异常（${errMsg}），未获取到知识库内容。请如实告知用户知识库检索服务异常，切勿将检索失败误报为“知识库中无相关制度”。`;
    }
  }

  const { preparedMessages: finalMessages, effectiveMaxTokens } = compressAndValidateCapability({
    preparedMessages,
    preparedPrompt,
    composedSystemPrompt,
    tools,
    body,
    modelId,
    effectiveProviderId,
    contextCompressor,
    capabilityRegistry,
    hasAttachmentImages,
  });

  if (
    userMemoryService &&
    latestUserText &&
    storageCtxForChat?.tenantId &&
    storageCtxForChat?.memberId &&
    storageCtxForChat.memberId.toLowerCase() !== 'anonymous'
  ) {
    void userMemoryService
      .extractAndSaveFromTurn(storageCtxForChat, {
        sessionId: effectiveSessionId,
        userText: latestUserText,
      })
      .catch((memErr: any) => {
        logger.warn(
          `[AiAgentGateway] Async long-term memory extraction failed: ${memErr?.message || memErr}`,
        );
      });
  }

  return {
    modelId,
    effectiveProviderId,
    locale,
    tools,
    clientTools,
    serverToolsCount,
    composedSystemPrompt,
    effectiveMaxTokens,
    preparedMessages: finalMessages,
    preparedPrompt,
    hasAttachmentImages,
    explicitSessionId,
    effectiveSessionId,
    latestUserText,
    activeSkillsForStream,
    kbCitationsForStream,
    kbSearchErrorForStream,
    loadedModules,
    mcpToolsMeta: mcpToolsMeta.length > 0 ? mcpToolsMeta : undefined,
  };
}
