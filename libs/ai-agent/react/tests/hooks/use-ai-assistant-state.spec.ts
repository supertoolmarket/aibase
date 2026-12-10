import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAiAssistantState } from '../../src/hooks/use-ai-assistant-state';

describe('useAiAssistantState Hook (UT-REACT-04 ~ 10)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.innerWidth = 1280;
  });
  it('UT-REACT-04: 开闭切换与内部快捷键联动正常', () => {
    const { result } = renderHook(() => useAiAssistantState());
    expect(result.current.isOpen).toBe(false);

    act(() => {
      result.current.toggleOpen();
    });
    expect(result.current.isOpen).toBe(true);

    act(() => {
      result.current.setIsOpen(false);
    });
    expect(result.current.isOpen).toBe(false);
  });

  it('UT-REACT-05: 未读消息按稳定 ID 去重累加', () => {
    const { result } = renderHook(() => useAiAssistantState({ defaultOpen: false }));
    expect(result.current.unreadCount).toBe(0);

    act(() => {
      result.current.incrementUnread('msg-101');
    });
    expect(result.current.unreadCount).toBe(1);

    // 重复同一消息 ID 不应重复累计
    act(() => {
      result.current.incrementUnread('msg-101');
    });
    expect(result.current.unreadCount).toBe(1);

    // 新消息 ID 递增
    act(() => {
      result.current.incrementUnread('msg-102');
    });
    expect(result.current.unreadCount).toBe(2);
  });

  it('UT-REACT-06: 展开抽屉自动清零未读数；sessionId 变更状态隔离', () => {
    let currentSessionId = 'tenant-a:user-1';
    const { result, rerender } = renderHook(
      ({ sessionId }) => useAiAssistantState({ sessionId, defaultOpen: false }),
      { initialProps: { sessionId: currentSessionId } },
    );

    act(() => {
      result.current.incrementUnread('msg-1');
      result.current.incrementUnread('msg-2');
    });
    expect(result.current.unreadCount).toBe(2);

    // 打开抽屉自动清零
    act(() => {
      result.current.setIsOpen(true);
    });
    expect(result.current.unreadCount).toBe(0);

    // 关闭抽屉后重新累加
    act(() => {
      result.current.setIsOpen(false);
    });
    act(() => {
      result.current.incrementUnread('msg-3');
    });
    expect(result.current.unreadCount).toBe(1);

    // 切换租户/会话，未读数隔离重置
    currentSessionId = 'tenant-b:user-2';
    rerender({ sessionId: currentSessionId });
    expect(result.current.unreadCount).toBe(0);
  });

  it('UT-REACT-07: 响应式形态映射与侧栏受控宽度', () => {
    const { result, rerender } = renderHook(
      (props) =>
        useAiAssistantState({
          defaultMode: 'sidebar',
          defaultSidebarWidth: 460,
          ...props,
        }),
      { initialProps: { isMobile: false } },
    );

    expect(result.current.mode).toBe('sidebar');
    expect(result.current.effectiveMode).toBe('sidebar');
    expect(result.current.sidebarWidth).toBe(460);

    // 受控修改侧栏宽度
    act(() => {
      result.current.setSidebarWidth(500);
    });
    expect(result.current.sidebarWidth).toBe(500);

    // 视口变更为移动端断点
    rerender({ isMobile: true });

    // 移动端下 effectiveMode 降级为 drawer，userMode 依然保留 sidebar
    expect(result.current.mode).toBe('sidebar');
    expect(result.current.effectiveMode).toBe('drawer');
  });

  it('UT-REACT-08: 视口 resize 监听与响应式移动端断点动态切换', () => {
    // 模拟桌面端宽度
    window.innerWidth = 1200;
    const { result } = renderHook(() => useAiAssistantState({ defaultMode: 'sidebar' }));
    expect(result.current.effectiveMode).toBe('sidebar');

    // 模拟 resize 为移动端断点 (< 768)
    act(() => {
      window.innerWidth = 500;
      window.dispatchEvent(new Event('resize'));
    });
    expect(result.current.effectiveMode).toBe('drawer');

    // 再次 resize 恢复为桌面端
    act(() => {
      window.innerWidth = 1024;
      window.dispatchEvent(new Event('resize'));
    });
    expect(result.current.effectiveMode).toBe('sidebar');
  });

  it('UT-REACT-09: 挂载初始视口宽度小于移动断点时初始化为移动模式', () => {
    window.innerWidth = 500;
    const { result } = renderHook(() => useAiAssistantState({ defaultMode: 'sidebar' }));
    expect(result.current.effectiveMode).toBe('drawer');
  });

  it('UT-REACT-10: 默认 sidebar 且 localStorage 持久化 mode/sidebarWidth，窄屏与 fullscreen 不污染持久偏好', () => {
    const key = 'test_ai_prefs_v1';
    window.innerWidth = 1280;

    // 1. 首次挂载默认为 sidebar
    const first = renderHook(() => useAiAssistantState({ storageKey: key }));
    expect(first.result.current.mode).toBe('sidebar');
    expect(first.result.current.effectiveMode).toBe('sidebar');

    // 2. 切换为 drawer 并调整宽度 -> 持久化写入，重挂载按 drawer 与新宽度还原
    act(() => {
      first.result.current.setMode('drawer');
      first.result.current.setSidebarWidth(540);
    });
    first.unmount();

    const second = renderHook(() => useAiAssistantState({ storageKey: key }));
    expect(second.result.current.mode).toBe('drawer');
    expect(second.result.current.effectiveMode).toBe('drawer');
    expect(second.result.current.sidebarWidth).toBe(540);

    // 3. 切回 sidebar，再进入 fullscreen -> localStorage 不被 fullscreen 覆盖
    act(() => {
      second.result.current.setMode('sidebar');
      second.result.current.setMode('fullscreen');
    });
    expect(second.result.current.mode).toBe('fullscreen');
    expect(JSON.parse(window.localStorage.getItem(key) || '{}').mode).toBe('sidebar');
    second.unmount();

    // 4. 窄屏下挂载仅 effectiveMode 临时降级为 drawer，绝不覆写持久 mode='sidebar'
    window.innerWidth = 500;
    const mobileHook = renderHook(() => useAiAssistantState({ storageKey: key }));
    expect(mobileHook.result.current.mode).toBe('sidebar');
    expect(mobileHook.result.current.effectiveMode).toBe('drawer');
    expect(JSON.parse(window.localStorage.getItem(key) || '{}').mode).toBe('sidebar');
    mobileHook.unmount();

    // 5. 损坏 JSON 与越界数值安全容错回退
    window.innerWidth = 1280;
    window.localStorage.setItem(key, '{bad-json');
    const broken = renderHook(() => useAiAssistantState({ storageKey: key }));
    expect(broken.result.current.mode).toBe('sidebar');
    broken.unmount();

    window.localStorage.setItem(key, JSON.stringify({ mode: 'unknown', sidebarWidth: 9999 }));
    const clamped = renderHook(() => useAiAssistantState({ storageKey: key }));
    expect(clamped.result.current.mode).toBe('sidebar');
    expect(clamped.result.current.sidebarWidth).toBe(1000);
  });
});
