/**
 * DictBadge.tsx — 通用字典状态徽章原语组件
 * 根据字典项配置的色彩与多语言映射高保真渲染业务状态
 */

import React from 'react';
import { useDict } from '../hooks/useDict.js';

export interface DictBadgeProps {
  typeCode: string;
  value: string;
  fallbackLabel?: string;
  className?: string;
  locale?: string;
  tenantId?: string;
}

const COLOR_MAP: Record<string, string> = {
  green: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  success: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  red: 'bg-rose-50 text-rose-700 border-rose-200',
  danger: 'bg-rose-50 text-rose-700 border-rose-200',
  blue: 'bg-sky-50 text-sky-700 border-sky-200',
  primary: 'bg-sky-50 text-sky-700 border-sky-200',
  yellow: 'bg-amber-50 text-amber-700 border-amber-200',
  warning: 'bg-amber-50 text-amber-700 border-amber-200',
  purple: 'bg-purple-50 text-purple-700 border-purple-200',
  default: 'bg-gray-50 text-gray-700 border-gray-200',
};

export const DictBadge: React.FC<DictBadgeProps> = ({
  typeCode,
  value,
  fallbackLabel,
  className = '',
  locale = 'zh-CN',
  tenantId,
}) => {
  const { getItem, loading } = useDict(typeCode, { locale, tenantId });
  const item = getItem(value);

  if (loading && !item) {
    return (
      <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border bg-gray-50 text-gray-400 border-gray-200 animate-pulse ${className}`}>
        ...
      </span>
    );
  }

  const displayLabel = item
    ? (item.i18n_label && typeof item.i18n_label === 'object' && (item.i18n_label as any)[locale]) || item.label
    : fallbackLabel || value;

  const colorClass = (item?.color && COLOR_MAP[item.color.toLowerCase()]) || COLOR_MAP.default;

  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border transition-colors ${colorClass} ${className}`}
    >
      {displayLabel}
    </span>
  );
};
