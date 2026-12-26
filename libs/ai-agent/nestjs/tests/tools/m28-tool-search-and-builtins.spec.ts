import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { ExecutionMode } from '@supertoolmarket/ai-agent-core';
import { ToolSearchService } from '../../src/tools/tool-search.service';
import { WorkflowEngineService } from '../../src/workflows/workflow-engine.service';
import {
  createUniversalHttpTool,
  sanitizeHttpResponseBody,
} from '../../src/tools/built-in/universal-http.tool';
import { createWebSearchTool } from '../../src/tools/built-in/web-search.tool';
import { SafeFetchService } from '../../src/security/safe-fetch';

describe('M28 动态工具检索、固化工作流、安全 HTTP 与实时搜索', () => {
  it('1. ToolSearchService 在 60 个工具下动态裁剪至 Top-15，Schema 体积减少 70%+，24 个以内全量保留', async () => {
    const searchService = new ToolSearchService();
    const toolsMap: Record<string, any> = {};

    const smallToolsMap: Record<string, any> = {};
    for (let i = 0; i < 24; i++) {
      smallToolsMap[`small_tool_${i}`] = {
        label: `常规工具 ${i}`,
        description: `常规业务操作 ${i}`,
      };
    }
    const smallRes = await searchService.selectToolsForQuery('常规业务', smallToolsMap);
    expect(smallRes.result.activated).toBe(false);
    expect(smallRes.result.selectedNames).toHaveLength(24);

    for (let i = 0; i < 58; i++) {
      toolsMap[`mock_tool_${i}`] = {
        label: `通用辅助工具 ${i}`,
        description: `执行日常报表与系统统计任务编号 ${i}`,
        parameters: { jsonSchema: { properties: { targetId: {}, filter: {}, page: {} } } },
      };
    }
    toolsMap['enterprise_ic_query'] = {
      label: '查询企业工商信息',
      description: '查询目标公司最新工商注册信息、法人代表与经营异常',
      parameters: { jsonSchema: { properties: { companyName: {} } } },
    };
    toolsMap['approval_transfer_task'] = {
      label: '审批转办待办',
      description: '将当前待办审批任务转办给指定同事处理',
      parameters: { jsonSchema: { properties: { taskId: {}, targetUserId: {} } } },
    };

    const rawSchemaSize = JSON.stringify(toolsMap).length;

    const icRes = await searchService.selectToolsForQuery('查询某公司最新工商信息', toolsMap);
    expect(icRes.result.activated).toBe(true);
    expect(icRes.result.selectedNames).toHaveLength(15);
    expect(icRes.result.selectedNames).toContain('enterprise_ic_query');

    const prunedSchemaSize = JSON.stringify(icRes.tools).length;
    const reductionRatio = 1 - prunedSchemaSize / rawSchemaSize;
    expect(reductionRatio).toBeGreaterThan(0.7);

    const todoRes = await searchService.selectToolsForQuery('帮我把待办审批转办一下', toolsMap);
    expect(todoRes.result.selectedNames).toContain('approval_transfer_task');
  });

  it('2. WorkflowEngineService 严格按状态机推进（守卫阻断跳步、人工挂起与恢复、防环路）', async () => {
    const engine = new WorkflowEngineService();
    engine.registerWorkflow({
      id: 'approval_precheck',
      name: '标准审批前置核验',
      version: '1.0',
      initialState: 'check_amount',
      maxTransitions: 10,
      nodes: {
        check_amount: {
          id: 'check_amount',
          label: '金额校验',
          guard: (ctx) => Number(ctx.amount) > 0,
          execute: async (ctx) => ({ checked: true, amount: Number(ctx.amount) }),
          next: 'human_gate',
        },
        human_gate: {
          id: 'human_gate',
          label: '人工审批门禁',
          requiresApproval: true,
          execute: async () => ({ approved: true }),
          next: 'finalize',
        },
        finalize: {
          id: 'finalize',
          label: '完成归档',
          execute: async () => ({ finalized: true }),
          next: null,
        },
      },
    });

    // 守卫拒绝：amount <= 0 阻断执行
    const guardBlocked = await engine.executeWorkflow('approval_precheck', { amount: -10 });
    expect(guardBlocked.status).toBe('failed');
    expect(guardBlocked.steps[0].state).toBe('skipped');

    // 正常进入人工审批挂起 -> resumeWorkflow 断点续跑完成
    const waiting = await engine.executeWorkflow('approval_precheck', { amount: 500 });
    expect(waiting.status).toBe('waiting_approval');
    expect(waiting.currentState).toBe('human_gate');

    const resumed = await engine.resumeWorkflow(waiting, { approveNodeId: 'human_gate' });
    expect(resumed.status).toBe('completed');
    expect(resumed.visitedStates).toEqual(['check_amount', 'human_gate', 'finalize']);
    expect(resumed.context.finalized).toBe(true);

    // 环路死循环保护
    engine.registerWorkflow({
      id: 'loop_wf',
      name: 'Loop',
      version: '1.0',
      initialState: 'a',
      maxTransitions: 3,
      nodes: {
        a: { id: 'a', label: 'A', execute: async () => {}, next: 'b' },
        b: { id: 'b', label: 'B', execute: async () => {}, next: 'a' },
      },
    });
    const loopRes = await engine.executeWorkflow('loop_wf', {});
    expect(loopRes.status).toBe('failed');
    expect(loopRes.errorMessage).toContain('maxTransitions');
  });

  it('3. universal_http_request 阻断私网 SSRF、HTML 去毒裁剪、AbortSignal 级联与写方法 HITL 拦截', async () => {
    const safeFetch = new SafeFetchService();
    const httpTool = createUniversalHttpTool({ safeFetch });

    // SSRF 阻断 127.0.0.1 与 169.254.169.254
    await expect(
      httpTool.execute({ url: 'http://127.0.0.1:3008/health', method: 'GET' }, {}),
    ).rejects.toThrow();
    await expect(
      httpTool.execute({ url: 'http://169.254.169.254/latest/meta-data/', method: 'GET' }, {}),
    ).rejects.toThrow();

    // 写方法未经 HITL 确认拦截
    const postRes = await httpTool.execute(
      { url: 'https://example.com/api/items', method: 'POST', body: { a: 1 } },
      {},
    );
    expect(postRes.requiresApproval).toBe(true);
    expect(postRes.executionMode).toBe(ExecutionMode.HITL_CONFIRM);

    // AbortSignal 已中止立即取消
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(
      httpTool.execute({ url: 'https://example.com', method: 'GET' }, { abortSignal: ctrl.signal }),
    ).rejects.toThrow();

    // HTML 去脚本去标签并截断
    const cleaned = sanitizeHttpResponseBody(
      `<html><script>alert(1)</script><body><p>Hello</p> ${'A'.repeat(5000)}</body></html>`,
      'text/html',
      100,
    );
    expect(cleaned.truncated).toBe(true);
    expect(cleaned.text).not.toContain('alert(1)');
    expect(cleaned.text).toContain('Hello');
    expect(cleaned.text.length).toBeLessThanOrEqual(100);
  });

  it('4. web_search 正常返回 Top-5 带角标摘要，5s 超时或 402 欠费优雅降级', async () => {
    const okTool = createWebSearchTool({
      provider: {
        providerName: 'mock-tavily',
        search: async () => [
          { index: 1, title: 'Node 22 发布', url: 'https://nodejs.org', snippet: '新特性摘要' },
          { index: 2, title: 'NestJS 11', url: 'https://nestjs.com', snippet: '性能提升' },
        ],
      },
    });
    const okRes = await okTool.execute({ query: 'Node 22', maxResults: 5 }, {});
    expect(okRes.degraded).toBeUndefined();
    expect(okRes.citations).toHaveLength(2);
    expect(okRes.citations[0]).toEqual({ index: 1, title: 'Node 22 发布', url: 'https://nodejs.org' });

    // 402 欠费降级
    const billingErrTool = createWebSearchTool({
      provider: {
        providerName: 'mock-tavily',
        search: async () => {
          const err: any = new Error('Payment Required');
          err.status = 402;
          throw err;
        },
      },
    });
    const degraded402 = await billingErrTool.execute({ query: 'test', maxResults: 5 }, {});
    expect(degraded402.degraded).toBe(true);
    expect(degraded402.degradedReason).toBe('QUOTA_OR_BILLING_ERROR_402');
    expect(degraded402.results).toEqual([]);

    // 5s 硬超时降级（fake timers）
    vi.useFakeTimers();
    const hangTool = createWebSearchTool({
      provider: {
        providerName: 'mock-hang',
        search: () => new Promise(() => {}),
      },
    });
    const pendingPromise = hangTool.execute({ query: 'slow', maxResults: 5 }, {});
    await vi.advanceTimersByTimeAsync(5_100);
    const timeoutRes = await pendingPromise;
    vi.useRealTimers();
    expect(timeoutRes.degraded).toBe(true);
    expect(timeoutRes.degradedReason).toBe('TIMEOUT_5000MS');
  });

  it('universal_http_request 透传 truncateOnMaxBytes: true 与 ctx.abortSignal，且 web_search 级联用户中止信号', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      status: 200,
      headers: { 'content-type': 'text/plain' },
      url: 'https://example.com',
      text: () => 'ok',
    });
    const httpTool = createUniversalHttpTool({
      safeFetch: { fetch: fetchSpy } as any,
    });
    const userAbortCtrl = new AbortController();
    await httpTool.execute(
      { url: 'https://example.com', method: 'GET' },
      { abortSignal: userAbortCtrl.signal },
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://example.com/',
      expect.objectContaining({
        truncateOnMaxBytes: true,
        signal: userAbortCtrl.signal,
      }),
    );

    let capturedSignal: AbortSignal | undefined;
    const searchAbortCtrl = new AbortController();
    const searchTool = createWebSearchTool({
      provider: {
        providerName: 'mock-abort',
        search: (_q, opts) => {
          capturedSignal = opts.signal;
          return new Promise(() => {});
        },
      },
    });
    const searchPromise = searchTool.execute(
      { query: 'abort test', maxResults: 3 },
      { abortSignal: searchAbortCtrl.signal },
    );
    searchAbortCtrl.abort();
    const abortRes = await searchPromise;
    expect(capturedSignal?.aborted).toBe(true);
    expect(abortRes.degraded).toBe(true);
    expect(abortRes.degradedReason).toBe('WEB_SEARCH_ABORTED');
  });

  it('SafeFetchService 支持 truncateOnMaxBytes 截断返回与 AbortSignal 物理销毁连接', async () => {
    const http = await import('node:http');
    const { SafeFetchService } = await import('../../src/security/safe-fetch');
    const server = http.createServer((req, res) => {
      if (req.url === '/large') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('0123456789ABCDEFGHIJ');
      } else {
        // /hang: 保持挂起直到客户端销毁连接
        res.writeHead(200, { 'Content-Type': 'text/plain' });
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as any).port;

    try {
      const safeFetch = new SafeFetchService();
      const truncatedRes = await (safeFetch as any).executePinnedHttpRequest(
        new URL(`http://127.0.0.1:${port}/large`),
        '127.0.0.1',
        4,
        {
          method: 'GET',
          timeoutMs: 2000,
          maxResponseBytes: 10,
          truncateOnMaxBytes: true,
        },
      );
      expect(truncatedRes.status).toBe(200);
      expect(truncatedRes.text()).toBe('0123456789');

      await expect(
        (safeFetch as any).executePinnedHttpRequest(
          new URL(`http://127.0.0.1:${port}/large`),
          '127.0.0.1',
          4,
          {
            method: 'GET',
            timeoutMs: 2000,
            maxResponseBytes: 10,
          },
        ),
      ).rejects.toThrow(/exceeded maxResponseBytes/i);

      const ctrl = new AbortController();
      const reqPromise = (safeFetch as any).executePinnedHttpRequest(
        new URL(`http://127.0.0.1:${port}/hang`),
        '127.0.0.1',
        4,
        {
          method: 'GET',
          timeoutMs: 5000,
          maxResponseBytes: 1024,
          signal: ctrl.signal,
        },
      );
      setTimeout(() => ctrl.abort(), 30);
      await expect(reqPromise).rejects.toThrow(/aborted/i);
    } finally {
      server.close();
    }
  });

  it('WorkflowEngineService.resumeWorkflow 保留历史已审批节点且 createWorkflowToolManifest 透传 accountId', async () => {
    const { WorkflowEngineService } = await import('../../src/workflows/workflow-engine.service');
    const auditRecordMock = vi.fn().mockResolvedValue(undefined);
    const engine = new WorkflowEngineService({ recordBestEffort: auditRecordMock } as any);

    const seenApprovedHistory: string[][] = [];
    const manifest = engine.createWorkflowToolManifest(
      {
        id: 'two_stage_approval',
        name: '双级审批工作流',
        initialState: 'step1',
        nodes: {
          step1: {
            id: 'step1',
            label: '一级审批',
            requiresApproval: true,
            execute: async (_ctx, rt) => {
              seenApprovedHistory.push(Array.from(rt.approvedNodes));
              return { s1: true };
            },
            next: 'step2',
          },
          step2: {
            id: 'step2',
            label: '二级审批',
            requiresApproval: true,
            execute: async (_ctx, rt) => {
              seenApprovedHistory.push(Array.from(rt.approvedNodes));
              return { s2: true };
            },
          },
        },
      },
      (await import('zod')).z.object({ title: (await import('zod')).z.string() }),
    );

    const trace1 = await manifest.execute(
      { title: '测试单' },
      { tenantId: 't1', userId: 'm1', extra: { accountId: 'acc-99' } },
    );
    expect(trace1.status).toBe('waiting_approval');
    expect(trace1.currentState).toBe('step1');
    expect(auditRecordMock).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'acc-99' }),
      expect.objectContaining({ actorAccountId: 'acc-99' }),
    );

    const trace2 = await engine.resumeWorkflow(trace1, {
      approveNodeId: 'step1',
    });
    expect(trace2.status).toBe('waiting_approval');
    expect(trace2.currentState).toBe('step2');

    const trace3 = await engine.resumeWorkflow(trace2, {
      approveNodeId: 'step2',
    });
    expect(trace3.status).toBe('completed');
    expect(seenApprovedHistory[1]).toEqual(expect.arrayContaining(['step1', 'step2']));
  });
});
