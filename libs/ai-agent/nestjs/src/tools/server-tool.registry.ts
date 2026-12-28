import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  BusinessException,
  ErrorCode,
  ExecutionMode,
  TOOL_NAME_PATTERN,
  isAiBusinessException,
  isServerTool,
  type AiStorageRequestContext,
  type ServerToolManifest,
  type ToolCompensateHandler,
  type ToolExecutionContext,
} from '@supertoolmarket/ai-agent-core';
import { upgradeAiSdkSchemaWithValidator } from '../utils/json-schema-validator';
import { IdempotencyService } from '../task/idempotency.service';
import { ActionTicketService } from '../security/action-ticket.service';
import { AiAuditService } from '../audit/ai-audit.service';
import { PolicyEngineService } from '../security/policy.engine';

/**
 * 内部凭证：仅限包内网关在已完成唯一一次参数验证与转换后跳过重复输入解析时使用
 */
export const TRUSTED_PRE_VALIDATED_TOOL_TOKEN = Symbol('@supertoolmarket/ai-agent/trusted-pre-validated-tool');

export type CapabilityModuleLoadMode = 'deferred' | 'eager';

export interface CapabilityModuleMetadata {
  key: string;
  name: string;
  summary: string;
  keywords?: string[];
  category?: string;
  loadMode: CapabilityModuleLoadMode;
}

export interface DomainPromptFragment {
  key: string;
  moduleKey?: string;
  requiredPermissions?: string[];
  content: string;
}

/**
 * 服务端原子工具全局单例注册中心
 * 负责工具清单注册、客户端重名冲突拦截、上下文视图裁剪、物理执行二次鉴权及双 Schema 运行时强校验
 */
@Injectable()
export class ServerToolRegistry {
  private readonly tools = new Map<string, ServerToolManifest>();
  private readonly modules = new Map<string, CapabilityModuleMetadata>();
  private readonly toolModuleMap = new Map<string, string>();
  private readonly promptFragments = new Map<string, DomainPromptFragment>();
  private readonly logger = new Logger(ServerToolRegistry.name);

  constructor(
    @Optional()
    @Inject(IdempotencyService)
    private idempotencyService?: IdempotencyService,
    @Optional()
    @Inject(ActionTicketService)
    private actionTicketService?: ActionTicketService,
    @Optional()
    @Inject(AiAuditService)
    private auditService?: AiAuditService,
    @Optional()
    @Inject(PolicyEngineService)
    private policyEngine?: PolicyEngineService,
  ) {}

  /**
   * 供模块装配期注入或绑定同域 IdempotencyService 实例
   */
  setIdempotencyService(service?: IdempotencyService): void {
    if (service) {
      this.idempotencyService = service;
    }
  }

  /**
   * 供模块装配期注入或绑定同域 ActionTicketService 实例
   */
  setActionTicketService(service?: ActionTicketService): void {
    if (service) {
      this.actionTicketService = service;
    }
  }

  /**
   * 供模块装配期注入或绑定同域 AiAuditService 实例
   */
  setAuditService(service?: AiAuditService): void {
    if (service) {
      this.auditService = service;
    }
  }

  /**
   * 供模块装配期注入或绑定同域 PolicyEngineService 实例
   */
  setPolicyEngine(engine?: PolicyEngineService): void {
    if (engine) {
      this.policyEngine = engine;
    }
  }

  /**
   * Register a capability module descriptor for dynamic on-demand loading.
   */
  registerModule(meta: Omit<CapabilityModuleMetadata, 'loadMode'> & { loadMode?: CapabilityModuleLoadMode }): void {
    const key = typeof meta?.key === 'string' ? meta.key.trim() : '';
    if (!key) {
      return;
    }
    this.modules.set(key, {
      ...meta,
      key,
      name: meta.name || key,
      summary: meta.summary || '',
      loadMode: meta.loadMode ?? 'deferred',
    });
  }

  /**
   * Unregister a capability module descriptor and detach tool mappings pointing to it.
   */
  unregisterModule(key: string): boolean {
    const removed = this.modules.delete(key);
    for (const [toolName, modKey] of this.toolModuleMap.entries()) {
      if (modKey === key) {
        this.toolModuleMap.delete(toolName);
      }
    }
    return removed;
  }

