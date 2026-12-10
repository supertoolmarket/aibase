/**
 * 支持的官方语言代码
 */
export type SupportedLocale = 'zh-CN' | 'en-US' | 'ja-JP';

/**
 * 语言码归一化映射入参类型
 */
export type LocaleInput = SupportedLocale | 'zh' | 'en' | 'ja' | 'zh-Hans' | 'zh-HK' | 'en-GB' | string;

/**
 * UI 文本字典命名空间强类型结构
 */
export interface AgentLocaleMessages {
  common: {
    confirm: string;
    cancel: string;
    close: string;
    copy: string;
    copied: string;
    copyFailed: string;
    retry: string;
    loading: string;
  };
  trigger: {
    tooltip: string;
    unreadCount: string;
    ariaLabel: string;
  };
  drawer: {
    title: string;
    subtitle: string;
    modeDrawer: string;
    modeSidebar: string;
    modeFullscreen: string;
    closeAria: string;
  };
  panel: {
    inputPlaceholder: string;
    inputDisabledPlaceholder: string;
    sendButton: string;
    stopButton: string;
    clearMessages: string;
    shortcutHint: string;
    defaultPromptsTitle: string;
  };
  messageList: {
    userRole: string;
    assistantRole: string;
    regenerate: string;
    reasoningToggle: string;
    reasoningRunning: string;
    reasoningFinished: string;
    emptyPlaceholder: string;
  };
  error: {
    genericTitle: string;
    retryCountdown: string;
    rateLimitTitle: string;
    authFailedTitle: string;
    networkErrorTitle: string;
    errorCodePrefix: string;
    nonRetryable: string;
  };
  viewport: {
    badgeLabel: string;
    badgeTooltip: string;
    popoverTitle: string;
    copySuccess: string;
    currentPath: string;
    pageTitle: string;
    metadata: string;
    noMetadata: string;
  };
  speech: {
    startListening: string;
    stopListening: string;
    permissionDenied: string;
    notSupported: string;
  };
}
