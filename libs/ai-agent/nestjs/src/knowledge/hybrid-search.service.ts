import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  AI_EMBEDDING_PROVIDER_TOKEN,
  AI_KNOWLEDGE_PROVIDER_TOKEN,
  BusinessException,
  DEFAULT_KB_MIN_SIMILARITY,
  DEFAULT_KB_TOP_K,
  DEFAULT_RRF_K,
  ErrorCode,
  type AiEmbeddingProvider,
  type AiKnowledgeChildChunk,
  type AiKnowledgeCitation,
  type AiKnowledgeDocument,
  type AiKnowledgeParentChunk,
  type AiKnowledgeProvider,
  type AiStorageRequestContext,
  type HybridSearchQuery,
  type HybridSearchResult,
  type ReplaceKnowledgeDocumentInput,
  type ScoredChildChunkHit,
} from '@supertoolmarket/ai-agent-core';
import { AttachmentParserService } from '../services/attachment-parser.service';
import { PromptGuardService } from '../security/prompt-guard';
import { KnowledgeChunkerService } from './knowledge-chunker';

export const DEFAULT_KB_FALLBACK_MESSAGE =
  '未在公司规章中查到相关规定，请咨询业务专员。';

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * 提取中英文检索词项：保留精确单据号/文号（如 #BX-2026-088）、英文词与中文 2-gram
 */
