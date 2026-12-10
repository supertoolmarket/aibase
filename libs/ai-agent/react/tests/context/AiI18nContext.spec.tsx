import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import {
  AiI18nProvider,
  useAiI18n,
  createI18nextBridge,
} from '../../src';

function I18nConsumer() {
  const { locale, setLocale, isZh, isEn, isJa } = useAiI18n();

  return (
    <div>
      <div data-testid="current-locale">{locale}</div>
      <div data-testid="is-zh">{String(isZh)}</div>
      <div data-testid="is-en">{String(isEn)}</div>
      <div data-testid="is-ja">{String(isJa)}</div>
      <button type="button" data-testid="switch-en-btn" onClick={() => setLocale('en')}>
        Switch EN
      </button>
      <button type="button" data-testid="switch-ja-btn" onClick={() => setLocale('ja-JP')}>
        Switch JA
      </button>
    </div>
  );
}

describe('UT-REACT-02: AiI18nContext & i18next Bridge', () => {
  it('should default to zh-CN and switch languages correctly', () => {
    render(
      <AiI18nProvider>
        <I18nConsumer />
      </AiI18nProvider>
    );

    expect(screen.getByTestId('current-locale').textContent).toBe('zh-CN');
    expect(screen.getByTestId('is-zh').textContent).toBe('true');

    // 切换到英文
    fireEvent.click(screen.getByTestId('switch-en-btn'));
    expect(screen.getByTestId('current-locale').textContent).toBe('en-US');
    expect(screen.getByTestId('is-en').textContent).toBe('true');

    // 切换到日文
    fireEvent.click(screen.getByTestId('switch-ja-btn'));
    expect(screen.getByTestId('current-locale').textContent).toBe('ja-JP');
    expect(screen.getByTestId('is-ja').textContent).toBe('true');

    // Bridge fallbacks
    const nullBridge = createI18nextBridge(null);
    expect(nullBridge.getLanguage()).toBe('zh-CN');
    nullBridge.onLanguageChange(() => {})();
    const arrBridge = createI18nextBridge({ languages: ['en-US'] });
    expect(arrBridge.getLanguage()).toBe('en-US');
  });

  it('should synchronize with host i18next instance on mount and handle events and unbinding', () => {
    let listener: ((lng: string) => void) | null = null;
    const mockI18nInstance = {
      language: 'en-US',
      on: vi.fn((event: string, handler: (lng: string) => void) => {
        if (event === 'languageChanged') {
          listener = handler;
        }
      }),
      off: vi.fn((event: string, handler: (lng: string) => void) => {
        if (event === 'languageChanged' && listener === handler) {
          listener = null;
        }
      }),
    };

    const bridge = createI18nextBridge(mockI18nInstance);

    const { unmount } = render(
      <AiI18nProvider bridge={bridge}>
        <I18nConsumer />
      </AiI18nProvider>
    );

    // 挂载首帧立即同步
    expect(screen.getByTestId('current-locale').textContent).toBe('en-US');
    expect(mockI18nInstance.on).toHaveBeenCalledWith('languageChanged', expect.any(Function));

    // 模拟宿主 i18next 触发 languageChanged
    act(() => {
      listener?.('ja');
    });
    expect(screen.getByTestId('current-locale').textContent).toBe('ja-JP');

    // 卸载组件触发解绑
    unmount();
    expect(mockI18nInstance.off).toHaveBeenCalledWith('languageChanged', expect.any(Function));
    expect(listener).toBeNull();
  });
});
