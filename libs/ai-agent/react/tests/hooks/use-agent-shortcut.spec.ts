import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useAgentShortcut, isInputFocused } from '../../src/hooks/use-agent-shortcut';

describe('useAgentShortcut Hook (UT-REACT-01 ~ 03)', () => {
  const originalUserAgent = navigator.userAgent;

  afterEach(() => {
    Object.defineProperty(navigator, 'userAgent', {
      value: originalUserAgent,
      configurable: true,
    });
  });

  it('UT-REACT-01: Mac 平台下响应 Meta+J，Win 平台下响应 Ctrl+J', () => {
    // 模拟 Mac 平台
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      configurable: true,
    });

    const onTriggerMac = vi.fn();
    const { unmount: unmountMac } = renderHook(() =>
      useAgentShortcut({ onTrigger: onTriggerMac }),
    );

    // Mac 下按下 Meta+J
    const macEvent = new KeyboardEvent('keydown', {
      key: 'J',
      metaKey: true,
      cancelable: true,
    });
    window.dispatchEvent(macEvent);
    expect(onTriggerMac).toHaveBeenCalledTimes(1);
    expect(macEvent.defaultPrevented).toBe(true);

    // Mac 下按下 Ctrl+J 不应触发
    const ctrlEventOnMac = new KeyboardEvent('keydown', {
      key: 'j',
      ctrlKey: true,
      cancelable: true,
    });
    window.dispatchEvent(ctrlEventOnMac);
    expect(onTriggerMac).toHaveBeenCalledTimes(1);
    unmountMac();

    // 模拟 Windows 平台
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      configurable: true,
    });

    const onTriggerWin = vi.fn();
    const { unmount: unmountWin } = renderHook(() =>
      useAgentShortcut({ onTrigger: onTriggerWin }),
    );

    // Win 下按下 Ctrl+J
    const winEvent = new KeyboardEvent('keydown', {
      key: 'j',
      ctrlKey: true,
      cancelable: true,
    });
    window.dispatchEvent(winEvent);
    expect(onTriggerWin).toHaveBeenCalledTimes(1);
    expect(winEvent.defaultPrevented).toBe(true);

    unmountWin();
  });

  it('UT-REACT-02: 表单输入框与富文本聚焦时严格防冲突拦截', () => {
    const onTrigger = vi.fn();
    renderHook(() => useAgentShortcut({ onTrigger }));

    // 1. INPUT 元素
    const input = document.createElement('input');
    document.body.appendChild(input);
    expect(isInputFocused(input)).toBe(true);

    const inputEvent = new KeyboardEvent('keydown', {
      key: 'j',
      ctrlKey: true,
    });
    Object.defineProperty(inputEvent, 'target', { value: input });
    window.dispatchEvent(inputEvent);
    expect(onTrigger).not.toHaveBeenCalled();

    // 2. TEXTAREA 元素
    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    expect(isInputFocused(textarea)).toBe(true);

    // 3. contenteditable 元素
    const editor = document.createElement('div');
    editor.contentEditable = 'true';
    document.body.appendChild(editor);
    expect(isInputFocused(editor)).toBe(true);

    // 4. Monaco 编辑器子节点
    const monacoContainer = document.createElement('div');
    monacoContainer.className = 'monaco-editor';
    const monacoChild = document.createElement('span');
    monacoContainer.appendChild(monacoChild);
    document.body.appendChild(monacoContainer);
    expect(isInputFocused(monacoChild)).toBe(true);

    // 清理 DOM
    document.body.removeChild(input);
    document.body.removeChild(textarea);
    document.body.removeChild(editor);
    document.body.removeChild(monacoContainer);
  });

  it('allowInInput=true 时在输入框内仍允许触发', () => {
    const onTrigger = vi.fn();
    renderHook(() => useAgentShortcut({ onTrigger, allowInInput: true }));

    const input = document.createElement('input');
    document.body.appendChild(input);

    const event = new KeyboardEvent('keydown', {
      key: 'j',
      ctrlKey: true,
    });
    Object.defineProperty(event, 'target', { value: input });
    window.dispatchEvent(event);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    document.body.removeChild(input);
  });

  it('UT-REACT-03: 组件卸载时严格移除 keydown 监听', () => {
    const onTrigger = vi.fn();
    const { unmount } = renderHook(() => useAgentShortcut({ onTrigger }));

    unmount();

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'j',
        ctrlKey: true,
      }),
    );
    expect(onTrigger).not.toHaveBeenCalled();
  });

  it('UT-REACT-04: 快捷键修饰键分支不匹配判定', () => {
    const onTrigger = vi.fn();
    renderHook(() =>
      useAgentShortcut({
        onTrigger,
        key: 'k',
        mod: false,
        alt: true,
        shift: true,
      }),
    );

    // mod 不匹配 (按下 ctrl)
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'k',
        ctrlKey: true,
        altKey: true,
        shiftKey: true,
      }),
    );
    expect(onTrigger).not.toHaveBeenCalled();

    // alt 不匹配 (未按 alt)
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'k',
        altKey: false,
        shiftKey: true,
      }),
    );
    expect(onTrigger).not.toHaveBeenCalled();

    // shift 不匹配 (未按 shift)
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'k',
        altKey: true,
        shiftKey: false,
      }),
    );
    expect(onTrigger).not.toHaveBeenCalled();

    // 完全匹配触发
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'k',
        altKey: true,
        shiftKey: true,
      }),
    );
    expect(onTrigger).toHaveBeenCalledTimes(1);
  });

  it('UT-REACT-05: enabled=false 时不触发，不匹配键名时不触发', () => {
    const onTrigger = vi.fn();
    renderHook(() => useAgentShortcut({ onTrigger, enabled: false }));

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'j',
        ctrlKey: true,
      }),
    );
    expect(onTrigger).not.toHaveBeenCalled();

    const onTrigger2 = vi.fn();
    renderHook(() => useAgentShortcut({ onTrigger: onTrigger2, enabled: true }));

    // 按下无关按键或空按键
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'a',
        ctrlKey: true,
      }),
    );
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: '',
        ctrlKey: true,
      }),
    );
    expect(onTrigger2).not.toHaveBeenCalled();
  });

  it('UT-REACT-06: isInputFocused 覆盖 contenteditable 与普通元素分支', () => {
    const div = document.createElement('div');
    div.setAttribute('contenteditable', '');
    document.body.appendChild(div);
    expect(isInputFocused(div)).toBe(true);
    document.body.removeChild(div);

    const div2 = document.createElement('div');
    div2.setAttribute('contenteditable', 'true');
    document.body.appendChild(div2);
    expect(isInputFocused(div2)).toBe(true);
    document.body.removeChild(div2);

    const normalDiv = document.createElement('div');
    expect(isInputFocused(normalDiv)).toBe(false);
  });
});
