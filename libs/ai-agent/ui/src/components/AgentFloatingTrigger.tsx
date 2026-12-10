import React from 'react';
import { Sparkles, Bot } from 'lucide-react';
import { AgentLocaleMessages } from '@supertoolmarket/ai-agent-core';
import { useAgentTheme, type AgentThemeColorMode } from './AgentThemeContext';
import { getLocaleDictionary } from '../locales';

export interface AgentFloatingTriggerProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** 点击回调 */
  onClick?: () => void;
  /** 抽屉是否处于打开状态 */
  isOpen?: boolean;
  /** 抽屉展开时是否自动隐藏悬浮球以防遮挡输入区域与发送按钮（默认为 true） */
  autoHideOnOpen?: boolean;
  /** 自定义类名 */
  className?: string;
  /** 快捷键提示文本 */
  shortcutHint?: string;
  /** 主题颜色模式：'full' (直接继承 OKLCH/十六进制原生值) | 'hsl' (HSL 三元组) | 'auto' */
  themeColor?: AgentThemeColorMode;
  /** 未读消息数 / 待办红点数值 */
  unreadCount?: number;
  /** 自定义徽标内容（优先于 unreadCount 渲染） */
  badge?: React.ReactNode;
  /** 当前语言环境 */
  locale?: string;
  /** 国际化文案覆盖 */
  i18n?: Partial<AgentLocaleMessages>;
}

/**
 * 常驻浮动球组件
 * 固定在右下角，提供高质感点击唤醒交互、未读气泡徽标与无障碍 ARIA 支持
 */
export function AgentFloatingTrigger({
  onClick,
  isOpen = false,
  autoHideOnOpen = true,
  className = '',
  shortcutHint = 'Ctrl+J',
  themeColor,
  unreadCount = 0,
  badge,
  locale,
  i18n,
  ...rest
}: AgentFloatingTriggerProps) {
  const dict = getLocaleDictionary(locale, i18n);
  const contextTheme = useAgentTheme();
  const dataThemeAttr = (themeColor || contextTheme.themeColor) === 'full' ? 'full' : undefined;

  const displayCount = unreadCount > 99 ? '99+' : unreadCount;
  const hasUnread = Boolean(badge || (typeof unreadCount === 'number' && unreadCount > 0));
  const ariaLabelText = hasUnread && !isOpen
    ? `${dict.trigger.tooltip} (${unreadCount} ${dict.trigger.unreadCount})`
    : dict.trigger.ariaLabel;

  const isHidden = Boolean(isOpen && autoHideOnOpen);

  return (
    <button
      type="button"
      role="button"
      aria-label={ariaLabelText}
      aria-expanded={isOpen}
      onClick={onClick}
      data-theme-color={dataThemeAttr}
      className={`fixed bottom-6 right-6 z-50 flex items-center justify-center w-12 h-12 rounded-full bg-primary text-primary-foreground shadow-lg hover:shadow-xl hover:scale-105 active:scale-95 transition-all duration-200 cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 stm-agent-root ${isHidden ? 'opacity-0 pointer-events-none scale-0 invisible' : ''} ${className}`}
      title={`${dict.trigger.tooltip} (${shortcutHint})`}
      {...rest}
    >
      {isOpen ? (
        <Bot className="w-6 h-6 animate-pulse" />
      ) : (
        <Sparkles className="w-6 h-6" />
      )}

      {/* 未读消息红点徽标（抽屉未展开且存在未读时渲染） */}
      {!isOpen && hasUnread && (
        <span
          data-testid="agent-unread-badge"
          className="absolute -top-1 -right-1 flex items-center justify-center min-w-5 h-5 px-1 text-[10px] font-bold leading-none text-white bg-red-500 rounded-full shadow-sm border-2 border-white dark:border-slate-900 pointer-events-none"
        >
          {badge ?? displayCount}
        </span>
      )}
    </button>
  );
}
