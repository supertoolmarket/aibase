import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Search, RotateCcw } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { Input } from '../ui/input.js';
import { Button } from '../ui/button.js';

export interface FilterField {
  id: string;
  label: string;
  options?: Array<{ label: string; value: any }>;
}

export interface FilterBarProps {
  keyword?: string;
  onKeywordChange?: (keyword: string) => void;
  onFilterChange?: (filters: Record<string, any>) => void;
  onReset?: () => void;
  keywordPlaceholder?: string;
  debounceMs?: number;
  fields?: FilterField[];
  children?: React.ReactNode;
  className?: string;
}

export const FilterBar: React.FC<FilterBarProps> = ({
  keyword: controlledKeyword,
  onKeywordChange,
  onFilterChange,
  onReset,
  keywordPlaceholder,
  debounceMs = 300,
  fields,
  children,
  className,
}) => {
  const { t } = useTranslation();
  const resolvedPlaceholder = keywordPlaceholder ?? t('common:keywordPlaceholder', '输入关键词检索...');
  const [internalKeyword, setInternalKeyword] = React.useState<string>(controlledKeyword ?? '');
  const [filterValues, setFilterValues] = React.useState<Record<string, any>>({});
  const timerRef = React.useRef<any>(null);
  const filterValuesRef = React.useRef<Record<string, any>>({});
  filterValuesRef.current = filterValues;

  React.useEffect(() => {
    if (controlledKeyword !== undefined) {
      setInternalKeyword(controlledKeyword);
    }
  }, [controlledKeyword]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setInternalKeyword(val);

    if (timerRef.current) {
      clearTimeout(timerRef.current);
    }

    timerRef.current = setTimeout(() => {
      if (onKeywordChange) {
        onKeywordChange(val);
      }
      if (onFilterChange) {
        onFilterChange({
          keyword: val || undefined,
          ...filterValuesRef.current,
        });
      }
    }, debounceMs);
  };

  const handleFieldChange = (fieldId: string, value: any) => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
    }
    const next = { ...filterValues, [fieldId]: value === '' ? undefined : value };
    filterValuesRef.current = next;
    setFilterValues(next);
    if (onFilterChange) {
      onFilterChange({
        keyword: internalKeyword || undefined,
        ...next,
      });
    }
  };

  const handleReset = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
    }
    filterValuesRef.current = {};
    setInternalKeyword('');
    setFilterValues({});
    if (onKeywordChange) {
      onKeywordChange('');
    }
    if (onFilterChange) {
      onFilterChange({});
    }
    if (onReset) {
      onReset();
    }
  };

  React.useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-3 py-3', className)}>
      <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
        {/* 关键字搜索框 */}
        <div className="relative w-full max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            value={internalKeyword}
            onChange={handleInputChange}
            placeholder={resolvedPlaceholder}
            className="pl-9 h-9 text-sm"
          />
        </div>

        {/* 快捷筛选下拉框 */}
        {fields &&
          fields.map((f) => (
            <div key={f.id} className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground whitespace-nowrap">{f.label}:</span>
              <select
                className="h-9 rounded-md border border-input bg-background px-2.5 py-1 text-xs shadow-sm focus:outline-none focus:ring-1 focus:ring-ring"
                value={filterValues[f.id] ?? ''}
                onChange={(e) => handleFieldChange(f.id, e.target.value)}
              >
                <option value="">{t('common:all', '全部')}</option>
                {f.options?.map((opt) => (
                  <option key={String(opt.value)} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          ))}

        {/* 业务自定义过滤项插槽 */}
        {children}
      </div>

      {/* 右侧重置操作 */}
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleReset}
          className="h-9 px-3 gap-1.5 text-xs text-muted-foreground hover:text-foreground"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>{t('common:reset', '重置')}</span>
        </Button>
      </div>
    </div>
  );
};
