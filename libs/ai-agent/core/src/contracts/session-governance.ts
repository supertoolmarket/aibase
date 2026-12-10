import type { AiPersistedMessage, AiSessionSummary, AiStorageRequestContext } from './storage';

/**
 * M25 会话分叉、多格式导出共享与合规留存治理契约
 * (REQ-02-11, REQ-02-13, REQ-02-14, REQ-02-15)
 */

export const AI_SESSION_FORK_PROVIDER_TOKEN = Symbol('AI_SESSION_FORK_PROVIDER_TOKEN');
export const AI_SESSION_SHARE_PROVIDER_TOKEN = Symbol('AI_SESSION_SHARE_PROVIDER_TOKEN');
export const AI_SESSION_RETENTION_PROVIDER_TOKEN = Symbol('AI_SESSION_RETENTION_PROVIDER_TOKEN');

/**
 * 单条助手消息的多版本修订记录 (REQ-02-11)
 */
export interface AiMessageRevision {
  version: number;
  content: string;
  parts?: any[];
  createdAt: string;
}

/**
 * 重新生成请求选项（含写操作物理防重锁）
 */
export interface AiRegenerateOptions {
  targetMessageId?: string;
  disableWriteTools?: boolean;
}

/**
 * 会话分叉入参 (REQ-02-13)
 */
export interface ForkSessionDto {
  messageId: string;
  title?: string;
}

/**
 * 会话分叉结果
 */
export interface ForkSessionResult {
  sourceSessionId: string;
  sourceMessageId: string;
  newSession: AiSessionSummary;
  clonedMessageCount: number;
}

/**
 * 会话分支树节点（来自闭包表 admin_ai_session_closure）
 */
export interface SessionBranchNode {
  sessionId: string;
  title: string;
  forkedFromId?: string | null;
  forkedFromMessageId?: string | null;
  depth: number;
  createdAt: string;
}

/**
 * 创建只读脱敏分享快照入参 (REQ-02-14)
 */
export interface CreateSessionShareDto {
  title?: string;
  expiresInDays?: number | null;
}

/**
 * 团队只读脱敏分享快照记录
 */
export interface AiSessionShareRecord {
  id: string;
  tenantId: string;
  sessionId: string;
  shareToken: string;
  title: string;
  watermarkText: string;
  signatureHash: string;
  sanitizedMessages: Array<{
    id: string;
    role: string;
    content: string;
    parts?: any[];
    createdAt?: string;
  }>;
  createdBy: string;
  expiresAt?: string | null;
  revokedAt?: string | null;
  viewCount: number;
  createdAt: string;
}

/**
 * 租户级会话留存策略配置 (REQ-02-15)
 */
export type AiSessionRetentionAction = 'archive' | 'purge';

export interface AiSessionRetentionPolicy {
  tenantId: string;
  retentionDays: number;
  action: AiSessionRetentionAction;
  enabled: boolean;
  updatedBy?: string | null;
  updatedAt?: string;
}

export const DEFAULT_SESSION_RETENTION_POLICY = {
  retentionDays: 180,
  action: 'archive' as AiSessionRetentionAction,
  enabled: true,
} as const;

export interface UpsertSessionRetentionPolicyDto {
  retentionDays?: number;
  action?: AiSessionRetentionAction;
  enabled?: boolean;
}

/**
 * 全员会话审计检索入参 (REQ-02-15)
 */
export interface SessionAuditQueryDto {
  memberId?: string;
  keyword?: string;
  status?: string;
  isArchived?: boolean;
  fromDate?: string;
  toDate?: string;
  page?: number;
  pageSize?: number;
}

/**
 * 离职员工会话移交/封存入参 (REQ-02-15)
 */
export interface TransferMemberSessionsDto {
  fromMemberId: string;
  toMemberId?: string;
  toAccountId?: string;
  archiveOnly?: boolean;
}

export interface TransferMemberSessionsResult {
  fromMemberId: string;
  toMemberId?: string;
  archiveOnly: boolean;
  affectedCount: number;
}

export interface RetentionCleanupSummary {
  tenantsScanned: number;
  archivedCount: number;
  purgedCount: number;
}

/**
 * 会话分叉持久化 SPI
 */
export interface AiSessionForkProvider {
  forkSession(
    ctx: AiStorageRequestContext,
    sessionId: string,
    dto: ForkSessionDto,
  ): Promise<ForkSessionResult>;
  listBranches(
    ctx: AiStorageRequestContext,
    sessionId: string,
  ): Promise<SessionBranchNode[]>;
}

/**
 * 团队只读脱敏分享持久化 SPI
 */
export interface AiSessionShareProvider {
  createShare(
    ctx: AiStorageRequestContext,
    input: {
      sessionId: string;
      title: string;
      watermarkText: string;
      signatureHash: string;
      sanitizedMessages: AiSessionShareRecord['sanitizedMessages'];
      expiresAt?: string | null;
    },
  ): Promise<AiSessionShareRecord>;
  getShareByToken(
    ctx: AiStorageRequestContext,
    token: string,
  ): Promise<AiSessionShareRecord | null>;
  listSharesBySession(
    ctx: AiStorageRequestContext,
    sessionId: string,
  ): Promise<AiSessionShareRecord[]>;
  revokeShare(
    ctx: AiStorageRequestContext,
    shareId: string,
  ): Promise<boolean>;
}

/**
 * 租户级会话留存与合规治理 SPI
 */
export interface AiSessionRetentionProvider {
  getPolicy(ctx: AiStorageRequestContext): Promise<AiSessionRetentionPolicy>;
  upsertPolicy(
    ctx: AiStorageRequestContext,
    dto: UpsertSessionRetentionPolicyDto,
  ): Promise<AiSessionRetentionPolicy>;
  searchTenantSessions(
    ctx: AiStorageRequestContext,
    query: SessionAuditQueryDto,
  ): Promise<{ items: AiSessionSummary[]; total: number }>;
  transferMemberSessions(
    ctx: AiStorageRequestContext,
    dto: TransferMemberSessionsDto,
  ): Promise<TransferMemberSessionsResult>;
  runRetentionSweep(ctx?: AiStorageRequestContext): Promise<RetentionCleanupSummary>;
}

export interface SessionSnapshotSource {
  session: AiSessionSummary;
  messages: AiPersistedMessage[];
}
