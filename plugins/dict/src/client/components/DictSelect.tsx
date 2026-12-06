/**
 * DictSelect.tsx — 通用字典下拉选择器原语组件
 * 支持自动匹配多语言、单默认项自动回填、默认项停用兜底与占位符提示
 */

import React, { useEffect, useRef } from 'react';
import type { i18n as hostI18n } from '@stm/admin-ui';
import { useDict } from '../hooks/useDict.js';

export interface DictSelectProps {
  typeCode: string;
  value?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  allowClear?: boolean;
  className?: string;
  locale?: string;
  tenantId?: string;
  i18n?: typeof hostI18n;
}

export const DictSelect: React.FC<DictSelectProps> = ({
  typeCode,
  value,
  onChange,
  placeholder = '请选择...',
  disabled = false,
  allowClear = false,
  className = '',
  locale,
  tenantId,
  i18n,
}) => {
  const { items, loading, defaultItem, getLabel } = useDict(typeCode, { locale, tenantId, i18n });
  const hasAutoSelectedRef = useRef<boolean>(false);

  // 默认项自动回填契约：当尚未选择值且存在有效启用默认项时，自动选中该默认值
  useEffect(() => {
    if (value === undefined && defaultItem && onChange && !hasAutoSelectedRef.current) {
      hasAutoSelectedRef.current = true;
      onChange(defaultItem.value);
    }
  }, [value, defaultItem, onChange]);

  const handleChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextVal = e.target.value;
    if (onChange) {
      onChange(nextVal);
    }
  };

  return (
    <select
      className={`dict-select border border-gray-300 rounded px-2.5 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100 disabled:cursor-not-allowed ${className}`}
      value={value ?? ''}
      onChange={handleChange}
      disabled={disabled || loading}
    >
      {(allowClear || !defaultItem) && (
        <option value="" disabled={!allowClear}>
          {loading ? '加载中...' : placeholder}
        </option>
      )}
      {items.map((item) => (
        <option key={item.id} value={item.value}>
          {getLabel(item.value)}
        </option>
      ))}
    </select>
  );
};
