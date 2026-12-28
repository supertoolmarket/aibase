import { describe, it, expect, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { defineServerTool, ExecutionMode } from '@supertoolmarket/ai-agent-core';
import { ServerToolRegistry } from '../../src/tools/server-tool.registry';
import { ToolSearchService } from '../../src/tools/tool-search.service';
import { AgentLoopController } from '../../src/runtime/agent-loop-controller';
import {
  LOAD_CAPABILITY_MODULE_TOOL_NAME,
  SessionLoadedModulesStore,
  applyDeferredCapabilityLoading,
  extractLoadedModulesFromMessages,
} from '../../src/controllers/gateway/gateway-capability-modules';
import { assembleChatRequestContext } from '../../src/controllers/gateway/gateway-context-assembler';
import {
  runAdvanceLoopOrTerminate,
  runContinueModelStep,
} from '../../src/controllers/gateway/gateway-continuation-hitl';
import { buildToolExecutionContext } from '../../src/controllers/gateway/gateway-protocol.utils';
import { MockLanguageModelV4 } from '../_helpers/mock-model-v4';

function buildBpmnRegistry() {
  const registry = new ServerToolRegistry();
  registry.registerModule({
    key: 'bpmn',
    name: '审批流程中心',
    summary: '发起请假/报销审批流程、查询待办',
    keywords: ['请假', '报销', '审批', '待办'],
    category: 'workflow',
    loadMode: 'deferred',
  });
  registry.registerTools(
    [
      defineServerTool({
        name: 'bpmn_list_launchable_processes',
        label: '查询可发起流程',
        description: '查询当前用户可发起的审批流程模板',
        requiredOpCode: 'bpmn:task:apply',
        parameters: z.object({}),
        outputSchema: z.object({ items: z.array(z.string()) }),
        execute: async () => ({ items: ['leave'] }),
      }),
      defineServerTool({
        name: 'bpmn_start_process',
        label: '发起审批流程',
        description: '发起员工请假或报销流程',
        requiredOpCode: 'bpmn:task:apply',
        executionMode: ExecutionMode.AUTONOMOUS,
        parameters: z.object({ processKey: z.string() }),
        outputSchema: z.object({ instanceId: z.string() }),
        execute: async () => ({ instanceId: 'pi_1' }),
      }),
    ],
    { moduleKey: 'bpmn' },
  );
  registry.registerPromptFragment({
    key: 'bpmn:process-launch',
    moduleKey: 'bpmn',
    requiredPermissions: ['bpmn:task:apply'],
    content: '发起流程时先查询模板再调用 bpmn_start_process。',
  });
  return registry;
}

describe('Dynamic capability module catalog & on-demand loading (Option B)', () => {
  it('withholds deferred tools and prompt fragments on Step 1 even with a single module', async () => {
    const registry = buildBpmnRegistry();
    const ctx = buildToolExecutionContext(
      { tenantId: 't1', user: { id: 'u1', permissions: ['bpmn:task:apply'] }, permissions: ['bpmn:task:apply'] },
      {},
      'zh-CN',
      'task-1',
      0,
    );
    const fullTools = registry.toAiSdkTools(ctx);
    const loadedModules = new Set<string>();
    const onModulesLoaded = vi.fn();

    const res = applyDeferredCapabilityLoading({
      tools: fullTools,
      serverToolRegistry: registry,
      loadedModules,
      onModulesLoaded,
      resolveLivePermissions: async () => ['bpmn:task:apply'],
      locale: 'zh-CN',
    });

    expect(res.hasDeferredModules).toBe(true);
    expect(res.tools?.[LOAD_CAPABILITY_MODULE_TOOL_NAME]).toBeDefined();
    expect(res.tools?.bpmn_list_launchable_processes).toBeUndefined();
    expect(res.tools?.bpmn_start_process).toBeUndefined();
    expect(res.catalogPrompt).toContain('bpmn');
    expect(res.catalogPrompt).toContain('[未装载]');

    // Prompt fragments for unloaded deferred modules are withheld
    expect(
      registry.getPromptFragmentsForPermissions(['bpmn:task:apply'], { loadedModules }),
    ).toHaveLength(0);

    // Invoking meta-tool loads the module and returns its guidelines in tool result
    const loadResult = await res.tools![LOAD_CAPABILITY_MODULE_TOOL_NAME].execute({
      modules: ['bpmn'],
    });
    expect(loadResult.newlyLoaded).toEqual(['bpmn']);
    expect(loadResult.loadedModules).toEqual(['bpmn']);
    expect(loadResult.activatedTools.map((t: any) => t.name)).toEqual([
      'bpmn_list_launchable_processes',
      'bpmn_start_process',
    ]);
    expect(loadResult.guidelines).toEqual(['发起流程时先查询模板再调用 bpmn_start_process。']);
    expect(onModulesLoaded).toHaveBeenCalledWith(['bpmn']);
    expect(loadedModules.has('bpmn')).toBe(true);

    // Duplicate load returns alreadyLoaded message cleanly
    const dupResult = await res.tools![LOAD_CAPABILITY_MODULE_TOOL_NAME].execute({
      modules: ['bpmn'],
    });
    expect(dupResult.newlyLoaded).toEqual([]);
    expect(dupResult.alreadyLoaded).toEqual(['bpmn']);
    expect(dupResult.message).toContain('已装载就绪');
  });

  it('hides unauthorized deferred modules from catalog and blocks loading them', async () => {
    const registry = buildBpmnRegistry();
    registry.registerModule({
      key: 'finance',
      name: '财务打款中心',
      summary: '执行企业打款',
      keywords: ['打款', '付款'],
      loadMode: 'deferred',
    });
    registry.registerTool(
      defineServerTool({
        name: 'finance_payout',
        label: '财务打款',
        description: '向供应商发起打款',
        requiredOpCode: 'finance:payout:execute',
        parameters: z.object({ amount: z.number() }),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => ({ ok: true }),
      }),
      { moduleKey: 'finance' },
    );

    const ctx = buildToolExecutionContext(
      { tenantId: 't1', user: { id: 'u1', permissions: ['bpmn:task:apply'] }, permissions: ['bpmn:task:apply'] },
      {},
      'zh-CN',
      'task-2',
      0,
    );
    const fullTools = registry.toAiSdkTools(ctx);
    const loadedModules = new Set<string>();
    const res = applyDeferredCapabilityLoading({
      tools: fullTools,
      serverToolRegistry: registry,
      loadedModules,
      resolveLivePermissions: async () => ['bpmn:task:apply'],
      locale: 'zh-CN',
    });

    expect(res.catalogPrompt).toContain('bpmn');
    expect(res.catalogPrompt).not.toContain('finance');
    expect(res.deferredModuleKeys).toEqual(['bpmn']);

    const loadRes = await res.tools![LOAD_CAPABILITY_MODULE_TOOL_NAME].execute({
      modules: ['finance'],
    });
    expect(loadRes.loadedModules).toEqual([]);
    expect(loadRes.unavailableModules).toEqual(['finance']);
    expect(loadedModules.has('finance')).toBe(false);
  });

  it('supports fuzzy query loading via ToolSearchService', async () => {
    const registry = buildBpmnRegistry();
    const search = new ToolSearchService();
    const ctx = buildToolExecutionContext(
      { tenantId: 't1', user: { id: 'u1', permissions: ['bpmn:task:apply'] }, permissions: ['bpmn:task:apply'] },
      {},
      'zh-CN',
      'task-q',
      0,
    );
    const fullTools = registry.toAiSdkTools(ctx);
    const loadedModules = new Set<string>();
    const res = applyDeferredCapabilityLoading({
      tools: fullTools,
      serverToolRegistry: registry,
      loadedModules,
      toolSearchService: search,
      resolveLivePermissions: async () => ['bpmn:task:apply'],
      locale: 'zh-CN',
    });

    const loadRes = await res.tools![LOAD_CAPABILITY_MODULE_TOOL_NAME].execute({
      query: '我想请假两天',
    });
    expect(loadRes.newlyLoaded).toEqual(['bpmn']);
    expect(loadedModules.has('bpmn')).toBe(true);
  });

  it('persists loaded modules across turns via session store and message history recovery', () => {
    const store = new SessionLoadedModulesStore({ maxModulesPerSession: 2, maxSessions: 10 });
    store.record('t1:u1:s1', ['bpmn']);
    store.record('t1:u1:s1', ['finance']);
    store.record('t1:u1:s1', ['logistics']);
    expect(store.get('t1:u1:s1')).toEqual(['finance', 'logistics']);

    const recovered = extractLoadedModulesFromMessages([
      {
        role: 'assistant',
        parts: [
          {
            type: 'tool-invocation',
            toolInvocation: {
              toolName: LOAD_CAPABILITY_MODULE_TOOL_NAME,
              state: 'result',
              result: { loadedModules: ['bpmn'] },
            },
          },
        ],
      },
    ]);
    expect(recovered).toEqual(['bpmn']);
  });

  it('activates loaded module tools on Step 2 in the same turn without consuming business maxSteps', async () => {
    const registry = buildBpmnRegistry();
    const loopController = new AgentLoopController();
    let capturedToolsOnStep2: Record<string, any> | undefined;

    const mockModel = new MockLanguageModelV4({
      doStream: async (opts: any) => {
        capturedToolsOnStep2 = opts?.tools;
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({
                type: 'text-start',
                id: 't1',
              });
              controller.enqueue({
                type: 'text-delta',
                id: 't1',
                delta: '已为您准备好发起流程工具。',
              });
              controller.enqueue({
                type: 'text-end',
                id: 't1',
              });
              controller.enqueue({
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: {
                  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 5, text: 5, reasoning: 0 },
                },
              });
              controller.close();
            },
          }),
        } as any;
      },
    });

    const record: any = {
      status: 'RUNNING',
      abortController: new AbortController(),
      data: {
        stepCount: 1,
        metaStepCount: 0,
        loadedModules: new Set<string>(['bpmn']),
        systemPrompt: 'original system prompt',
        locale: 'zh-CN',
        effectiveSessionId: 's1',
        messages: [
          { id: 'u1', role: 'user', content: '我要请假' },
          {
            id: 'a1',
            role: 'assistant',
            content: '',
            parts: [
              {
                type: 'tool-invocation',
                toolInvocation: {
                  state: 'result',
                  toolCallId: 'call_load_1',
                  toolName: LOAD_CAPABILITY_MODULE_TOOL_NAME,
                  args: { modules: ['bpmn'] },
                  result: { loadedModules: ['bpmn'], newlyLoaded: ['bpmn'] },
                },
              },
            ],
            toolInvocations: [
              {
                state: 'result',
                toolCallId: 'call_load_1',
                toolName: LOAD_CAPABILITY_MODULE_TOOL_NAME,
                args: { modules: ['bpmn'] },
                result: { loadedModules: ['bpmn'], newlyLoaded: ['bpmn'] },
              },
            ],
          },
        ],
        initialRequestBody: { maxSteps: 1, enableForceSettle: false },
        loopSession: loopController.createSession({ maxSteps: 1, enableForceSettle: false }),
      },
    };

    let continueCalled = false;
    const deps: any = {
      serverToolRegistry: registry,
      loopController,
      modelFactory: { createModel: async () => mockModel },
      chunkBuffer: { getMaxSeq: () => 0 },
      aggregation: { resetAggregation: vi.fn() },
      logger: new Logger('CapabilityTest'),
      buildStorageContext: () => ({ tenantId: 't1', memberId: 'u1' }),
      resolveLiveExecutionContext: async () => ({
        tenantId: 't1',
        user: { id: 'u1', permissions: ['bpmn:task:apply'] },
        permissions: ['bpmn:task:apply'],
      }),
      buildMergedTools: (ctx: any) => registry.toAiSdkTools(ctx),
      applyMarketplaceToolFilter: async (t: any) => t,
      applyToolSearchIfEnabled: async (t: any) => t,
      recordSessionLoadedModules: vi.fn(),
      persistAssistantProgress: vi.fn(async () => {}),
      appendGatewayEvent: vi.fn(),
      createRepairHandlerForStep: () => undefined,
      finalizeTaskLifecycle: vi.fn(async () => {}),
      continueModelStep: vi.fn(async () => {
        continueCalled = true;
      }),
    };

    // Pure meta-load step does NOT consume business maxSteps=1
    await runAdvanceLoopOrTerminate(
      deps,
      'task-meta-1',
      record,
      { tenantId: 't1', permissions: ['bpmn:task:apply'] },
      { maxSteps: 1, enableForceSettle: false },
      {
        server: [
          {
            toolCallId: 'call_load_1',
            toolName: LOAD_CAPABILITY_MODULE_TOOL_NAME,
            args: { modules: ['bpmn'] },
            result: { loadedModules: ['bpmn'], newlyLoaded: ['bpmn'] },
          },
        ],
      },
    );
    expect(continueCalled).toBe(true);
    expect(record.data.metaStepCount).toBe(1);

    // Next step receives bpmn tools immediately while keeping original systemPrompt intact
    await runContinueModelStep(
      deps,
      'task-meta-1',
      record,
      { tenantId: 't1', permissions: ['bpmn:task:apply'] },
      { maxSteps: 1, enableForceSettle: false },
    );
    expect(deps.finalizeTaskLifecycle).toHaveBeenCalledWith(
      'task-meta-1',
      expect.anything(),
      expect.objectContaining({ status: 'completed', exitReason: 'natural_finish' }),
    );
    expect(record.data.systemPrompt).toBe('original system prompt');
    expect(Array.isArray(capturedToolsOnStep2)).toBe(true);
    const toolNames = (capturedToolsOnStep2 as any[]).map((t: any) => t.name);
    expect(toolNames).toContain('bpmn_list_launchable_processes');
    expect(toolNames).toContain('bpmn_start_process');
    expect(toolNames).toContain(LOAD_CAPABILITY_MODULE_TOOL_NAME);
  });

  it('pre-warms modules for explicit skills but NOT passive keyword skill matches', async () => {
    const registry = buildBpmnRegistry();
    const makeAssemblerParams = (reason: 'explicit' | 'keyword') => ({
      body: { messages: [{ role: 'user', content: '我要请假' }] },
      res: {} as any,
      taskId: `task-${reason}`,
      context: {
        tenantId: 't1',
        user: { id: 'u1', permissions: ['bpmn:task:apply'] },
        permissions: ['bpmn:task:apply'],
      },
      storageCtxForChat: { tenantId: 't1', memberId: 'u1' },
      taskRef: {},
      serverToolRegistry: registry,
      skillRouter: {
        routeForTurn: async () => ({
          activatedSkills: [
            { id: 'bpmn-leave', name: '请假技能', version: '1.0', reason, score: 1 },
          ],
          instructionBlock: '',
          excludedToolNames: [],
          boundKbCategoryIds: [],
          resolvedSkills: [
            {
              id: 'bpmn-leave',
              requiredTools: ['bpmn_start_process'],
            },
          ],
        }),
      } as any,
      logger: new Logger('SkillWarmTest'),
      buildMergedTools: (ctx: any) => registry.toAiSdkTools(ctx),
      applyMarketplaceToolFilter: async (t: any) => t,
      applyToolSearchIfEnabled: async (t: any) => t,
    });

    const passiveRes = await assembleChatRequestContext(makeAssemblerParams('keyword'));
    expect(passiveRes.loadedModules.has('bpmn')).toBe(false);
    expect(passiveRes.tools?.bpmn_start_process).toBeUndefined();
    expect(passiveRes.tools?.[LOAD_CAPABILITY_MODULE_TOOL_NAME]).toBeDefined();
    expect(passiveRes.composedSystemPrompt).toContain('[未装载]');

    const explicitRes = await assembleChatRequestContext(makeAssemblerParams('explicit'));
    expect(explicitRes.loadedModules.has('bpmn')).toBe(true);
    expect(explicitRes.tools?.bpmn_start_process).toBeDefined();
    expect(explicitRes.composedSystemPrompt).toContain('[已装载]');
  });
});
