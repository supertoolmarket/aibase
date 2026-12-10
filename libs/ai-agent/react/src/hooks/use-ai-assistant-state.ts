import { useState, useCallback, useEffect, useRef } from 'react';
import {
  DEFAULT_SIDEBAR_WIDTH,
  MOBILE_VIEWPORT_BREAKPOINT,
  DEFAULT_SHORTCUT_KEY,
  type AgentDisplayMode,
  type AgentShortcutConfig,
} from '@supertoolmarket/ai-agent-core';
import { useAgentShortcut } from './use-agent-shortcut';

const DEFAULT_PREFS_STORAGE_KEY = 'gocats_ai_assistant_prefs_v1';
const MIN_SIDEBAR_WIDTH = 320;
const MAX_SIDEBAR_WIDTH = 1000;

interface StoredAiAssistantPrefs {
  mode?: 'sidebar' | 'drawer';
  sidebarWidth?: number;
}

function clampSidebarWidth(width: number): number {
  if (typeof width !== 'number' || !Number.isFinite(width)) {
    return DEFAULT_SIDEBAR_WIDTH;
  }
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.round(width)));
}

function readStoredPrefs(
  storageKey: string,
  persistPreferences: boolean,
): StoredAiAssistantPrefs {
  if (!persistPreferences) {
    return {};
  }
  try {
    const raw = window.localStorage?.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const result: StoredAiAssistantPrefs = {};
    if (parsed.mode === 'sidebar' || parsed.mode === 'drawer') {
      result.mode = parsed.mode;
    }
    if (
      typeof parsed.sidebarWidth === 'number' &&
      Number.isFinite(parsed.sidebarWidth)
    ) {
      result.sidebarWidth = clampSidebarWidth(parsed.sidebarWidth);
    }
    return result;
  } catch {
    return {};
  }
}

function writeStoredPrefs(
  storageKey: string,
  persistPreferences: boolean,
  prefs: StoredAiAssistantPrefs,
): void {
  if (!persistPreferences) {
    return;
  }
  try {
    window.localStorage?.setItem(storageKey, JSON.stringify(prefs));
  } catch {
    // 忽略隐私模式或配额限制导致的 localStorage 写入异常
  }
}

export interface UseAiAssistantStateOptions {
  /**
   * 默认是否展开抽屉
   * @default false
   */
  defaultOpen?: boolean;
  /**
   * 是否启用全局快捷键监听 (Ctrl+J / Cmd+J)
   * @default true
   */
  enableShortcut?: boolean;
  /**
   * 快捷键配置项
   */
  shortcutConfig?: AgentShortcutConfig;
  /**
   * 唤醒快捷键字母 (兼容旧入参，优先使用 shortcutConfig)
   * @default 'j'
   */
  shortcutKey?: string;
  /**
   * 用户默认展示形态
   * @default 'sidebar'
   */
  defaultMode?: AgentDisplayMode;
  /**
   * 默认侧栏宽度 (px)
   * @default 420
   */
  defaultSidebarWidth?: number;
  /**
   * 会话标识（切换用户或租户时自动清零重置）
   */
  sessionId?: string;
  /**
   * 可选外部受控移动端状态（若未传则基于 window.innerWidth < 768 自动判断）
   */
  isMobile?: boolean;
  /**
   * 是否将用户的展示形态与侧栏宽度偏好持久化至 localStorage
   * @default true
   */
  persistPreferences?: boolean;
  /**
   * localStorage 存储键名
   * @default 'gocats_ai_assistant_prefs_v1'
   */
  storageKey?: string;
}

export interface UseAiAssistantStateReturn {
  /** 抽屉/侧栏是否开启 */
  isOpen: boolean;
  /** 设置开启状态 */
  setIsOpen: (open: boolean) => void;
  /** 切换开闭状态 */
  toggleOpen: () => void;
  /** 用户选择的形态 */
  mode: AgentDisplayMode;
  /** 设置展示形态 */
  setMode: (mode: AgentDisplayMode) => void;
  /** 实际生效形态（窄屏自适应） */
  effectiveMode: AgentDisplayMode;
  /** 侧栏受控宽度 */
  sidebarWidth: number;
  /** 设置侧栏宽度 */
  setSidebarWidth: (width: number) => void;
  /** 未读消息数 */
  unreadCount: number;
  /** 增量记录未读消息（按消息ID去重） */
  incrementUnread: (messageId: string) => void;
  /** 清空未读数 */
  clearUnread: () => void;
}

/**
 * AI 助手常驻状态管理 Hook (SSOT)
 * 统一管理开闭、形态切换、未读红点机与跨端快捷键，全仓唯一挂载点。
 */
