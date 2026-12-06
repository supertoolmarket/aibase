/**
 * 多语言名称解析工具（飞书标准）
 *
 * `name` varchar NOT NULL — 主名称/默认显示
 * `i18n_name` jsonb NULLABLE — {"zh_cn":"...","en_us":"...","ja_jp":"..."}
 *
 * 前端渲染：localName(node, lang) → i18n_name[langKey] || node.name
 */

import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n/index.js';

const LANG_MAP: Record<string, string> = { zh: 'zh_cn', en: 'en_us', ja: 'ja_jp' };

/** 根据当前语言取 i18n_name，fallback 到 name */
export function localName(
  node?: { name?: string | null; i18n_name?: Record<string, string> | null } | null,
  lang?: string,
): string {
  if (!node) return '';
  const currentLang = lang || i18n.language || 'zh';
  const key = LANG_MAP[currentLang] || currentLang;
  return node.i18n_name?.[key] || node.name || '';
}

/** useLocalName hook — 在 React 组件内使用，自动绑定 i18n.language */
export function useLocalName() {
  const { i18n: activeI18n } = useTranslation();
  return useCallback(
    (node?: { name?: string | null; i18n_name?: Record<string, string> | null } | null) =>
      localName(node, activeI18n.language),
    [activeI18n.language],
  );
}
