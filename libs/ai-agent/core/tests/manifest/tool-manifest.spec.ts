import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import type {
  ToolManifest,
  ServerToolManifest,
  ClientToolManifest,
  ToolExecutionContext,
} from '../../src/manifest/tool-manifest.interface';
import { ExecutionMode } from '../../src/enums/execution-mode';

describe('ToolManifest Unified Contract Validation (UT-M06-CORE-01)', () => {
  it('应支持合法的 ServerToolManifest 与 ClientToolManifest 结构与运行时 Zod 校验', async () => {
    const serverTool: ServerToolManifest<{ keyword: string }, { count: number; items: string[] }> = {
      name: 'search_records',
      label: '搜索记录',
      description: '根据关键词检索单据',
      target: 'server',
      executionMode: ExecutionMode.AUTONOMOUS,
      requiredOpCode: 'op:approval:todo',
      parameters: z.object({
        keyword: z.string().min(1),
      }),
      outputSchema: z.object({
        count: z.number().int().nonnegative(),
        items: z.array(z.string()),
      }),
      execute: async (args, ctx) => {
        const parsed = serverTool.parameters.parse(args);
        expect(ctx.tenantId).toBe('t-01');
        return {
          count: 1,
          items: [`Item matching: ${parsed.keyword}`],
        };
      },
    };

    const clientTool: ClientToolManifest<{ filter: string }, { applied: boolean }> = {
      name: 'apply_view_filter',
      label: '筛选当前视图',
      description: '在客户端视图应用过滤条件',
      target: 'client',
      menuCode: 'approval-todo',
      executionMode: ExecutionMode.AUTONOMOUS,
      parameters: z.object({ filter: z.string() }),
      outputSchema: z.object({ applied: z.boolean() }),
    };

    const manifests: ToolManifest[] = [serverTool, clientTool];
    expect(manifests).toHaveLength(2);
    expect(manifests[0].target).toBe('server');
    expect(manifests[1].target).toBe('client');

    const ctx: ToolExecutionContext = {
      tenantId: 't-01',
      userId: 'u-01',
      userName: '张三',
      permissions: ['op:approval:todo'],
    };

    const result = await serverTool.execute({ keyword: 'BPM' }, ctx);
    const validatedOutput = serverTool.outputSchema.parse(result);
    expect(validatedOutput).toEqual({
      count: 1,
      items: ['Item matching: BPM'],
    });
  });

  it('支持全部 ExecutionMode 枚举值与 ToolExecutionContext 权限结构', () => {
    const hitlTool: ToolManifest = {
      name: 'approve_order',
      label: '审批同意',
      description: '需人在回路确认的审批动作',
      target: 'server',
      executionMode: ExecutionMode.HITL_CONFIRM,
      escalateToHuman: true,
      parameters: z.object({ taskId: z.string() }),
      outputSchema: z.object({ approved: z.boolean() }),
      execute: async () => ({ approved: true }),
    };

    const humanOnlyTool: ToolManifest = {
      name: 'finalize_financial_sign',
      label: '财务终审签章',
      description: '仅人工操作动作',
      target: 'client',
      executionMode: ExecutionMode.HUMAN_ONLY,
      parameters: z.object({ id: z.string() }),
      outputSchema: z.void(),
    };

    expect(hitlTool.executionMode).toBe('hitl_confirm');
    expect(hitlTool.escalateToHuman).toBe(true);
    expect(humanOnlyTool.executionMode).toBe('human_only');
  });
});
