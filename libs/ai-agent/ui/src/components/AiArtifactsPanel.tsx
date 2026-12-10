import React, { useState, useEffect, useMemo } from 'react';
import { FileText, Table2, Code2, Copy, Check, Download, X, Eye } from 'lucide-react';
import type { AiArtifactItem } from '@supertoolmarket/ai-agent-core';
import { AiMarkdownViewer } from './AiMarkdownViewer';
import { downloadArtifact, parseCsvPreview } from '../utils/artifacts';

export interface AiArtifactsPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  artifacts: AiArtifactItem[];
  activeArtifactId?: string | null;
  onSelectArtifact?: (artifactId: string) => void;
  locale?: string;
}

/**
 * M24 任务成果物交付与预览面板 (REQ-01-13)
 * 支持多份历史成果物切换、CSV 表格/Markdown 富文本/源码双视图预览、一键复制与按格式导出。
 */
export function AiArtifactsPanel({
  open,
  onOpenChange,
  artifacts,
  activeArtifactId,
  onSelectArtifact,
  locale = 'zh-CN',
}: AiArtifactsPanelProps) {
  const isZh = !locale || locale.startsWith('zh');
  const [viewMode, setViewMode] = useState<'preview' | 'source'>('preview');
  const [copied, setCopied] = useState(false);

  const activeArtifact = useMemo(() => {
    if (!artifacts.length) return null;
    if (activeArtifactId) {
      const found = artifacts.find((a) => a.id === activeArtifactId);
      if (found) return found;
    }
    return artifacts[artifacts.length - 1];
  }, [artifacts, activeArtifactId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onOpenChange]);

  const csvData = useMemo(() => {
    if (!activeArtifact || activeArtifact.kind !== 'csv') return null;
    return parseCsvPreview(activeArtifact.content);
  }, [activeArtifact]);

  if (!open) return null;

  const handleCopy = () => {
    if (navigator.clipboard && activeArtifact) {
      navigator.clipboard.writeText(activeArtifact.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isZh ? '任务成果物预览' : 'Task Artifacts'}
      data-testid="ai-artifacts-panel"
      className="fixed inset-y-0 right-0 z-50 w-full max-w-[560px] max-sm:inset-0 max-sm:max-w-none bg-background text-foreground border-l border-border shadow-2xl flex flex-col stm-agent-root"
    >
      {/* 头部 */}
      <div className="px-4 py-3 border-b border-border bg-card flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {activeArtifact?.kind === 'csv' ? (
            <Table2 className="w-4 h-4 text-emerald-500 shrink-0" />
          ) : (
            <FileText className="w-4 h-4 text-primary shrink-0" />
          )}
          <span className="font-semibold text-sm truncate">
            {isZh ? '任务成果物' : 'Artifacts'} ({artifacts.length})
          </span>
        </div>
        <button
          type="button"
          aria-label={isZh ? '关闭成果物面板' : 'Close artifacts panel'}
          onClick={() => onOpenChange(false)}
          className="p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* 成果物切换条 + 操作栏 */}
      {artifacts.length > 0 && activeArtifact && (
        <div className="px-4 py-2 border-b border-border bg-muted/20 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto no-scrollbar">
            {artifacts.map((item) => {
              const isSelected = item.id === activeArtifact.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectArtifact?.(item.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium truncate max-w-[160px] transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-background border border-border text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {item.fileName}
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="artifact-toggle-view-btn"
              onClick={() => setViewMode((m) => (m === 'preview' ? 'source' : 'preview'))}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-background text-xs hover:bg-muted cursor-pointer"
            >
              {viewMode === 'preview' ? (
                <>
                  <Code2 className="w-3.5 h-3.5" />
                  <span>{isZh ? '源码' : 'Source'}</span>
                </>
              ) : (
                <>
                  <Eye className="w-3.5 h-3.5" />
                  <span>{isZh ? '预览' : 'Preview'}</span>
                </>
              )}
            </button>
            <button
              type="button"
              data-testid="artifact-copy-btn"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-background text-xs hover:bg-muted cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? (isZh ? '已复制' : 'Copied') : isZh ? '复制' : 'Copy'}</span>
            </button>
            <button
              type="button"
              data-testid="artifact-download-btn"
              onClick={() => downloadArtifact(activeArtifact)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isZh ? '下载' : 'Download'}</span>
            </button>
          </div>
        </div>
      )}

      {/* 内容预览区 */}
      <div className="flex-1 overflow-y-auto p-4 min-w-0">
        {!activeArtifact ? (
          <div className="text-center py-12 text-xs text-muted-foreground">
            {isZh ? '当前会话暂无生成的成果物文件' : 'No artifacts generated in this session yet'}
          </div>
        ) : viewMode === 'source' ? (
          <pre
            data-testid="artifact-source-view"
            className="p-3 rounded-lg border border-border bg-muted/30 text-xs font-mono whitespace-pre-wrap break-words overflow-x-auto"
          >
            {activeArtifact.content}
          </pre>
        ) : activeArtifact.kind === 'markdown' ? (
          <div data-testid="artifact-markdown-view" className="min-w-0">
            <AiMarkdownViewer content={activeArtifact.content} />
          </div>
        ) : activeArtifact.kind === 'csv' && csvData && csvData.headers.length > 0 ? (
          <div data-testid="artifact-csv-view" className="space-y-2 min-w-0">
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-muted/50 border-b border-border">
                  <tr>
                    {csvData.headers.map((h, i) => (
                      <th key={i} className="px-3 py-2 font-semibold whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {csvData.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-muted/20">
                      {csvData.headers.map((_, cIdx) => (
                        <td key={cIdx} className="px-3 py-1.5 whitespace-nowrap">
                          {row[cIdx] ?? ''}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {csvData.truncated && (
              <p className="text-[11px] text-muted-foreground">
                {isZh ? '仅预览前 50 行，请点击右上角「下载」查看完整 CSV 文件。' : 'Showing first 50 rows. Download to view full CSV.'}
              </p>
            )}
          </div>
        ) : (
          <pre
            data-testid="artifact-code-view"
            className="p-3 rounded-lg border border-border bg-muted/30 text-xs font-mono whitespace-pre-wrap break-words overflow-x-auto"
          >
            {activeArtifact.content}
          </pre>
        )}
      </div>
    </div>
  );
}
