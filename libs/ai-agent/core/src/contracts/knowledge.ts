import type { AiStorageRequestContext } from './storage';

/**
 * M19 enterprise knowledge base parent-child chunking, hybrid retrieval, and citation contracts ([REQ-02-04], [REQ-02-05])
 */

export const AI_KNOWLEDGE_PROVIDER_TOKEN = Symbol('AI_KNOWLEDGE_PROVIDER_TOKEN');
export const AI_EMBEDDING_PROVIDER_TOKEN = Symbol('AI_EMBEDDING_PROVIDER_TOKEN');

export type AiKnowledgeDocumentStatus = 'active' | 'archived';

export type AiKnowledgeMatchType = 'hybrid' | 'dense' | 'sparse';

export const DEFAULT_PARENT_CHUNK_TOKENS = 1_000;
export const DEFAULT_CHILD_CHUNK_TOKENS = 200;
export const DEFAULT_CHILD_CHUNK_OVERLAP_TOKENS = 30;
export const DEFAULT_RRF_K = 60;
export const DEFAULT_KB_TOP_K = 5;
export const DEFAULT_KB_MIN_SIMILARITY = 0.65;

export interface AiKnowledgeDocument {
  id: string;
  tenantId: string;
  categoryId: string;
  title: string;
  fileName: string;
  mimeType?: string | null;
  version: number;
  status: AiKnowledgeDocumentStatus;
  contentHash: string;
  parentChunkCount: number;
  childChunkCount: number;
  createdBy?: string | null;
  updatedBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiKnowledgeParentChunk {
  id: string;
  documentId: string;
  tenantId: string;
  categoryId: string;
  chunkIndex: number;
  sectionTitle?: string | null;
  pageNumber?: number | null;
  content: string;
  tokenCount: number;
  createdAt?: string;
}

export interface AiKnowledgeChildChunk {
  id: string;
  parentChunkId: string;
  documentId: string;
  tenantId: string;
  categoryId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number;
  embedding?: number[] | null;
  createdAt?: string;
}

export interface AiKnowledgeCitation {
  index: number;
  documentId: string;
  documentTitle: string;
  categoryId: string;
  parentChunkId: string;
  sectionTitle?: string | null;
  pageNumber?: number | null;
  snippet: string;
  parentContent: string;
  score: number;
  matchType: AiKnowledgeMatchType;
}

export interface HybridSearchQuery {
  query: string;
  categoryIds?: string[];
  topK?: number;
  minScore?: number;
  minSimilarity?: number;
  rrfK?: number;
}

export interface HybridSearchResult {
  grounded: boolean;
  tier: string;
  fallbackMessage?: string;
  citations: AiKnowledgeCitation[];
}

export interface ScoredChildChunkHit {
  chunk: AiKnowledgeChildChunk;
  documentTitle: string;
  score: number;
}

export interface ReplaceKnowledgeDocumentInput {
  documentId?: string;
  categoryId: string;
  title: string;
  fileName: string;
  mimeType?: string | null;
  contentHash: string;
  parentChunks: Array<{
    id: string;
    chunkIndex: number;
    sectionTitle?: string | null;
    pageNumber?: number | null;
    content: string;
    tokenCount: number;
  }>;
  childChunks: Array<{
    id: string;
    parentChunkId: string;
    chunkIndex: number;
    content: string;
    tokenCount: number;
    embedding?: number[] | null;
  }>;
}

export interface AiKnowledgeProvider {
  listDocuments(
    ctx: AiStorageRequestContext,
    query?: { categoryId?: string; keyword?: string },
  ): Promise<AiKnowledgeDocument[]>;
  getDocument(
    ctx: AiStorageRequestContext,
    id: string,
  ): Promise<AiKnowledgeDocument | null>;
  replaceDocumentWithChunks(
    ctx: AiStorageRequestContext,
    input: ReplaceKnowledgeDocumentInput,
  ): Promise<AiKnowledgeDocument>;
  deleteDocument(ctx: AiStorageRequestContext, id: string): Promise<boolean>;
  searchDense(
    ctx: AiStorageRequestContext,
    params: {
      embedding: number[];
      categoryIds?: string[];
      limit: number;
      minSimilarity: number;
    },
  ): Promise<ScoredChildChunkHit[]>;
  searchSparse(
    ctx: AiStorageRequestContext,
    params: {
      query: string;
      categoryIds?: string[];
      limit: number;
    },
  ): Promise<ScoredChildChunkHit[]>;
  getParentChunksByIds(
    ctx: AiStorageRequestContext,
    parentIds: string[],
  ): Promise<Array<AiKnowledgeParentChunk & { documentTitle: string }>>;
}

export interface AiEmbeddingProvider {
  embedTexts(texts: string[]): Promise<number[][]>;
}
