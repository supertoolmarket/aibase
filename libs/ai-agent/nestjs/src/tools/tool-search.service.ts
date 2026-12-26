import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AI_EMBEDDING_PROVIDER_TOKEN,
  AI_TOOL_SEARCH_OPTIONS_TOKEN,
  type AiEmbeddingProvider,
  type ToolSearchCandidate,
  type ToolSearchOptions,
  type ToolSearchResult,
  type ToolSearchScoreItem,
} from '@supertoolmarket/ai-agent-core';

const DEFAULT_TOP_K = 15;
const DEFAULT_THRESHOLD = 24;
const BM25_K1 = 1.5;
const BM25_B = 0.75;

function cosineSim(a: number[], b: number[]): number {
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
  return denom > 0 ? Math.max(0, dot / denom) : 0;
}

/**
 * 中英文双语工具检索分词器（支持驼峰/下划线拆分与中文 2-gram）
 */
export function tokenizeForToolSearch(text: string): string[] {
  if (!text || typeof text !== 'string') return [];
  const expanded = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-./:]+/g, ' ')
    .toLowerCase();

  const tokens: string[] = [];
  const segments = expanded.split(/\s+/).filter(Boolean);
  for (const seg of segments) {
    const enMatches = seg.match(/[a-z0-9]+/g) || [];
    for (const em of enMatches) {
      if (em.length >= 1) tokens.push(em);
    }
    const zhRuns = seg.match(/[\u4e00-\u9fa5]+/g) || [];
    for (const zr of zhRuns) {
      if (zr.length === 1) {
        tokens.push(zr);
      } else {
        for (let i = 0; i < zr.length - 1; i++) {
          tokens.push(zr.slice(i, i + 2));
        }
      }
    }
  }
  return tokens;
}

function buildFieldTokens(candidate: ToolSearchCandidate): string[] {
  const nameTokens = tokenizeForToolSearch(`${candidate.name} ${candidate.label || ''}`);
  const descTokens = tokenizeForToolSearch(
    `${candidate.description || ''} ${(candidate.tags || []).join(' ')}`,
  );
  const paramTokens = tokenizeForToolSearch((candidate.parameterNames || []).join(' '));

  // 通过词频加权近似字段权重：name/label 2x, description 1x-1.2x, params 1x
  return [...nameTokens, ...nameTokens, ...descTokens, ...paramTokens];
}

function extractParameterNamesFromTool(toolDef: any): string[] {
  try {
    const props = toolDef?.parameters?.jsonSchema?.properties || toolDef?.parameters?.shape;
    if (props && typeof props === 'object') {
      return Object.keys(props);
    }
  } catch {
    // ignore
  }
  return [];
}

@Injectable()
export class ToolSearchService {
  constructor(
    @Optional()
    @Inject(AI_EMBEDDING_PROVIDER_TOKEN)
    private readonly embeddingProvider?: AiEmbeddingProvider,
    @Optional()
    @Inject(AI_TOOL_SEARCH_OPTIONS_TOKEN)
    private readonly defaultOptions?: ToolSearchOptions,
  ) {}

