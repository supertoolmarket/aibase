import { describe, it, expect } from 'vitest';
import {
  DEFAULT_SIDEBAR_WIDTH,
  MOBILE_VIEWPORT_BREAKPOINT,
  DEFAULT_SHORTCUT_KEY,
  type AgentDisplayMode,
  type AgentResponsiveViewState,
  type AgentShortcutConfig,
  type AgentUnreadState,
} from '../../src/types/agent-view';

describe('Agent View Core Contracts (M04)', () => {
  it('应声明标准常量默认值', () => {
    expect(DEFAULT_SIDEBAR_WIDTH).toBe(420);
    expect(MOBILE_VIEWPORT_BREAKPOINT).toBe(768);
    expect(DEFAULT_SHORTCUT_KEY).toBe('j');
  });

  it('应满足 AgentDisplayMode 与 AgentResponsiveViewState 静态契约', () => {
    const modes: AgentDisplayMode[] = ['drawer', 'sidebar', 'fullscreen'];
    expect(modes).toHaveLength(3);

    const state: AgentResponsiveViewState = {
      userMode: 'sidebar',
      effectiveMode: 'drawer',
      sidebarWidth: 420,
      isMobile: true,
    };
    expect(state.userMode).toBe('sidebar');
    expect(state.effectiveMode).toBe('drawer');
    expect(state.sidebarWidth).toBe(420);
    expect(state.isMobile).toBe(true);
  });

  it('应满足 AgentShortcutConfig 与 AgentUnreadState 契约', () => {
    const shortcut: AgentShortcutConfig = {
      key: 'j',
      mod: true,
      alt: false,
      shift: false,
      allowInInput: false,
      preventDefault: true,
    };
    expect(shortcut.key).toBe('j');
    expect(shortcut.allowInInput).toBe(false);

    const unread: AgentUnreadState = {
      unreadCount: 3,
      lastReadMessageId: 'msg-123',
    };
    expect(unread.unreadCount).toBe(3);
    expect(unread.lastReadMessageId).toBe('msg-123');
  });
});
