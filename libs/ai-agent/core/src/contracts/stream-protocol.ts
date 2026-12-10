/**
 * AI SDK 4 全量数据流协议分块前缀枚举
 * 严格依据《01 M02 实现计划》第 165 行权威定义
 */
export enum StreamChunkType {
  TEXT_DELTA = '0',                  // 0: 文本增量 (Text Delta)
  DATA_PART = '2',                   // 2: 瞬态数据分块 (Data Part)
  ERROR_PART = '3',                  // 3: 致命错误分块 (Error Part)
  MESSAGE_ANNOTATION = '8',          // 8: 消息注解 (Message Annotation)
  TOOL_CALL = '9',                   // 9: 完整工具调用 (Tool Call)
  TOOL_RESULT = 'a',                 // a: 工具执行结果 (Tool Result)
  TOOL_CALL_STREAMING_START = 'b',   // b: 工具流开始 (Tool Streaming Start)
  TOOL_CALL_DELTA = 'c',             // c: 工具参数增量 (Tool Call Delta)
  FINISH_MESSAGE = 'd',              // d: 消息完成元数据 (Finish Message)
  FINISH_STEP = 'e',                 // e: 步骤完成标志 (Finish Step)
  START_STEP = 'f',                  // f: 步骤开始标志 (Start Step)
  REASONING_DELTA = 'g',             // g: 思考链推理增量 (Reasoning Delta)
  SOURCE_PART = 'h',                 // h: 单个引用来源 (Source Part)
  REDACTED_REASONING = 'i',          // i: 脱敏思考内容 (Redacted Reasoning)
  REASONING_SIGNATURE = 'j',         // j: 思考签名校验 (Reasoning Signature)
  FILE_PART = 'k',                   // k: 文件/附件分块 (File Part)
}

/** 所有合法的前缀字符集合 */
export const VALID_STREAM_CHUNK_PREFIXES: ReadonlySet<string> = new Set(
  Object.values(StreamChunkType)
);

/**
 * W3C SSE 规范空格剥除工具函数：
 * 冒号 : 后如果有紧邻的一个 ASCII 空格 (U+0020)，剥除这第一个空格；其余后续空格一律原样保留作为数据内容
 * 
 * 示例：
 * `data: 0:"hello"` -> `data:0:"hello"`
 * `data:  0:"hello"` -> `data: 0:"hello"` (只剥除第一个空格)
 */
export function stripSseOptionalLeadingSpace(line: string): string {
  const colonIndex = line.indexOf(':');
  if (colonIndex === -1) return line;
  const field = line.slice(0, colonIndex);
  let value = line.slice(colonIndex + 1);
  if (value.startsWith(' ')) {
    value = value.slice(1);
  }
  return `${field}:${value}`;
}

export interface ParsedStreamChunk<T = any> {
  type: StreamChunkType;
  payload: T;
  raw: string;
}

/**
 * 解析单个 AI SDK 4 数据流分块行 (例如 `0:"text"` 或 `8:[{...}]`)
 * 若前缀不合法或格式不符合规约，返回 null 或抛出协议违规错误
 */
export function parseAiSdkChunk(line: string): ParsedStreamChunk | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  const colonIdx = trimmed.indexOf(':');
  if (colonIdx === -1) return null;

  const prefix = trimmed.slice(0, colonIdx);
  if (!VALID_STREAM_CHUNK_PREFIXES.has(prefix)) {
    return null;
  }

  const rawValue = trimmed.slice(colonIdx + 1);
  let payload: any;
  try {
    payload = JSON.parse(rawValue);
  } catch {
    payload = rawValue;
  }

  return {
    type: prefix as StreamChunkType,
    payload,
    raw: trimmed,
  };
}

/**
 * AI Agent 统一请求 Header 契约常量
 */
export const AI_AGENT_TASK_ID_HEADER = 'x-agent-task-id';
export const AI_AGENT_TIMESTAMP_HEADER = 'x-agent-task-timestamp';
export const AI_AGENT_TIMESTAMP_HEADER_ALIAS = 'x-agent-timestamp';

