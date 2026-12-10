/**
 * Anthropic Model Context Protocol (MCP) 基础规范契约
 * 对齐 [REQ-08-01] MCP 客户端核心规范
 */

export interface McpTool {
  name: string;
  description?: string;
  inputSchema: {
    type: 'object';
    properties?: Record<string, any>;
    required?: string[];
  };
}

export interface McpResource {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpPromptArgument {
  name: string;
  description?: string;
  required?: boolean;
}

export interface McpPrompt {
  name: string;
  description?: string;
  arguments?: McpPromptArgument[];
}

export interface McpServerCapabilities {
  tools?: Record<string, boolean>;
  resources?: Record<string, boolean>;
  prompts?: Record<string, boolean>;
  logging?: Record<string, boolean>;
}

