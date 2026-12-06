import { useMemo, createElement } from 'react';
import {
  useExtensionRegistry,
  useExtensionDataTableColumns,
} from '../../framework/extensions/ExtensionContext.js';

export interface DataTableColumn<T = any> {
  id: string;
  header: React.ReactNode | ((props: { column: DataTableColumn<T> }) => React.ReactNode);
  accessorKey?: keyof T | string;
  cell?: (props: { row: T; value: any; column: DataTableColumn<T>; index: number }) => React.ReactNode;
  sortable?: boolean;
  width?: string | number;
  className?: string;
  align?: 'left' | 'center' | 'right';
  before?: string;
  after?: string;
  isPlugin?: boolean;
}

export function mergeDataTableColumns<T = any>(
  defaultColumns: DataTableColumn<T>[],
  pluginColumns: DataTableColumn<T>[] = [],
): DataTableColumn<T>[] {
  if (!pluginColumns || pluginColumns.length === 0) {
    return [...defaultColumns];
  }

  let selectionCol: DataTableColumn<T> | undefined;
  let actionsCol: DataTableColumn<T> | undefined;
  const middleHostCols: DataTableColumn<T>[] = [];

  for (const col of defaultColumns) {
    if (col.id === 'selection') {
      selectionCol = col;
    } else if (col.id === 'actions') {
      actionsCol = col;
    } else {
      middleHostCols.push(col);
    }
  }

  const resultCols: DataTableColumn<T>[] = [...middleHostCols];

  const getIndex = (id: string) => resultCols.findIndex((c) => c.id === id);

  const sortedPluginCols = [...pluginColumns].sort((a, b) => a.id.localeCompare(b.id));

  const pendingCols: DataTableColumn<T>[] = [];

  for (const pCol of sortedPluginCols as any[]) {
    let beforeTarget =
      pCol.before ||
      (pCol.position?.order === 'before' ? pCol.position.targetColumnId : undefined);
    let afterTarget =
      pCol.after ||
      (pCol.position?.order === 'after' ? pCol.position.targetColumnId : undefined);

    const cellRenderer =
      pCol.cell ||
      (pCol.component
        ? (props: any) =>
            createElement(pCol.component, {
              row: props.row,
              value: props.value,
              column: props.column,
              index: props.index,
            })
        : undefined);

    const col: DataTableColumn<T> = {
      ...pCol,
      before: beforeTarget,
      after: afterTarget,
      cell: cellRenderer,
      isPlugin: true,
    };

    if (beforeTarget === 'selection') {
      beforeTarget = undefined;
      resultCols.unshift(col);
      continue;
    }

    if (afterTarget === 'actions') {
      afterTarget = undefined;
      resultCols.push(col);
      continue;
    }

    if (beforeTarget) {
      const idx = getIndex(beforeTarget);
      if (idx !== -1) {
        resultCols.splice(idx, 0, col);
        continue;
      }
    }

    if (afterTarget) {
      const idx = getIndex(afterTarget);
      if (idx !== -1) {
        resultCols.splice(idx + 1, 0, col);
        continue;
      }
    }

    pendingCols.push(col);
  }

  let progressed = true;
  let remaining = pendingCols;

  while (progressed && remaining.length > 0) {
    progressed = false;
    const nextRemaining: DataTableColumn<T>[] = [];

    for (const col of remaining) {
      let placed = false;
      if (col.before) {
        const idx = getIndex(col.before);
        if (idx !== -1) {
          resultCols.splice(idx, 0, col);
          progressed = true;
          placed = true;
        }
      } else if (col.after) {
        const idx = getIndex(col.after);
        if (idx !== -1) {
          resultCols.splice(idx + 1, 0, col);
          progressed = true;
          placed = true;
        }
      }

      if (!placed) {
        nextRemaining.push(col);
      }
    }
    remaining = nextRemaining;
  }

  for (const col of remaining) {
    resultCols.push(col);
  }

  const finalCols: DataTableColumn<T>[] = [];
  if (selectionCol) {
    finalCols.push(selectionCol);
  }
  finalCols.push(...resultCols);
  if (actionsCol) {
    finalCols.push(actionsCol);
  }

  return finalCols;
}

export function useDataTableColumns<T = any>(
  firstArg: DataTableColumn<T>[] | string,
  secondArg?: DataTableColumn<T>[],
): any {
  const isPageId = typeof firstArg === 'string';
  const pageId = isPageId ? (firstArg as string) : '';
  const extensionCols = useExtensionDataTableColumns(pageId);

  if (isPageId) {
    const defaultCols = secondArg;
    return useMemo(() => {
      if (!defaultCols) {
        return extensionCols;
      }
      return mergeDataTableColumns(defaultCols, extensionCols);
    }, [defaultCols, extensionCols]);
  }

  const defaultColumns = firstArg as DataTableColumn<T>[];
  const pluginColumns = secondArg ?? [];

  return useMemo(() => {
    return mergeDataTableColumns(defaultColumns, pluginColumns);
  }, [defaultColumns, pluginColumns]);
}
