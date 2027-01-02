/**
 * M24 task artifact and rich interactive input contracts (REQ-01-07, REQ-01-11, REQ-01-13)
 */

export type AiArtifactKind = 'markdown' | 'csv' | 'json' | 'code' | 'text';

export interface AiArtifactItem {
  id: string;
  title: string;
  fileName: string;
  kind: AiArtifactKind;
  mimeType: string;
  language?: string;
  content: string;
  sizeBytes?: number;
  messageId?: string;
  taskId?: string;
  createdAt: string;
}

export interface AiMentionCandidate {
  id: string;
  label: string;
  category: 'entity' | 'member' | 'process' | 'document';
  description?: string;
  insertText: string;
  meta?: Record<string, unknown>;
}

export interface AiSlashCommandCandidate {
  id: string;
  command: string;
  label: string;
  description?: string;
  insertText: string;
  badge?: string;
}

export interface AiQuickPromptItem {
  id: string;
  title: string;
  prompt: string;
  description?: string;
  category?: string;
}
