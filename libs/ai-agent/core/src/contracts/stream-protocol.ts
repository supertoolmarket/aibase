/**
 * AI SDK 4 streaming data protocol chunk prefix enum
 * Strictly aligned with the M02 implementation specification
 */
export enum StreamChunkType {
  TEXT_DELTA = '0',                  // 0: Text Delta
  DATA_PART = '2',                   // 2: Data Part
  ERROR_PART = '3',                  // 3: Error Part
  MESSAGE_ANNOTATION = '8',          // 8: Message Annotation
  TOOL_CALL = '9',                   // 9: Tool Call
  TOOL_RESULT = 'a',                 // a: Tool Result
  TOOL_CALL_STREAMING_START = 'b',   // b: Tool Streaming Start
  TOOL_CALL_DELTA = 'c',             // c: Tool Call Delta
  FINISH_MESSAGE = 'd',              // d: Finish Message
  FINISH_STEP = 'e',                 // e: Finish Step
  START_STEP = 'f',                  // f: Start Step
  REASONING_DELTA = 'g',             // g: Reasoning Delta
  SOURCE_PART = 'h',                 // h: Source Part
  REDACTED_REASONING = 'i',          // i: Redacted Reasoning
  REASONING_SIGNATURE = 'j',         // j: Reasoning Signature
  FILE_PART = 'k',                   // k: File Part
}

/** Set of all valid chunk prefix characters */
export const VALID_STREAM_CHUNK_PREFIXES: ReadonlySet<string> = new Set(
  Object.values(StreamChunkType)
);

/**
 * W3C SSE whitespace stripping helper:
 * Strips at most one single ASCII space (U+0020) immediately following ':', preserving any subsequent spaces as payload.
 * 
 * Example:
 * `data: 0:"hello"` -> `data:0:"hello"`
 * `data:  0:"hello"` -> `data: 0:"hello"` (only the first space is stripped)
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
 * Parse a single AI SDK 4 stream protocol chunk line (e.g. `0:"text"` or `8:[{...}]`).
 * Returns null or throws on invalid prefix or malformed payload.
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
 * Shared AI Agent HTTP request header constants
 */
export const AI_AGENT_TASK_ID_HEADER = 'x-agent-task-id';
export const AI_AGENT_TIMESTAMP_HEADER = 'x-agent-task-timestamp';
export const AI_AGENT_TIMESTAMP_HEADER_ALIAS = 'x-agent-timestamp';

