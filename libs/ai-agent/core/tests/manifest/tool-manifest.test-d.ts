import { describe, it, expectTypeOf } from 'vitest';
import { z } from 'zod';
import type {
  ToolManifest,
  ServerToolManifest,
  ClientToolManifest,
} from '../../src/manifest/tool-manifest.interface';
import { ExecutionMode } from '../../src/enums/execution-mode';

describe('ToolManifest type contracts', () => {
  it('validates complete server, client, and negative manifest type assertions', () => {
    // 1. 合法声明断言：全部必填字段 (包含 label、可选 wireSchema 与 outputSchema) 均齐全
    const validTool: ToolManifest = {
      name: 'test_tool',
      label: '测试工具',
      description: 'Test Description',
      target: 'server',
      executionMode: ExecutionMode.AUTONOMOUS,
      parameters: z.object({ query: z.string() }),
      wireSchema: z.object({ query: z.string() }),
      outputSchema: z.object({ result: z.string() }),
      execute: async () => ({ result: 'ok' }),
    };
    expectTypeOf(validTool).toMatchTypeOf<ToolManifest>();

    const validJsonWireTool: ServerToolManifest = {
      name: 'test_json_wire_tool',
      label: 'JSON WireSchema 工具',
      description: '支持显式 JSON Schema wireSchema',
      target: 'server',
      parameters: z.preprocess((v) => v, z.object({ q: z.string() })),
      wireSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
      outputSchema: z.object({ ok: z.boolean() }),
      execute: async () => ({ ok: true }),
    };
    expectTypeOf(validJsonWireTool).toMatchTypeOf<ServerToolManifest>();

    // 2. 负向断言：仅缺少 outputSchema 必须触发类型错误
    // @ts-expect-error Property 'outputSchema' is missing in type '{ name: string; label: string; description: string; target: "server"; executionMode: ExecutionMode; parameters: z.ZodObject<{ query: z.ZodString; }, "strip", z.ZodTypeAny, { query: string; }, { query: string; }>; execute: () => Promise<{ result: string; }>; }' but required in type 'BaseToolManifest<any, any>'.
    const invalidTool: ToolManifest = {
      name: 'invalid_tool',
      label: '测试工具',
      description: 'Missing outputSchema only',
      target: 'server',
      executionMode: ExecutionMode.AUTONOMOUS,
      parameters: z.object({ query: z.string() }),
      execute: async () => ({ result: 'ok' }),
    };

    // 3. 客户端工具契约：省略 execute 合法
    const clientToolWithoutExec: ClientToolManifest = {
      name: 'client_ui_tool_1',
      label: '客户端工具1',
      description: 'UI 交互工具，无服务端执行体',
      target: 'client',
      parameters: z.object({ elementId: z.string() }),
      outputSchema: z.object({ success: z.boolean() }),
    };
    expectTypeOf(clientToolWithoutExec).toMatchTypeOf<ClientToolManifest>();

    // 4. 客户端工具契约：提供 execute 同样合法
    const clientToolWithExec: ClientToolManifest = {
      name: 'client_ui_tool_2',
      label: '客户端工具2',
      description: '带前端本地执行体的客户端工具',
      target: 'client',
      parameters: z.object({ elementId: z.string() }),
      outputSchema: z.object({ success: z.boolean() }),
      execute: async () => ({ success: true }),
    };
    expectTypeOf(clientToolWithExec).toMatchTypeOf<ClientToolManifest>();

    // 5. 服务端工具契约：缺少 execute 必须静态报错
    // @ts-expect-error Property 'execute' is missing in type '{ name: string; label: string; description: string; target: "server"; parameters: z.ZodObject<{}>; outputSchema: z.ZodObject<{}>; }' but required in type 'ServerToolManifest<any, any>'.
    const invalidServerTool: ServerToolManifest = {
      name: 'server_tool_missing_exec',
      label: '服务端工具',
      description: '服务端工具缺少 execute 函数',
      target: 'server',
      parameters: z.object({}),
      outputSchema: z.object({}),
    };
    void invalidTool;
    void invalidServerTool;
  });
});
