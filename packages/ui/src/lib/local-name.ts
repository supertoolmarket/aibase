
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n/index.js';

const LANG_MAP: Record<string, string> = { zh: 'zh_cn', en: 'en_us', ja: 'ja_jp' };

export function localName(
  node?: { name?: string | null; i18n_name?: Record<string, string> | null } | null,
  lang?: string,
): string {
  if (!node) return '';
  const currentLang = lang || i18n.language || 'zh';
  const key = LANG_MAP[currentLang] || currentLang;
  return node.i18n_name?.[key] || node.name || '';
}

export function useLocalName() {
  const { i18n: activeI18n } = useTranslation();
  return useCallback(
    (node?: { name?: string | null; i18n_name?: Record<string, string> | null } | null) =>
      localName(node, activeI18n.language),
    [activeI18n.language],
  );
}
