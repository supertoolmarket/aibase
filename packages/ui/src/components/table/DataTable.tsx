import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpDown, ArrowUp, ArrowDown, Inbox } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { DataTableColumn } from './useDataTableColumns.js';
import { TableCellErrorBoundary } from './TableCellErrorBoundary.js';

const DEFAULT_EMPTY_TEXT: Record<'zh' | 'en' | 'ja', string> = {
  zh: '暂无数据',
  en: 'No data',
  ja: 'データがありません',
};

export type { DataTableColumn };

export interface DataTableProps<T = any> {
  columns: DataTableColumn<T>[];
  data: T[];
  loading?: boolean;
  rowKey?: keyof T | ((row: T) => string | number);
  selectedKeys?: (string | number)[];
  onSelectChange?: (keys: (string | number)[], selectedRows: T[]) => void;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc' | null;
  onSortChange?: (sortBy: string, sortOrder: 'asc' | 'desc' | null) => void;
  emptyText?: React.ReactNode;
  className?: string;
}

/**
 * 通用微内核数据表格组件
 * 支持多选受控、列排序联动、空数据友好插画、骨架屏加载以及单元格级 TableCellErrorBoundary 局部崩溃隔离。
 */
export function DataTable<T extends Record<string, any> = any>({
  columns,
  data,
  loading = false,
  rowKey = 'id',
  selectedKeys = [],
  onSelectChange,
  sortBy,
  sortOrder,
  onSortChange,
  emptyText,
  className,
}: DataTableProps<T>): React.ReactElement {
  const { i18n } = useTranslation();
  const langKey = (i18n.language || 'zh').slice(0, 2) as 'zh' | 'en' | 'ja';
  const resolvedEmptyText = emptyText ?? (DEFAULT_EMPTY_TEXT[langKey] || DEFAULT_EMPTY_TEXT.zh);
  // 解析每行的唯一 key
  const getRowKey = React.useCallback(
    (row: T): string | number => {
      if (typeof rowKey === 'function') {
        return rowKey(row);
      }
      return row[rowKey];
    },
    [rowKey],
  );

  const selectedKeySet = React.useMemo(() => new Set(selectedKeys), [selectedKeys]);

  const allKeys = React.useMemo(() => data.map(getRowKey), [data, getRowKey]);
  const isAllSelected = data.length > 0 && allKeys.every((k) => selectedKeySet.has(k));
  const isSomeSelected = data.length > 0 && allKeys.some((k) => selectedKeySet.has(k)) && !isAllSelected;

  const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!onSelectChange) return;
    if (e.target.checked) {
      onSelectChange(allKeys, [...data]);
    } else {
      onSelectChange([], []);
    }
  };

  const handleRowSelect = (row: T, e: React.MouseEvent | React.ChangeEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (!onSelectChange) return;
    const key = getRowKey(row);
    const newSelectedKeySet = new Set(selectedKeySet);
    if (newSelectedKeySet.has(key)) {
      newSelectedKeySet.delete(key);
    } else {
      newSelectedKeySet.add(key);
    }
    const newKeys = Array.from(newSelectedKeySet);
    const newRows = data.filter((item) => newSelectedKeySet.has(getRowKey(item)));
    onSelectChange(newKeys, newRows);
  };

  const handleSort = (col: DataTableColumn<T>) => {
    if (!col.sortable || !onSortChange) return;
    const key = (col.accessorKey as string) || col.id;
    let nextOrder: 'asc' | 'desc' | null = 'asc';
    if (sortBy === key) {
      if (sortOrder === 'asc') {
        nextOrder = 'desc';
      } else if (sortOrder === 'desc') {
        nextOrder = null;
      } else {
        nextOrder = 'asc';
      }
    }
    onSortChange(key, nextOrder);
  };

  return (
    <div className={cn('w-full border rounded-lg bg-card text-card-foreground shadow-sm overflow-hidden', className)}>
      <div className="overflow-x-auto">
        <table className="w-full text-sm caption-bottom border-collapse">
          <thead className="bg-muted/40 border-b">
            <tr className="border-b transition-colors">
              {columns.map((col) => {
                if (col.id === 'selection') {
                  return (
                    <th key="selection" className="h-10 px-4 text-center align-middle font-medium text-muted-foreground w-12">
                      <input
                        type="checkbox"
                        checked={isAllSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = isSomeSelected;
                        }}
                        onChange={handleSelectAll}
                        className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary accent-primary cursor-pointer"
                        aria-label="全选"
                      />
                    </th>
                  );
                }

                const sortKey = (col.accessorKey as string) || col.id;
                const isCurrentSorted = sortBy === sortKey;

                return (
                  <th
                    key={col.id}
                    style={col.width ? { width: col.width, minWidth: col.width } : undefined}
                    className={cn(
                      'h-10 px-4 text-left align-middle font-medium text-muted-foreground select-none whitespace-nowrap',
                      col.align === 'center' && 'text-center',
                      col.align === 'right' && 'text-right',
                      col.sortable && 'cursor-pointer hover:bg-muted/70 transition-colors',
                      col.className,
                    )}
                    onClick={() => handleSort(col)}
                  >
                    <div
                      className={cn(
                        'inline-flex items-center gap-1.5',
                        col.align === 'center' && 'justify-center',
                        col.align === 'right' && 'justify-end',
                      )}
                    >
                      <span>
                        {typeof col.header === 'function' ? col.header({ column: col }) : col.header}
                      </span>
                      {col.sortable && (
                        <span className="shrink-0 text-muted-foreground/70">
                          {isCurrentSorted && sortOrder === 'asc' ? (
                            <ArrowUp className="h-3.5 w-3.5 text-primary" />
                          ) : isCurrentSorted && sortOrder === 'desc' ? (
                            <ArrowDown className="h-3.5 w-3.5 text-primary" />
                          ) : (
                            <ArrowUpDown className="h-3.5 w-3.5 opacity-40 hover:opacity-100" />
                          )}
                        </span>
                      )}
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody className="divide-y divide-border/60">
            {loading ? (
              // 骨架屏占位
              Array.from({ length: 5 }).map((_, rIdx) => (
                <tr key={`skeleton-${rIdx}`} className="animate-pulse">
                  {columns.map((col, cIdx) => (
                    <td key={`sk-${cIdx}`} className="p-4 align-middle">
                      <div className="h-4 bg-muted/80 rounded w-3/4 mx-auto" />
                    </td>
                  ))}
                </tr>
              ))
            ) : data.length === 0 ? (
              // 空态渲染
              <tr>
                <td colSpan={columns.length} className="h-48 text-center p-6 text-muted-foreground">
                  <div className="flex flex-col items-center justify-center gap-2">
                    <Inbox className="h-10 w-10 text-muted-foreground/40 stroke-1" />
                    <div className="text-sm font-medium">{resolvedEmptyText}</div>
                  </div>
                </td>
              </tr>
            ) : (
              // 数据行渲染
              data.map((row, rIdx) => {
                const rowId = getRowKey(row);
                const isSelected = selectedKeySet.has(rowId);

                return (
                  <tr
                    key={String(rowId)}
                    className={cn(
                      'transition-colors hover:bg-muted/40 data-[state=selected]:bg-muted/60',
                      isSelected && 'bg-primary/5',
                    )}
                  >
                    {columns.map((col) => {
                      if (col.id === 'selection') {
                        return (
                          <td key="selection" className="p-4 text-center align-middle w-12">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={(e) => handleRowSelect(row, e)}
                              className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary accent-primary cursor-pointer"
                              aria-label={`选择行 ${rowId}`}
                            />
                          </td>
                        );
                      }

                      const rawVal = col.accessorKey ? row[col.accessorKey] : undefined;
                      const cellContent = col.cell ? (
                        col.cell({ row, value: rawVal, column: col, index: rIdx })
                      ) : (
                        <span>{rawVal !== undefined && rawVal !== null ? String(rawVal) : '-'}</span>
                      );

                      return (
                        <td
                          key={col.id}
                          style={col.width ? { width: col.width, minWidth: col.width } : undefined}
                          className={cn(
                            'p-4 align-middle text-sm whitespace-nowrap',
                            col.align === 'center' && 'text-center',
                            col.align === 'right' && 'text-right',
                            col.className,
                          )}
                        >
                          {col.isPlugin ? (
                            <TableCellErrorBoundary columnId={col.id} rowId={rowId}>
                              {cellContent}
                            </TableCellErrorBoundary>
                          ) : (
                            cellContent
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
