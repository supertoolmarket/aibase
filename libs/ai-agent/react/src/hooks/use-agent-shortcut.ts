import { useEffect } from 'react';
import type { AgentShortcutConfig } from '@supertoolmarket/ai-agent-core';

export interface UseAgentShortcutOptions extends AgentShortcutConfig {
  /** 快捷键触发回调 */
  onTrigger: () => void;
  /** 是否启用监听（默认 true） */
  enabled?: boolean;
}

/**
 * 判断当前焦点元素是否属于输入表单或富文本编辑器
 */
export function isInputFocused(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) {
    return false;
  }
  const tagName = target.tagName.toUpperCase();
  if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') {
    return true;
  }
  if (
    target.isContentEditable ||
    (target as any).contentEditable === 'true' ||
    (target as any).contentEditable === true ||
    target.getAttribute('contenteditable') === 'true' ||
    target.getAttribute('contenteditable') === ''
  ) {
    return true;
  }
  if (
    target.closest('.monaco-editor') ||
    target.closest('[contenteditable="true"]') ||
    target.closest('[contenteditable=""]')
  ) {
    return true;
  }
  return false;
}

/**
 * 跨平台全局快捷键监听 Hook (SSOT)
 * 自动识别 macOS (Cmd) 与 Windows/Linux (Ctrl) 的按键差异；
 * 默认拦截输入框防冲突，保障中台表单录入零干扰。
 */
export function useAgentShortcut(options: UseAgentShortcutOptions): void {
  const {
    key = 'j',
    mod = true,
    alt = false,
    shift = false,
    allowInInput = false,
    preventDefault = true,
    enabled = true,
    onTrigger,
  } = options;

  useEffect(() => {
    if (!enabled) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      // 检查按键名称（大小写不敏感）
      if (!event.key || event.key.toLowerCase() !== key.toLowerCase()) {
        return;
      }

      // 跨平台修饰键匹配
      const isMac = /Mac|iPod|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
      const isModPressed = isMac ? event.metaKey : event.ctrlKey;

      if (mod && !isModPressed) {
        return;
      }
      if (!mod && isModPressed) {
        return;
      }

      if (Boolean(alt) !== Boolean(event.altKey)) {
        return;
      }
      if (Boolean(shift) !== Boolean(event.shiftKey)) {
        return;
      }

      // 输入框焦点防冲突判定
      if (!allowInInput && isInputFocused(event.target)) {
        return;
      }

      if (preventDefault) {
        event.preventDefault();
      }
      onTrigger();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [key, mod, alt, shift, allowInInput, preventDefault, enabled, onTrigger]);
}
