import type { AiPersistedMessage, AiSessionSummary, AiStorageRequestContext } from './storage';

/**
 * M25 session forking, multi-format export/sharing, and compliance retention governance contracts
 * (REQ-02-11, REQ-02-13, REQ-02-14, REQ-02-15)
 */

export const AI_SESSION_FORK_PROVIDER_TOKEN = Symbol('AI_SESSION_FORK_PROVIDER_TOKEN');
export const AI_SESSION_SHARE_PROVIDER_TOKEN = Symbol('AI_SESSION_SHARE_PROVIDER_TOKEN');
export const AI_SESSION_RETENTION_PROVIDER_TOKEN = Symbol('AI_SESSION_RETENTION_PROVIDER_TOKEN');

/**
 * Multi-version revision record for a single assistant message (REQ-02-11)
 */
export interface AiMessageRevision {
  version: number;
  content: string;
  parts?: any[];
  createdAt: string;
}

/**
 * Regenerate request options (includes physical write-operation deduplication lock)
 */
export interface AiRegenerateOptions {
  targetMessageId?: string;
  disableWriteTools?: boolean;
}

/**
 * Session fork input parameters (REQ-02-13)
 */
export interface ForkSessionDto {
  messageId: string;
  title?: string;
}

/**
 * Session fork result
 */
export interface ForkSessionResult {
  sourceSessionId: string;
  sourceMessageId: string;
  newSession: AiSessionSummary;
  clonedMessageCount: number;
}

/**
 * Session branch tree node (from closure table admin_ai_session_closure)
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
 * Input parameters for creating a read-only redacted share snapshot (REQ-02-14)
 */
export interface CreateSessionShareDto {
  title?: string;
  expiresInDays?: number | null;
}

/**
 * Team read-only redacted share snapshot record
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
 * Tenant-level session retention policy configuration (REQ-02-15)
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
 * Organization-wide session audit search parameters (REQ-02-15)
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
 * Offboarded employee session handover/archival input parameters (REQ-02-15)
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
 * Session fork persistence SPI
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
 * Team read-only redacted share persistence SPI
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
 * Tenant-level session retention and compliance governance SPI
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
