import React, { useState } from 'react';
import { ThumbsUp, ThumbsDown, Send, X, AlertCircle } from 'lucide-react';
import type {
  AiFeedbackRating,
  AiFeedbackReasonTag,
  SubmitAiMessageFeedbackDto,
} from '@supertoolmarket/ai-agent-core';

export interface AiMessageFeedbackProps {
  messageId: string;
  sessionId?: string;
  traceId?: string;
  modelId?: string;
  initialRating?: AiFeedbackRating | null;
  disabled?: boolean;
  locale?: string;
  onSubmitFeedback?: (dto: SubmitAiMessageFeedbackDto) => Promise<void> | void;
}

const REASON_OPTIONS: Array<{ value: AiFeedbackReasonTag; zh: string; en: string }> = [
  { value: 'inaccurate', zh: '事实不准确', en: 'Inaccurate' },
  { value: 'irrelevant', zh: '答非所问', en: 'Irrelevant' },
  { value: 'slow', zh: '响应过慢', en: 'Too Slow' },
  { value: 'formatting', zh: '格式不佳', en: 'Poor Formatting' },
  { value: 'other', zh: '其他', en: 'Other' },
];

/**
 * M33 助手消息内联用户反馈组件 (REQ-09-09)
 * - 支持一键点赞 / 展开点踩原因标签 + 补充说明，失败时面板内展示错误且保留输入
 */
export function AiMessageFeedback({
  messageId,
  sessionId,
  traceId,
  modelId,
  initialRating = null,
  disabled = false,
  locale = 'zh-CN',
  onSubmitFeedback,
}: AiMessageFeedbackProps) {
  const isZh = !locale || locale.startsWith('zh');
  const [rating, setRating] = useState<AiFeedbackRating | null>(initialRating);
  const [showDownPanel, setShowDownPanel] = useState(false);
  const [selectedTags, setSelectedTags] = useState<AiFeedbackReasonTag[]>([]);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleThumbUp = async () => {
    setErrorMsg(null);
    setShowDownPanel(false);
    setSubmitting(true);
    try {
      await onSubmitFeedback?.({
        messageId,
        sessionId,
        traceId,
        modelId,
        rating: 'up',
      });
      setRating('up');
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '反馈提交失败' : 'Failed to submit feedback'));
    } finally {
      setSubmitting(false);
    }
  };

  const toggleTag = (tag: AiFeedbackReasonTag) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
    );
  };

  const handleSubmitDown = async () => {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await onSubmitFeedback?.({
        messageId,
        sessionId,
        traceId,
        modelId,
        rating: 'down',
        reasonTags: selectedTags,
        comment: comment.trim() || undefined,
      });
      setRating('down');
      setShowDownPanel(false);
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '反馈提交失败，请重试' : 'Failed to submit feedback'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="inline-flex flex-col gap-1.5" data-testid={`feedback-root-${messageId}`}>
      <div className="inline-flex items-center gap-1">
        <button
          type="button"
          data-testid={`feedback-up-${messageId}`}
          disabled={disabled || submitting}
          aria-pressed={rating === 'up'}
          title={isZh ? '有帮助' : 'Helpful'}
          onClick={() => void handleThumbUp()}
          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors cursor-pointer ${
            rating === 'up'
              ? 'bg-emerald-500/15 text-emerald-600 font-medium'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
        >
          <ThumbsUp className="h-3 w-3" />
        </button>
        <button
          type="button"
          data-testid={`feedback-down-${messageId}`}
          disabled={disabled || submitting}
          aria-pressed={rating === 'down'}
          title={isZh ? '待改进' : 'Needs improvement'}
          onClick={() => {
            setErrorMsg(null);
            setShowDownPanel((v) => !v);
          }}
          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors cursor-pointer ${
            rating === 'down'
              ? 'bg-rose-500/15 text-rose-600 font-medium'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
        >
          <ThumbsDown className="h-3 w-3" />
        </button>
      </div>

      {!showDownPanel && errorMsg && (
        <div
          data-testid={`feedback-error-${messageId}`}
          className="inline-flex items-center gap-1 text-[11px] text-destructive"
        >
          <AlertCircle className="h-3 w-3 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {showDownPanel && (
        <div
          data-testid={`feedback-down-panel-${messageId}`}
          className="mt-1 w-full max-w-sm rounded-lg border border-border bg-card p-2.5 shadow-sm space-y-2"
        >
          <div className="text-[11px] font-medium text-foreground">
            {isZh ? '请选择问题原因（可多选）：' : 'What could be improved?'}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {REASON_OPTIONS.map((opt) => {
              const active = selectedTags.includes(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  data-testid={`feedback-tag-${opt.value}`}
                  onClick={() => toggleTag(opt.value)}
                  className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors cursor-pointer ${
                    active
                      ? 'border-rose-500 bg-rose-500/10 text-rose-600 font-medium'
                      : 'border-border bg-background text-muted-foreground hover:bg-muted'
                  }`}
                >
                  {isZh ? opt.zh : opt.en}
                </button>
              );
            })}
          </div>
          <input
            type="text"
            data-testid={`feedback-comment-${messageId}`}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder={isZh ? '可选补充说明...' : 'Optional details...'}
            className="w-full rounded border border-input bg-background px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
          />
          {errorMsg && (
            <div
              data-testid={`feedback-error-${messageId}`}
              className="flex items-center gap-1 rounded bg-destructive/10 px-2 py-1 text-[11px] text-destructive"
            >
              <AlertCircle className="h-3 w-3 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setShowDownPanel(false)}
              className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] hover:bg-muted cursor-pointer"
            >
              <X className="h-3 w-3" />
              <span>{isZh ? '取消' : 'Cancel'}</span>
            </button>
            <button
              type="button"
              data-testid={`feedback-submit-${messageId}`}
              disabled={submitting}
              onClick={() => void handleSubmitDown()}
              className="inline-flex items-center gap-1 rounded bg-primary px-2.5 py-1 text-[11px] text-primary-foreground hover:bg-primary/90 disabled:opacity-50 cursor-pointer"
            >
              <Send className="h-3 w-3" />
              <span>{submitting ? (isZh ? '提交中...' : 'Submitting...') : isZh ? '提交反馈' : 'Submit'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