  /**
   * Return registered capability module metadata by key.
   */
  getModule(key: string): CapabilityModuleMetadata | undefined {
    return this.modules.get(key);
  }

  /**
   * Return all registered capability module descriptors.
   */
  getAllModules(): CapabilityModuleMetadata[] {
    return Array.from(this.modules.values());
  }

  /**
   * Return whether any registered module uses deferred on-demand loading.
   */
  hasDeferredModules(): boolean {
    for (const mod of this.modules.values()) {
      if (mod.loadMode === 'deferred') {
        return true;
      }
    }
    return false;
  }

  /**
   * Return the capability module key associated with a tool name, if any.
   */
  getToolModuleKey(toolName: string): string | undefined {
    return this.toolModuleMap.get(toolName);
  }

  /**
   * 注册单个服务端原子工具
   */
  registerTool(tool: ServerToolManifest, options?: { moduleKey?: string }): void {
    if (!tool || typeof tool.name !== 'string' || !TOOL_NAME_PATTERN.test(tool.name)) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `[ServerToolRegistry] Invalid tool name: ${String(tool?.name)}`,
      );
    }
    if (!isServerTool(tool)) {
      const invalidName = (tool as { name?: string })?.name ?? 'unknown';
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `[ServerToolRegistry] Tool "${invalidName}" must be a valid ServerToolManifest with an execute function.`,
      );
    }
    if (tool.isWriteOperation === true) {
      if (
        tool.writeProtocol !== 'intra_db_transaction' &&
        tool.writeProtocol !== 'external_idempotent_fencing'
      ) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_VALIDATION_FAILED,
          `[ServerToolRegistry] Write tool "${tool.name}" must specify a valid writeProtocol ('intra_db_transaction' | 'external_idempotent_fencing').`,
        );
      }
      if (typeof tool.reconcile !== 'function') {
        throw new BusinessException(
          ErrorCode.AI_TOOL_VALIDATION_FAILED,
          `[ServerToolRegistry] Write tool "${tool.name}" must provide a reconcile probe function.`,
        );
      }
    }
    if (this.tools.has(tool.name)) {
      this.logger.warn(`Overwriting registered server tool: ${tool.name}`);
    }
    this.tools.set(tool.name, tool);
    if (options?.moduleKey) {
      this.toolModuleMap.set(tool.name, options.moduleKey);
    }
    this.logger.log(`Registered server tool: ${tool.name} (${tool.label})`);
  }

  /**
   * 批量注册服务端原子工具
   */
  registerTools(tools: ServerToolManifest[], options?: { moduleKey?: string }): void {
    for (const tool of tools) {
      this.registerTool(tool, options);
    }
  }

  /**
   * 根据名称读取已注册服务端工具
   */
  getTool(name: string): ServerToolManifest | undefined {
    return this.tools.get(name);
  }

  /**
   * 获取全量已注册服务端工具
   */
  getAllTools(): ServerToolManifest[] {
    return Array.from(this.tools.values());
  }

  /**
   * Unregister a single server tool by name
   */
  unregisterTool(name: string): boolean {
    this.toolModuleMap.delete(name);
    return this.tools.delete(name);
  }

  /**
   * Register a domain prompt fragment contributed by a business plugin
   */
  registerPromptFragment(fragment: DomainPromptFragment): void {
    if (!fragment?.key || typeof fragment.content !== 'string' || !fragment.content.trim()) {
      return;
    }
    this.promptFragments.set(fragment.key, fragment);
  }

  /**
   * Unregister a domain prompt fragment by key
   */
  unregisterPromptFragment(key: string): boolean {
    return this.promptFragments.delete(key);
  }

  /**
   * Return domain prompt fragments visible to the current permission set.
   * When `options.onlyModuleKeys` is provided, returns only fragments belonging to those modules.
   * When `options.loadedModules` is provided, withholds fragments belonging to unloaded deferred modules.
   */
  getPromptFragmentsForPermissions(
    permissions?: string[],
    options?: { loadedModules?: ReadonlySet<string>; onlyModuleKeys?: ReadonlySet<string> },
  ): DomainPromptFragment[] {
    const userPerms = new Set(permissions || []);
    const hasWildcard = userPerms.has('*');
    return Array.from(this.promptFragments.values()).filter((fragment) => {
      if (fragment.requiredPermissions && fragment.requiredPermissions.length > 0) {
        if (!hasWildcard && !fragment.requiredPermissions.some((perm) => userPerms.has(perm))) {
          return false;
        }
      }
      if (options?.onlyModuleKeys) {
        return Boolean(fragment.moduleKey && options.onlyModuleKeys.has(fragment.moduleKey));
      }
      if (options?.loadedModules) {
        if (!fragment.moduleKey) {
          return true;
        }
        const mod = this.modules.get(fragment.moduleKey);
        if (!mod || mod.loadMode === 'eager') {
          return true;
        }
        return options.loadedModules.has(fragment.moduleKey);
      }
      return true;
    });
  }

  /**
   * 清空已注册工具（主要用于单元测试隔离）
   */
  clear(): void {
    this.tools.clear();
    this.modules.clear();
    this.toolModuleMap.clear();
    this.promptFragments.clear();
  }

  /**
   * 跨来源防篡改校验：若客户端请求体携带与服务端重名的工具定义，立即阻断
   */
  assertNoClientToolConflicts(clientTools: Record<string, any> | undefined): void {
    if (!clientTools || typeof clientTools !== 'object') {
      return;
    }
    for (const clientToolName of Object.keys(clientTools)) {
      if (this.tools.has(clientToolName)) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_NAME_CONFLICT,
          `Client tool [${clientToolName}] conflicts with registered server tool. Client tools cannot override server manifests.`,
        );
      }
    }
  }

  /**
   * 按执行上下文裁剪适用工具（第一道安全门禁）
   * 1. 彻底剔除 human_only 仅人工排他工具
   * 2. 按视口 menuCode 匹配裁剪
   * 3. 按用户真实 CASL permissions 与 requiredOpCode 严格比对隐藏无权工具
   */
  getToolsForContext(ctx: ToolExecutionContext): ServerToolManifest[] {
    const userPerms = new Set(ctx?.permissions || []);

    return this.getAllTools().filter((tool) => {
      if (tool.executionMode === ExecutionMode.HUMAN_ONLY) {
        return false;
      }
      if (tool.menuCode && ctx?.menuCode && tool.menuCode !== ctx.menuCode) {
        return false;
      }
      if (tool.requiredOpCode && !userPerms.has('*') && !userPerms.has(tool.requiredOpCode)) {
        return false;
      }
      return true;
    });
  }

  /**
   * 核心执行护栏（第二道安全门禁 + HITL 排他门禁 + 双 Schema 校验 + 异常统一封装）
   * @param skipInputParse 为 true 时表示来自 AI SDK 已完成一次 schema 解析后的入参，避免 .transform() 二次执行失真
   */
  private async runToolWithGuards(
    tool: ServerToolManifest,
    rawArgs: any,
    ctx: ToolExecutionContext,
    skipInputParse: boolean = false,
  ): Promise<any> {
    if (ctx?.abortSignal?.aborted) {
      const abortErr: any =
        ctx.abortSignal.reason instanceof Error
          ? ctx.abortSignal.reason
          : new Error(String(ctx.abortSignal.reason || 'Task execution aborted'));
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    // 第二道安全门禁：执行前动态复核身份与 CASL 操作权限点
    if (!ctx?.userId || !ctx?.tenantId) {
      throw new BusinessException(
        ErrorCode.UNAUTHORIZED,
        'Authentication required to execute server tool',
      );
    }

    const auditCtx: AiStorageRequestContext = {
      tenantId: ctx.tenantId,
      memberId: ctx.extra?.rawContext?.user?.membershipId || ctx.userId,
      accountId: ctx.extra?.rawContext?.user?.accountId,
      isPlatformOperator: Boolean(ctx.extra?.rawContext?.user?.isPlatformOperator),
    };

    const runtimePerms = new Set(ctx.permissions || []);
    if (tool.requiredOpCode && !runtimePerms.has('*') && !runtimePerms.has(tool.requiredOpCode)) {
      await this.auditService?.recordBestEffort(auditCtx, {
        tenantId: auditCtx.tenantId,
        traceId: ctx.taskId || `tool_${Date.now()}`,
        taskRunId: ctx.taskId,
        eventType: 'tool_call_failed',
        toolName: tool.name,
        executionMode: tool.executionMode,
        inputSnapshot: rawArgs,
        outcome: 'BLOCKED',
        errorCode: ErrorCode.AI_PERMISSION_DENIED,
        errorMessage: `Permission denied for tool: ${tool.name}`,
      });
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        `Permission denied for tool: ${tool.name}`,
      );
    }

    // 执行模式排他门禁：禁止 human_only，hitl_confirm 必须凭合法一次性 actionTicket 核验消费方可执行
    if (tool.executionMode === ExecutionMode.HUMAN_ONLY) {
      await this.auditService?.recordBestEffort(auditCtx, {
        tenantId: auditCtx.tenantId,
        traceId: ctx.taskId || `tool_${Date.now()}`,
        taskRunId: ctx.taskId,
        eventType: 'human_only_blocked',
        toolName: tool.name,
        executionMode: tool.executionMode,
        inputSnapshot: rawArgs,
        outcome: 'BLOCKED',
        errorCode: ErrorCode.AI_HUMAN_ONLY_ACTION,
        errorMessage: `Tool [${tool.name}] is human-only and cannot be executed by AI.`,
      });
      throw new BusinessException(
        ErrorCode.AI_HUMAN_ONLY_ACTION,
        `Tool [${tool.name}] is human-only and cannot be executed by AI.`,
        {
          hardGate: true,
          toolName: tool.name,
          toolLabel: tool.label,
          executionMode: ExecutionMode.HUMAN_ONLY,
          manualActionGuide: `操作「${tool.label || tool.name}」属于高危或合规排他动作，严禁 AI 代签或代执行，仅限人工在业务界面手动完成。`,
        },
      );
    }
    let parsedArgs: any = rawArgs;
    if (tool.executionMode === ExecutionMode.HITL_CONFIRM) {
      if (!ctx.actionTicket || !this.actionTicketService) {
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
      if (!skipInputParse) {
        // 先核验票据签名/身份/状态/有效期（步骤 1~6），再执行单次 Schema 归一化解析，最后对齐 argsHash 并核销 Nonce
        this.actionTicketService.preVerifyTicketWithoutArgs(ctx.actionTicket, {
          tenantId: ctx.tenantId,
          memberId,
          taskId: ctx.taskId || '',
          toolCallId: ctx.toolCallId || '',
          toolName: tool.name,
        });
        try {
          parsedArgs = await tool.parameters.parseAsync(rawArgs);
        } catch (err: any) {
          throw new BusinessException(
            ErrorCode.AI_TOOL_VALIDATION_FAILED,
            `Tool [${tool.name}] input validation failed: ${err?.message || String(err)}`,
          );
        }
      }
      this.actionTicketService.verifyAndConsumeTicket(ctx.actionTicket, {
        tenantId: ctx.tenantId,
        memberId,
        taskId: ctx.taskId || '',
        toolCallId: ctx.toolCallId || '',
        toolName: tool.name,
        args: (parsedArgs ?? {}) as Record<string, any>,
      });
    } else if (!skipInputParse) {
      try {
        parsedArgs = await tool.parameters.parseAsync(rawArgs);
      } catch (err: any) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_VALIDATION_FAILED,
          `Tool [${tool.name}] input validation failed: ${err?.message || String(err)}`,
        );
      }
    }

    if (this.policyEngine) {
      try {
        await this.policyEngine.assertAllowed({
          tenantId: ctx.tenantId,
          memberId: auditCtx.memberId,
          toolName: tool.name,
          args: (parsedArgs ?? {}) as Record<string, any>,
          executionMode: tool.executionMode,
          isWriteOperation: tool.isWriteOperation,
        });
      } catch (policyErr: any) {
        await this.auditService?.recordBestEffort(auditCtx, {
          tenantId: auditCtx.tenantId,
          traceId: ctx.taskId || `tool_${Date.now()}`,
          taskRunId: ctx.taskId,
          eventType: 'policy_rule_blocked',
          toolName: tool.name,
          executionMode: tool.executionMode,
          inputSnapshot: parsedArgs ?? rawArgs,
          outcome: 'BLOCKED',
          errorCode: policyErr?.code ?? ErrorCode.AI_POLICY_VIOLATION,
          errorMessage: policyErr?.message || `Policy blocked tool: ${tool.name}`,
        });
        throw policyErr;
      }
    }

    // 执行底层工具回调（写操作统一经过 IdempotencyService 账本准入与双协议包装）
    const startedAt = Date.now();
    let rawResult: any;
    let resolvedIdempotencyKey: string | undefined;
    try {
      this.logger.debug(`Executing server tool [${tool.name}] args: ${JSON.stringify(parsedArgs)}`);
      if (tool.isWriteOperation === true) {
        if (!this.idempotencyService) {
          throw new BusinessException(
            ErrorCode.INTERNAL_ERROR,
            `IdempotencyService is required to execute write tool [${tool.name}]`,
          );
        }
        if (!ctx.taskId) {
          throw new BusinessException(
            ErrorCode.AI_PROTOCOL_VIOLATION,
            `Write tool [${tool.name}] requires taskId in ToolExecutionContext`,
          );
        }
        rawResult = await this.idempotencyService.executeWithIdempotencyLedger(
          auditCtx,
          ctx.taskId,
          ctx.stepIndex ?? 0,
          ctx.callIndex ?? 0,
          tool,
          (parsedArgs ?? {}) as Record<string, any>,
          async (idempotencyKey, tx) => {
            resolvedIdempotencyKey = idempotencyKey;
            return await tool.execute(parsedArgs, {
              ...ctx,
              idempotencyKey,
              tx,
            });
          },
        );
      } else {
        rawResult = await tool.execute(parsedArgs, ctx);
      }
    } catch (err: any) {
      const durationMs = Date.now() - startedAt;
      await this.auditService?.recordBestEffort(auditCtx, {
        tenantId: auditCtx.tenantId,
        traceId: ctx.taskId || `tool_${startedAt}`,
        taskRunId: ctx.taskId,
        eventType: 'tool_call_failed',
        toolName: tool.name,
        executionMode: tool.executionMode,
        idempotencyKey: resolvedIdempotencyKey,
        inputSnapshot: parsedArgs,
        outcome: 'FAILED',
        errorCode: err?.code ?? ErrorCode.AI_TOOL_EXECUTION_FAILED,
        errorMessage: err?.message || String(err),
        durationMs,
      });
      if (isAiBusinessException(err)) {
        throw err;
      }
      this.logger.error(`Tool [${tool.name}] execution failed: ${err?.message || String(err)}`);
      throw new BusinessException(
        ErrorCode.AI_TOOL_EXECUTION_FAILED,
        `Tool [${tool.name}] execution failed: ${err?.message || String(err)}`,
      );
    }

    // 双 Schema 强约束闭环：强制执行 outputSchema.parseAsync 校验
    try {
      const parsedOutput = await tool.outputSchema.parseAsync(rawResult);
      await this.auditService?.recordBestEffort(auditCtx, {
        tenantId: auditCtx.tenantId,
        traceId: ctx.taskId || `tool_${startedAt}`,
        taskRunId: ctx.taskId,
        eventType: 'tool_call_executed',
        toolName: tool.name,
        executionMode: tool.executionMode,
        idempotencyKey: resolvedIdempotencyKey,
        inputSnapshot: parsedArgs,
        outputSnapshot: parsedOutput,
        outcome: 'SUCCESS',
        durationMs: Date.now() - startedAt,
      });
      return parsedOutput;
    } catch (err: any) {
      await this.auditService?.recordBestEffort(auditCtx, {
        tenantId: auditCtx.tenantId,
        traceId: ctx.taskId || `tool_${startedAt}`,
        taskRunId: ctx.taskId,
        eventType: 'tool_call_failed',
        toolName: tool.name,
        executionMode: tool.executionMode,
        idempotencyKey: resolvedIdempotencyKey,
        inputSnapshot: parsedArgs,
        outputSnapshot: rawResult,
        outcome: 'FAILED',
        errorCode: ErrorCode.AI_TOOL_OUTPUT_VALIDATION_FAILED,
        errorMessage: err?.message || String(err),
        durationMs: Date.now() - startedAt,
      });
      this.logger.error(`Tool [${tool.name}] outputSchema validation failed: ${err?.message || String(err)}`);
      throw new BusinessException(
        ErrorCode.AI_TOOL_OUTPUT_VALIDATION_FAILED,
        `Tool output validation failed: ${err?.message || String(err)}`,
      );
    }
  }

  /**
   * 按名称直接触发服务端工具执行（受第二道权限门禁、HITL 门禁与双 Schema 校验保护）
   */
  async executeTool(name: string, args: unknown, ctx: ToolExecutionContext): Promise<any> {
    const tool = this.tools.get(name);
    if (!tool) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_NOT_FOUND,
        `Server tool [${name}] not found.`,
      );
    }
    return this.runToolWithGuards(tool, args, ctx, false);
  }

  /**
   * 仅限包内网关使用的已校验参数执行入口（由 ToolExecutionGateway 已完成单次 .transform() 验证后调用）：
   * 跳过重复 tool.parameters.parseAsync()，同时完整保留第二道动态权限复核、HITL 门禁与 outputSchema.parseAsync 闭环
   */
  async executePreValidatedTool(
    name: string,
    validatedArgs: unknown,
    ctx: ToolExecutionContext,
    internalToken: symbol,
  ): Promise<any> {
    if (internalToken !== TRUSTED_PRE_VALIDATED_TOOL_TOKEN) {
      throw new BusinessException(
        ErrorCode.AI_PROTOCOL_VIOLATION,
        'Unauthorized call to executePreValidatedTool: missing internal trusted token.',
      );
    }
    const tool = this.tools.get(name);
    if (!tool) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_NOT_FOUND,
        `Server tool [${name}] not found.`,
      );
    }
    return this.runToolWithGuards(tool, validatedArgs, ctx, true);
  }

  /**
   * M27 内部查询工具声明的逆向补偿钩子（不暴露给大模型 Schema）
   */
  getCompensateHandler(toolName: string):
    | {
        handler: ToolCompensateHandler;
        timeoutMs: number;
        maxRetries: number;
      }
    | undefined {
    const tool = this.tools.get(toolName);
    if (!tool || typeof tool.compensate !== 'function') return undefined;
    return {
      handler: tool.compensate,
      timeoutMs: Math.max(500, tool.compensationTimeoutMs ?? 10_000),
      maxRetries: Math.max(0, tool.compensationMaxRetries ?? 2),
    };
  }

  /**
   * 转译为 Vercel AI SDK 4 标准工具集对象
   * 包含：第二道执行前实时权限校验（支持传入动态上下文解析器）、HITL 拦截、强制 outputSchema.parseAsync 校验
   */
  toAiSdkTools(
    ctx: ToolExecutionContext,
    resolveExecutionContext?: () => ToolExecutionContext | Promise<ToolExecutionContext>,
  ): Record<string, any> {
    const applicableTools = this.getToolsForContext(ctx);
    const result: Record<string, any> = {};
    let callCounter = 0;

    for (const t of applicableTools) {
      const upgradedParameters = upgradeAiSdkSchemaWithValidator(t.parameters, t.wireSchema);
      result[t.name] = {
        description: `${t.label}: ${t.description}`,
        label: t.label,
        inputSchema: upgradedParameters,
        parameters: upgradedParameters,
        wireSchema: t.wireSchema,
        executor: 'server',
        executionMode: t.executionMode ?? ExecutionMode.AUTONOMOUS,
        isWriteOperation: t.isWriteOperation ?? false,
        terminal: t.terminal ?? false,
        executionTimeoutMs: t.executionTimeoutMs,
        execute: async (args: any, execOptions?: any) => {
          const liveCtx = resolveExecutionContext ? await resolveExecutionContext() : ctx;
          const callIndex = liveCtx?.callIndex ?? callCounter++;
          const mergedCtx: ToolExecutionContext = {
            ...liveCtx,
            callIndex,
            abortSignal: execOptions?.abortSignal ?? liveCtx?.abortSignal,
          };
          return this.runToolWithGuards(t, args, mergedCtx, true);
        },
      };
    }

    return result;
  }
}
