import { Inject, Injectable, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  AI_EMBEDDING_PROVIDER_TOKEN,
  MAX_MEMORY_CONTENT_LENGTH,
  type AiEmbeddingProvider,
  type AiMemoryCategory,
  type AiMemoryGovernancePolicy,
  type AiUserMemoryItem,
  type MemoryClusterProposal,
} from '@supertoolmarket/ai-agent-core';
import { PiiMaskerService, maskPiiString } from '../security/pii-masker';
import { PromptGuardService, escapeXmlDelimiterTags } from '../security/prompt-guard';

const MS_PER_DAY = 86_400_000;
const LOCAL_VEC_DIM = 256;
const MAX_CLUSTER_SIZE = 12;

export function getMemoryInactiveDays(item: AiUserMemoryItem, nowMs: number = Date.now()): number {
  const ref = item.lastUsedAt || item.updatedAt || item.createdAt;
  const refMs = ref ? new Date(ref).getTime() : nowMs;
  if (!Number.isFinite(refMs)) return 0;
  return Math.max(0, (nowMs - refMs) / MS_PER_DAY);
}

/**
 * M26 半衰期时间衰减有效活跃分计算公式 (REQ-02-09)
 */
export function computeMemoryDecayScore(
  item: AiUserMemoryItem,
  policy: Pick<AiMemoryGovernancePolicy, 'halfLifeDays'>,
  nowMs: number = Date.now(),
): number {
  const halfLife = Math.max(1, policy.halfLifeDays || 30);
  const inactiveDays = getMemoryInactiveDays(item, nowMs);
  const hitBoost = 1 + 0.15 * Math.log1p(Math.max(0, item.hitCount || 0));
  const raw = (item.confidence ?? 0.8) * Math.pow(0.5, inactiveDays / halfLife) * hitBoost;
  return Number(Math.max(0, Math.min(1, raw)).toFixed(6));
}

/**
 * 评估半衰期软归档候选集合（严格豁免 isPinned === true 与非 active 记录）
 */
export function evaluateSoftArchiveCandidates(
  items: AiUserMemoryItem[],
  policy: AiMemoryGovernancePolicy,
  nowMs: number = Date.now(),
): {
  toArchive: Array<{ id: string; decayScore: number }>;
  remainingActive: AiUserMemoryItem[];
} {
  const toArchive: Array<{ id: string; decayScore: number }> = [];
  const remainingActive: AiUserMemoryItem[] = [];

  for (const item of items) {
    if (item.status && item.status !== 'active') continue;
    const decayScore = computeMemoryDecayScore(item, policy, nowMs);
    if (item.isPinned) {
      remainingActive.push({ ...item, decayScore });
      continue;
    }

    const inactiveDays = getMemoryInactiveDays(item, nowMs);
    const hitColdArchive = inactiveDays >= policy.coldArchiveDays;
    const hitDecayArchive =
      inactiveDays >= policy.clusterMinInactiveDays && decayScore < policy.archiveScoreThreshold;

    if (hitColdArchive || hitDecayArchive) {
      toArchive.push({ id: item.id, decayScore });
    } else {
      remainingActive.push({ ...item, decayScore });
    }
  }

  return { toArchive, remainingActive };
}

/**
 * 确定性本地语义向量构造器：中文 2-gram + 英文/数字词元哈希投影 256 维 L2 归一化向量
 */
export function buildLocalSemanticVector(text: string): number[] {
  const vec = new Float64Array(LOCAL_VEC_DIM);
  const normalized = (text || '')
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) return Array.from(vec);

  const tokens: string[] = [];
  const parts = normalized.split(' ');
  for (const part of parts) {
    if (!part) continue;
    if (/^[\u4e00-\u9fa5]+$/.test(part)) {
      if (part.length === 1) {
        tokens.push(part);
      } else {
        for (let i = 0; i < part.length - 1; i++) {
          tokens.push(part.slice(i, i + 2));
        }
      }
    } else {
      tokens.push(part);
      // 混合中英文片段提取中文 2-gram
      const zhRuns = part.match(/[\u4e00-\u9fa5]{2,}/g) || [];
      for (const zr of zhRuns) {
        for (let i = 0; i < zr.length - 1; i++) {
          tokens.push(zr.slice(i, i + 2));
        }
      }
    }
  }

  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const bucket = (h >>> 0) % LOCAL_VEC_DIM;
    vec[bucket] += 1;
  }

  let normSq = 0;
  for (let i = 0; i < LOCAL_VEC_DIM; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq);
  if (norm > 0) {
    for (let i = 0; i < LOCAL_VEC_DIM; i++) {
      vec[i] /= norm;
    }
  }
  return Array.from(vec);
}

export function computeMemoryCosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

@Injectable()
export class MemoryClusteringService {
  constructor(
    @Optional()
    @Inject(AI_EMBEDDING_PROVIDER_TOKEN)
    private readonly embeddingProvider?: AiEmbeddingProvider,
    @Optional()
    @Inject(PiiMaskerService)
    private readonly piiMasker?: PiiMaskerService,
    @Optional()
    @Inject(PromptGuardService)
    private readonly promptGuard?: PromptGuardService,
  ) {}

  private async computeVectors(texts: string[]): Promise<number[][]> {
    if (this.embeddingProvider && texts.length > 0) {
      try {
        const res = await this.embeddingProvider.embedTexts(texts);
        if (Array.isArray(res) && res.length === texts.length && Array.isArray(res[0])) {
          return res;
        }
      } catch {
        // 外部 Embedding 服务不可用时自动降级为确定性本地语义向量
      }
    }
    return texts.map((t) => buildLocalSemanticVector(t));
  }

