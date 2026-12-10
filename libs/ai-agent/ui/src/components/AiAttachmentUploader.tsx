import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  FileText,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  X,
} from 'lucide-react';
import {
  ALLOWED_DOCUMENT_EXTENSIONS,
  ALLOWED_IMAGE_MIME_TYPES,
  DEFAULT_ATTACHMENT_TOKEN_BUDGET,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENT_SIZE_BYTES,
  type AiAttachmentItem,
  type AttachmentParseResult,
} from '@supertoolmarket/ai-agent-core';
import { extractErrorMessage } from '../utils/error';

export interface AiAttachmentUploaderProps {
  attachments: AiAttachmentItem[];
  onChange: React.Dispatch<React.SetStateAction<AiAttachmentItem[]>>;
  /** 后端附件解析回调（文档类走后端解析，图片类可前端直读或走后端） */
  onParseFile?: (file: File) => Promise<AttachmentParseResult>;
  /** 可选受控错误提示（配合外层拖拽/粘贴校验统一展示） */
  error?: string | null;
  onErrorChange?: (err: string | null) => void;
  disabled?: boolean;
  maxFiles?: number;
  maxSizeBytes?: number;
  tokenBudget?: number;
  locale?: string;
  /** 隐藏内置独立触发按钮（用于 Codex 风格 + 菜单内触发） */
  hideTriggerButton?: boolean;
  /** 暴露文件选择器触发函数给外部菜单 */
  triggerPickerRef?: React.MutableRefObject<(() => void) | null>;
}

const ACCEPT_STRING = [
  ...ALLOWED_IMAGE_MIME_TYPES,
  ...ALLOWED_DOCUMENT_EXTENSIONS,
].join(',');

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('读取文本文件失败'));
    reader.readAsText(file, 'utf-8');
  });
}

