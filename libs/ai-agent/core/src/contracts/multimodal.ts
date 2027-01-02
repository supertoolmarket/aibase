/**
 * M17 multimodal and document attachment parsing contracts ([REQ-01-05])
 */

export type AiAttachmentKind = 'image' | 'document';

export type AiAttachmentStatus = 'pending' | 'parsing' | 'ready' | 'error';

/** Maximum physical size per file: 10 MB */
export const MAX_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024;

/** Maximum attached files per message */
export const MAX_ATTACHMENTS_PER_MESSAGE = 5;

/** Token budget cap for extracted attachment text per turn (truncated with notice if exceeded) */
export const DEFAULT_ATTACHMENT_TOKEN_BUDGET = 16_000;

/** Allowed MIME type and file extension allowlist */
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
  /** Data URL for image attachments (data:image/...;base64,...) */
  dataUrl?: string;
  /** Extracted plain-text/table chunks for document attachments */
  extractedText?: string;
  /** Estimated token count */
  estimatedTokens: number;
  /** Whether the text was truncated due to exceeding the token budget */
  truncated?: boolean;
  /** Original estimated token count before truncation */
  originalTokens?: number;
  /** Warning messages emitted during parsing */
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
