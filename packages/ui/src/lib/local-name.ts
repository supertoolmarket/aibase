import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n/index.js';

const LANG_MAP: Record<string, string> = { zh: 'zh_cn', en: 'en_us', ja: 'ja_jp' };

type LocalizableNode = {
  name?: string | null;
  i18n_name?: Record<string, string> | null;
  i18nName?: Record<string, string> | null;
};

function resolveLangKey(lang?: string): string {
  const raw = (lang || i18n.language || 'zh').toLowerCase();
  if (raw.startsWith('en')) return 'en_us';
  if (raw.startsWith('ja')) return 'ja_jp';
  if (raw.startsWith('zh')) return 'zh_cn';
  return LANG_MAP[raw] || raw;
}

export function localName(node?: LocalizableNode | null, lang?: string): string {
  if (!node) return '';
  const map = node.i18n_name ?? node.i18nName;
  const key = resolveLangKey(lang);
  const shortKey = key.split('_')[0];
  return map?.[key] || map?.[shortKey] || node.name || '';
}

export function useLocalName() {
  const { i18n: activeI18n } = useTranslation();
  return useCallback(
    (node?: LocalizableNode | null) => localName(node, activeI18n.language),
    [activeI18n.language],
  );
}
