import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  BusinessException,
  ErrorCode,
  type AiKnowledgeDocument,
  type AiKnowledgeParentChunk,
  type AiKnowledgeProvider,
  type AiStorageRequestContext,
  type ReplaceKnowledgeDocumentInput,
  type ScoredChildChunkHit,
} from '@supertoolmarket/ai-agent-core';
import { PostgresSearchService } from '../../services/postgres-search.service';
import {
  computeSparseScore,
  cosineSimilarity,
  extractSearchTerms,
} from '../../knowledge/hybrid-search.service';
import {
  AI_TENANT_DB_EXECUTOR_TOKEN,
  type AiTenantDatabaseExecutor,
  resolveCurrentSecurityContext,
  runWithTenantExecutor,
} from './tenant-db-executor';

function toIsoString(val?: Date | string | null): string {
  return val ? new Date(val).toISOString() : new Date().toISOString();
}

function mapDocRow(row: any): AiKnowledgeDocument {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    categoryId: row.category_id,
    title: row.title,
    fileName: row.file_name,
    mimeType: row.mime_type || null,
    version: Number(row.version || 1),
    status: row.status as 'active' | 'archived',
    contentHash: row.content_hash,
    parentChunkCount: Number(row.parent_chunk_count || 0),
    childChunkCount: Number(row.child_chunk_count || 0),
    createdBy: row.created_by || null,
    updatedBy: row.updated_by || null,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

@Injectable()
export class PostgresAiKnowledgeAdapter implements AiKnowledgeProvider {
  private readonly logger = new Logger(PostgresAiKnowledgeAdapter.name);

  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
    @Optional()
    @Inject(PostgresSearchService)
    private readonly postgresSearchService?: PostgresSearchService,
  ) {}

  private ensureTenantContext(): AiTenantDatabaseExecutor {
    if (!this.tenantContextService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'AiTenantDatabaseExecutor is required for AI knowledge storage',
      );
    }
    return this.tenantContextService;
  }

  async listDocuments(
    ctx: AiStorageRequestContext,
    query?: { categoryId?: string; keyword?: string },
  ): Promise<AiKnowledgeDocument[]> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const conditions = ['tenant_id = $1'];
      const params: any[] = [ctx.tenantId];
      if (query?.categoryId) {
        params.push(query.categoryId);
        conditions.push(`category_id = $${params.length}`);
      }
      if (query?.keyword?.trim()) {
        params.push(`%${query.keyword.trim()}%`);
        conditions.push(`(title ILIKE $${params.length} OR file_name ILIKE $${params.length})`);
      }
      const res = await safeClient.query(
        `SELECT * FROM admin_ai_knowledge_documents
         WHERE ${conditions.join(' AND ')}
         ORDER BY updated_at DESC`,
        params,
      );
      return res.rows.map(mapDocRow);
    });
  }

  async getDocument(
    ctx: AiStorageRequestContext,
    id: string,
  ): Promise<AiKnowledgeDocument | null> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT * FROM admin_ai_knowledge_documents WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
        [ctx.tenantId, id],
      );
      return res.rows?.[0] ? mapDocRow(res.rows[0]) : null;
    });
  }

  async replaceDocumentWithChunks(
    ctx: AiStorageRequestContext,
    input: ReplaceKnowledgeDocumentInput,
  ): Promise<AiKnowledgeDocument> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      let docId = input.documentId;
      let savedDocRow: any;

      if (docId) {
        const existing = await safeClient.query(
          `SELECT id, version FROM admin_ai_knowledge_documents
           WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [ctx.tenantId, docId],
        );
        if (existing.rows?.[0]) {
          // 同事务原子删除旧版本父/子切片（ON DELETE CASCADE 自动清理子切片）
          await safeClient.query(
            `DELETE FROM admin_ai_knowledge_parent_chunks WHERE tenant_id = $1 AND document_id = $2`,
            [ctx.tenantId, docId],
          );
          const updRes = await safeClient.query(
            `UPDATE admin_ai_knowledge_documents
             SET category_id = $3,
                 title = $4,
                 file_name = $5,
                 mime_type = $6,
                 version = version + 1,
                 content_hash = $7,
                 parent_chunk_count = $8,
                 child_chunk_count = $9,
                 updated_by = $10,
                 updated_at = clock_timestamp()
             WHERE tenant_id = $1 AND id = $2
             RETURNING *`,
            [
              ctx.tenantId,
              docId,
              input.categoryId,
              input.title,
              input.fileName,
              input.mimeType || null,
              input.contentHash,
              input.parentChunks.length,
              input.childChunks.length,
              ctx.memberId || null,
            ],
          );
          savedDocRow = updRes.rows[0];
        } else {
          docId = undefined;
        }
      }

      if (!docId) {
        docId = `aikbd_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const insRes = await safeClient.query(
          `INSERT INTO admin_ai_knowledge_documents (
             id, tenant_id, category_id, title, file_name, mime_type, version, status,
             content_hash, parent_chunk_count, child_chunk_count, created_by, updated_by,
             created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6, 1, 'active',
             $7, $8, $9, $10, $10, clock_timestamp(), clock_timestamp()
           )
           RETURNING *`,
          [
            docId,
            ctx.tenantId,
            input.categoryId,
            input.title,
            input.fileName,
            input.mimeType || null,
            input.contentHash,
            input.parentChunks.length,
            input.childChunks.length,
            ctx.memberId || null,
          ],
        );
        savedDocRow = insRes.rows[0];
      }

      for (const p of input.parentChunks) {
        await safeClient.query(
          `INSERT INTO admin_ai_knowledge_parent_chunks (
             id, document_id, tenant_id, category_id, chunk_index, section_title,
             page_number, content, token_count, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, clock_timestamp())`,
          [
            p.id,
            docId,
            ctx.tenantId,
            input.categoryId,
            p.chunkIndex,
            p.sectionTitle ?? null,
            p.pageNumber ?? null,
            p.content,
            p.tokenCount,
          ],
        );
      }

      for (const c of input.childChunks) {
        await safeClient.query(
          `INSERT INTO admin_ai_knowledge_child_chunks (
             id, parent_chunk_id, document_id, tenant_id, category_id, chunk_index,
             content, token_count, embedding_json, search_tsv, created_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9::jsonb, to_tsvector('simple', $7), clock_timestamp()
           )`,
          [
            c.id,
            c.parentChunkId,
            docId,
            ctx.tenantId,
            input.categoryId,
            c.chunkIndex,
            c.content,
            c.tokenCount,
            c.embedding ? JSON.stringify(c.embedding) : null,
          ],
        );
      }

      return mapDocRow(savedDocRow);
    });
  }

  async deleteDocument(ctx: AiStorageRequestContext, id: string): Promise<boolean> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `DELETE FROM admin_ai_knowledge_documents WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, id],
      );
      return Number(res.rowCount || 0) > 0;
    });
  }

  async searchDense(
    ctx: AiStorageRequestContext,
    params: {
      embedding: number[];
      categoryIds?: string[];
      limit: number;
      minSimilarity: number;
    },
  ): Promise<ScoredChildChunkHit[]> {
    if (!Array.isArray(params.embedding) || params.embedding.length === 0) {
      return [];
    }
    const tcs = this.ensureTenantContext();
    const tier = await runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) =>
      this.postgresSearchService
        ? this.postgresSearchService.detectSearchTier(safeClient)
        : null,
    );

    if (tier === 'TIER_1_VECTOR') {
      try {
        return await runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
          const vecLiteral = `[${params.embedding.map((n) => (Number.isFinite(n) ? Number(n) : 0)).join(',')}]`;
          const vecConditions = [
            'c.tenant_id = $1',
            'c.embedding_json IS NOT NULL',
            `jsonb_typeof(c.embedding_json) = 'array'`,
            `d.status = 'active'`,
            'jsonb_array_length(c.embedding_json) = $3',
          ];
          const vecParams: any[] = [ctx.tenantId, vecLiteral, params.embedding.length];
          if (Array.isArray(params.categoryIds) && params.categoryIds.length > 0) {
            vecParams.push(params.categoryIds);
            vecConditions.push(`c.category_id = ANY($${vecParams.length}::text[])`);
          }
          vecParams.push(params.minSimilarity);
          const minSimIdx = vecParams.length;
          vecParams.push(params.limit);
          const limitIdx = vecParams.length;

          const vecRes = await safeClient.query(
            `SELECT c.id, c.parent_chunk_id, c.document_id, c.tenant_id, c.category_id,
                    c.chunk_index, c.content, c.token_count, d.title AS document_title,
                    (1 - (c.embedding_json::text::vector <=> $2::vector))::double precision AS similarity
             FROM admin_ai_knowledge_child_chunks c
             JOIN admin_ai_knowledge_documents d ON d.id = c.document_id
             WHERE ${vecConditions.join(' AND ')}
               AND (1 - (c.embedding_json::text::vector <=> $2::vector)) >= $${minSimIdx}
             ORDER BY c.embedding_json::text::vector <=> $2::vector ASC
             LIMIT $${limitIdx}`,
            vecParams,
          );
          return vecRes.rows.map((row: any) => ({
            chunk: {
              id: row.id,
              parentChunkId: row.parent_chunk_id,
              documentId: row.document_id,
              tenantId: row.tenant_id,
              categoryId: row.category_id,
              chunkIndex: Number(row.chunk_index),
              content: row.content,
              tokenCount: Number(row.token_count),
            },
            documentTitle: row.document_title,
            score: Number(row.similarity),
          }));
        });
      } catch (vecErr: any) {
        this.logger.warn(
          `[PostgresAiKnowledgeAdapter] pgvector query failed, falling back to bounded JS cosine: ${vecErr?.message || vecErr}`,
        );
      }
    }

    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const conditions = ['c.tenant_id = $1', 'c.embedding_json IS NOT NULL', `d.status = 'active'`];
      const sqlParams: any[] = [ctx.tenantId];
      if (Array.isArray(params.categoryIds) && params.categoryIds.length > 0) {
        sqlParams.push(params.categoryIds);
        conditions.push(`c.category_id = ANY($${sqlParams.length}::text[])`);
      }

      const res = await safeClient.query(
        `SELECT c.*, d.title AS document_title
         FROM admin_ai_knowledge_child_chunks c
         JOIN admin_ai_knowledge_documents d ON d.id = c.document_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY c.created_at DESC
         LIMIT 1000`,
        sqlParams,
      );

      const hits: ScoredChildChunkHit[] = [];
      for (const row of res.rows) {
        const vec = Array.isArray(row.embedding_json) ? row.embedding_json : null;
        if (!vec) continue;
        const sim = cosineSimilarity(params.embedding, vec);
        if (sim >= params.minSimilarity) {
          hits.push({
            chunk: {
              id: row.id,
              parentChunkId: row.parent_chunk_id,
              documentId: row.document_id,
              tenantId: row.tenant_id,
              categoryId: row.category_id,
              chunkIndex: Number(row.chunk_index),
              content: row.content,
              tokenCount: Number(row.token_count),
              embedding: vec,
            },
            documentTitle: row.document_title,
            score: sim,
          });
        }
      }
      hits.sort((a, b) => b.score - a.score);
      return hits.slice(0, params.limit);
    });
  }

  async searchSparse(
    ctx: AiStorageRequestContext,
    params: {
      query: string;
      categoryIds?: string[];
      limit: number;
    },
  ): Promise<ScoredChildChunkHit[]> {
    const trimmedQuery = String(params.query || '').trim();
    if (!trimmedQuery) return [];
    const extracted = extractSearchTerms(trimmedQuery);
    const likePatterns = Array.from(
      new Set(
        [trimmedQuery, ...extracted.exactTokens, ...extracted.terms].filter(
          (t) => t.length >= 2,
        ),
      ),
    )
      .slice(0, 20)
      .map((t) => `%${t}%`);
    const candidateLimit = Math.max(params.limit * 5, 100);

    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const conditions = ['c.tenant_id = $1', `d.status = 'active'`];
      const sqlParams: any[] = [ctx.tenantId];
      if (Array.isArray(params.categoryIds) && params.categoryIds.length > 0) {
        sqlParams.push(params.categoryIds);
        conditions.push(`c.category_id = ANY($${sqlParams.length}::text[])`);
      }
      sqlParams.push(trimmedQuery);
      const tsvParamIdx = sqlParams.length;
      if (likePatterns.length > 0) {
        sqlParams.push(likePatterns);
        conditions.push(
          `(c.search_tsv @@ plainto_tsquery('simple', $${tsvParamIdx}) OR c.content ILIKE ANY($${sqlParams.length}::text[]))`,
        );
      } else {
        conditions.push(`c.search_tsv @@ plainto_tsquery('simple', $${tsvParamIdx})`);
      }
      sqlParams.push(candidateLimit);
      const limitParamIdx = sqlParams.length;

      const res = await safeClient.query(
        `SELECT c.id, c.parent_chunk_id, c.document_id, c.tenant_id, c.category_id,
                c.chunk_index, c.content, c.token_count, d.title AS document_title
         FROM admin_ai_knowledge_child_chunks c
         JOIN admin_ai_knowledge_documents d ON d.id = c.document_id
         WHERE ${conditions.join(' AND ')}
         LIMIT $${limitParamIdx}`,
        sqlParams,
      );

      const hits: ScoredChildChunkHit[] = [];
      for (const row of res.rows) {
        const score = computeSparseScore(params.query, row.content);
        if (score > 0) {
          hits.push({
            chunk: {
              id: row.id,
              parentChunkId: row.parent_chunk_id,
              documentId: row.document_id,
              tenantId: row.tenant_id,
              categoryId: row.category_id,
              chunkIndex: Number(row.chunk_index),
              content: row.content,
              tokenCount: Number(row.token_count),
            },
            documentTitle: row.document_title,
            score,
          });
        }
      }
      hits.sort((a, b) => b.score - a.score);
      return hits.slice(0, params.limit);
    });
  }

  async getParentChunksByIds(
    ctx: AiStorageRequestContext,
    parentIds: string[],
  ): Promise<Array<AiKnowledgeParentChunk & { documentTitle: string }>> {
    if (!parentIds.length) return [];
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const res = await safeClient.query(
        `SELECT p.*, d.title AS document_title
         FROM admin_ai_knowledge_parent_chunks p
         JOIN admin_ai_knowledge_documents d ON d.id = p.document_id
         WHERE p.tenant_id = $1 AND p.id = ANY($2::text[])`,
        [ctx.tenantId, parentIds],
      );
      return res.rows.map((row: any) => ({
        id: row.id,
        documentId: row.document_id,
        tenantId: row.tenant_id,
        categoryId: row.category_id,
        chunkIndex: Number(row.chunk_index),
        sectionTitle: row.section_title ?? null,
        pageNumber: row.page_number !== null && row.page_number !== undefined ? Number(row.page_number) : null,
        content: row.content,
        tokenCount: Number(row.token_count || 0),
        createdAt: toIsoString(row.created_at),
        documentTitle: row.document_title,
      }));
    });
  }
}
