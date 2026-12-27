import { describe, it, expect } from 'vitest';
import { Test } from '@nestjs/testing';
import { z } from 'zod';
import { createMockModelV4 } from '../_helpers/mock-model-v4';
import {
  defineServerTool,
  ExecutionMode,
  type AiStorageRequestContext,
  type SkillManifest,
} from '@supertoolmarket/ai-agent-core';
import { AiAgentModule } from '../../src/ai-agent.module';
import { ServerToolRegistry } from '../../src/tools/server-tool.registry';
import {
  InMemoryAiSkillPolicyProvider,
  SkillRegistryService,
} from '../../src/skills/skill-registry.service';
import { SkillRouterService } from '../../src/skills/skill-router.service';
import {
  HybridSearchService,
  InMemoryAiKnowledgeProvider,
} from '../../src/knowledge/hybrid-search.service';

function makeTestSkill(overrides: Partial<SkillManifest> = {}): SkillManifest {
  return {
    id: 'approval-audit',
    version: '1.0.0',
    name: '审批合规审查专家',
    description: '核查报销单据与公司财务制度合规性',
    triggerKeywords: ['审查单据', '报销审查', '合规审查'],
    triggerExamples: ['帮我审查这张报销单据是否合规'],
    instructionPrompt: '请先查制度再调用 approval_get_detail 核对单据并输出审查结论。',
    requiredTools: ['approval_get_detail', 'todo_query_list'],
    boundKbCategoryIds: ['finance'],
    defaultEnabled: true,
    defaultPolicy: 'optional',
    ...overrides,
  };
}

function registerDummyTool(registry: ServerToolRegistry, name: string, resultData: any = { ok: true }) {
  registry.registerTool(
    defineServerTool({
      name,
      label: name,
      description: `Mock tool ${name}`,
      executionMode: ExecutionMode.READ_ONLY,
      parameters: z.object({ id: z.string().optional() }),
      outputSchema: z.any(),
      requiredPermissions: ['ai:assistant:use'],
      execute: async () => resultData,
    }),
  );
}

