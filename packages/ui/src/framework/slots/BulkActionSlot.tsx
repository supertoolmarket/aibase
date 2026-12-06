import * as React from 'react';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { Button } from '../../components/ui/button.js';

export interface BulkActionSlotProps {
  pageId: string;
  selectedKeys: (string | number)[];
  selectedRows: any[];
  onClearSelection?: () => void;
  children?: React.ReactNode;
  className?: string;
}

/**
 * 批量操作浮动插槽栏组件
 * 在数据表格未勾选任何数据时隐匿；勾选 1 项或多项数据时平滑弹出，提供批量操作入口与清空选择按钮。
 */
export const BulkActionSlot: React.FC<BulkActionSlotProps> = ({
  pageId: _pageId,
  selectedKeys,
  selectedRows: _selectedRows,
  onClearSelection,
  children,
  className,
}) => {
  if (!selectedKeys || selectedKeys.length === 0) {
    return null;
  }

  return (
    <div
      className={cn(
        'fixed bottom-6 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 px-4 py-2.5 rounded-full border bg-background/95 text-foreground backdrop-blur-md shadow-lg transition-all duration-200 animate-in fade-in-50 slide-in-from-bottom-5',
        className,
      )}
    >
      <div className="flex items-center gap-1.5 text-xs font-medium pl-1">
        <span className="inline-block h-2 w-2 rounded-full bg-primary" />
        <span>已选中</span>
        <span className="font-semibold text-primary">{selectedKeys.length}</span>
        <span>项</span>
      </div>

      <div className="h-4 w-px bg-border my-auto mx-1" />

      {/* 批量操作按钮区域 */}
      <div className="flex items-center gap-2">
        {children}
      </div>

      {onClearSelection && (
        <>
          <div className="h-4 w-px bg-border my-auto mx-1" />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClearSelection}
            className="h-7 w-7 p-0 rounded-full text-muted-foreground hover:text-foreground"
            title="取消选择"
            aria-label="取消选择"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </>
      )}
    </div>
  );
};
