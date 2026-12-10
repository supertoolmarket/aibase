/**
 * AI 智能助手持久化存储抽象契约与注入令牌
 *
 * 遵循架构规范：核心包仅声明存储协议与类型，零绑定具体数据库驱动
 */

export interface AiSessionSummary {
  id: string;
  tenantId: string;
  userId: string;
  title: string;
  model?: string | null;
  systemPrompt?: string | null;
  pinned: boolean;
  status: 'active' | 'archived' | 'deleted' | string;
  isArchived?: boolean;
  forkedFromId?: string | null;
  forkedFromMessageId?: string | null;
  lastSeq: number;
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  creator?: string | null;
  updater?: string | null;
}

export interface CreateSessionDto {
  title?: string;
  model?: string;
  systemPrompt?: string;
  pinned?: boolean;
  isArchived?: boolean;
  metadata?: Record<string, unknown>;
}

export interface UpdateSessionDto {
  title?: string;
  pinned?: boolean;
  isArchived?: boolean;
  status?: 'active' | 'archived' | 'deleted' | string;
  model?: string;
  systemPrompt?: string;
  metadata?: Record<string, unknown>;
}

export interface ListSessionsDto {
  page?: number;
  pageSize?: number;
  pinnedFirst?: boolean;
  status?: 'active' | 'archived' | 'deleted' | string;
  isArchived?: boolean;
  keyword?: string;
}

export interface AiPersistedMessage {
  id: string;
  sessionId: string;
  tenantId: string;
  role: 'user' | 'assistant' | 'system' | 'tool' | string;
  content: string;
  parts: any[]; // 直接持久化 AI SDK 4 标准 UIMessage['parts']
  stepIndex: number;
  seq: number;
  version: number;
  modelUsage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    [key: string]: any;
  } | null;
  finishReason?: string | null;
  exitReason?: string | null;
  isError?: boolean;
  createdAt?: string;
  completedAt?: string | null;
}

export interface AiStorageRequestContext {
  tenantId: string;
  memberId: string;
  accountId?: string;
  isPlatformOperator?: boolean;
  isPlatformTenant?: boolean;
  role?: string;
}

export interface AiUpsertMessagesResult {
  success: boolean;
  affectedRows: number;
  conflict?: {
    id: string;
    currentVersion: number;
    isTerminal?: boolean;
  };
}

export interface AiStorageProvider {
  createSession(ctx: AiStorageRequestContext, input: CreateSessionDto): Promise<AiSessionSummary>;
  ensureSessionExists?(
    ctx: AiStorageRequestContext,
    sessionId: string,
    defaults?: CreateSessionDto,
  ): Promise<AiSessionSummary>;
  listSessions(ctx: AiStorageRequestContext, query?: ListSessionsDto): Promise<{ items: AiSessionSummary[]; total: number }>;
  getSession(ctx: AiStorageRequestContext, sessionId: string): Promise<AiSessionSummary | null>;
  updateSession(ctx: AiStorageRequestContext, sessionId: string, patch: UpdateSessionDto): Promise<void>;
  deleteSession(ctx: AiStorageRequestContext, sessionId: string): Promise<void>;
  clearSessions?(ctx: AiStorageRequestContext): Promise<{ count: number } | void>;
  upsertMessages(ctx: AiStorageRequestContext, sessionId: string, messages: AiPersistedMessage[]): Promise<AiUpsertMessagesResult>;
  listMessages(ctx: AiStorageRequestContext, sessionId: string): Promise<{ messages: AiPersistedMessage[]; activeTask?: any }>;
}

/** 存储服务全局依赖注入令牌 */
export const STORAGE_PROVIDER_TOKEN = Symbol('STORAGE_PROVIDER_TOKEN');
