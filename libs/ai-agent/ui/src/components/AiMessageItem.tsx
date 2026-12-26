import React, { useState } from 'react';
import {
  Copy,
  Check,
  RefreshCw,
  GitBranch,
  Pencil,
  ChevronLeft,
  ChevronRight,
  Send,
  X,
} from 'lucide-react';
import type { AiMessageRevision } from '@supertoolmarket/ai-agent-core';

export interface AiMessageItemActionsProps {
  messageId: string;
  role: 'user' | 'assistant' | 'system' | 'data';
  content: string;
  hasCompletedWriteTools?: boolean;
  revisions?: AiMessageRevision[];
  activeRevisionIndex?: number;
  disabled?: boolean;
  locale?: string;
  onCopy?: (content: string) => void;
  onRegenerate?: (params: { messageId: string; disableWriteTools: boolean }) => void;
  onSwitchRevision?: (messageId: string, nextIndex: number) => void;
  onEditResend?: (messageId: string, newContent: string) => void;
  onForkFromMessage?: (messageId: string) => void;
}

/**
 * M25 消息级原子操作栏 (REQ-02-11, REQ-02-13)
 * - 复制 / 编辑重发 / 助手多版本 Regenerate（含写操作防重标记）与版本切换 / 从此处分叉
 */
export function AiMessageItemActions({
  messageId,
  role,
  content,
  hasCompletedWriteTools = false,
  revisions,
  activeRevisionIndex = 0,
  disabled = false,
  locale = 'zh-CN',
  onCopy,
  onRegenerate,
  onSwitchRevision,
  onEditResend,
  onForkFromMessage,
}: AiMessageItemActionsProps) {
  const isZh = !locale || locale.startsWith('zh');
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(content);

  const totalRevisions = Array.isArray(revisions) ? revisions.length : 0;
  const safeIdx = Math.min(Math.max(0, activeRevisionIndex), Math.max(0, totalRevisions - 1));

  const handleCopy = () => {
    if (onCopy) {
      onCopy(content);
    } else if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(content);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  if (editing && role === 'user') {
    return (
      <div
        data-testid={`message-edit-box-${messageId}`}
        className="mt-2 w-full max-w-md rounded-xl border border-border/80 dark:border-neutral-700/75 bg-card dark:bg-neutral-900/80 p-2.5 space-y-2 shadow-xs"
      >
        <textarea
          data-testid={`message-edit-textarea-${messageId}`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={2}
          className="w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
        />
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => {
              setEditing(false);
              setDraft(content);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-border/70 text-[11px] hover:bg-muted/70 dark:hover:bg-neutral-800 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <X className="w-3 h-3" />
            <span>{isZh ? '取消' : 'Cancel'}</span>
          </button>
          <button
            type="button"
            data-testid={`message-edit-submit-${messageId}`}
            disabled={!draft.trim() || disabled}
            onClick={() => {
              const trimmed = draft.trim();
              onEditResend?.(messageId, trimmed);
              setEditing(false);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-primary text-primary-foreground text-[11px] font-medium hover:bg-primary/90 disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Send className="w-3 h-3" />
            <span>{isZh ? '重发' : 'Resend'}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid={`message-actions-${messageId}`}
      className="flex flex-wrap items-center gap-0.5 text-[11px] text-muted-foreground/75"
    >
      {/* 版本切换器（如 1 / 2） */}
      {role === 'assistant' && totalRevisions > 1 && onSwitchRevision && (
        <div
          data-testid={`revision-switcher-${messageId}`}
          className="inline-flex items-center gap-0.5 mr-1 px-1.5 py-0.5 rounded-md border border-border/60 bg-muted/40 dark:bg-neutral-800/60 text-foreground/85"
        >
          <button
            type="button"
            data-testid={`revision-prev-${messageId}`}
            aria-label={isZh ? '上一版本' : 'Previous version'}
            disabled={safeIdx <= 0}
            onClick={() => onSwitchRevision(messageId, safeIdx - 1)}
            className="p-0.5 rounded hover:bg-muted dark:hover:bg-neutral-700 disabled:opacity-30 cursor-pointer"
          >
            <ChevronLeft className="w-3 h-3" />
          </button>
          <span className="font-mono text-[10px] px-1">
            {safeIdx + 1} / {totalRevisions}
          </span>
          <button
            type="button"
            data-testid={`revision-next-${messageId}`}
            aria-label={isZh ? '下一版本' : 'Next version'}
            disabled={safeIdx >= totalRevisions - 1}
            onClick={() => onSwitchRevision(messageId, safeIdx + 1)}
            className="p-0.5 rounded hover:bg-muted dark:hover:bg-neutral-700 disabled:opacity-30 cursor-pointer"
          >
            <ChevronRight className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* 复制 */}
      <button
        type="button"
        data-testid={`copy-msg-btn-${messageId}`}
        onClick={handleCopy}
        className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md hover:bg-muted/60 dark:hover:bg-neutral-800/70 hover:text-foreground transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        title={isZh ? '复制内容' : 'Copy'}
      >
        {copied ? <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3 h-3" />}
        <span>{copied ? (isZh ? '已复制' : 'Copied') : isZh ? '复制' : 'Copy'}</span>
      </button>

      {/* 用户消息：编辑并重发 */}
      {role === 'user' && onEditResend && (
        <button
          type="button"
          data-testid={`edit-msg-btn-${messageId}`}
          disabled={disabled}
          onClick={() => {
            setDraft(content);
            setEditing(true);
          }}
          className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md hover:bg-muted/60 dark:hover:bg-neutral-800/70 hover:text-foreground disabled:opacity-40 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          title={isZh ? '编辑并重新发送' : 'Edit & Resend'}
        >
          <Pencil className="w-3 h-3" />
          <span>{isZh ? '编辑' : 'Edit'}</span>
        </button>
      )}

      {/* 助手消息：重新生成（写操作自动开启防重锁） */}
      {role === 'assistant' && onRegenerate && (
        <button
          type="button"
          data-testid={`regenerate-msg-btn-${messageId}`}
          disabled={disabled}
          onClick={() =>
            onRegenerate({
              messageId,
              disableWriteTools: hasCompletedWriteTools,
            })
          }
          className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md hover:bg-muted/60 dark:hover:bg-neutral-800/70 hover:text-foreground disabled:opacity-40 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          title={
            hasCompletedWriteTools
              ? isZh
                ? '重新生成阐述（已锁定写操作，不会重复执行）'
                : 'Regenerate narrative (write tools locked)'
              : isZh
                ? '重新生成回复'
                : 'Regenerate response'
          }
        >
          <RefreshCw className="w-3 h-3" />
          <span>{isZh ? '重新生成' : 'Regenerate'}</span>
        </button>
      )}

      {/* 从此处分叉新建 */}
      {onForkFromMessage && (
        <button
          type="button"
          data-testid={`fork-msg-btn-${messageId}`}
          disabled={disabled}
          onClick={() => onForkFromMessage(messageId)}
          className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md hover:bg-muted/60 dark:hover:bg-neutral-800/70 hover:text-foreground disabled:opacity-40 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          title={isZh ? '从此处分叉新建独立分支会话' : 'Fork conversation from here'}
        >
          <GitBranch className="w-3 h-3" />
          <span>{isZh ? '分叉' : 'Fork'}</span>
        </button>
      )}
    </div>
  );
}