export function useAiAssistantState(
  options: UseAiAssistantStateOptions = {},
): UseAiAssistantStateReturn {
  const {
    defaultOpen = false,
    enableShortcut = true,
    shortcutConfig,
    shortcutKey = DEFAULT_SHORTCUT_KEY,
    defaultMode = 'sidebar',
    defaultSidebarWidth = DEFAULT_SIDEBAR_WIDTH,
    sessionId,
    persistPreferences = true,
    storageKey = DEFAULT_PREFS_STORAGE_KEY,
  } = options;

  const initialPrefsRef = useRef<StoredAiAssistantPrefs | null>(null);
  if (initialPrefsRef.current === null) {
    initialPrefsRef.current = readStoredPrefs(storageKey, persistPreferences);
  }

  const [isOpen, setIsOpen] = useState<boolean>(defaultOpen);
  const [mode, setModeState] = useState<AgentDisplayMode>(
    () => initialPrefsRef.current?.mode ?? defaultMode,
  );
  const [sidebarWidth, setSidebarWidthState] = useState<number>(
    () => initialPrefsRef.current?.sidebarWidth ?? clampSidebarWidth(defaultSidebarWidth),
  );
  const lastNonFullscreenModeRef = useRef<'sidebar' | 'drawer'>(
    initialPrefsRef.current?.mode ?? (defaultMode === 'drawer' ? 'drawer' : 'sidebar'),
  );
  const persistedModeRef = useRef<'sidebar' | 'drawer'>(lastNonFullscreenModeRef.current);
  const persistedWidthRef = useRef<number>(sidebarWidth);

  const setMode = useCallback(
    (nextMode: AgentDisplayMode) => {
      setModeState(nextMode);
      if (nextMode === 'sidebar' || nextMode === 'drawer') {
        lastNonFullscreenModeRef.current = nextMode;
        persistedModeRef.current = nextMode;
        writeStoredPrefs(storageKey, persistPreferences, {
          mode: nextMode,
          sidebarWidth: persistedWidthRef.current,
        });
      }
    },
    [persistPreferences, storageKey],
  );

  const setSidebarWidth = useCallback(
    (nextWidth: number) => {
      const clamped = clampSidebarWidth(nextWidth);
      persistedWidthRef.current = clamped;
      setSidebarWidthState(clamped);
      writeStoredPrefs(storageKey, persistPreferences, {
        mode: persistedModeRef.current,
        sidebarWidth: clamped,
      });
    },
    [persistPreferences, storageKey],
  );
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [internalIsMobile, setInternalIsMobile] = useState<boolean>(() => {
    if (typeof options.isMobile === 'boolean') {
      return options.isMobile;
    }
    return window.innerWidth < MOBILE_VIEWPORT_BREAKPOINT;
  });

  const isMobile =
    typeof options.isMobile === 'boolean' ? options.isMobile : internalIsMobile;

  const countedMessageIdsRef = useRef<Set<string>>(new Set());

  // 视口尺寸监听：响应式断点计算
  useEffect(() => {
    if (typeof options.isMobile === 'boolean') {
      return;
    }

    const handleResize = () => {
      setInternalIsMobile(window.innerWidth < MOBILE_VIEWPORT_BREAKPOINT);
    };

    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
    };
  }, [options.isMobile]);

  // 实际生效形态：移动端自动降级为全宽 Sheet (drawer)
  const effectiveMode: AgentDisplayMode = isMobile ? 'drawer' : mode;

  // 会话/租户隔离：sessionId 变更时重置未读与去重集合
  const prevSessionIdRef = useRef<string | undefined>(sessionId);
  useEffect(() => {
    if (prevSessionIdRef.current !== sessionId) {
      prevSessionIdRef.current = sessionId;
      setUnreadCount(0);
      countedMessageIdsRef.current.clear();
    }
  }, [sessionId]);

  const clearUnread = useCallback(() => {
    setUnreadCount(0);
    countedMessageIdsRef.current.clear();
  }, []);

  const toggleOpen = useCallback(() => {
    setIsOpen((prev) => {
      const next = !prev;
      if (next) {
        clearUnread();
      }
      return next;
    });
  }, [clearUnread]);

  // 打开抽屉时自动清零未读
  useEffect(() => {
    if (isOpen) {
      clearUnread();
    }
  }, [isOpen, clearUnread]);

  // 助手消息增量去重统计
  const incrementUnread = useCallback(
    (messageId: string) => {
      if (!messageId || countedMessageIdsRef.current.has(messageId)) {
        return;
      }
      countedMessageIdsRef.current.add(messageId);
      setUnreadCount((prev) => prev + 1);
    },
    [],
  );

  // 内部复用 useAgentShortcut 底层 SSOT，严禁裸写 addEventListener
  useAgentShortcut({
    key: shortcutConfig?.key ?? shortcutKey,
    mod: shortcutConfig?.mod ?? true,
    alt: shortcutConfig?.alt ?? false,
    shift: shortcutConfig?.shift ?? false,
    allowInInput: shortcutConfig?.allowInInput ?? false,
    preventDefault: shortcutConfig?.preventDefault ?? true,
    enabled: enableShortcut,
    onTrigger: toggleOpen,
  });

  return {
    isOpen,
    setIsOpen,
    toggleOpen,
    mode,
    setMode,
    effectiveMode,
    sidebarWidth,
    setSidebarWidth,
    unreadCount,
    incrementUnread,
    clearUnread,
  };
}
