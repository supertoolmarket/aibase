import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useVisualViewport } from '../../src/hooks/use-visual-viewport';

describe('useVisualViewport Hook (UT-UI-05, REQ-01-02)', () => {
  let originalVisualViewport: any;
  let originalInnerHeight: number;

  beforeEach(() => {
    originalVisualViewport = window.visualViewport;
    originalInnerHeight = window.innerHeight;
    window.innerHeight = 800;
  });

  afterEach(() => {
    Object.defineProperty(window, 'visualViewport', {
      value: originalVisualViewport,
      writable: true,
      configurable: true,
    });
    window.innerHeight = originalInnerHeight;
    vi.restoreAllMocks();
  });

  it('在无 visualViewport 支持的环境下安全降级到 window.innerHeight', () => {
    Object.defineProperty(window, 'visualViewport', {
      value: undefined,
      writable: true,
      configurable: true,
    });

    const { result } = renderHook(() => useVisualViewport());
    expect(result.current.visualHeight).toBe(800);
    expect(result.current.offsetTop).toBe(0);
    expect(result.current.isKeyboardOpen).toBe(false);
  });

  it('监听 visualViewport resize 事件动态更新可视高度与键盘展开标记', () => {
    const listeners = new Map<string, Function>();
    const mockVisualViewport = {
      height: 800,
      offsetTop: 0,
      addEventListener: vi.fn((event: string, cb: Function) => {
        listeners.set(event, cb);
      }),
      removeEventListener: vi.fn((event: string) => {
        listeners.delete(event);
      }),
    };

    Object.defineProperty(window, 'visualViewport', {
      value: mockVisualViewport,
      writable: true,
      configurable: true,
    });

    const { result, unmount } = renderHook(() => useVisualViewport());

    // 初始状态
    expect(result.current.visualHeight).toBe(800);
    expect(result.current.isKeyboardOpen).toBe(false);
    expect(mockVisualViewport.addEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(mockVisualViewport.addEventListener).toHaveBeenCalledWith('scroll', expect.any(Function));

    // 模拟软键盘弹起：高度从 800 降为 480，落差 > 150px
    act(() => {
      mockVisualViewport.height = 480;
      mockVisualViewport.offsetTop = 10;
      const resizeCb = listeners.get('resize');
      if (resizeCb) resizeCb();
    });

    expect(result.current.visualHeight).toBe(480);
    expect(result.current.offsetTop).toBe(10);
    expect(result.current.isKeyboardOpen).toBe(true);

    // 组件卸载时安全移除监听器
    unmount();
    expect(mockVisualViewport.removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(mockVisualViewport.removeEventListener).toHaveBeenCalledWith('scroll', expect.any(Function));
  });
});
