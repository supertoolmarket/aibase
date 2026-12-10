import { AgentLocaleMessages, normalizeLocale, SupportedLocale } from '@supertoolmarket/ai-agent-core';
import { zhCN } from './zh-CN';
import { enUS } from './en-US';
import { jaJP } from './ja-JP';

export * from './zh-CN';
export * from './en-US';
export * from './ja-JP';

export const BUILTIN_LOCALES: Record<SupportedLocale, AgentLocaleMessages> = {
  'zh-CN': zhCN,
  'en-US': enUS,
  'ja-JP': jaJP,
};

/**
 * 根据语言码获取对应的 UI 文本字典，支持归一化与回退到 zh-CN
 */
export function getLocaleDictionary(
  localeInput?: string,
  overrides?: Partial<AgentLocaleMessages>
): AgentLocaleMessages {
  const norm = normalizeLocale(localeInput);
  const baseDict = BUILTIN_LOCALES[norm];

  if (!overrides) {
    return baseDict;
  }

  // 深度合并 overrides
  return {
    common: { ...baseDict.common, ...overrides.common },
    trigger: { ...baseDict.trigger, ...overrides.trigger },
    drawer: { ...baseDict.drawer, ...overrides.drawer },
    panel: { ...baseDict.panel, ...overrides.panel },
    messageList: { ...baseDict.messageList, ...overrides.messageList },
    error: { ...baseDict.error, ...overrides.error },
    viewport: { ...baseDict.viewport, ...overrides.viewport },
    speech: { ...baseDict.speech, ...overrides.speech },
  };
}