  /**
   * 对同成员同分类下满足未访问天数门槛的未置顶活跃记忆执行余弦相似度连通分量聚类
   */
  async clusterSimilarMemories(
    items: AiUserMemoryItem[],
    policy: AiMemoryGovernancePolicy,
    options?: { overrideMinInactiveDays?: number; nowMs?: number },
  ): Promise<Array<{ memberId: string; category: AiMemoryCategory; items: AiUserMemoryItem[]; avgSimilarity: number }>> {
    const nowMs = options?.nowMs ?? Date.now();
    const minInactiveDays =
      options?.overrideMinInactiveDays !== undefined
        ? Math.max(0, options.overrideMinInactiveDays)
        : Math.max(0, policy.clusterMinInactiveDays);
    const threshold = Math.max(0.5, Math.min(0.99, policy.similarityThreshold || 0.85));

    const buckets = new Map<string, AiUserMemoryItem[]>();
    for (const item of items) {
      if (item.isPinned) continue;
      if (item.status && item.status !== 'active') continue;
      if (getMemoryInactiveDays(item, nowMs) < minInactiveDays) continue;
      const key = `${item.memberId}::${item.category}`;
      const list = buckets.get(key) || [];
      list.push(item);
      buckets.set(key, list);
    }

    const clusters: Array<{
      memberId: string;
      category: AiMemoryCategory;
      items: AiUserMemoryItem[];
      avgSimilarity: number;
    }> = [];

    for (const bucketItems of buckets.values()) {
      if (bucketItems.length < 2) continue;
      const vectors = await this.computeVectors(bucketItems.map((i) => i.content));
      const n = bucketItems.length;
      const adj: number[][] = Array.from({ length: n }, () => []);
      const pairSim = new Map<string, number>();

      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const sim = computeMemoryCosineSimilarity(vectors[i], vectors[j]);
          if (sim >= threshold) {
            adj[i].push(j);
            adj[j].push(i);
            pairSim.set(`${i}:${j}`, sim);
          }
        }
      }

      const visited = new Array<boolean>(n).fill(false);
      for (let start = 0; start < n; start++) {
        if (visited[start] || adj[start].length === 0) continue;
        const component: number[] = [];
        const queue: number[] = [start];
        visited[start] = true;

        while (queue.length > 0 && component.length < MAX_CLUSTER_SIZE) {
          const cur = queue.shift()!;
          component.push(cur);
          for (const nxt of adj[cur]) {
            if (!visited[nxt] && component.length + queue.length < MAX_CLUSTER_SIZE) {
              visited[nxt] = true;
              queue.push(nxt);
            }
          }
        }

        if (component.length >= 2) {
          let simSum = 0;
          let simCount = 0;
          for (let a = 0; a < component.length; a++) {
            for (let b = a + 1; b < component.length; b++) {
              const i1 = Math.min(component[a], component[b]);
              const i2 = Math.max(component[a], component[b]);
              const s = pairSim.get(`${i1}:${i2}`);
              if (s !== undefined) {
                simSum += s;
                simCount++;
              }
            }
          }
          clusters.push({
            memberId: bucketItems[0].memberId,
            category: bucketItems[0].category,
            items: component.map((idx) => bucketItems[idx]),
            avgSimilarity: simCount > 0 ? Number((simSum / simCount).toFixed(4)) : threshold,
          });
        }
      }
    }

    return clusters;
  }

  /**
   * 确定性规范化合并器 + PII 脱敏与防注入边界清洗
   */
  consolidateCluster(
    cluster: { memberId: string; category: AiMemoryCategory; items: AiUserMemoryItem[]; avgSimilarity: number },
  ): MemoryClusterProposal {
    const sorted = [...cluster.items].sort((a, b) => {
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return (b.hitCount || 0) - (a.hitCount || 0);
    });

    const primary = sorted[0];
    const seenSegments = new Set<string>();
    const mergedParts: string[] = [];

    for (const item of sorted) {
      const cleaned = item.content.trim().replace(/\s+/g, ' ');
      const normKey = cleaned.toLowerCase().replace(/[，。；、,.!?\s]+/g, '');
      if (!cleaned || seenSegments.has(normKey)) continue;
      seenSegments.add(normKey);
      if (mergedParts.length === 0) {
        mergedParts.push(cleaned);
      } else if (!mergedParts[0].includes(cleaned) && !cleaned.includes(mergedParts[0])) {
        mergedParts.push(cleaned);
      }
    }

    let rawMerged = mergedParts.join('；');
    if (rawMerged.length > MAX_MEMORY_CONTENT_LENGTH) {
      rawMerged = `${rawMerged.slice(0, MAX_MEMORY_CONTENT_LENGTH - 3)}...`;
    }

    const masked = this.piiMasker
      ? this.piiMasker.maskText(rawMerged).masked
      : maskPiiString(rawMerged);
    const safeContent = escapeXmlDelimiterTags(
      this.promptGuard ? masked : masked,
    ).trim();

    const hash12 = createHash('sha256')
      .update(`${cluster.memberId}:${cluster.category}:${safeContent}`)
      .digest('hex')
      .slice(0, 12);

    const maxConf = Math.max(...sorted.map((i) => i.confidence ?? 0.8));
    const totalHits = sorted.reduce((acc, i) => acc + Math.max(0, i.hitCount || 0), 0);

    return {
      category: cluster.category,
      memberId: cluster.memberId,
      sourceIds: sorted.map((i) => i.id),
      mergedContent: safeContent || primary.content,
      mergedFactKey: `consolidated:${cluster.category}:${hash12}`,
      confidence: Number(Math.min(0.98, maxConf + 0.03).toFixed(4)),
      hitCount: totalHits,
      avgSimilarity: cluster.avgSimilarity,
    };
  }
}
