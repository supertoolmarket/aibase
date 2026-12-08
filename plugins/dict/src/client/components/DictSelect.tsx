
import React, { useEffect, useRef } from 'react';
import type { i18n as hostI18n } from '@supertoolmarket/admin-ui';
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
