import type { Response } from 'express';
import type { McpJsonRpcRequest, ToolExecutionContext } from '@supertoolmarket/ai-agent-core';
import type { McpServerService } from './mcp-server.service';

/**
 * M32 MCP Server 标准控制器基类（供宿主控制器继承或委托）
 * - 支持 Streamable HTTP JSON-RPC 2.0（单请求与批处理）
 * - 支持 SSE 兼容端点心跳流
 */
export class McpServerControllerBase {
  constructor(protected readonly mcpServerService: McpServerService) {}

  protected async handleHttpRpc(
    body: McpJsonRpcRequest | McpJsonRpcRequest[],
    ctx: ToolExecutionContext,
    res: Response,
  ): Promise<void> {
    if (Array.isArray(body)) {
      const results = [];
      for (const item of body) {
        const reply = await this.mcpServerService.handleJsonRpc(item, ctx);
        if (reply !== null) results.push(reply);
      }
      if (results.length === 0) {
        res.status(202).end();
        return;
      }
      res.status(200).json(results);
      return;
    }

    const reply = await this.mcpServerService.handleJsonRpc(body, ctx);
    if (reply === null) {
      res.status(202).end();
      return;
    }
    res.status(200).json(reply);
  }

  protected handleSseStream(endpointUrl: string, res: Response): void {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    if (typeof (res as any).flushHeaders === 'function') {
      (res as any).flushHeaders();
    }
    res.write(`event: endpoint\ndata: ${endpointUrl}\n\n`);

    const timer = setInterval(() => {
      if (res.writableEnded) {
        clearInterval(timer);
        return;
      }
      res.write(`: ping ${Date.now()}\n\n`);
    }, 25_000);

    res.on('close', () => {
      clearInterval(timer);
    });
  }
}
