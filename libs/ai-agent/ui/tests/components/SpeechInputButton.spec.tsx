import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SpeechInputButton } from '../../src/components/SpeechInputButton';

describe('Spike V-02: SpeechInputButton 语音输入入口优雅降级组件 (TC-UI-01)', () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.window = originalWindow;
  });

  it('非安全环境或不支持 SpeechRecognition 时，麦克风按钮从 DOM 中完全移除', () => {
    // 模拟非安全环境
    Object.defineProperty(window, 'isSecureContext', {
      value: false,
      writable: true,
      configurable: true,
    });
    delete (window as any).SpeechRecognition;
    delete (window as any).webkitSpeechRecognition;

    const { container } = render(<SpeechInputButton />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('speech-mic-button')).toBeNull();
  });

  it('安全环境且支持 SpeechRecognition 时，正常渲染并可点击', () => {
    Object.defineProperty(window, 'isSecureContext', {
      value: true,
      writable: true,
      configurable: true,
    });
    (window as any).SpeechRecognition = vi.fn();

    const handleClick = vi.fn();
    render(<SpeechInputButton onClick={handleClick} />);

    const button = screen.getByTestId('speech-mic-button');
    expect(button).toBeDefined();

    fireEvent.click(button);
    expect(handleClick).toHaveBeenCalledTimes(1);

  });
});