function isAllowedFile(file: File): { ok: boolean; kind: 'image' | 'document' } {
  const mime = (file.type || '').toLowerCase();
  if ((ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(mime)) {
    return { ok: true, kind: 'image' };
  }
  const name = (file.name || '').toLowerCase();
  if (ALLOWED_DOCUMENT_EXTENSIONS.some((ext) => name.endsWith(ext))) {
    return { ok: true, kind: 'document' };
  }
  return { ok: false, kind: 'document' };
}

export async function processAttachmentFiles(params: {
  files: File[];
  currentCount: number;
  maxFiles?: number;
  maxSizeBytes?: number;
  onParseFile?: (file: File) => Promise<AttachmentParseResult>;
  onChange: React.Dispatch<React.SetStateAction<AiAttachmentItem[]>>;
  onError?: (msg: string) => void;
}): Promise<void> {
  const {
    files,
    currentCount,
    maxFiles = MAX_ATTACHMENTS_PER_MESSAGE,
    maxSizeBytes = MAX_ATTACHMENT_SIZE_BYTES,
    onParseFile,
    onChange,
    onError,
  } = params;

  if (files.length === 0) return;

  const remainingSlots = maxFiles - currentCount;
  if (remainingSlots <= 0) {
    onError?.(`单条消息最多附加 ${maxFiles} 个文件`);
    return;
  }

  const batch = files.slice(0, remainingSlots);
  if (files.length > remainingSlots) {
    onError?.(`单条消息最多附加 ${maxFiles} 个文件，已自动截取前 ${remainingSlots} 个`);
  }

  for (const file of batch) {
    const check = isAllowedFile(file);
    if (!check.ok) {
      onError?.(
        `不支持的文件类型 "${file.name}"，请上传图片 (PNG/JPEG/WebP/GIF) 或文档 (PDF/CSV/XLSX/DOCX/TXT/MD/JSON)`,
      );
      continue;
    }

    if (file.size > maxSizeBytes) {
      onError?.(
        `文件 "${file.name}" 体积 ${formatBytes(file.size)} 超过 ${(maxSizeBytes / (1024 * 1024)).toFixed(0)}MB 上限，请压缩后再试`,
      );
      continue;
    }

    const tempId = `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const pendingItem: AiAttachmentItem = {
      id: tempId,
      name: file.name,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
      kind: check.kind,
      estimatedTokens: check.kind === 'image' ? 1000 : 0,
      status: 'parsing',
    };

    onChange((prev) => [...prev, pendingItem]);

    try {
      if (check.kind === 'image') {
        const dataUrl = await readFileAsDataUrl(file);
        onChange((prev) =>
          prev.map((item) =>
            item.id === tempId
              ? {
                  ...item,
                  dataUrl,
                  estimatedTokens: 1000,
                  status: 'ready',
                }
              : item,
          ),
        );
      } else if (onParseFile) {
        const parsed = await onParseFile(file);
        onChange((prev) =>
          prev.map((item) =>
            item.id === tempId
              ? {
                  ...item,
                  id: parsed.id || tempId,
                  extractedText: parsed.extractedText,
                  dataUrl: parsed.dataUrl,
                  estimatedTokens: parsed.estimatedTokens,
                  truncated: parsed.truncated,
                  originalTokens: parsed.originalTokens,
                  warnings: parsed.warnings,
                  status: 'ready',
                }
              : item,
          ),
        );
      } else {
        // 无后端解析器时纯文本类文件做前端本地降级解析
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.csv') || lower.endsWith('.json')) {
          const text = await readFileAsText(file);
          const est = Math.max(1, Math.ceil(text.length / 2.5));
          onChange((prev) =>
            prev.map((item) =>
              item.id === tempId
                ? {
                    ...item,
                    extractedText: text,
                    estimatedTokens: est,
                    status: 'ready',
                  }
                : item,
            ),
          );
        } else {
          throw new Error('当前环境未配置服务端文档解析接口，请先转换为 TXT/CSV 或图片');
        }
      }
    } catch (err: any) {
      onChange((prev) =>
        prev.map((item) =>
          item.id === tempId
            ? {
                ...item,
                status: 'error',
                errorMessage: extractErrorMessage(err, '附件解析失败'),
              }
            : item,
        ),
      );
    }
  }
}

/**
 * M17 多模态与文档附件上传按钮与预览条 ([REQ-01-05])
 */
export function AiAttachmentUploader({
  attachments,
  onChange,
  onParseFile,
  error: controlledError,
  onErrorChange,
  disabled = false,
  maxFiles = MAX_ATTACHMENTS_PER_MESSAGE,
  maxSizeBytes = MAX_ATTACHMENT_SIZE_BYTES,
  tokenBudget = DEFAULT_ATTACHMENT_TOKEN_BUDGET,
  locale = 'zh-CN',
  hideTriggerButton = false,
  triggerPickerRef,
}: AiAttachmentUploaderProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!triggerPickerRef) return;
    triggerPickerRef.current = () => {
      if (!disabled && attachments.length < maxFiles) {
        inputRef.current?.click();
      }
    };
    return () => {
      triggerPickerRef.current = null;
    };
  }, [triggerPickerRef, disabled, attachments.length, maxFiles]);
  const [internalError, setInternalError] = useState<string | null>(null);
  const uploadError = controlledError !== undefined ? controlledError : internalError;
  const setUploadError = (msg: string | null) => {
    if (onErrorChange) onErrorChange(msg);
    else setInternalError(msg);
  };
  const isZh = !locale || locale.startsWith('zh');

  const totalTokens = attachments.reduce((sum, a) => sum + (a.estimatedTokens || 0), 0);
  const isOverBudget = totalTokens > tokenBudget;

  const handleSelectFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setUploadError(null);
    await processAttachmentFiles({
      files: Array.from(fileList),
      currentCount: attachments.length,
      maxFiles,
      maxSizeBytes,
      onParseFile,
      onChange,
      onError: (msg) => setUploadError(msg),
    });
    if (inputRef.current) {
      inputRef.current.value = '';
    }
  };

  const removeAttachment = (id: string) => {
    onChange((prev) => prev.filter((item) => item.id !== id));
    setUploadError(null);
  };

  return (
    <div className="space-y-1.5" data-testid="ai-attachment-uploader">
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPT_STRING}
        disabled={disabled}
        onChange={(e) => void handleSelectFiles(e.target.files)}
        className="hidden"
        data-testid="ai-attachment-file-input"
      />

      {/* 错误/超预算预警条 */}
      {uploadError && (
        <div
          role="alert"
          data-testid="attachment-upload-error"
          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-destructive/10 border border-destructive/30 text-destructive text-[11px]"
        >
          <span className="truncate">{uploadError}</span>
          <button
            type="button"
            onClick={() => setUploadError(null)}
            className="shrink-0 hover:opacity-70 cursor-pointer"
            aria-label="关闭提示"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {isOverBudget && (
        <div
          role="status"
          data-testid="attachment-token-warning"
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-400 text-[11px]"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>
            {isZh
              ? `当前附件总估算约 ${totalTokens} Tokens，已超出单次建议预算 (${tokenBudget})，系统将自动截取关键片段`
              : `Attachments estimated at ~${totalTokens} tokens (budget ${tokenBudget}); key excerpts will be retained.`}
          </span>
        </div>
      )}

      {/* 已选附件芯片预览栏 */}
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5" data-testid="attachment-preview-list">
          {attachments.map((att) => (
            <div
              key={att.id}
              data-testid="attachment-chip"
              className={`group inline-flex items-center gap-1.5 max-w-[220px] px-2 py-1 rounded-md border text-[11px] ${
                att.status === 'error'
                  ? 'border-destructive/40 bg-destructive/10 text-destructive'
                  : 'border-border bg-muted/40 text-foreground'
              }`}
              title={att.errorMessage || att.warnings?.join('；') || att.name}
            >
              {att.status === 'parsing' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-primary" />
              ) : att.kind === 'image' && att.dataUrl ? (
                <img
                  src={att.dataUrl}
                  alt={att.name}
                  className="w-5 h-5 rounded object-cover shrink-0 border border-border/50"
                />
              ) : att.kind === 'image' ? (
                <ImageIcon className="w-3.5 h-3.5 shrink-0 text-blue-500" />
              ) : (
                <FileText className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
              )}

              <div className="min-w-0 flex-1">
                <div className="truncate font-medium leading-tight">{att.name}</div>
                <div className="text-[10px] text-muted-foreground leading-tight">
                  {att.status === 'parsing'
                    ? isZh ? '解析中...' : 'Parsing...'
                    : att.status === 'error'
                      ? att.errorMessage || (isZh ? '解析失败' : 'Failed')
                      : `${formatBytes(att.sizeBytes)} · ~${att.estimatedTokens}t${att.truncated ? ' (已裁剪)' : ''}`}
                </div>
              </div>

              <button
                type="button"
                onClick={() => removeAttachment(att.id)}
                className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
                aria-label={`移除 ${att.name}`}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 触发器（配合外层调用） */}
      {!hideTriggerButton && (
        <button
          type="button"
          data-testid="attachment-trigger-btn"
          disabled={disabled || attachments.length >= maxFiles}
          onClick={() => inputRef.current?.click()}
          title={isZh ? '上传图片或文档附件（支持拖拽与粘贴，单文件 ≤ 10MB）' : 'Attach image or document (≤ 10MB)'}
          aria-label={isZh ? '上传附件' : 'Attach file'}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-muted-foreground hover:text-foreground hover:bg-muted/70 disabled:opacity-40 transition-colors cursor-pointer"
        >
          <Paperclip className="w-3.5 h-3.5" />
          <span>{isZh ? '附件' : 'Attach'}</span>
        </button>
      )}
    </div>
  );
}
