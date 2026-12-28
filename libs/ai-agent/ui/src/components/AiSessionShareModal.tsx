import React, { useEffect, useState } from 'react';
import {
  FileDown,
  FileJson,
  Printer,
  Share2,
  Copy,
  Check,
  ShieldCheck,
  X,
  Link2,
} from 'lucide-react';
import type { AiSessionShareRecord } from '@supertoolmarket/ai-agent-core';
import type { AiChatMessage } from './AiMessageList';
import {
  serializeSessionToJson,
  serializeSessionToMarkdown,
  triggerPrintablePdfExport,
  triggerTextDownload,
} from '../utils/session-exporter';
import { extractErrorMessage } from '../utils/error';

export interface AiSessionShareModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId?: string;
  sessionTitle?: string;
  tenantName?: string;
  operatorName?: string;
  messages: AiChatMessage[];
  locale?: string;
  onCreateShareLink?: (options: {
    title?: string;
    expiresInDays?: number | null;
  }) => Promise<AiSessionShareRecord>;
  existingShares?: AiSessionShareRecord[];
  onRevokeShareLink?: (shareId: string) => Promise<void>;
}

/**
 * M25 会话多格式合规导出与团队只读脱敏分享弹窗 (REQ-02-14)
 */
export function AiSessionShareModal({
  open,
  onOpenChange,
  sessionId,
  sessionTitle = 'AI 会话归档',
  tenantName,
  operatorName,
  messages,
  locale = 'zh-CN',
  onCreateShareLink,
  existingShares = [],
  onRevokeShareLink,
}: AiSessionShareModalProps) {
  const isZh = !locale || locale.startsWith('zh');
  const [expiresInDays, setExpiresInDays] = useState<number>(7);
  const [creatingShare, setCreatingShare] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [shareRecord, setShareRecord] = useState<AiSessionShareRecord | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [lastSignature, setLastSignature] = useState<string | null>(null);

  // Close modal on Escape key press
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onOpenChange(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onOpenChange]);

  if (!open) return null;

  const exportOpts = {
    title: sessionTitle,
    sessionId,
    tenantName,
    operatorName,
  };
  const safeBaseName = (sessionTitle || 'ai-session').replace(/[^\w\u4e00-\u9fa5-]+/g, '_');

  const handleExportMarkdown = () => {
    const res = serializeSessionToMarkdown(messages, exportOpts);
    setLastSignature(res.signature);
    triggerTextDownload(`${safeBaseName}.md`, res.content, 'text/markdown;charset=utf-8');
  };

  const handleExportJson = () => {
    const res = serializeSessionToJson(messages, exportOpts);
    setLastSignature(res.signature);
    triggerTextDownload(`${safeBaseName}.json`, res.content, 'application/json;charset=utf-8');
  };

  const handleExportPdf = () => {
    const res = triggerPrintablePdfExport(messages, exportOpts);
    setLastSignature(res.signature);
  };

  const handleCreateShare = async () => {
    setCreatingShare(true);
    setShareError(null);
    try {
      const created = await onCreateShareLink!({
        title: sessionTitle,
        expiresInDays: expiresInDays > 0 ? expiresInDays : null,
      });
      setShareRecord(created);
      setLastSignature(created.signatureHash);
    } catch (err: any) {
      setShareError(extractErrorMessage(err, isZh ? '生成团队分享链接失败' : 'Failed to create share link'));
    } finally {
      setCreatingShare(false);
    }
  };

  const shareUrl = shareRecord
    ? `${window.location.origin}/ai-agent/shared/${shareRecord.shareToken}`
    : '';

  const handleCopyShareUrl = () => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isZh ? '导出与团队合规共享' : 'Export & Share Session'}
      data-testid="ai-session-share-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 stm-agent-root"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onOpenChange(false);
        }
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-border bg-background text-foreground shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-card">
          <div className="flex items-center gap-2">
            <Share2 className="w-4 h-4 text-primary" />
            <h3 className="text-sm font-semibold">
              {isZh ? '会话导出与团队合规共享' : 'Export & Compliance Share'}
            </h3>
          </div>
          <button
            type="button"
            aria-label={isZh ? '关闭弹窗' : 'Close modal'}
            onClick={() => onOpenChange(false)}
            className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 text-xs">
          {/* 1. 多格式本地导出 */}
          <div className="space-y-2">
            <div className="font-semibold text-foreground">
              {isZh ? '本地归档导出（附带租户水印与防伪指纹）' : 'Local Archive Export'}
            </div>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                data-testid="export-markdown-btn"
                onClick={handleExportMarkdown}
                className="flex flex-col items-center gap-1.5 p-3 rounded-lg border border-border bg-card hover:bg-accent/50 transition-colors cursor-pointer"
              >
                <FileDown className="w-4 h-4 text-primary" />
                <span className="font-medium">Markdown</span>
              </button>
              <button
                type="button"
                data-testid="export-pdf-btn"
                onClick={handleExportPdf}
                className="flex flex-col items-center gap-1.5 p-3 rounded-lg border border-border bg-card hover:bg-accent/50 transition-colors cursor-pointer"
              >
                <Printer className="w-4 h-4 text-rose-500" />
                <span className="font-medium">{isZh ? '水印 PDF' : 'PDF'}</span>
              </button>
              <button
                type="button"
                data-testid="export-json-btn"
                onClick={handleExportJson}
                className="flex flex-col items-center gap-1.5 p-3 rounded-lg border border-border bg-card hover:bg-accent/50 transition-colors cursor-pointer"
              >
                <FileJson className="w-4 h-4 text-emerald-500" />
                <span className="font-medium">JSON</span>
              </button>
            </div>
          </div>

          {/* 2. 团队只读脱敏分享 */}
          {onCreateShareLink && (
            <div className="space-y-2.5 pt-3 border-t border-border">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground">
                  {isZh ? '租户内只读脱敏快照链接' : 'Tenant Read-Only Snapshot Link'}
                </span>
                <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                  <ShieldCheck className="w-3 h-3" />
                  <span>{isZh ? 'PII 自动脱敏' : 'PII Masked'}</span>
                </span>
              </div>

              <div className="flex items-center gap-2">
                <select
                  aria-label={isZh ? '链接有效期' : 'Expiration'}
                  value={expiresInDays}
                  onChange={(e) => setExpiresInDays(Number(e.target.value))}
                  className="px-2.5 py-1.5 rounded-md border border-input bg-background text-xs"
                >
                  <option value={7}>{isZh ? '7 天有效' : '7 days'}</option>
                  <option value={30}>{isZh ? '30 天有效' : '30 days'}</option>
                  <option value={0}>{isZh ? '永久有效' : 'Never expires'}</option>
                </select>
                <button
                  type="button"
                  data-testid="create-share-link-btn"
                  disabled={creatingShare || messages.length === 0}
                  onClick={() => void handleCreateShare()}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md bg-primary text-primary-foreground font-medium hover:bg-primary/90 disabled:opacity-50 cursor-pointer"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>
                    {creatingShare
                      ? isZh
                        ? '正在脱敏签名...'
                        : 'Generating...'
                      : isZh
                        ? '生成团队只读快照链接'
                        : 'Create Read-Only Link'}
                  </span>
                </button>
              </div>

              {shareError && (
                <div
                  role="alert"
                  className="p-2 rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-[11px]"
                >
                  {shareError}
                </div>
              )}

              {shareRecord && (
                <div
                  data-testid="share-link-result"
                  className="p-2.5 rounded-lg border border-border bg-muted/30 space-y-1.5"
                >
                  <div className="flex items-center gap-2">
                    <input
                      readOnly
                      value={shareUrl}
                      className="flex-1 min-w-0 bg-background border border-input rounded px-2 py-1 text-[11px] font-mono"
                    />
                    <button
                      type="button"
                      data-testid="copy-share-link-btn"
                      onClick={handleCopyShareUrl}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-secondary text-secondary-foreground hover:bg-secondary/80 text-[11px] cursor-pointer shrink-0"
                    >
                      {copiedLink ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedLink ? (isZh ? '已复制' : 'Copied') : isZh ? '复制' : 'Copy'}</span>
                    </button>
                  </div>
                  <div className="text-[10px] text-muted-foreground font-mono truncate">
                    {isZh ? '水印：' : 'Watermark: '}
                    {shareRecord.watermarkText}
                  </div>
                </div>
              )}

              {existingShares.length > 0 && (
                <div className="space-y-1.5 pt-2" data-testid="existing-shares-list">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    {isZh ? `已有分享链接 (${existingShares.length})` : `Existing Links (${existingShares.length})`}
                  </div>
                  <div className="max-h-32 overflow-y-auto space-y-1.5">
                    {existingShares.map((item) => {
                      const isRevoked = Boolean(item.revokedAt);
                      return (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border border-border/70 bg-background text-[11px]"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-mono truncate text-foreground">
                              /ai-agent/shared/{item.shareToken.slice(0, 12)}...
                            </div>
                            <div className="text-[10px] text-muted-foreground">
                              {isRevoked
                                ? isZh
                                  ? '已撤销'
                                  : 'Revoked'
                                : isZh
                                  ? `访问 ${item.viewCount} 次`
                                  : `${item.viewCount} views`}
                            </div>
                          </div>
                          {!isRevoked && onRevokeShareLink && (
                            <button
                              type="button"
                              disabled={revokingId === item.id}
                              onClick={async () => {
                                setRevokingId(item.id);
                                try {
                                  await onRevokeShareLink(item.id);
                                } finally {
                                  setRevokingId(null);
                                }
                              }}
                              className="px-2 py-0.5 rounded border border-destructive/40 text-destructive hover:bg-destructive/10 text-[10px] cursor-pointer shrink-0 disabled:opacity-50"
                            >
                              {isZh ? '撤销' : 'Revoke'}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {lastSignature && (
            <div className="text-[10px] text-muted-foreground font-mono pt-1 border-t border-border/50 truncate">
              {isZh ? '防伪指纹：' : 'Signature: '}
              {lastSignature}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
