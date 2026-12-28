import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import {
  Send,
  Square,
  AtSign,
  Slash,
  X,
  Plus,
  Paperclip,
  Brain,
  RotateCcw,
  ChevronRight,
  ChevronDown,
  Check,
} from 'lucide-react';
import type {
  AiAttachmentItem,
  AiMentionCandidate,
  AiSlashCommandCandidate,
  AgentLocaleMessages,
  AttachmentParseResult,
  ChatAttachmentPayload,
  ReasoningEffortLevel,
} from '@supertoolmarket/ai-agent-core';
import { AiAttachmentUploader, processAttachmentFiles } from './AiAttachmentUploader';
import { AiVoiceController } from './AiVoiceController';
import { getLocaleDictionary } from '../locales';

export interface AiInputPlusMenuItem {
  id: string;
  label: string;
  description?: string;
  icon?: React.ReactNode;
  active?: boolean;
  badge?: string;
  onClick: () => void;
}

export interface AiModelOption {
  modelId: string;
  displayName: string;
  supportedReasoningEfforts?: ReasoningEffortLevel[];
  defaultReasoningEffort?: ReasoningEffortLevel;
}

export interface AiModelReasoningConfig {
  models: AiModelOption[];
  selectedModelId: string;
  onSelectModel: (modelId: string) => void;
  reasoningEffort: ReasoningEffortLevel;
  supportedReasoningEfforts: ReasoningEffortLevel[];
  defaultReasoningEffort?: ReasoningEffortLevel;
  onChangeReasoningEffort: (level: ReasoningEffortLevel) => void;
}

const REASONING_EFFORT_LABELS_ZH: Record<ReasoningEffortLevel, string> = {
  off: '关闭',
  minimal: '极低',
  low: '轻度',
  medium: '中等',
  high: '深度',
  xhigh: '极深',
};

const REASONING_EFFORT_LABELS_EN: Record<ReasoningEffortLevel, string> = {
  off: 'Off',
  minimal: 'Minimal',
  low: 'Light',
  medium: 'Medium',
  high: 'Deep',
  xhigh: 'Max',
};

const REASONING_EFFORT_DESC_ZH: Record<ReasoningEffortLevel, string> = {
  off: '直接快速回复，不进行额外思考',
  minimal: '极简分析，优先响应速度',
  low: '简单梳理要点，兼顾响应速度',
  medium: '平衡思考深度与速度，日常推荐',
  high: '充分拆解复杂逻辑与多步任务',
  xhigh: '最大化推演深度，适合疑难分析',
};

const REASONING_EFFORT_DESC_EN: Record<ReasoningEffortLevel, string> = {
  off: 'Direct fast replies without extra thinking',
  minimal: 'Minimal analysis prioritizing speed',
  low: 'Brief outline with fast response time',
  medium: 'Balanced depth and speed (recommended)',
  high: 'Thorough breakdown for complex multi-step tasks',
  xhigh: 'Maximum reasoning depth for hard problems',
};

export interface AiPromptInputProps {
  onSend: (message: string, attachments?: ChatAttachmentPayload[]) => void;
  onStop?: () => void;
  isLoading?: boolean;
  inputPlaceholder?: string;
  locale?: string;
  i18n?: Partial<AgentLocaleMessages>;
  enableAttachments?: boolean;
  onParseAttachment?: (file: File) => Promise<AttachmentParseResult>;
  mentionCandidates?: AiMentionCandidate[];
  slashCommands?: AiSlashCommandCandidate[];
  draftStorageKey?: string;
  /** Codex 风格左下角 + 菜单中的扩展插件列表 */
  inputPlusMenuItems?: AiInputPlusMenuItem[];
  /** Codex 风格右下角模型与推理强度选择器配置 */
  modelReasoningConfig?: AiModelReasoningConfig;
}

interface TriggerMatch {
  type: 'mention' | 'slash';
  query: string;
  startIndex: number;
  endIndex: number;
}

interface StoredDraft {
  text: string;
  attachments?: AiAttachmentItem[];
  updatedAt: string;
}

