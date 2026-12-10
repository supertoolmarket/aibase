import React, { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import {
  AgentLocaleMessages,
  SupportedLocale,
  normalizeLocale,
} from '@supertoolmarket/ai-agent-core';

export interface AiI18nBridge {
  /** 获取当前语言码 */
  getLanguage: () => string;
  /** 监听语言变化，返回解绑清理函数 */
  onLanguageChange: (callback: (lng: string) => void) => () => void;
}

export interface AiI18nContextValue {
  /** 当前归一化后的标准语言码 */
  locale: SupportedLocale;
  /** 自定义文案覆盖字典 */
  i18n?: Partial<AgentLocaleMessages>;
  /** 切换语言 */
  setLocale: (newLocale: string) => void;
  /** 语言判断快捷属性 */
  isZh: boolean;
  isEn: boolean;
  isJa: boolean;
}

export const AiI18nContext = createContext<AiI18nContextValue | null>(null);

export interface AiI18nProviderProps {
  /** 初始语言环境代码 (如 zh-CN, en-US, ja-JP 等) */
  locale?: string;
  /** 字典文本覆盖 */
  i18n?: Partial<AgentLocaleMessages>;
  /** 宿主 i18n 实例桥接器 */
  bridge?: AiI18nBridge;
  children?: React.ReactNode;
}

/**
 * 创建宿主 i18next 实例桥接器
 */
export function createI18nextBridge(i18nInstance: any): AiI18nBridge {
  return {
    getLanguage: () => {
      if (!i18nInstance) return 'zh-CN';
      return (
        i18nInstance.language ||
        (Array.isArray(i18nInstance.languages) && i18nInstance.languages[0]) ||
        'zh-CN'
      );
    },
    onLanguageChange: (callback: (lng: string) => void) => {
      if (!i18nInstance || typeof i18nInstance.on !== 'function') {
        return () => {};
      }
      const handler = (lng: string) => {
        callback(lng);
      };
      i18nInstance.on('languageChanged', handler);
      return () => {
        if (typeof i18nInstance.off === 'function') {
          i18nInstance.off('languageChanged', handler);
        }
      };
    },
  };
}

export function AiI18nProvider({
  locale: initialLocale = 'zh-CN',
  i18n: overrides,
  bridge,
  children,
}: AiI18nProviderProps) {
  const [currentRawLocale, setCurrentRawLocale] = useState<string>(() => {
    if (bridge) {
      return bridge.getLanguage() || initialLocale;
    }
    return initialLocale;
  });

  // 1. 若提供了宿主桥接器，在挂载时立即首帧同步并绑定订阅
  useEffect(() => {
    if (!bridge) return;

    // 首帧立即同步
    const activeLang = bridge.getLanguage();
    if (activeLang && activeLang !== currentRawLocale) {
      setCurrentRawLocale(activeLang);
    }

    // 监听后续动态切换
    const unbind = bridge.onLanguageChange((newLang) => {
      setCurrentRawLocale(newLang);
    });

    return () => {
      unbind();
    };
  }, [bridge]);

  // 2. 若外部直接传入受控属性改变，同步更新
  useEffect(() => {
    if (initialLocale && !bridge) {
      setCurrentRawLocale(initialLocale);
    }
  }, [initialLocale, bridge]);

  const normalizedLocale = useMemo(
    () => normalizeLocale(currentRawLocale),
    [currentRawLocale]
  );

  const setLocale = useCallback((newLocale: string) => {
    setCurrentRawLocale(newLocale);
  }, []);

  const value: AiI18nContextValue = useMemo(
    () => ({
      locale: normalizedLocale,
      i18n: overrides,
      setLocale,
      isZh: normalizedLocale === 'zh-CN',
      isEn: normalizedLocale === 'en-US',
      isJa: normalizedLocale === 'ja-JP',
    }),
    [normalizedLocale, overrides, setLocale]
  );

  return <AiI18nContext.Provider value={value}>{children}</AiI18nContext.Provider>;
}

export function useAiI18nContext(): AiI18nContextValue {
  const ctx = useContext(AiI18nContext);
  if (!ctx) {
    // 优雅兜底模式：若最外层未包裹 Provider，默认使用 zh-CN
    return {
      locale: 'zh-CN',
      setLocale: () => {},
      isZh: true,
      isEn: false,
      isJa: false,
    };
  }
  return ctx;
}
