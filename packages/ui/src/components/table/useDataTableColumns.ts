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
  /** 相对拓扑定位锚点：排在指定列之前 */
  before?: string;
  /** 相对拓扑定位锚点：排在指定列之后 */
  after?: string;
  /** 是否由插件注入 */
  isPlugin?: boolean;
}

/**
 * 列插槽拓扑合并算法
 * 落实首尾保护铁律（复选列恒为首，操作列恒为尾）、缺失锚点安全追加于全部普通列之后、操作列之前。
 * 保证无论插件加载是正序还是逆序，均能输出唯一且确定的列序列。
 */
export function mergeDataTableColumns<T = any>(
  defaultColumns: DataTableColumn<T>[],
  pluginColumns: DataTableColumn<T>[] = [],
): DataTableColumn<T>[] {
  if (!pluginColumns || pluginColumns.length === 0) {
    return [...defaultColumns];
  }

  // 1. 识别并提取首列（selection）与尾列（actions）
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

  // 2. 准备普通数据列工作池（初始包含宿主中间列）
  const resultCols: DataTableColumn<T>[] = [...middleHostCols];

  // 辅助函数：根据列 ID 获取当前在 resultCols 中的索引
  const getIndex = (id: string) => resultCols.findIndex((c) => c.id === id);

  // 3. 将插件列按照依赖关系拆分：直接有锚点的插件列 vs 依赖缺失锚点的插件列
  // 为了保证跨声明顺序的绝对稳定性，先对插件列按 id 进行确定性基础排序，消除注册物理先后顺序的影响
  const sortedPluginCols = [...pluginColumns].sort((a, b) => a.id.localeCompare(b.id));

  const pendingCols: DataTableColumn<T>[] = [];

  for (const pCol of sortedPluginCols as any[]) {
    // 兼容 position: { targetColumnId, order } 与直接 before / after 锚点声明
    let beforeTarget =
      pCol.before ||
      (pCol.position?.order === 'before' ? pCol.position.targetColumnId : undefined);
    let afterTarget =
      pCol.after ||
      (pCol.position?.order === 'after' ? pCol.position.targetColumnId : undefined);

    // 适配 slots.ts 中声明的 component 属性至 DataTable 支持的 cell 渲染函数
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

    // 首尾硬保护规范化：若声明 before: 'selection' 则规范化排在首位普通列；若声明 after: 'actions' 则规范化排在末位普通列
    if (beforeTarget === 'selection') {
      beforeTarget = undefined;
      // 插入在普通列最前面
      resultCols.unshift(col);
      continue;
    }

    if (afterTarget === 'actions') {
      afterTarget = undefined;
      // 插入在普通列最后面
      resultCols.push(col);
      continue;
    }

    // 尝试插入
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

    // 锚点尚未就绪或依赖缺失锚点，暂存至待处理队列
    pendingCols.push(col);
  }

  // 4. 对待处理队列尝试多轮解析（处理插件列相互依赖的情况）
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

  // 5. 缺失锚点降级：剩余无法解析锚点的列，安全保序追加于全部普通数据列之后、操作列之前
  for (const col of remaining) {
    resultCols.push(col);
  }

  // 6. 首尾重组：将首列（selection）置于最前，操作列（actions）置于最后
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

/**
 * 数据表格列 Hook
 * 支持以下调用模式：
 * 1. useDataTableColumns(defaultColumns, pluginColumns) -> 纯拓扑合并两组列
 * 2. useDataTableColumns(pageId, defaultColumns) -> 自动从注册中心读取 pageId 对应的插件列并与默认列拓扑合并
 * 3. useDataTableColumns(pageId) -> 仅从注册中心读取该 pageId 的扩展列数组
 */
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
