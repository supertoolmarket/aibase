import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { z } from 'zod';
import {
  AiAuditService,
  PromptGuardService,
  SafeFetchService,
  ServerToolRegistry,
  ToolMarketplaceService,
  WorkflowEngineService,
  createUniversalHttpTool,
  createWebSearchTool,
} from '@supertoolmarket/ai-agent-nestjs';

@Injectable()
export class M28BuiltinToolsRegistrarService implements OnModuleInit {
  private readonly logger = new Logger(M28BuiltinToolsRegistrarService.name);

  constructor(
    @Inject(ServerToolRegistry)
    private readonly toolRegistry: ServerToolRegistry,
    @Inject(SafeFetchService)
    private readonly safeFetch: SafeFetchService,
    @Inject(WorkflowEngineService)
    private readonly workflowEngine: WorkflowEngineService,
    @Optional()
    @Inject(PromptGuardService)
    private readonly promptGuard?: PromptGuardService,
    @Optional()
    @Inject(AiAuditService)
    private readonly auditService?: AiAuditService,
    @Optional()
    @Inject(ToolMarketplaceService)
    private readonly marketplaceService?: ToolMarketplaceService,
  ) {}

  onModuleInit(): void {
    const httpTool = createUniversalHttpTool({
      safeFetch: this.safeFetch,
      promptGuard: this.promptGuard,
      auditService: this.auditService,
      resolveAllowedDomains: async (ctx) => {
        if (!this.marketplaceService || !ctx?.tenantId) return undefined;
        const cfg = await this.marketplaceService.getDecryptedPluginConfig(
          { tenantId: ctx.tenantId, memberId: ctx.userId || 'system' },
          'builtin-safe-http',
        );
        const raw = cfg?.allowedDomains;
        if (!raw) return undefined;
        const list = raw
          .split(/[,，\n]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        return list.length > 0 ? list : undefined;
      },
    });

    const webSearchTool = createWebSearchTool({
      safeFetch: this.safeFetch,
      resolveTenantConfig: async (ctx) => {
        if (!this.marketplaceService || !ctx?.tenantId) return null;
        return this.marketplaceService.getDecryptedPluginConfig(
          { tenantId: ctx.tenantId, memberId: ctx.userId || 'system' },
          'builtin-web-search',
        );
      },
    });

    const precheckWorkflowTool = this.workflowEngine.createWorkflowToolManifest(
      {
        id: 'approval_precheck',
        name: '标准审批前置核验工作流',
        version: '1.0',
        description:
          '确定性执行审批单前置合规核验状态机（字段完整性校验 -> 金额风险分级 -> 生成审批建议），杜绝跳过必要核验步骤。',
        initialState: 'validate_fields',
        maxTransitions: 10,
        nodes: {
          validate_fields: {
            id: 'validate_fields',
            label: '核验单据基础字段',
            guard: (ctx) => Boolean(ctx.title && String(ctx.title).trim().length > 0),
            execute: async (ctx) => ({
              title: String(ctx.title).trim(),
              amount: Number(ctx.amount || 0),
              fieldsValid: true,
            }),
            next: 'assess_risk',
          },
          assess_risk: {
            id: 'assess_risk',
            label: '金额与合规风险分级',
            execute: async (ctx) => {
              const amount = Number(ctx.amount || 0);
              const riskLevel = amount >= 50_000 ? 'HIGH' : amount >= 10_000 ? 'MEDIUM' : 'LOW';
              return { riskLevel };
            },
            next: 'build_recommendation',
          },
          build_recommendation: {
            id: 'build_recommendation',
            label: '输出确定性审批建议',
            execute: async (ctx) => ({
              recommendation:
                ctx.riskLevel === 'HIGH'
                  ? '高额单据：建议复核预算归属与会签附件后再批准。'
                  : ctx.riskLevel === 'MEDIUM'
                    ? '中额单据：建议核对申请事由后常规审批。'
                    : '低风险单据：要素齐全，可直接按常规流程审批。',
            }),
          },
        },
      },
      z.object({
        title: z.string().min(1).describe('待核验的审批单标题或事由'),
        amount: z.number().nonnegative().default(0).describe('涉及金额（元）'),
      }),
      {
        name: 'workflow_approval_precheck',
        label: '审批前置合规核验流程',
        description:
          '使用固化状态机对审批单据执行严格不可跳步的前置核验与风险分级（含标题校验、金额分级与审批建议）。',
      },
    );

    this.toolRegistry.registerModule({
      key: 'builtin-utilities',
      name: '外部联网与合规工具',
      summary: '联网搜索实时信息、安全 HTTP 接口调用、审批前置合规核验工作流',
      keywords: ['联网', '搜索', '查询网页', 'HTTP', '接口', '合规核验'],
      category: 'integration',
      loadMode: 'deferred',
    });
    this.toolRegistry.registerTools(
      [httpTool, webSearchTool, precheckWorkflowTool],
      { moduleKey: 'builtin-utilities' },
    );
    this.logger.log(
      'Registered 3 M28 built-in tools under deferred module "builtin-utilities": universal_http_request, web_search, workflow_approval_precheck',
    );
  }
}