function detectTrigger(value: string, cursorPos: number): TriggerMatch | null {
  const before = value.slice(0, cursorPos);
  const mentionMatch = before.match(/(?:^|\s)@([\u4e00-\u9fa5\w.-]*)$/);
  if (mentionMatch) {
    const token = `@${mentionMatch[1]}`;
    return {
      type: 'mention',
      query: mentionMatch[1],
      startIndex: before.length - token.length,
      endIndex: before.length,
    };
  }
  const slashMatch = before.match(/(?:^|\s)\/([a-zA-Z0-9_\-\u4e00-\u9fa5]*)$/);
  if (slashMatch) {
    const token = `/${slashMatch[1]}`;
    return {
      type: 'slash',
      query: slashMatch[1],
      startIndex: before.length - token.length,
      endIndex: before.length,
    };
  }
  return null;
}

/**
 * M24 富交互输入框 (REQ-01-07)
 * 支持 @ 实体提及、/ 快捷技能指令、IME 中文输入保护、移动端 Bottom Sheet 菜单与 localStorage 草稿自动暂存。
 */
export function AiPromptInput({
  onSend,
  onStop,
  isLoading = false,
  inputPlaceholder,
  locale,
  i18n,
  enableAttachments = true,
  onParseAttachment,
  mentionCandidates = [],
  slashCommands = [],
  draftStorageKey,
  inputPlusMenuItems = [],
  modelReasoningConfig,
}: AiPromptInputProps) {
  const dict = getLocaleDictionary(locale, i18n);
  const isZh = !locale || locale.startsWith('zh');
  const [inputValue, setInputValue] = useState('');
  const [cursorPos, setCursorPos] = useState(0);
  const [isComposing, setIsComposing] = useState(false);
  const [attachments, setAttachments] = useState<AiAttachmentItem[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [reasoningMenuOpen, setReasoningMenuOpen] = useState(false);
  const [showModelSwitcher, setShowModelSwitcher] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const hydratedKeyRef = useRef<string | undefined>(undefined);
  const triggerPickerRef = useRef<(() => void) | null>(null);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const reasoningMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!plusMenuOpen && !reasoningMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (plusMenuOpen && plusMenuRef.current && !plusMenuRef.current.contains(target)) {
        setPlusMenuOpen(false);
      }
      if (reasoningMenuOpen && reasoningMenuRef.current && !reasoningMenuRef.current.contains(target)) {
        setReasoningMenuOpen(false);
        setShowModelSwitcher(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPlusMenuOpen(false);
        setReasoningMenuOpen(false);
        setShowModelSwitcher(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [plusMenuOpen, reasoningMenuOpen]);

  const effectivePlaceholder =
    inputPlaceholder ??
    (isLoading ? dict.panel.inputDisabledPlaceholder : dict.panel.inputPlaceholder);

  // 自动聚焦输入框
  useEffect(() => {
    if (!isLoading) {
      textareaRef.current?.focus();
    }
  }, [isLoading]);

  // 1. 草稿恢复（按 draftStorageKey 隔离）
  useEffect(() => {
    if (typeof window === 'undefined' || !draftStorageKey) {
      hydratedKeyRef.current = draftStorageKey;
      return;
    }
    hydratedKeyRef.current = draftStorageKey;
    try {
      const raw = window.localStorage.getItem(draftStorageKey);
      if (!raw) {
        setInputValue('');
        setAttachments([]);
        return;
      }
      const parsed = JSON.parse(raw) as StoredDraft;
      setInputValue(typeof parsed?.text === 'string' ? parsed.text : '');
      setAttachments(Array.isArray(parsed?.attachments) ? parsed.attachments : []);
    } catch {}
  }, [draftStorageKey]);

  // 2. 草稿防抖写入（300ms + QuotaExceededError 安全兜底）
  useEffect(() => {
    if (!draftStorageKey) return;

    const timer = setTimeout(() => {
      try {
        const readyItems = attachments.filter((a) => a.status === 'ready');
        if (!inputValue && readyItems.length === 0) {
          window.localStorage.removeItem(draftStorageKey);
          return;
        }
        const payload: StoredDraft = {
          text: inputValue,
          attachments: readyItems,
          updatedAt: new Date().toISOString(),
        };
        window.localStorage.setItem(draftStorageKey, JSON.stringify(payload));
      } catch {}
    }, 300);

    return () => clearTimeout(timer);
  }, [draftStorageKey, inputValue, attachments]);

  const rawTrigger = useMemo(
    () => (isLoading ? null : detectTrigger(inputValue, cursorPos)),
    [inputValue, cursorPos, isLoading],
  );
  const triggerKey = rawTrigger ? `${rawTrigger.type}:${rawTrigger.startIndex}` : null;
  const activeTrigger = triggerKey && triggerKey !== dismissedTriggerKey ? rawTrigger : null;

  const filteredItems = useMemo(() => {
    if (!activeTrigger) return [];
    const q = activeTrigger.query.trim().toLowerCase();
    if (activeTrigger.type === 'mention') {
      return mentionCandidates.filter(
        (c) =>
          !q ||
          c.label.toLowerCase().includes(q) ||
          (c.description && c.description.toLowerCase().includes(q)) ||
          (c.insertText && c.insertText.toLowerCase().includes(q)),
      );
    }
    return slashCommands.filter(
      (c) =>
        !q ||
        c.command.toLowerCase().includes(q) ||
        c.label.toLowerCase().includes(q) ||
        (c.description && c.description.toLowerCase().includes(q)),
    );
  }, [activeTrigger, mentionCandidates, slashCommands]);

  const isMenuOpen = Boolean(activeTrigger) && filteredItems.length > 0;

  useEffect(() => {
    setActiveIndex(0);
  }, [triggerKey, filteredItems.length]);

  const applyCandidate = useCallback(
    (item: AiMentionCandidate | AiSlashCommandCandidate) => {
      const before = inputValue.slice(0, activeTrigger!.startIndex);
      const after = inputValue.slice(activeTrigger!.endIndex);
      const inserted = `${item.insertText} `;
      const nextVal = `${before}${inserted}${after}`;
      const nextCursor = before.length + inserted.length;
      setInputValue(nextVal);
      setCursorPos(nextCursor);
      setDismissedTriggerKey(null);
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(nextCursor, nextCursor);
      }
    },
    [activeTrigger, inputValue],
  );

  const readyAttachments = attachments.filter((a) => a.status === 'ready');
  const hasParsingAttachments = attachments.some((a) => a.status === 'parsing');

  const handleSend = () => {
    const trimmed = inputValue.trim();
    if ((!trimmed && readyAttachments.length === 0) || isLoading || hasParsingAttachments) return;
    const payloadAttachments: ChatAttachmentPayload[] | undefined =
      readyAttachments.length > 0
        ? readyAttachments.map((a) => ({
            id: a.id,
            name: a.name,
            mimeType: a.mimeType,
            kind: a.kind,
            dataUrl: a.dataUrl,
            extractedText: a.extractedText,
            estimatedTokens: a.estimatedTokens,
            truncated: a.truncated,
          }))
        : undefined;
    const finalPrompt =
      trimmed || `请分析我上传的附件（${readyAttachments.map((a) => a.name).join('、')}）`;
    if (payloadAttachments && payloadAttachments.length > 0) {
      onSend(finalPrompt, payloadAttachments);
    } else {
      onSend(finalPrompt);
    }
    setInputValue('');
    setAttachments([]);
    setAttachmentError(null);
    setDismissedTriggerKey(null);
    if (draftStorageKey) {
      window.localStorage.removeItem(draftStorageKey);
    }
  };

  const handleDropFiles = async (e: React.DragEvent) => {
    if (!enableAttachments || isLoading) return;
    e.preventDefault();
    setIsDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    setAttachmentError(null);
    await processAttachmentFiles({
      files,
      currentCount: attachments.length,
      onParseFile: onParseAttachment,
      onChange: setAttachments,
      onError: setAttachmentError,
    });
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!enableAttachments || isLoading) return;
    const items = Array.from(e.clipboardData.items);
    const pastedFiles: File[] = [];
    for (const item of items) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) pastedFiles.push(f);
      }
    }
    if (pastedFiles.length === 0) return;
    e.preventDefault();
    setAttachmentError(null);
    await processAttachmentFiles({
      files: pastedFiles,
      currentCount: attachments.length,
      onParseFile: onParseAttachment,
      onChange: setAttachments,
      onError: setAttachmentError,
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposing || (e.nativeEvent as any).isComposing || e.keyCode === 229) {
      return;
    }
    if (isMenuOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % filteredItems.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + filteredItems.length) % filteredItems.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const chosen = filteredItems[activeIndex];
        if (chosen) applyCandidate(chosen);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setDismissedTriggerKey(triggerKey);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const activeItemId = isMenuOpen
    ? `prompt-option-${filteredItems[activeIndex].id}`
    : undefined;

  return (
    <div
      className={`relative p-3 border-t border-border bg-card transition-colors min-w-0 ${
        isDragOver ? 'bg-primary/5 ring-2 ring-inset ring-primary/40' : ''
      }`}
      onDragOver={(e) => {
        if (!enableAttachments || isLoading) return;
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={(e) => void handleDropFiles(e)}
    >
      {/* @ / / 候选菜单：桌面端输入框上方浮层，移动端自适应底部抽屉选择器 */}
      {isMenuOpen && activeTrigger && (
        <>
          <div
            className="sm:hidden fixed inset-0 z-40 bg-black/40"
            onClick={() => setDismissedTriggerKey(triggerKey)}
            aria-hidden="true"
          />
          <div
            role="listbox"
            data-testid={activeTrigger.type === 'mention' ? 'mention-menu' : 'slash-menu'}
            aria-label={
              activeTrigger.type === 'mention'
                ? isZh
                  ? '实体引用候选'
                  : 'Entity mentions'
                : isZh
                  ? '快捷技能指令'
                  : 'Slash commands'
            }
            className="sm:absolute sm:bottom-full sm:left-3 sm:right-3 sm:mb-2 sm:max-h-56 sm:rounded-xl max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-50 max-sm:max-h-[50vh] max-sm:rounded-t-2xl z-30 border border-border bg-popover text-popover-foreground shadow-lg overflow-y-auto p-1.5"
          >
            <div className="flex items-center justify-between px-2 py-1 text-[11px] font-medium text-muted-foreground border-b border-border/50 mb-1">
              <span className="inline-flex items-center gap-1">
                {activeTrigger.type === 'mention' ? (
                  <AtSign className="w-3 h-3 text-primary" />
                ) : (
                  <Slash className="w-3 h-3 text-primary" />
                )}
                <span>
                  {activeTrigger.type === 'mention'
                    ? isZh
                      ? '选择要引用的业务实体'
                      : 'Mention entity'
                    : isZh
                      ? '选择技能或快捷指令'
                      : 'Slash command'}
                </span>
              </span>
              <button
                type="button"
                aria-label={isZh ? '关闭候选菜单' : 'Close menu'}
                onClick={() => setDismissedTriggerKey(triggerKey)}
                className="sm:hidden p-1 rounded hover:bg-muted cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            {filteredItems.map((item, idx) => {
              const isSelected = idx === activeIndex;
              const isSlash = 'command' in item;
              return (
                <button
                  key={item.id}
                  id={`prompt-option-${item.id}`}
                  role="option"
                  aria-selected={isSelected}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyCandidate(item);
                  }}
                  className={`w-full text-left px-2.5 py-2 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-accent text-accent-foreground'
                      : 'hover:bg-muted/70 text-foreground'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-medium truncate flex items-center gap-1.5">
                      {isSlash && (
                        <span className="font-mono text-primary">{(item as AiSlashCommandCandidate).command}</span>
                      )}
                      <span>{item.label}</span>
                    </div>
                    {item.description && (
                      <div className="text-[11px] text-muted-foreground truncate">
                        {item.description}
                      </div>
                    )}
                  </div>
                  {'badge' in item && item.badge && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground shrink-0">
                      {item.badge}
                    </span>
                  )}
                  {'category' in item && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground shrink-0">
                      {(item as AiMentionCandidate).category}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}

      <div className="rounded-2xl border border-input bg-background px-3 pt-2.5 pb-2 focus-within:ring-2 focus-within:ring-ring focus-within:border-transparent transition-all min-w-0">
        {enableAttachments && (
          <AiAttachmentUploader
            attachments={attachments}
            onChange={setAttachments}
            onParseFile={onParseAttachment}
            error={attachmentError}
            onErrorChange={setAttachmentError}
            disabled={isLoading}
            locale={locale}
            hideTriggerButton
            triggerPickerRef={triggerPickerRef}
          />
        )}

        <textarea
          ref={textareaRef}
          data-testid="chat-input-textarea"
          rows={2}
          value={inputValue}
          disabled={isLoading}
          aria-expanded={isMenuOpen}
          aria-activedescendant={activeItemId}
          aria-autocomplete="list"
          onChange={(e) => {
            setInputValue(e.target.value);
            setCursorPos(e.target.selectionStart!);
            setDismissedTriggerKey(null);
          }}
          onSelect={(e) => {
            setCursorPos(e.currentTarget.selectionStart!);
          }}
          onKeyDown={handleKeyDown}
          onPaste={(e) => void handlePaste(e)}
          onCompositionStart={() => setIsComposing(true)}
          onCompositionEnd={() => setIsComposing(false)}
          placeholder={effectivePlaceholder}
          className="w-full resize-none bg-transparent text-sm placeholder:text-muted-foreground focus:outline-none max-h-32 leading-relaxed"
        />

        {/* 底部 Codex 风格工具栏：左侧 + 添加/插件菜单，右侧 推理强度与模型 + 语音 + 发送 */}
        <div className="flex items-center justify-between gap-2 pt-1.5 min-w-0">
          {/* 左侧：+ 添加文件与插件菜单 */}
          <div className="relative flex items-center gap-1" ref={plusMenuRef}>
            <button
              type="button"
              data-testid="input-plus-menu-btn"
              disabled={isLoading}
              onClick={() => {
                setPlusMenuOpen((v) => !v);
                setReasoningMenuOpen(false);
              }}
              title={isZh ? '添加文件或切换插件' : 'Add files or plugins'}
              aria-label={isZh ? '添加文件或切换插件' : 'Add files or plugins'}
              className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 ${
                plusMenuOpen
                  ? 'bg-muted text-foreground'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted/70'
              }`}
            >
              <Plus className="w-4 h-4" />
            </button>

            {plusMenuOpen && (
              <div
                data-testid="input-plus-popover"
                style={{ bottom: '100%' }}
                className="absolute bottom-full left-0 mb-2 w-72 rounded-xl border border-border bg-popover text-popover-foreground shadow-lg p-1.5 z-50"
              >
                <div className="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                  {isZh ? '添加' : 'Add'}
                </div>
                {enableAttachments && (
                  <button
                    type="button"
                    data-testid="attachment-trigger-btn"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      triggerPickerRef.current?.();
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs hover:bg-accent hover:text-accent-foreground transition-colors cursor-pointer text-left"
                  >
                    <Paperclip className="w-4 h-4 text-muted-foreground shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="font-medium">{isZh ? '文件和图片' : 'Files and images'}</div>
                      <div className="text-[11px] text-muted-foreground truncate">
                        {isZh ? '支持文档解析与图片理解（≤ 10MB）' : 'Upload documents or images'}
                      </div>
                    </div>
                  </button>
                )}

                {inputPlusMenuItems.length > 0 && (
                  <>
                    <div className="my-1 border-t border-border/60" />
                    <div className="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                      {isZh ? '插件' : 'Plugins'}
                    </div>
                    <div className="max-h-56 overflow-y-auto space-y-0.5">
                      {inputPlusMenuItems.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            item.onClick();
                            setPlusMenuOpen(false);
                          }}
                          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-xs hover:bg-accent hover:text-accent-foreground transition-colors cursor-pointer text-left"
                        >
                          <span className="w-4 h-4 flex items-center justify-center shrink-0 text-muted-foreground">
                            {item.icon}
                          </span>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-medium truncate">{item.label}</span>
                              {item.badge && (
                                <span className="text-[10px] px-1.5 py-0 rounded-full bg-muted text-muted-foreground">
                                  {item.badge}
                                </span>
                              )}
                            </div>
                            {item.description && (
                              <div className="text-[11px] text-muted-foreground truncate">
                                {item.description}
                              </div>
                            )}
                          </div>
                          {item.active && (
                            <Check className="w-3.5 h-3.5 text-primary shrink-0" />
                          )}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          {/* 右侧：Codex 风格模型与推理强度 + 语音 + 发送 */}
          <div className="flex items-center gap-1.5 shrink-0">
            {modelReasoningConfig && (
              <div className="relative" ref={reasoningMenuRef}>
                {(() => {
                  const labels = isZh ? REASONING_EFFORT_LABELS_ZH : REASONING_EFFORT_LABELS_EN;
                  const descs = isZh ? REASONING_EFFORT_DESC_ZH : REASONING_EFFORT_DESC_EN;
                  const effort = modelReasoningConfig.reasoningEffort;
                  const efforts = modelReasoningConfig.supportedReasoningEfforts;
                  const activeModel =
                    modelReasoningConfig.models.find(
                      (m) => m.modelId === modelReasoningConfig.selectedModelId,
                    ) || modelReasoningConfig.models[0];
                  const activeModelLabel =
                    activeModel?.displayName ||
                    (activeModel as { name?: string } | undefined)?.name ||
                    modelReasoningConfig.selectedModelId;
                  const isThinkingOn = effort !== 'off';
                  const defaultLevel =
                    modelReasoningConfig.defaultReasoningEffort ??
                    (efforts.includes('medium') ? 'medium' : 'off');
                  const canSwitchModel = modelReasoningConfig.models.length > 1;

                  return (
                    <>
                      <button
                        type="button"
                        data-testid="reasoning-effort-trigger-btn"
                        disabled={isLoading}
                        aria-expanded={reasoningMenuOpen}
                        onClick={() => {
                          setReasoningMenuOpen((v) => !v);
                          setPlusMenuOpen(false);
                          setShowModelSwitcher(false);
                        }}
                        title={
                          activeModelLabel
                            ? `${activeModelLabel} · ${labels[effort]}`
                            : labels[effort]
                        }
                        className={`inline-flex items-center gap-1.5 px-2.5 h-7 rounded-full text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          isThinkingOn
                            ? 'bg-muted/65 text-foreground/90 border-border/70 hover:bg-muted'
                            : 'bg-transparent text-muted-foreground border-transparent hover:text-foreground hover:bg-muted/60'
                        }`}
                      >
                        <Brain className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate max-w-[140px]">
                          {isZh ? `推理 · ${labels[effort]}` : `Reasoning · ${labels[effort]}`}
                        </span>
                        <ChevronDown
                          className={`w-3 h-3 shrink-0 opacity-60 transition-transform ${
                            reasoningMenuOpen ? 'rotate-180' : ''
                          }`}
                        />
                      </button>

                      {reasoningMenuOpen && (
                        <div
                          data-testid="reasoning-effort-popover"
                          style={{ bottom: '100%' }}
                          className="absolute bottom-full right-0 mb-2 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-popover text-popover-foreground shadow-lg p-3 z-50"
                        >
                          {/* Model header row with optional model switcher and reset */}
                          <div className="flex items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-border/60">
                            <button
                              type="button"
                              disabled={!canSwitchModel}
                              onClick={() => {
                                if (canSwitchModel) setShowModelSwitcher((v) => !v);
                              }}
                              className={`flex-1 min-w-0 flex flex-col items-start text-left rounded-md px-1 py-0.5 transition-colors ${
                                canSwitchModel ? 'hover:bg-muted/70 cursor-pointer' : 'cursor-default'
                              }`}
                            >
                              <span className="text-[11px] text-muted-foreground leading-none mb-1">
                                {isZh ? '模型' : 'Model'}
                              </span>
                              <span className="inline-flex items-center gap-1 max-w-full text-xs font-medium text-foreground leading-tight">
                                <span className="truncate">{activeModelLabel}</span>
                                {canSwitchModel && (
                                  <ChevronRight
                                    className={`w-3.5 h-3.5 shrink-0 text-muted-foreground transition-transform ${
                                      showModelSwitcher ? 'rotate-90' : ''
                                    }`}
                                  />
                                )}
                              </span>
                            </button>
                            <button
                              type="button"
                              title={isZh ? '恢复默认' : 'Reset to default'}
                              aria-label={isZh ? '恢复默认' : 'Reset to default'}
                              onClick={() => modelReasoningConfig.onChangeReasoningEffort(defaultLevel)}
                              className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors cursor-pointer shrink-0 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                                effort === defaultLevel
                                  ? 'text-muted-foreground/50 hover:text-muted-foreground'
                                  : 'text-muted-foreground hover:text-foreground'
                              }`}
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          {/* Model list switcher */}
                          {showModelSwitcher ? (
                            <div className="space-y-1 max-h-44 overflow-y-auto">
                              {modelReasoningConfig.models.map((m) => {
                                const selected = m.modelId === modelReasoningConfig.selectedModelId;
                                const optionLabel =
                                  m.displayName || (m as { name?: string }).name || m.modelId;
                                return (
                                  <button
                                    key={m.modelId}
                                    type="button"
                                    onClick={() => {
                                      modelReasoningConfig.onSelectModel(m.modelId);
                                      setShowModelSwitcher(false);
                                    }}
                                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer text-left ${
                                      selected
                                        ? 'bg-accent text-accent-foreground font-medium'
                                        : 'hover:bg-muted/70 text-foreground'
                                    }`}
                                  >
                                    <span className="truncate">{optionLabel}</span>
                                    {selected && <Check className="w-3.5 h-3.5 text-primary shrink-0" />}
                                  </button>
                                );
                              })}
                            </div>
                          ) : efforts.length > 0 ? (
                            <div>
                              <div className="flex items-center justify-between gap-2 mb-2 px-0.5">
                                <span className="text-[11px] font-medium text-muted-foreground">
                                  {isZh ? '推理强度' : 'Reasoning effort'}
                                </span>
                                <span className="text-[11px] font-medium text-foreground">
                                  {labels[effort]}
                                  {effort === defaultLevel && (
                                    <span className="ml-1 text-muted-foreground font-normal">
                                      {isZh ? '(默认)' : '(default)'}
                                    </span>
                                  )}
                                </span>
                              </div>
                              {/* Labeled segmented control for clear, accessible selection */}
                              <div className="flex items-center bg-muted/70 rounded-lg p-1 gap-1">
                                {efforts.map((lvl) => {
                                  const isActive = lvl === effort;
                                  return (
                                    <button
                                      key={lvl}
                                      type="button"
                                      title={descs[lvl]}
                                      aria-label={labels[lvl]}
                                      aria-pressed={isActive}
                                      onClick={() => modelReasoningConfig.onChangeReasoningEffort(lvl)}
                                      className={`flex-1 min-w-0 py-1.5 px-1 rounded-md text-xs transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                                        isActive
                                          ? 'bg-background text-foreground font-medium shadow-xs border border-border/70'
                                          : 'text-muted-foreground hover:text-foreground hover:bg-background/40 border border-transparent'
                                      }`}
                                    >
                                      <span className="block truncate">{labels[lvl]}</span>
                                    </button>
                                  );
                                })}
                              </div>
                              <p className="text-[11px] leading-relaxed text-muted-foreground mt-2 px-0.5">
                                {descs[effort]}
                              </p>
                            </div>
                          ) : (
                            <div className="text-[11px] text-center text-muted-foreground py-1">
                              {isZh ? '当前模型不支持推理强度调节' : 'Not supported for this model'}
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            )}

            <AiVoiceController
              disabled={isLoading}
              locale={locale}
              i18n={i18n}
              onSpeechResult={(text: string) =>
                setInputValue((prev) => (prev ? `${prev} ${text}` : text))
              }
            />

            {isLoading ? (
              <button
                type="button"
                data-testid="chat-stop-btn"
                aria-label={dict.panel.stopButton}
                onClick={() => onStop?.()}
                className="w-7 h-7 rounded-full bg-destructive text-destructive-foreground hover:bg-destructive/90 flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                data-testid="chat-send-btn"
                aria-label={dict.panel.sendButton}
                disabled={(!inputValue.trim() && readyAttachments.length === 0) || hasParsingAttachments}
                onClick={handleSend}
                className="w-7 h-7 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
