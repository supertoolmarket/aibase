import React, { useState, useEffect, useCallback, useRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as VisuallyHidden from '@radix-ui/react-visually-hidden';
import { X, Bot, Maximize2, Minimize2, PanelRightClose, Sidebar, History } from 'lucide-react';
import type { AgentDisplayMode, AgentLocaleMessages } from '@supertoolmarket/ai-agent-core';
import { useAgentTheme, AgentThemeProvider, type AgentThemeColorMode } from './AgentThemeContext';
import { useVisualViewport } from '../hooks/use-visual-viewport';
import { getLocaleDictionary } from '../locales';
import { SessionSidebar, type AiSessionSummary } from './SessionSidebar';

export interface AgentDrawerProps {
  /** 受控打开状态 */
  open: boolean;
  /** 开闭状态变更回调 */
  onOpenChange: (open: boolean) => void;
  /** 呈现形态模式：'drawer' (模态抽屉) | 'sidebar' (内嵌分栏) | 'fullscreen' (全屏工作台)，默认 'drawer' */
  mode?: AgentDisplayMode;
  /** 形态模式变更回调 */
  onModeChange?: (mode: AgentDisplayMode) => void;
  /** 侧栏实际宽度（像素，默认 420） */
  sidebarWidth?: number;
  /** 侧栏宽度变更回调 */
  onSidebarWidthChange?: (width: number) => void;
  /** 侧栏布局定位方式：'fixed' (悬浮固定) | 'inline' (宿主 Flex 挤压嵌入式)，默认 'fixed' */
  sidebarPosition?: 'fixed' | 'inline';
  /** 抽屉标题 */
  title?: React.ReactNode;
  /** 抽屉主体内容 */
  children?: React.ReactNode;
  /** 自定义类名 */
  className?: string;
  /** 抽屉宽度类名（兼容旧参数，mode='drawer' 时未传 sidebarWidth 时生效） */
  width?: string;
  /** 主题颜色模式：'full' (直接继承 OKLCH/十六进制原生值) | 'hsl' (HSL 三元组) | 'auto' */
  themeColor?: AgentThemeColorMode;
  /** 支持自定义 HTML data 属性 */
  'data-theme-color'?: AgentThemeColorMode;
  /** 自定义抽屉内容区容器类名（默认: 'flex-1 overflow-y-auto p-4 space-y-4'） */
  contentClassName?: string;
  /** 当前语言环境 */
  locale?: string;
  /** 国际化文案覆盖 */
  i18n?: Partial<AgentLocaleMessages>;
  /** 是否启用历史会话侧边栏 */
  showSessionSidebar?: boolean;
  /** 侧边栏展开/收起受控状态 */
  isSessionSidebarOpen?: boolean;
  /** 侧边栏展开状态变更回调 */
  onSessionSidebarOpenChange?: (open: boolean) => void;
  /** 会话列表 */
  sessions?: AiSessionSummary[];
  /** 当前选中的会话 ID */
  currentSessionId?: string;
  /** 选择会话回调 */
  onSelectSession?: (sessionId: string) => void;
  /** 新建会话回调 */
  onCreateSession?: () => void;
  /** 重命名会话回调 */
  onRenameSession?: (sessionId: string, newTitle: string) => void | Promise<void>;
  /** 切换置顶状态回调 */
  onTogglePinSession?: (sessionId: string, isPinned: boolean) => void | Promise<void>;
  /** 归档 / 取消归档回调 (M21 REQ-02-12) */
  onArchiveSession?: (sessionId: string, isArchived: boolean) => void | Promise<void>;
  /** 删除会话回调 */
  onDeleteSession?: (sessionId: string) => void | Promise<void>;
  /** 一键清空所有活跃会话回调 (M21 REQ-02-12) */
  onClearSessions?: () => void | Promise<void>;
}

/**
 * AI 智能助手多形态对话载体容器组件
 * 遵循 Shadcn UI 质感与受控契约，支持三态呈现：
 * 1. drawer: 带有半透明遮罩与 Radix Dialog 焦点管理的模态抽屉；
 * 2. sidebar: 非模态、无遮罩、背景可交互的嵌入式侧边分栏，支持拖拽调整宽度；
 * 3. fullscreen: 沉浸式全屏工作台。
 */
export function AgentDrawer({
  open,
  onOpenChange,
  mode = 'drawer',
  onModeChange,
  sidebarWidth = 420,
  onSidebarWidthChange,
  sidebarPosition = 'fixed',
  title,
  children,
  className = '',
  width = 'w-[420px]',
  themeColor,
  contentClassName,
  locale,
  i18n,
  showSessionSidebar = false,
  isSessionSidebarOpen,
  onSessionSidebarOpenChange,
  sessions = [],
  currentSessionId,
  onSelectSession,
  onCreateSession,
  onRenameSession,
  onTogglePinSession,
  onArchiveSession,
  onDeleteSession,
  onClearSessions,
}: AgentDrawerProps) {
  const dict = getLocaleDictionary(locale, i18n);
  const effectiveTitle = title ?? dict.drawer.title;
  const contextTheme = useAgentTheme();
  const effectiveThemeColor = themeColor ?? contextTheme.themeColor;
  const dataThemeAttr = effectiveThemeColor === 'full' ? 'full' : undefined;

  // 内部会话侧栏展开状态（受控或非受控）
  const [internalSidebarOpen, setInternalSidebarOpen] = useState(false);
  const sessionSidebarContainerRef = useRef<HTMLDivElement>(null);
  const historyToggleBtnRef = useRef<HTMLButtonElement>(null);
  const isSidebarOpen = isSessionSidebarOpen !== undefined ? isSessionSidebarOpen : internalSidebarOpen;
  const setSidebarOpen = useCallback(
    (nextOpen: boolean) => {
      setInternalSidebarOpen(nextOpen);
      onSessionSidebarOpenChange?.(nextOpen);
    },
    [onSessionSidebarOpenChange],
  );

  // Auto-collapse session history sidebar when clicking anywhere outside it
  useEffect(() => {
    if (!open || !showSessionSidebar || !isSidebarOpen) return;
    const handleOutsideMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (sessionSidebarContainerRef.current?.contains(target)) return;
      if (historyToggleBtnRef.current?.contains(target)) return;
      setSidebarOpen(false);
    };
    document.addEventListener('mousedown', handleOutsideMouseDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideMouseDown);
    };
  }, [open, showSessionSidebar, isSidebarOpen, setSidebarOpen]);

  // 渲染历史会话切换展开按钮
  const renderHistoryToggle = () => {
    if (!showSessionSidebar) return null;
    return (
      <button
        ref={historyToggleBtnRef}
        type="button"
        aria-label="历史会话"
        title={isSidebarOpen ? '收起历史会话' : '展开历史会话'}
        onClick={() => setSidebarOpen(!isSidebarOpen)}
        className={`p-1 rounded-sm hover:text-foreground hover:bg-accent transition-colors mr-1 cursor-pointer ${
          isSidebarOpen ? 'bg-accent text-accent-foreground' : 'text-muted-foreground'
        }`}
      >
        <History className="w-4 h-4" />
      </button>
    );
  };

  // 渲染包含侧边栏的主体内容区
  const renderDrawerBody = (innerContentClassName?: string) => {
    if (!showSessionSidebar || !isSidebarOpen) {
      return (
        <div className={innerContentClassName ?? 'flex-1 overflow-y-auto p-4 space-y-4'}>
          {children}
        </div>
      );
    }
    return (
      <div className="flex flex-1 overflow-hidden">
        <div ref={sessionSidebarContainerRef} className="flex shrink-0 h-full">
          <SessionSidebar
            sessions={sessions}
            currentSessionId={currentSessionId}
            onSelectSession={onSelectSession ?? (() => {})}
            onCreateSession={onCreateSession ?? (() => {})}
            onRenameSession={onRenameSession}
            onTogglePinSession={onTogglePinSession}
            onArchiveSession={onArchiveSession}
            onDeleteSession={onDeleteSession}
            onClearSessions={onClearSessions}
            locale={locale}
          />
        </div>
        <div className={innerContentClassName ?? 'flex-1 overflow-y-auto p-4 space-y-4'}>
          {children}
        </div>
      </div>
    );
  };

  // 移动端动态视口高度与软键盘避让
  const { visualHeight, offsetTop, isKeyboardOpen } = useVisualViewport();
  const keyboardAdjustStyle: React.CSSProperties = isKeyboardOpen
    ? {
        height: `${visualHeight}px`,
        top: `${offsetTop}px`,
        bottom: 'auto',
      }
    : {};

  // 计算主内容区保留空间下的侧边栏动态最大上限（自动扣除宿主左侧导航栏宽度，保证主工作区至少保留 360px 空间，且侧栏不超过 1000px）
  const getMaxSidebarWidth = useCallback(() => {
    const leftNav = document.querySelector('[data-sidebar="sidebar"]');
    const leftNavWidth = leftNav ? leftNav.getBoundingClientRect().width : 0;
    const availableWidth = window.innerWidth - leftNavWidth;
    return Math.max(320, Math.min(1000, availableWidth - 360));
  }, []);

  // 侧边栏拖拽调宽处理器
  const handleResizeMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    const maxAllowedWidth = getMaxSidebarWidth();

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = startX - moveEvent.clientX;
      const nextWidth = Math.max(320, Math.min(maxAllowedWidth, startWidth + deltaX));
      onSidebarWidthChange?.(nextWidth);
    };

    const handleMouseUp = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  const [isSpaceTooNarrow, setIsSpaceTooNarrow] = useState(false);
  const lastNonFullscreenModeRef = useRef<'sidebar' | 'drawer'>(
    mode === 'sidebar' ? 'sidebar' : 'drawer',
  );
  useEffect(() => {
    if (mode === 'sidebar' || mode === 'drawer') {
      lastNonFullscreenModeRef.current = mode;
    }
  }, [mode]);

  // 监听窗口尺寸变化与模式切换，当进入侧栏模式、视口缩放或左导航展开收起时自动收敛约束侧栏宽度，防止挤占主工作区
  useEffect(() => {
    if (mode !== 'sidebar') {
      setIsSpaceTooNarrow(false);
      return;
    }

    const enforceMaxConstraint = () => {
      // 若总可用宽度不足以容纳 320px 侧栏 + 360px 主工作区，仅做展示态临时降级（绝不覆写用户的持久化模式）
      const leftNav = document.querySelector('[data-sidebar="sidebar"]');
      const leftNavWidth = leftNav ? leftNav.getBoundingClientRect().width : 0;
      const availableSpace = window.innerWidth - leftNavWidth;
      if (availableSpace < 680) {
        setIsSpaceTooNarrow(true);
        return;
      }
      setIsSpaceTooNarrow(false);

      if (onSidebarWidthChange) {
        const maxAllowed = getMaxSidebarWidth();
        if (sidebarWidth > maxAllowed) {
          onSidebarWidthChange(maxAllowed);
        }
      }
    };

    // 进入侧栏模式时立即执行一次约束校正
    enforceMaxConstraint();

    window.addEventListener('resize', enforceMaxConstraint);

    // 观察左侧导航栏尺寸变化（折叠/展开），实时联动约束右侧栏
    const leftNav = document.querySelector('[data-sidebar="sidebar"]');
    let observer: ResizeObserver | null = null;
    if (leftNav && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(enforceMaxConstraint);
      observer.observe(leftNav);
    }

    return () => {
      window.removeEventListener('resize', enforceMaxConstraint);
      observer?.disconnect();
    };
  }, [mode, sidebarWidth, onSidebarWidthChange, getMaxSidebarWidth]);

  const effectiveMode: AgentDisplayMode = mode === 'sidebar' && isSpaceTooNarrow ? 'drawer' : mode;

  // 模式切换工具栏按钮
  const renderModeControls = () => {
    if (!onModeChange) return null;
    const returnMode = lastNonFullscreenModeRef.current;
    return (
      <div className="hidden sm:flex items-center gap-1 text-muted-foreground mr-1">
        {effectiveMode !== 'fullscreen' && (
          <button
            type="button"
            aria-label={dict.drawer.modeFullscreen}
            title={dict.drawer.modeFullscreen}
            onClick={() => onModeChange('fullscreen')}
            className="p-1 rounded-sm hover:text-foreground hover:bg-accent transition-colors"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        )}
        {effectiveMode === 'fullscreen' && (
          <button
            type="button"
            aria-label={
              !locale || locale.startsWith('zh')
                ? '退出全屏'
                : returnMode === 'sidebar'
                  ? dict.drawer.modeSidebar
                  : dict.drawer.modeDrawer
            }
            title={
              !locale || locale.startsWith('zh')
                ? returnMode === 'sidebar'
                  ? '恢复侧边栏'
                  : '恢复抽屉'
                : returnMode === 'sidebar'
                  ? dict.drawer.modeSidebar
                  : dict.drawer.modeDrawer
            }
            onClick={() => onModeChange(returnMode)}
            className="p-1 rounded-sm hover:text-foreground hover:bg-accent transition-colors"
          >
            <Minimize2 className="w-3.5 h-3.5" />
          </button>
        )}
        {effectiveMode !== 'sidebar' && (
          <button
            type="button"
            aria-label={dict.drawer.modeSidebar}
            title={dict.drawer.modeSidebar}
            onClick={() => onModeChange('sidebar')}
            className="p-1 rounded-sm hover:text-foreground hover:bg-accent transition-colors"
          >
            <Sidebar className="w-3.5 h-3.5" />
          </button>
        )}
        {effectiveMode === 'sidebar' && (
          <button
            type="button"
            aria-label={dict.drawer.modeDrawer}
            title={dict.drawer.modeDrawer}
            onClick={() => onModeChange('drawer')}
            className="p-1 rounded-sm hover:text-foreground hover:bg-accent transition-colors"
          >
            <PanelRightClose className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    );
  };

  // 1. Sidebar 模式：非模态、无遮罩、支持 fixed 悬浮或 inline 宿主 Flex 真挤压嵌入
  if (effectiveMode === 'sidebar') {
    if (!open) return null;
    const isInlineSidebar = sidebarPosition === 'inline';
    const sidebarStyle = {
      '--agent-sidebar-width': `${sidebarWidth}px`,
      ...(isInlineSidebar ? {} : keyboardAdjustStyle),
    } as React.CSSProperties;
    const sidebarPositionClass = isInlineSidebar
      ? 'sm:relative sm:shrink-0 h-full'
      : 'fixed inset-y-0 right-0 z-40 h-full shadow-md';

    return (
      <aside
        data-testid="agent-sidebar"
        data-sidebar-position={sidebarPosition}
        role="complementary"
        aria-label={typeof effectiveTitle === 'string' ? effectiveTitle : dict.drawer.title}
        data-theme-color={dataThemeAttr}
        style={sidebarStyle}
        className={`${sidebarPositionClass} sm:w-[var(--agent-sidebar-width)] max-sm:fixed max-sm:inset-0 max-sm:z-50 max-sm:w-full max-sm:max-w-full pb-[env(safe-area-inset-bottom)] flex flex-col bg-background text-foreground border-l border-border transition-none stm-agent-root ${className}`}
      >
        <AgentThemeProvider themeColor={effectiveThemeColor}>
          {/* 拖拽调整宽度把柄 */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整侧边栏宽度"
            onMouseDown={handleResizeMouseDown}
            className="hidden sm:block absolute left-0 top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-primary/30 active:bg-primary/50 transition-colors z-10"
          />

          {/* 侧栏头部 */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-card select-none">
            <div className="flex items-center gap-2 font-semibold text-sm">
              {renderHistoryToggle()}
              <Bot className="w-5 h-5 text-primary" />
              <span>{effectiveTitle}</span>
            </div>
            <div className="flex items-center gap-1">
              {renderModeControls()}
              <button
                type="button"
                role="button"
                aria-label={dict.drawer.closeAria}
                onClick={() => onOpenChange(false)}
                className="rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 p-1 text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* 侧栏内容区 */}
          {renderDrawerBody(contentClassName)}
        </AgentThemeProvider>
      </aside>
    );
  }

  // 2. Fullscreen 模式：全屏沉浸式工作台
  if (effectiveMode === 'fullscreen') {
    return (
      <Dialog.Root open={open} onOpenChange={onOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay
            data-theme-color={dataThemeAttr}
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm transition-opacity duration-300 stm-agent-root"
          />
          <Dialog.Content
            data-testid="agent-fullscreen"
            data-theme-color={dataThemeAttr}
            aria-describedby="agent-drawer-description"
            style={keyboardAdjustStyle}
            className={`fixed inset-0 z-50 flex flex-col w-full h-full bg-background text-foreground shadow-2xl focus:outline-none stm-agent-root ${className}`}
          >
            <AgentThemeProvider themeColor={effectiveThemeColor}>
              <VisuallyHidden.Root id="agent-drawer-description">
                <Dialog.Description>AI 业务智能助手全屏工作台</Dialog.Description>
              </VisuallyHidden.Root>

              {/* 头部 */}
              <div className="flex items-center justify-between px-6 py-4 border-b border-border bg-card">
                <div className="flex items-center gap-3 font-semibold text-base">
                  {renderHistoryToggle()}
                  <Bot className="w-6 h-6 text-primary" />
                  <Dialog.Title asChild>
                    <span>{effectiveTitle}</span>
                  </Dialog.Title>
                </div>
                <div className="flex items-center gap-2">
                  {renderModeControls()}
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      role="button"
                      aria-label={dict.drawer.closeAria}
                      className="rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 p-1.5 text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </Dialog.Close>
                </div>
              </div>

              {/* 内容区 */}
              {renderDrawerBody(contentClassName ?? 'flex-1 overflow-y-auto p-6 max-w-5xl mx-auto w-full space-y-4')}
            </AgentThemeProvider>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }

  // 3. Drawer 默认模式：模态右侧滑出抽屉
  const isExpandedWithSidebar = showSessionSidebar && isSidebarOpen;
  const effectiveSidebarWidth = isExpandedWithSidebar ? (sidebarWidth ? sidebarWidth + 256 : 680) : sidebarWidth;
  const drawerStyle: React.CSSProperties = {
    ...(effectiveSidebarWidth && !width.includes('w-') ? { width: `${effectiveSidebarWidth}px` } : {}),
    ...keyboardAdjustStyle,
  };
  const drawerWidthClass = isExpandedWithSidebar
    ? (width === 'w-[420px]' ? 'w-[680px]' : width)
    : (sidebarWidth && !width.includes('w-') ? '' : width);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          data-theme-color={dataThemeAttr}
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs transition-opacity duration-300 stm-agent-root"
        />
        <Dialog.Content
          data-theme-color={dataThemeAttr}
          aria-describedby="agent-drawer-description"
          style={drawerStyle}
          className={`fixed inset-y-0 right-0 z-50 flex flex-col h-full ${drawerWidthClass} max-w-full max-sm:w-full max-sm:max-w-full max-sm:inset-0 pb-[env(safe-area-inset-bottom)] bg-background text-foreground border-l border-border shadow-2xl transition-transform duration-300 ease-in-out focus:outline-none stm-agent-root ${className}`}
        >
          <AgentThemeProvider themeColor={effectiveThemeColor}>
            {/* 无障碍隐藏说明 */}
            <VisuallyHidden.Root id="agent-drawer-description">
              <Dialog.Description>
                AI 业务智能助手抽屉侧边栏工作区
              </Dialog.Description>
            </VisuallyHidden.Root>

            {/* 抽屉头部 */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-card select-none">
              <div className="flex items-center gap-2 font-semibold text-sm">
                {renderHistoryToggle()}
                <Bot className="w-5 h-5 text-primary" />
                <Dialog.Title asChild>
                  <span>{effectiveTitle}</span>
                </Dialog.Title>
              </div>
              <div className="flex items-center gap-1">
                {renderModeControls()}
                <Dialog.Close asChild>
                  <button
                    type="button"
                    role="button"
                    aria-label={dict.drawer.closeAria}
                    className="rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 p-1 text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </Dialog.Close>
              </div>
            </div>

            {/* 抽屉内容区 */}
            {renderDrawerBody(contentClassName)}
          </AgentThemeProvider>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** 兼容别名导出 ChatDrawer */
export const ChatDrawer = AgentDrawer;
