import { useState, useEffect } from 'react';

export interface UseVisualViewportReturn {
  /** 当前可视区域高度 (px) */
  visualHeight: number;
  /** 顶部视口偏移 (px) */
  offsetTop: number;
  /** 软键盘是否已展开 */
  isKeyboardOpen: boolean;
}

/**
 * 移动端可视视口 Hook
 * 监听 window.visualViewport 变化，针对软键盘弹起进行动态高度自适应与事件安全清理。
 */
export function useVisualViewport(): UseVisualViewportReturn {
  const [state, setState] = useState<UseVisualViewportReturn>(() => {
    if (window.visualViewport) {
      const v = window.visualViewport;
      const isKeyboard = window.innerHeight - v.height > 150;
      return {
        visualHeight: v.height,
        offsetTop: v.offsetTop,
        isKeyboardOpen: isKeyboard,
      };
    }
    return {
      visualHeight: window.innerHeight,
      offsetTop: 0,
      isKeyboardOpen: false,
    };
  });

  useEffect(() => {
    if (!window.visualViewport) {
      return;
    }

    const vv = window.visualViewport;

    const updateViewport = () => {
      const isKeyboard = window.innerHeight - vv.height > 150;
      setState({
        visualHeight: vv.height,
        offsetTop: vv.offsetTop,
        isKeyboardOpen: isKeyboard,
      });
    };

    vv.addEventListener('resize', updateViewport);
    vv.addEventListener('scroll', updateViewport);

    return () => {
      vv.removeEventListener('resize', updateViewport);
      vv.removeEventListener('scroll', updateViewport);
    };
  }, []);

  return state;
}