describe('M20 Agent Skills 元数据校验、动态装载与三级分层治理闭环', () => {
  const ctxA: AiStorageRequestContext = {
    tenantId: 'tnt_acme',
    memberId: 'mem_alice',
    accountId: 'acc_alice',
  };

  describe('1. [REQ-04-01] SkillManifest 元数据校验与依赖工具核验', () => {
    it('合法技能包在依赖工具就绪时注册成功；缺少 requiredTools 时明确抛出校验异常', () => {
      const toolRegistry = new ServerToolRegistry();
      registerDummyTool(toolRegistry, 'approval_get_detail');
      registerDummyTool(toolRegistry, 'todo_query_list');

      const skillRegistry = new SkillRegistryService(toolRegistry);
      expect(() => skillRegistry.registerSkill(makeTestSkill())).not.toThrow();
      expect(skillRegistry.listManifests()).toHaveLength(1);

      expect(() =>
        skillRegistry.registerSkill(
          makeTestSkill({
            id: 'broken-skill',
            requiredTools: ['approval_get_detail', 'non_existent_tool'],
          }),
        ),
      ).toThrow(/non_existent_tool/);
    });
  });

  describe('2. [REQ-04-02] 意图发现、按需动态装载与跨轮次干净释放', () => {
    it('命中报销审查意图时动态装载技能并联动知识库分类，非相关轮次自动释放', async () => {
      const toolRegistry = new ServerToolRegistry();
      registerDummyTool(toolRegistry, 'approval_get_detail');
      registerDummyTool(toolRegistry, 'todo_query_list');
      registerDummyTool(toolRegistry, 'todo_get_overview');

      const skillRegistry = new SkillRegistryService(toolRegistry);
      skillRegistry.registerSkill(makeTestSkill());
      skillRegistry.registerSkill(
        makeTestSkill({
          id: 'todo-efficiency',
          name: '待办效能管家',
          description: '聚合查询待办审批分布与工作量统计',
          triggerKeywords: ['待办统计', '工作量分析'],
          triggerExamples: ['统计我本周的待办数量'],
          instructionPrompt: '汇总待办分布。',
          requiredTools: ['todo_get_overview', 'todo_query_list'],
          boundKbCategoryIds: [],
        }),
      );

      const router = new SkillRouterService(skillRegistry);

      const hitPlan = await router.routeForTurn({
        ctx: ctxA,
        userText: '帮我审查这张报销单据',
      });
      expect(hitPlan.activatedSkills.map((s) => s.id)).toEqual(['approval-audit']);
      expect(hitPlan.instructionBlock).toContain('审批合规审查专家');
      expect(hitPlan.boundKbCategoryIds).toEqual(['finance']);
      expect(hitPlan.excludedToolNames).toEqual([]);

      const idlePlan = await router.routeForTurn({
        ctx: ctxA,
        userText: '今天天气真不错',
      });
      expect(idlePlan.activatedSkills).toHaveLength(0);
      expect(idlePlan.instructionBlock).toBe('');
      expect(idlePlan.boundKbCategoryIds).toEqual([]);
    });
  });

  describe('3. [REQ-04-05] 三级分层治理优先级与会话即时开关', () => {
    it('mandatory 不可关闭、disabled 不可开启、optional 关闭后立即剔除独占工具并保留共享工具', async () => {
      const toolRegistry = new ServerToolRegistry();
      registerDummyTool(toolRegistry, 'approval_get_detail');
      registerDummyTool(toolRegistry, 'todo_query_list');
      registerDummyTool(toolRegistry, 'todo_get_overview');

      const policyProvider = new InMemoryAiSkillPolicyProvider();
      const skillRegistry = new SkillRegistryService(toolRegistry, policyProvider);
      skillRegistry.registerSkill(makeTestSkill());
      skillRegistry.registerSkill(
        makeTestSkill({
          id: 'todo-efficiency',
          name: '待办效能管家',
          description: '聚合查询待办审批分布与工作量统计',
          triggerKeywords: ['待办统计'],
          triggerExamples: ['统计我本周的待办数量'],
          instructionPrompt: '汇总待办分布。',
          requiredTools: ['todo_get_overview', 'todo_query_list'],
          boundKbCategoryIds: [],
        }),
      );

      // 租户管理员将 approval-audit 设为 mandatory
      await skillRegistry.upsertTenantPolicy(ctxA, 'approval-audit', 'mandatory');
      await expect(
        skillRegistry.updateSessionSkillOverrides(ctxA, 'sess_1', { 'approval-audit': false }),
      ).rejects.toThrow(/强制开启|mandatory/);

      // 租户管理员将 todo-efficiency 设为 disabled
      await skillRegistry.upsertTenantPolicy(ctxA, 'todo-efficiency', 'disabled');
      await expect(
        skillRegistry.updateSessionSkillOverrides(ctxA, 'sess_1', { 'todo-efficiency': true }),
      ).rejects.toThrow(/全局禁用|disabled/);

      const router = new SkillRouterService(skillRegistry);
      const planDisabled = await router.routeForTurn({
        ctx: ctxA,
        userText: '帮我看下待办统计',
        sessionId: 'sess_1',
      });
      // approval-audit 为 mandatory，因此仍激活；todo-efficiency 被全局禁用
      expect(planDisabled.activatedSkills.map((s) => s.id)).toEqual(['approval-audit']);
      // todo_get_overview 仅被 todo-efficiency 独占 -> 被剔除；todo_query_list 仍被 approval-audit 需要 -> 保留
      expect(planDisabled.excludedToolNames).toEqual(['todo_get_overview']);

      // 恢复 todo-efficiency 为 optional 并通过会话开关关闭它
      await skillRegistry.upsertTenantPolicy(ctxA, 'todo-efficiency', 'optional');
      await skillRegistry.updateSessionSkillOverrides(ctxA, 'sess_2', {
        'todo-efficiency': false,
      });
      const planSessionOff = await router.routeForTurn({
        ctx: ctxA,
        userText: '待办统计分析',
        sessionId: 'sess_2',
      });
      expect(planSessionOff.excludedToolNames).toEqual(['todo_get_overview']);
    });
  });

  describe('4. [REQ-04-04] 端到端闭环：意图命中 -> 知识库查制度 -> JIT 工具过滤 -> 调单据工具 -> SSE active_skills 下发', () => {
    it('单次网关请求完成技能动态装载、知识库联动、停用技能工具隔离与审查报告输出', async () => {
      let detailToolCalledWith: any = null;
      const hybridSearch = new HybridSearchService(new InMemoryAiKnowledgeProvider());
      await hybridSearch.ingestDocument(ctxA, {
        title: '差旅报销审查标准',
        categoryId: 'finance',
        text: '# 报销单据审查标准\n\n报销单据审查标准：一线城市（上海/北京）酒店住宿报销上限为每晚 500 元。',
      });

      let capturedSystemPrompt = '';
      let capturedUserMessagesText = '';
      let capturedToolNames: string[] = [];
      let callCount = 0;

      const mockModel = createMockModelV4({
        doStream: async (options: any) => {
          callCount += 1;
          if (callCount === 1) {
            const sysMsg = (options.prompt || []).find((m: any) => m.role === 'system');
            capturedSystemPrompt = typeof sysMsg?.content === 'string' ? sysMsg.content : '';
            capturedUserMessagesText = JSON.stringify(options.prompt || []);
            const modeTools = options.mode?.tools || options.tools || [];
            capturedToolNames = Array.isArray(modeTools)
              ? modeTools.map((t: any) => t.name)
              : Object.keys(modeTools);

            return {
              stream: new ReadableStream({
                start(controller) {
                  controller.enqueue({
                    type: 'tool-call',
                    toolCallType: 'function',
                    toolCallId: 'tc_skill_1',
                    toolName: 'approval_get_detail',
                    args: JSON.stringify({ id: 'BX-2026-001' }),
                  });
                  controller.enqueue({
                    type: 'finish',
                    finishReason: 'tool-calls',
                    usage: { promptTokens: 100, completionTokens: 20 },
                  });
                  controller.close();
                },
              }),
              rawCall: { rawPrompt: null, rawSettings: {} },
            };
          }

          return {
            stream: new ReadableStream({
              start(controller) {
                controller.enqueue({
                  type: 'text-delta',
                  textDelta: '【审查结论】单据 BX-2026-001 住宿每晚 600 元，超出上海 500 元标准。',
                });
                controller.enqueue({
                  type: 'finish',
                  finishReason: 'stop',
                  usage: { promptTokens: 120, completionTokens: 30 },
                });
                controller.close();
              },
            }),
            rawCall: { rawPrompt: null, rawSettings: {} },
          };
        },
      });

      const moduleRef = await Test.createTestingModule({
        imports: [
          AiAgentModule.forRoot({
            endpoint: 'ai-agent/chat',
            modelFactory: () => mockModel as any,
            contextResolver: (req: any) => ({
              user: req?.user,
              tenantId: req?.user?.tenantId,
              permissions: req?.user?.permissions,
            }),
          }),
        ],
      })
        .overrideProvider(HybridSearchService)
        .useValue(hybridSearch)
        .compile();

      const toolRegistry = moduleRef.get(ServerToolRegistry);
      toolRegistry.registerTool(
        defineServerTool({
          name: 'approval_get_detail',
          label: '查询报销单据详情',
          description: '查询报销单据详情',
          executionMode: ExecutionMode.READ_ONLY,
          parameters: z.object({ id: z.string() }),
          outputSchema: z.any(),
          requiredPermissions: ['ai:assistant:use'],
          execute: async (args: any) => {
            detailToolCalledWith = args;
            return { id: args.id, amount: 1200, hotelPerNight: 600, city: '上海' };
          },
        }),
      );
      registerDummyTool(toolRegistry, 'todo_query_list');
      registerDummyTool(toolRegistry, 'disabled_only_tool');

      const skillRegistry = moduleRef.get(SkillRegistryService);
      skillRegistry.registerSkill(makeTestSkill());
      skillRegistry.registerSkill(
        makeTestSkill({
          id: 'legacy-export',
          name: '旧版导出工具',
          description: '旧版文件导出',
          triggerKeywords: ['导出'],
          triggerExamples: ['导出报表'],
          instructionPrompt: '旧版导出。',
          requiredTools: ['disabled_only_tool'],
          boundKbCategoryIds: [],
        }),
      );
      await skillRegistry.updateSessionSkillOverrides(ctxA, 'sess_e2e', {
        'legacy-export': false,
      });

      const app = moduleRef.createNestApplication();
      await app.init();
      const gatewayController = app.getHttpAdapter()
        ? moduleRef.get<any>(
            Array.from((moduleRef as any).container.getModules().values())
              .flatMap((m: any) => Array.from(m.controllers.values()))
              .find((w: any) => w?.metatype?.name?.includes('Gateway'))?.metatype,
          )
        : null;

      const chunks: string[] = [];
      let resolveStream!: () => void;
      const streamDone = new Promise<void>((r) => {
        resolveStream = r;
      });
      const mockRes: any = {
        writableEnded: false,
        setHeader: () => {},
        writeHead: () => {},
        on: () => {},
        write: (chunk: any) => {
          chunks.push(String(chunk));
          return true;
        },
        end: () => {
          mockRes.writableEnded = true;
          resolveStream();
        },
      };

      const req: any = {
        user: {
          tenantId: ctxA.tenantId,
          membershipId: ctxA.memberId,
          accountId: ctxA.accountId,
          permissions: ['ai:assistant:use'],
        },
        headers: {
          'x-agent-timestamp': String(Date.now()),
        },
      };

      await gatewayController.handleChat(
        {
          sessionId: 'sess_e2e',
          threadId: 'sess_e2e',
          messages: [{ role: 'user', content: '帮我审查这张报销单据 BX-2026-001' }],
        },
        mockRes,
        req,
      );

      await streamDone;
      await app.close();
      const fullStream = chunks.join('');

      // 1. 技能指令成功注入系统提示词
      expect(capturedSystemPrompt).toContain('审批合规审查专家');
      // 2. 联动 M19 知识库检索命中上海住宿 500 元上限
      expect(capturedUserMessagesText).toContain('500 元');
      // 3. JIT 工具过滤：停用技能的 disabled_only_tool 被剔除，approval_get_detail 保留
      expect(capturedToolNames).toContain('approval_get_detail');
      expect(capturedToolNames).not.toContain('disabled_only_tool');
      // 4. 真实执行了单据工具并输出审查报告
      expect(detailToolCalledWith).toEqual({ id: 'BX-2026-001' });
      expect(fullStream).toContain('active_skills');
      expect(fullStream).toContain('approval-audit');
      expect(fullStream).toContain('kb_citations');
      expect(fullStream).toContain('"hotelPerNight":600');
    });
  });
});