export function extractSearchTerms(rawQuery: string): {
  exactTokens: string[];
  terms: string[];
} {
  const clean = String(rawQuery || '').trim().toLowerCase();
  if (!clean) return { exactTokens: [], terms: [] };

  const exactTokens = Array.from(
    new Set(
      (clean.match(/#?[a-z]{1,8}-\d{2,6}(?:-\d{1,6})?|《[^》]{2,30}》/gi) || []).map((t) =>
        t.toLowerCase(),
      ),
    ),
  );

  const termSet = new Set<string>(exactTokens);
  // 英文/数字词项
  const latinWords = clean.match(/[a-z0-9_#-]{2,}/g) || [];
  for (const w of latinWords) termSet.add(w);

  // 中文连续片段切分 2-gram + 整段
  const zhRuns = clean.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of zhRuns) {
    if (run.length === 1) {
      termSet.add(run);
    } else {
      if (run.length <= 6) termSet.add(run);
      for (let i = 0; i < run.length - 1; i++) {
        termSet.add(run.slice(i, i + 2));
      }
    }
  }

  return {
    exactTokens,
    terms: Array.from(termSet),
  };
}

export function computeSparseScore(query: string, content: string): number {
  const { exactTokens, terms } = extractSearchTerms(query);
  if (terms.length === 0 || !content) return 0;
  const hay = content.toLowerCase();

  let score = 0;
  // 精确单据号 / 文号命中给予高权重，确保 100% 召回
  for (const tok of exactTokens) {
    if (hay.includes(tok)) {
      score += 10;
    }
  }

  let matchedTerms = 0;
  for (const term of terms) {
    if (hay.includes(term)) {
      matchedTerms += 1;
    }
  }

  if (matchedTerms === 0 && score === 0) return 0;
  const coverage = matchedTerms / Math.max(1, terms.length);
  // 若无精确单据号命中，至少需覆盖一定比例的查询词项，避免单字噪声误召回
  if (score === 0 && terms.length >= 3 && coverage < 0.25) {
    return 0;
  }
  return score + matchedTerms + coverage * 2;
}

/**
 * 内存知识库 Provider：供无 PG 宿主或单元测试开箱即用，严格按 tenantId + categoryIds 隔离
 */
export class InMemoryAiKnowledgeProvider implements AiKnowledgeProvider {
  private readonly documents = new Map<string, AiKnowledgeDocument>();
  private readonly parents = new Map<string, AiKnowledgeParentChunk>();
  private readonly children = new Map<string, AiKnowledgeChildChunk>();

  async listDocuments(
    ctx: AiStorageRequestContext,
    query?: { categoryId?: string; keyword?: string },
  ): Promise<AiKnowledgeDocument[]> {
    let items = Array.from(this.documents.values()).filter((d) => d.tenantId === ctx.tenantId);
    if (query?.categoryId) {
      items = items.filter((d) => d.categoryId === query.categoryId);
    }
    if (query?.keyword?.trim()) {
      const kw = query.keyword.trim().toLowerCase();
      items = items.filter(
        (d) =>
          d.title.toLowerCase().includes(kw) || d.fileName.toLowerCase().includes(kw),
      );
    }
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return items.map((d) => ({ ...d }));
  }

  async getDocument(
    ctx: AiStorageRequestContext,
    id: string,
  ): Promise<AiKnowledgeDocument | null> {
    const doc = this.documents.get(id);
    if (!doc || doc.tenantId !== ctx.tenantId) return null;
    return { ...doc };
  }

  async replaceDocumentWithChunks(
    ctx: AiStorageRequestContext,
    input: ReplaceKnowledgeDocumentInput,
  ): Promise<AiKnowledgeDocument> {
    const now = new Date().toISOString();
    let docId = input.documentId;
    let nextVersion = 1;

    if (docId) {
      const existing = this.documents.get(docId);
      if (existing && existing.tenantId === ctx.tenantId) {
        nextVersion = existing.version + 1;
        // 原子清除旧版本全部父/子切片
        for (const [pid, p] of this.parents.entries()) {
          if (p.documentId === docId) this.parents.delete(pid);
        }
        for (const [cid, c] of this.children.entries()) {
          if (c.documentId === docId) this.children.delete(cid);
        }
      }
    } else {
      docId = `aikbd_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    }

    const doc: AiKnowledgeDocument = {
      id: docId,
      tenantId: ctx.tenantId,
      categoryId: input.categoryId,
      title: input.title,
      fileName: input.fileName,
      mimeType: input.mimeType ?? null,
      version: nextVersion,
      status: 'active',
      contentHash: input.contentHash,
      parentChunkCount: input.parentChunks.length,
      childChunkCount: input.childChunks.length,
      createdBy: this.documents.get(docId)?.createdBy ?? ctx.memberId ?? null,
      updatedBy: ctx.memberId ?? null,
      createdAt: this.documents.get(docId)?.createdAt ?? now,
      updatedAt: now,
    };
    this.documents.set(docId, doc);

    for (const p of input.parentChunks) {
      this.parents.set(p.id, {
        ...p,
        documentId: docId,
        tenantId: ctx.tenantId,
        categoryId: input.categoryId,
        createdAt: now,
      });
    }
    for (const c of input.childChunks) {
      this.children.set(c.id, {
        ...c,
        documentId: docId,
        tenantId: ctx.tenantId,
        categoryId: input.categoryId,
        createdAt: now,
      });
    }

    return { ...doc };
  }

  async deleteDocument(ctx: AiStorageRequestContext, id: string): Promise<boolean> {
    const doc = this.documents.get(id);
    if (!doc || doc.tenantId !== ctx.tenantId) return false;
    this.documents.delete(id);
    for (const [pid, p] of this.parents.entries()) {
      if (p.documentId === id) this.parents.delete(pid);
    }
    for (const [cid, c] of this.children.entries()) {
      if (c.documentId === id) this.children.delete(cid);
    }
    return true;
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
    const catSet =
      Array.isArray(params.categoryIds) && params.categoryIds.length > 0
        ? new Set(params.categoryIds)
        : null;
    const hits: ScoredChildChunkHit[] = [];

    for (const child of this.children.values()) {
      if (child.tenantId !== ctx.tenantId) continue;
      if (catSet && !catSet.has(child.categoryId)) continue;
      if (!Array.isArray(child.embedding) || child.embedding.length === 0) continue;

      const sim = cosineSimilarity(params.embedding, child.embedding);
      if (sim >= params.minSimilarity) {
        const doc = this.documents.get(child.documentId);
        hits.push({
          chunk: { ...child },
          documentTitle: doc?.title || '未命名制度文档',
          score: sim,
        });
      }
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, params.limit);
  }

  async searchSparse(
    ctx: AiStorageRequestContext,
    params: {
      query: string;
      categoryIds?: string[];
      limit: number;
    },
  ): Promise<ScoredChildChunkHit[]> {
    const catSet =
      Array.isArray(params.categoryIds) && params.categoryIds.length > 0
        ? new Set(params.categoryIds)
        : null;
    const hits: ScoredChildChunkHit[] = [];

    for (const child of this.children.values()) {
      if (child.tenantId !== ctx.tenantId) continue;
      if (catSet && !catSet.has(child.categoryId)) continue;

      const score = computeSparseScore(params.query, child.content);
      if (score > 0) {
        const doc = this.documents.get(child.documentId);
        hits.push({
          chunk: { ...child },
          documentTitle: doc?.title || '未命名制度文档',
          score,
        });
      }
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, params.limit);
  }

  async getParentChunksByIds(
    ctx: AiStorageRequestContext,
    parentIds: string[],
  ): Promise<Array<AiKnowledgeParentChunk & { documentTitle: string }>> {
    const res: Array<AiKnowledgeParentChunk & { documentTitle: string }> = [];
    for (const pid of parentIds) {
      const parent = this.parents.get(pid);
      if (!parent || parent.tenantId !== ctx.tenantId) continue;
      const doc = this.documents.get(parent.documentId);
      res.push({
        ...parent,
        documentTitle: doc?.title || '未命名制度文档',
      });
    }
    return res;
  }
}

export interface IngestKnowledgeDocumentInput {
  documentId?: string;
  categoryId?: string;
  title: string;
  fileName?: string;
  mimeType?: string | null;
  text?: string;
  buffer?: Buffer;
  parentTargetTokens?: number;
  childTargetTokens?: number;
  childOverlapTokens?: number;
}

@Injectable()
export class HybridSearchService {
  private readonly logger = new Logger(HybridSearchService.name);
  private readonly knowledgeProvider: AiKnowledgeProvider;
  private readonly chunker: KnowledgeChunkerService;
  private readonly attachmentParser: AttachmentParserService;

  constructor(
    @Optional()
    @Inject(AI_KNOWLEDGE_PROVIDER_TOKEN)
    knowledgeProvider?: AiKnowledgeProvider,
    @Optional()
    @Inject(AI_EMBEDDING_PROVIDER_TOKEN)
    private readonly embeddingProvider?: AiEmbeddingProvider,
    @Optional()
    @Inject(KnowledgeChunkerService)
    chunker?: KnowledgeChunkerService,
    @Optional()
    @Inject(AttachmentParserService)
    attachmentParser?: AttachmentParserService,
    @Optional()
    @Inject(PromptGuardService)
    private readonly promptGuard?: PromptGuardService,
  ) {
    this.knowledgeProvider = knowledgeProvider || new InMemoryAiKnowledgeProvider();
    this.chunker = chunker || new KnowledgeChunkerService();
    this.attachmentParser = attachmentParser || new AttachmentParserService();
  }

  private assertTenant(ctx?: AiStorageRequestContext): AiStorageRequestContext {
    if (!ctx?.tenantId) {
      throw new BusinessException(
        ErrorCode.UNAUTHORIZED,
        '缺少有效的租户上下文，禁止访问企业知识库',
      );
    }
    return ctx;
  }

  async listDocuments(
    ctx: AiStorageRequestContext,
    query?: { categoryId?: string; keyword?: string },
  ): Promise<AiKnowledgeDocument[]> {
    return this.knowledgeProvider.listDocuments(this.assertTenant(ctx), query);
  }

  async getDocument(
    ctx: AiStorageRequestContext,
    id: string,
  ): Promise<AiKnowledgeDocument | null> {
    return this.knowledgeProvider.getDocument(this.assertTenant(ctx), id);
  }

  async deleteDocument(
    ctx: AiStorageRequestContext,
    id: string,
  ): Promise<{ deleted: boolean; id: string }> {
    const deleted = await this.knowledgeProvider.deleteDocument(this.assertTenant(ctx), id);
    if (!deleted) {
      throw new BusinessException(ErrorCode.NOT_FOUND, `知识库文档 ${id} 不存在或无权访问`);
    }
    return { deleted: true, id };
  }

  /**
   * 文档解析 -> 父子层级切分 -> 可选向量化 -> 单事务原子入库/替换版本
   */
  async ingestDocument(
    ctx: AiStorageRequestContext,
    input: IngestKnowledgeDocumentInput,
  ): Promise<AiKnowledgeDocument> {
    const safeCtx = this.assertTenant(ctx);
    const title = String(input.title || '').trim();
    if (!title) {
      throw new BusinessException(ErrorCode.AI_TOOL_VALIDATION_FAILED, '知识库文档标题不能为空');
    }

    const categoryId = String(input.categoryId || 'general').trim() || 'general';
    const fileName = String(input.fileName || `${title}.txt`).trim();
    let extractedText = typeof input.text === 'string' ? input.text.trim() : '';

    if (!extractedText && input.buffer) {
      const parsed = this.attachmentParser.parseBuffer({
        buffer: input.buffer,
        filename: fileName,
        mimeType: input.mimeType || undefined,
        // 知识库入库放宽单文档文本预算，由父子切分器承接长文档
        maxTokenBudget: 200_000,
      });
      extractedText = parsed.extractedText;
    }

    if (!extractedText) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        '未能从知识库文档中提取到有效文本内容',
      );
    }

    const { parentChunks, childChunks } = this.chunker.chunkDocument({
      text: extractedText,
      title,
      parentTargetTokens: input.parentTargetTokens,
      childTargetTokens: input.childTargetTokens,
      childOverlapTokens: input.childOverlapTokens,
    });

    if (parentChunks.length === 0 || childChunks.length === 0) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        '文档切分结果为空，请检查文档正文',
      );
    }

    let embeddings: Array<number[] | null> = childChunks.map(() => null);
    if (this.embeddingProvider) {
      try {
        const vectors = await this.embeddingProvider.embedTexts(childChunks.map((c) => c.content));
        if (Array.isArray(vectors) && vectors.length === childChunks.length) {
          embeddings = vectors;
        }
      } catch (err: any) {
        this.logger.warn(
          `[HybridSearchService] Embedding generation failed, degrading to sparse-only: ${err?.message || err}`,
        );
      }
    }

    const contentHash = createHash('sha256').update(extractedText).digest('hex');

    return this.knowledgeProvider.replaceDocumentWithChunks(safeCtx, {
      documentId: input.documentId,
      categoryId,
      title,
      fileName,
      mimeType: input.mimeType ?? 'text/plain',
      contentHash,
      parentChunks,
      childChunks: childChunks.map((c, idx) => ({
        ...c,
        embedding: embeddings[idx] ?? null,
      })),
    });
  }

  /**
   * Dense + Sparse 双路并行召回 -> RRF (k=60) 倒数排序融合 -> 父段落回溯聚合 -> 阈值拒答判定
   */
  async search(
    ctx: AiStorageRequestContext,
    queryInput: HybridSearchQuery,
  ): Promise<HybridSearchResult> {
    const safeCtx = this.assertTenant(ctx);
    const query = String(queryInput.query || '').trim();
    const topK = Math.max(1, Math.min(20, queryInput.topK ?? DEFAULT_KB_TOP_K));
    const rrfK = Math.max(1, queryInput.rrfK ?? DEFAULT_RRF_K);
    const minSimilarity = queryInput.minSimilarity ?? DEFAULT_KB_MIN_SIMILARITY;

    if (!query) {
      return {
        grounded: false,
        tier: 'TIER_3_PURE_PG',
        fallbackMessage: DEFAULT_KB_FALLBACK_MESSAGE,
        citations: [],
      };
    }

    let queryEmbedding: number[] | null = null;
    if (this.embeddingProvider) {
      try {
        const vecs = await this.embeddingProvider.embedTexts([query]);
        if (Array.isArray(vecs?.[0]) && vecs[0].length > 0) {
          queryEmbedding = vecs[0];
        }
      } catch (err: any) {
        this.logger.warn(
          `[HybridSearchService] Query embedding failed, falling back to sparse search: ${err?.message || err}`,
        );
      }
    }

    const candidateLimit = Math.max(topK * 4, 20);
    const [denseHits, sparseHits] = await Promise.all([
      queryEmbedding
        ? this.knowledgeProvider.searchDense(safeCtx, {
            embedding: queryEmbedding,
            categoryIds: queryInput.categoryIds,
            limit: candidateLimit,
            minSimilarity,
          })
        : Promise.resolve<ScoredChildChunkHit[]>([]),
      this.knowledgeProvider.searchSparse(safeCtx, {
        query,
        categoryIds: queryInput.categoryIds,
        limit: candidateLimit,
      }),
    ]);

    const tier = queryEmbedding ? 'TIER_1_VECTOR' : 'TIER_3_PURE_PG';
    if (denseHits.length === 0 && sparseHits.length === 0) {
      return {
        grounded: false,
        tier,
        fallbackMessage: DEFAULT_KB_FALLBACK_MESSAGE,
        citations: [],
      };
    }

    // RRF 融合：按 childChunk.id 合并双路倒数排名
    interface FusedChild {
      chunk: AiKnowledgeChildChunk;
      documentTitle: string;
      rrfScore: number;
      hasDense: boolean;
      hasSparse: boolean;
    }

    const fusedByChild = new Map<string, FusedChild>();
    denseHits.forEach((hit, idx) => {
      const rank = idx + 1;
      const contrib = 1 / (rrfK + rank);
      const existing = fusedByChild.get(hit.chunk.id);
      if (existing) {
        existing.rrfScore += contrib;
        existing.hasDense = true;
      } else {
        fusedByChild.set(hit.chunk.id, {
          chunk: hit.chunk,
          documentTitle: hit.documentTitle,
          rrfScore: contrib,
          hasDense: true,
          hasSparse: false,
        });
      }
    });

    sparseHits.forEach((hit, idx) => {
      const rank = idx + 1;
      const contrib = 1 / (rrfK + rank);
      const existing = fusedByChild.get(hit.chunk.id);
      if (existing) {
        existing.rrfScore += contrib;
        existing.hasSparse = true;
      } else {
        fusedByChild.set(hit.chunk.id, {
          chunk: hit.chunk,
          documentTitle: hit.documentTitle,
          rrfScore: contrib,
          hasDense: false,
          hasSparse: true,
        });
      }
    });

    // 按所属 parentChunkId 聚合最高分子块，回溯完整父段落上下文
    const bestByParent = new Map<string, FusedChild>();
    for (const fused of fusedByChild.values()) {
      const pid = fused.chunk.parentChunkId;
      const prev = bestByParent.get(pid);
      if (!prev || fused.rrfScore > prev.rrfScore) {
        bestByParent.set(pid, fused);
      } else if (prev) {
        if (fused.hasDense) prev.hasDense = true;
        if (fused.hasSparse) prev.hasSparse = true;
      }
    }

    const rankedParents = Array.from(bestByParent.values())
      .sort((a, b) => b.rrfScore - a.rrfScore)
      .slice(0, topK);

    const minScore = queryInput.minScore ?? 0;
    const filteredParents = rankedParents.filter((p) => p.rrfScore >= minScore);
    if (filteredParents.length === 0) {
      return {
        grounded: false,
        tier,
        fallbackMessage: DEFAULT_KB_FALLBACK_MESSAGE,
        citations: [],
      };
    }

    const parentRows = await this.knowledgeProvider.getParentChunksByIds(
      safeCtx,
      filteredParents.map((p) => p.chunk.parentChunkId),
    );
    const parentMap = new Map(parentRows.map((row) => [row.id, row]));

    const citations: AiKnowledgeCitation[] = [];
    for (const item of filteredParents) {
      const parent = parentMap.get(item.chunk.parentChunkId);
      if (!parent) continue;
      citations.push({
        index: citations.length + 1,
        documentId: parent.documentId,
        documentTitle: parent.documentTitle || item.documentTitle,
        categoryId: parent.categoryId,
        parentChunkId: parent.id,
        sectionTitle: parent.sectionTitle ?? null,
        pageNumber: parent.pageNumber ?? null,
        snippet: item.chunk.content.slice(0, 220),
        parentContent: parent.content,
        score: Number(item.rrfScore.toFixed(6)),
        matchType:
          item.hasDense && item.hasSparse
            ? 'hybrid'
            : item.hasDense
            ? 'dense'
            : 'sparse',
      });
    }

    if (citations.length === 0) {
      return {
        grounded: false,
        tier,
        fallbackMessage: DEFAULT_KB_FALLBACK_MESSAGE,
        citations: [],
      };
    }

    return {
      grounded: true,
      tier,
      citations,
    };
  }

  /**
   * 将检索命中的父段落封装为安全边界隔离的 <tool_output source="kb:..."> 上下文块
   */
  public buildKnowledgePromptBlock(
    result: HybridSearchResult,
    options?: { strictGrounded?: boolean },
  ): string {
    if (!result.grounded || result.citations.length === 0) {
      if (options?.strictGrounded) {
        return `【企业知识库检索结果】未检索到与当前问题匹配的内部制度条款。请严格向用户回复：“${result.fallbackMessage || DEFAULT_KB_FALLBACK_MESSAGE}”，禁止编造制度标准。`;
      }
      return '';
    }

    const sections = result.citations.map((c) => {
      const header = `[${c.index}] 文档：《${c.documentTitle}》${c.sectionTitle ? ` / ${c.sectionTitle}` : ''}${c.pageNumber ? ` (第${c.pageNumber}页)` : ''}`;
      return `${header}\n${c.parentContent}`;
    });
    const rawBody = [
      '以下为企业知识库检索命中的制度原文段落，请基于这些条款准确回答，并在引用对应条款时在句末标注 [1]、[2] 等角标：',
      sections.join('\n\n---\n\n'),
    ].join('\n\n');
    const guard = this.promptGuard || new PromptGuardService();
    return guard.wrapUntrustedContent(rawBody, 'tool_output', {
      source: 'kb:enterprise_rag',
    });
  }
}
