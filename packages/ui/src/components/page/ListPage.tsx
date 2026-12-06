import * as React from 'react';
import { cn } from '../../lib/utils.js';
import { DataTable, type DataTableProps } from '../table/DataTable.js';
import { PaginationBar } from '../table/PaginationBar.js';
import { useDataTableColumns, type DataTableColumn } from '../table/useDataTableColumns.js';
import { PageActionBarSlot } from '../../framework/slots/PageActionBarSlot.js';
import { BulkActionSlot } from '../../framework/slots/BulkActionSlot.js';
import { FilterBar } from '../filter/FilterBar.js';
import {
  useExtensionRegistry,
  useExtensionDataTableColumns,
} from '../../framework/extensions/ExtensionContext.js';

export interface ListPagePagination {
  current: number;
  pageSize: number;
  total: number;
  onChange: (page: number, pageSize: number) => void;
}

export interface ListPageProps<T = any> extends Omit<DataTableProps<T>, 'columns' | 'onSelectChange'> {
  pageId: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  headerActions?: React.ReactNode;
  filterBar?: React.ReactNode;
  filterFields?: Array<{ id: string; label: string; options?: Array<{ label: string; value: any }> }>;
  onFilterChange?: (filters: Record<string, any>) => void;
  columns: DataTableColumn<T>[];
  pagination?: ListPagePagination;
  page?: number;
  pageSize?: number;
  total?: number;
  onPageChange?: (page: number) => void;
  onSelectChange?: (keys: (string | number)[], selectedRows: T[]) => void;
  bulkActions?: React.ReactNode;
}

export function ListPage<T extends Record<string, any> = any>({
  pageId,
  title,
  description,
  headerActions,
  filterBar,
  filterFields,
  onFilterChange,
  columns: hostColumns,
  data,
  loading = false,
  rowKey = 'id',
  selectedKeys = [],
  onSelectChange,
  page,
  pageSize,
  total,
  onPageChange,
  sortBy,
  sortOrder,
  onSortChange,
  emptyText,
  pagination,
  bulkActions,
  className,
}: ListPageProps<T>): React.ReactElement {
  const pluginColumns = useExtensionDataTableColumns(pageId);

  const mergedColumns = useDataTableColumns(hostColumns, pluginColumns);

  const handleSelectChange = React.useCallback(
    (keys: (string | number)[], selectedItems: T[]) => {
      onSelectChange?.(keys, selectedItems);
    },
    [onSelectChange],
  );

  const selectedRows = React.useMemo(() => {
    if (!selectedKeys || selectedKeys.length === 0) return [];
    const set = new Set(selectedKeys);
    const getKey = (row: T) => (typeof rowKey === 'function' ? rowKey(row) : row[rowKey]);
    return data.filter((row) => set.has(getKey(row)));
  }, [data, selectedKeys, rowKey]);

  const handleClearSelection = () => {
    handleSelectChange([], []);
  };

  const effectivePagination = React.useMemo<ListPagePagination | undefined>(() => {
    if (pagination) return pagination;
    if (total !== undefined) {
      const cur = page ?? 1;
      const sz = pageSize ?? 10;
      return {
        current: cur,
        pageSize: sz,
        total,
        onChange: (p) => {
          onPageChange?.(p);
        },
      };
    }
    return undefined;
  }, [pagination, page, pageSize, total, onPageChange]);

  const renderedFilterBar = filterBar ?? (onFilterChange ? (
    <FilterBar onFilterChange={onFilterChange} fields={filterFields} />
  ) : null);

  return (
    <div className={cn('flex flex-col gap-4 w-full p-6', className)}>
      {/* 1. 页面头部区域（标题 + 副标题 + 操作栏插槽） */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">{title}</h1>
          {description && (
            <p className="text-sm text-muted-foreground mt-1 leading-normal">{description}</p>
          )}
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {headerActions}
          {/* 操作栏插槽 */}
          <PageActionBarSlot pageId={`${pageId}-actions`} />
        </div>
      </div>

      {/* 2. 查询过滤栏区域 */}
      {renderedFilterBar && <div className="w-full">{renderedFilterBar}</div>}

      {/* 3. 数据表格正文 */}
      <DataTable<T>
        columns={mergedColumns}
        data={data}
        loading={loading}
        rowKey={rowKey}
        selectedKeys={selectedKeys}
        onSelectChange={handleSelectChange}
        sortBy={sortBy}
        sortOrder={sortOrder}
        onSortChange={onSortChange}
        emptyText={emptyText}
      />

      {/* 4. 底部分页控制栏 */}
      {effectivePagination && (
        <PaginationBar
          current={effectivePagination.current}
          pageSize={effectivePagination.pageSize}
          total={effectivePagination.total}
          onChange={effectivePagination.onChange}
          loading={loading}
        />
      )}

      {/* 5. 批量操作浮动栏（在已选 > 0 时弹出） */}
      <BulkActionSlot
        pageId={pageId}
        selectedKeys={selectedKeys}
        selectedRows={selectedRows}
        onClearSelection={handleClearSelection}
      >
        {bulkActions}
      </BulkActionSlot>
    </div>
  );
}
