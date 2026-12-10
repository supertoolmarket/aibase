import React, { useState } from 'react';
import { BookOpen, ChevronDown, ChevronUp, FileText } from 'lucide-react';
import type { AiKnowledgeCitation } from '@supertoolmarket/ai-agent-core';

export interface AiCitationListProps {
  citations: AiKnowledgeCitation[];
  locale?: string;
}

const MATCH_TYPE_LABEL: Record<string, { zh: string; en: string }> = {
  hybrid: { zh: '双路混合', en: 'Hybrid' },
  dense: { zh: '语义向量', en: 'Semantic' },
  sparse: { zh: '精确关键词', en: 'Keyword' },
};

/**
 * M19 知识库引用溯源角标组件 ([REQ-02-05])
 * - 渲染可点击的 [1]、[2] 制度条款引用角标；
 * - 点击原位展开对应的文档标题、章节、页码与父段落原文，再次点击收起。
 */
export function AiCitationList({ citations = [], locale = 'zh-CN' }: AiCitationListProps) {
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const isZh = !locale || locale.startsWith('zh');

  if (!Array.isArray(citations) || citations.length === 0) {
    return null;
  }

  const activeCitation =
    expandedIndex !== null ? citations.find((c) => c.index === expandedIndex) : undefined;

  return (
    <div
      data-testid="ai-citation-list"
      className="mt-2 pt-2 border-t border-border/50 space-y-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground mr-1">
          <BookOpen className="w-3.5 h-3.5" />
          <span>{isZh ? '参考依据' : 'Sources'}</span>
        </span>

        {citations.map((cit) => {
          const isOpen = expandedIndex === cit.index;
          return (
            <button
              key={`${cit.parentChunkId}-${cit.index}`}
              type="button"
              data-testid={`citation-badge-${cit.index}`}
              aria-expanded={isOpen}
              onClick={() => setExpandedIndex(isOpen ? null : cit.index)}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] transition-colors cursor-pointer ${
                isOpen
                  ? 'border-primary bg-primary/10 text-primary font-medium'
                  : 'border-border bg-muted/40 text-foreground hover:bg-muted'
              }`}
            >
              <span className="font-mono font-semibold">[{cit.index}]</span>
              <span className="max-w-[160px] truncate">{cit.documentTitle}</span>
              {Boolean(cit.pageNumber) && (
                <span className="text-[10px] opacity-75">P.{cit.pageNumber}</span>
              )}
              {isOpen ? (
                <ChevronUp className="w-3 h-3 opacity-70" />
              ) : (
                <ChevronDown className="w-3 h-3 opacity-70" />
              )}
            </button>
          );
        })}
      </div>

      {activeCitation && (
        <div
          data-testid="citation-detail-panel"
          className="rounded-lg border border-border bg-muted/30 p-3 space-y-1.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <FileText className="w-3.5 h-3.5 text-primary shrink-0" />
              <span>
                [{activeCitation.index}] 《{activeCitation.documentTitle}》
              </span>
              {activeCitation.sectionTitle && (
                <span className="text-muted-foreground">· {activeCitation.sectionTitle}</span>
              )}
              {activeCitation.pageNumber && (
                <span className="text-muted-foreground">
                  ({isZh ? `第 ${activeCitation.pageNumber} 页` : `Page ${activeCitation.pageNumber}`})
                </span>
              )}
            </div>
            <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary text-[10px] font-medium">
              {isZh
                ? MATCH_TYPE_LABEL[activeCitation.matchType]?.zh || activeCitation.matchType
                : MATCH_TYPE_LABEL[activeCitation.matchType]?.en || activeCitation.matchType}
            </span>
          </div>

          <div
            data-testid="citation-parent-content"
            className="text-xs leading-relaxed text-foreground/90 whitespace-pre-wrap max-h-56 overflow-y-auto bg-background/70 rounded p-2 border border-border/50"
          >
            {activeCitation.parentContent}
          </div>
        </div>
      )}
    </div>
  );
}
