import { useAiI18nContext, AiI18nContextValue } from '../context/AiI18nContext';

/**
 * 获取当前全局 AI 国际化状态、文本字典与切换方法
 */
export function useAiI18n(): AiI18nContextValue {
  return useAiI18nContext();
}
