/**
 * M17 多模态与文档附件解析契约 ([REQ-01-05])
 */

export type AiAttachmentKind = 'image' | 'document';

export type AiAttachmentStatus = 'pending' | 'parsing' | 'ready' | 'error';

/** 单文件物理体积上限：10 MB */
export const MAX_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024;

/** 单条消息最多附加文件数 */
export const MAX_ATTACHMENTS_PER_MESSAGE = 5;

/** 单次附件文本 Token 预算上限（超出将自动截断并提示） */
export const DEFAULT_ATTACHMENT_TOKEN_BUDGET = 16_000;

/** 允许上传的 MIME / 扩展名白名单 */
export const ALLOWED_IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;

export const ALLOWED_DOCUMENT_EXTENSIONS = [
  '.pdf',
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.json',
  '.xlsx',
  '.xls',
  '.docx',
] as const;

export interface AiAttachmentItem {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  kind: AiAttachmentKind;
  /** 图片类附件的 Data URL (data:image/...;base64,...) */
  dataUrl?: string;
  /** 文档类附件解析提取的纯文本/表格切片 */
  extractedText?: string;
  /** 估算占用 Token 数 */
  estimatedTokens: number;
  /** 是否因超出 Token 预算而发生截断 */
  truncated?: boolean;
  /** 原始估算 Token 数（截断前） */
  originalTokens?: number;
  /** 解析附带的预警信息 */
  warnings?: string[];
  status: AiAttachmentStatus;
  errorMessage?: string;
}

export interface AttachmentParseResult {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  kind: AiAttachmentKind;
  dataUrl?: string;
  extractedText: string;
  pageCount?: number;
  sheetNames?: string[];
  estimatedTokens: number;
  truncated: boolean;
  originalTokens: number;
  warnings: string[];
}

export interface ChatAttachmentPayload {
  id?: string;
  name: string;
  mimeType: string;
  kind: AiAttachmentKind;
  dataUrl?: string;
  extractedText?: string;
  estimatedTokens?: number;
  truncated?: boolean;
}
