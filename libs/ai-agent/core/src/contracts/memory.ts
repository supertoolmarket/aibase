import type { AiStorageRequestContext } from './storage';

/**
 * M18 cross-session long-term memory persistence and basic governance contracts ([REQ-02-07], [REQ-02-08])
 */

export const AI_MEMORY_PROVIDER_TOKEN = Symbol('AI_MEMORY_PROVIDER_TOKEN');
export const AI_MEMORY_GOVERNANCE_PROVIDER_TOKEN = Symbol('AI_MEMORY_GOVERNANCE_PROVIDER_TOKEN');

export type AiMemoryCategory =
  | 'preference'
  | 'profile'
  | 'workflow_habit'
  | 'domain_fact';

export type AiMemorySource = 'auto' | 'manual';
export type AiMemoryStatus = 'active' | 'archived' | 'merged';

export const MAX_MEMORIES_PER_USER = 100;
export const MAX_MEMORY_CONTENT_LENGTH = 500;
export const DEFAULT_MAX_INJECT_MEMORIES = 20;
export const MAX_MEMORY_INJECT_TOKEN_BUDGET = 1_500;

export interface AiUserMemoryItem {
  id: string;
  tenantId: string;
  memberId: string;
  category: AiMemoryCategory;
  factKey: string;
  content: string;
  confidence: number;
  source: AiMemorySource;
  sourceSessionId?: string | null;
  hitCount: number;
  isPinned: boolean;
  status?: AiMemoryStatus;
  archivedAt?: string | null;
  mergedIntoId?: string | null;
  mergedFromIds?: string[];
  decayScore?: number;
  lastUsedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiMemorySettings {
  tenantId: string;
  memberId: string;
  memoryEnabled: boolean;
  autoExtractEnabled: boolean;
  maxInjectItems: number;
  updatedAt: string;
}

export interface UpsertAiUserMemoryInput {
  category: AiMemoryCategory;
  factKey: string;
  content: string;
  confidence?: number;
  source?: AiMemorySource;
  sourceSessionId?: string | null;
  isPinned?: boolean;
}

export interface UpdateAiUserMemoryInput {
  category?: AiMemoryCategory;
  content?: string;
  isPinned?: boolean;
}

export interface UpdateAiMemorySettingsInput {
  memoryEnabled?: boolean;
  autoExtractEnabled?: boolean;
  maxInjectItems?: number;
}

export interface ListAiUserMemoriesQuery {
  category?: AiMemoryCategory;
  keyword?: string;
  limit?: number;
  status?: AiMemoryStatus | 'all';
}

export interface AiMemoryOverviewResponse {
  settings: AiMemorySettings;
  items: AiUserMemoryItem[];
  total: number;
}

export interface AiMemoryProvider {
  getSettings(ctx: AiStorageRequestContext): Promise<AiMemorySettings>;
  updateSettings(
    ctx: AiStorageRequestContext,
    patch: UpdateAiMemorySettingsInput,
  ): Promise<AiMemorySettings>;
  listMemories(
    ctx: AiStorageRequestContext,
    query?: ListAiUserMemoriesQuery,
  ): Promise<AiUserMemoryItem[]>;
  getMemoryById(
    ctx: AiStorageRequestContext,
    id: string,
  ): Promise<AiUserMemoryItem | null>;
  upsertMemory(
    ctx: AiStorageRequestContext,
    input: UpsertAiUserMemoryInput,
  ): Promise<AiUserMemoryItem>;
  updateMemory(
    ctx: AiStorageRequestContext,
    id: string,
    patch: UpdateAiUserMemoryInput,
  ): Promise<AiUserMemoryItem | null>;
  deleteMemory(ctx: AiStorageRequestContext, id: string): Promise<boolean>;
  clearMemories(ctx: AiStorageRequestContext): Promise<number>;
  touchMemories(ctx: AiStorageRequestContext, ids: string[]): Promise<void>;
  restoreMemory?(ctx: AiStorageRequestContext, id: string): Promise<AiUserMemoryItem | null>;
}

/**
 * M26 advanced memory governance, vector similarity clustering, and half-life soft archival contracts (REQ-02-09)
 */
export interface AiMemoryGovernancePolicy {
  tenantId: string;
  enabled: boolean;
  halfLifeDays: number;
  archiveScoreThreshold: number;
  coldArchiveDays: number;
  clusterMinInactiveDays: number;
  similarityThreshold: number;
  minConfidenceFloor: number;
  enableLlmConsolidation: boolean;
  updatedBy?: string | null;
  updatedAt?: string;
}

export type UpsertAiMemoryGovernancePolicyInput = Partial<
  Omit<AiMemoryGovernancePolicy, 'tenantId' | 'updatedBy' | 'updatedAt'>
>;

export const DEFAULT_MEMORY_GOVERNANCE_POLICY: Omit<
  AiMemoryGovernancePolicy,
  'tenantId' | 'updatedBy' | 'updatedAt'
> = {
  enabled: true,
  halfLifeDays: 30,
  archiveScoreThreshold: 0.35,
  coldArchiveDays: 180,
  clusterMinInactiveDays: 14,
  similarityThreshold: 0.85,
  minConfidenceFloor: 0.4,
  enableLlmConsolidation: false,
};

export interface MemoryClusterProposal {
  category: AiMemoryCategory;
  memberId: string;
  sourceIds: string[];
  mergedContent: string;
  mergedFactKey: string;
  confidence: number;
  hitCount: number;
  avgSimilarity: number;
}

export interface MemoryCleanupRunOptions {
  tenantId?: string;
  memberId?: string;
  dryRun?: boolean;
  overrideMinInactiveDays?: number;
  nowMs?: number;
  forceRun?: boolean;
}

export interface MemoryCleanupSummary {
  tenantsScanned: number;
  membersProcessed: number;
  scannedCount: number;
  archivedCount: number;
  clusteredGroups: number;
  mergedSourceCount: number;
  createdCanonicalCount: number;
  dryRun: boolean;
}

export interface AiMemoryGovernanceProvider {
  getPolicy(ctx: AiStorageRequestContext): Promise<AiMemoryGovernancePolicy>;
  upsertPolicy(
    ctx: AiStorageRequestContext,
    dto: UpsertAiMemoryGovernancePolicyInput,
  ): Promise<AiMemoryGovernancePolicy>;
  listGovernanceCandidates(
    ctx: AiStorageRequestContext,
    opts?: { memberId?: string },
  ): Promise<AiUserMemoryItem[]>;
  applyArchiveBatch(
    ctx: AiStorageRequestContext,
    items: Array<{ id: string; decayScore: number }>,
    reason?: string,
  ): Promise<number>;
  applyClusterConsolidation(
    ctx: AiStorageRequestContext,
    proposal: MemoryClusterProposal,
  ): Promise<AiUserMemoryItem | null>;
  restoreMemory(ctx: AiStorageRequestContext, memoryId: string): Promise<AiUserMemoryItem | null>;
}