  async searchCandidates(
    query: string,
    candidates: ToolSearchCandidate[],
    options?: ToolSearchOptions,
  ): Promise<ToolSearchResult> {
    const topK = Math.max(1, options?.topK ?? this.defaultOptions?.topK ?? DEFAULT_TOP_K);
    const threshold = Math.max(
      1,
      options?.autoActivateThreshold ??
        this.defaultOptions?.autoActivateThreshold ??
        DEFAULT_THRESHOLD,
    );
    const totalCandidates = candidates.length;

    if (totalCandidates === 0) {
      return {
        selectedNames: [],
        scores: [],
        totalCandidates: 0,
        prunedCount: 0,
        activated: false,
      };
    }

    if (totalCandidates <= threshold && !options?.forceActivate) {
      return {
        selectedNames: candidates.map((c) => c.name),
        scores: candidates.map((c) => ({ name: c.name, score: 1, matchedTerms: [] })),
        totalCandidates,
        prunedCount: 0,
        activated: false,
      };
    }

    const alwaysSet = new Set<string>([
      ...(this.defaultOptions?.alwaysIncludeNames || []),
      ...(options?.alwaysIncludeNames || []),
      ...candidates.filter((c) => c.alwaysInclude).map((c) => c.name),
    ]);
    const preserveSet = new Set<string>(options?.preserveToolNames || []);

    const queryTokens = tokenizeForToolSearch(query);
    const docTokensList = candidates.map((c) => buildFieldTokens(c));
    const avgDocLen =
      docTokensList.reduce((acc, d) => acc + d.length, 0) / Math.max(1, docTokensList.length);

    // 统计 DF
    const df = new Map<string, number>();
    const docTfList = docTokensList.map((tokens) => {
      const tf = new Map<string, number>();
      const seen = new Set<string>();
      for (const tok of tokens) {
        tf.set(tok, (tf.get(tok) || 0) + 1);
        if (!seen.has(tok)) {
          seen.add(tok);
          df.set(tok, (df.get(tok) || 0) + 1);
        }
      }
      return { tf, len: tokens.length };
    });

    const N = candidates.length;
    const bm25Scores: Array<{ idx: number; raw: number; matched: string[] }> = candidates.map(
      (_c, idx) => {
        const { tf, len } = docTfList[idx];
        let score = 0;
        const matched: string[] = [];
        for (const qt of queryTokens) {
          const f = tf.get(qt) || 0;
          if (f === 0) continue;
          if (!matched.includes(qt)) matched.push(qt);
          const nq = df.get(qt) || 0;
          const idf = Math.log(1 + (N - nq + 0.5) / (nq + 0.5));
          const denom = f + BM25_K1 * (1 - BM25_B + BM25_B * (len / Math.max(1, avgDocLen)));
          score += idf * ((f * (BM25_K1 + 1)) / Math.max(0.0001, denom));
        }
        return { idx, raw: score, matched };
      },
    );

    const maxBm25 = Math.max(0.0001, ...bm25Scores.map((s) => s.raw));

    // 可选融合向量语义相似度
    let semanticScores: number[] | null = null;
    if (this.embeddingProvider && query.trim()) {
      try {
        const texts = [
          query,
          ...candidates.map((c) => `${c.name} ${c.label || ''} ${c.description || ''}`),
        ];
        const vecs = await this.embeddingProvider.embedTexts(texts);
        if (Array.isArray(vecs) && vecs.length === texts.length) {
          const qVec = vecs[0];
          semanticScores = vecs.slice(1).map((v) => cosineSim(qVec, v));
        }
      } catch {
        semanticScores = null;
      }
    }

    const combined: ToolSearchScoreItem[] = candidates.map((c, idx) => {
      const bmNorm = bm25Scores[idx].raw / maxBm25;
      const finalScore = semanticScores
        ? 0.65 * bmNorm + 0.35 * semanticScores[idx]
        : bmNorm;
      return {
        name: c.name,
        score: Number(finalScore.toFixed(6)),
        matchedTerms: bm25Scores[idx].matched,
      };
    });

    const selected = new Set<string>();
    for (const c of candidates) {
      if (alwaysSet.has(c.name) || preserveSet.has(c.name)) {
        selected.add(c.name);
      }
    }

    const sortedScores = [...combined].sort((a, b) => b.score - a.score);
    for (const item of sortedScores) {
      if (selected.size >= topK) break;
      selected.add(item.name);
    }

    const selectedNames = Array.from(selected);
    return {
      selectedNames,
      scores: sortedScores,
      totalCandidates,
      prunedCount: Math.max(0, totalCandidates - selectedNames.length),
      activated: true,
    };
  }

  /**
   * 对 AI SDK 工具字典执行动态 Top-K 裁剪
   */
  async selectToolsForQuery(
    query: string,
    toolsMap: Record<string, any> | undefined,
    options?: ToolSearchOptions,
  ): Promise<{ tools: Record<string, any> | undefined; result: ToolSearchResult }> {
    if (!toolsMap || Object.keys(toolsMap).length === 0) {
      return {
        tools: toolsMap,
        result: {
          selectedNames: [],
          scores: [],
          totalCandidates: 0,
          prunedCount: 0,
          activated: false,
        },
      };
    }

    const candidates: ToolSearchCandidate[] = Object.entries(toolsMap).map(([name, def]) => ({
      name,
      label: def?.label,
      description: def?.description,
      parameterNames: extractParameterNamesFromTool(def),
      alwaysInclude: Boolean(def?.alwaysInclude),
    }));

    const result = await this.searchCandidates(query, candidates, options);
    if (!result.activated) {
      return { tools: toolsMap, result };
    }

    const pruned: Record<string, any> = {};
    for (const name of result.selectedNames) {
      if (toolsMap[name]) {
        pruned[name] = toolsMap[name];
      }
    }
    return {
      tools: Object.keys(pruned).length > 0 ? pruned : undefined,
      result,
    };
  }
}
