import * as React from 'react';
import { ArrowLeft } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { Button } from '../ui/button.js';
import { Card, CardContent } from '../ui/card.js';
import { PageActionBarSlot } from '../../framework/slots/PageActionBarSlot.js';
import { PageBlockSlot } from '../../framework/slots/PageBlockSlot.js';

export interface DetailDescriptionItem {
  label: React.ReactNode;
  value: React.ReactNode;
  span?: number;
}

export interface DetailPageProps {
  /** 页面/详情插槽唯一编码，如 'member-detail' */
  pageId: string;
  /** 顶层主实体全局唯一标识，驱动插槽自愈（Context Healing） */
  entityId: string | number;
  /** 主实体业务数据对象 */
  entityData: Record<string, any>;
  /** 实体主标题（通常为名称或主题） */
  title?: React.ReactNode;
  /** 实体副标题/描述编码 */
  subtitle?: React.ReactNode;
  /** 状态徽章插槽 */
  status?: React.ReactNode;
  /** 详情头部右侧自定义操作按钮 */
  headerActions?: React.ReactNode;
  /** 返回上级事件回调 */
  onBack?: () => void;
  /** 主属性键值对清单 */
  descriptions?: DetailDescriptionItem[];
  /** 属性网格列数，默认为 2 列自适应响应式网格 */
  columns?: 1 | 2 | 3 | 4;
  /** 自定义主体内容插槽 */
  children?: React.ReactNode;
  className?: string;
}

/**
 * 通用标准详情页容器组件（DetailPage）
 * 统筹集成实体导航头（EntityHeader）、主属性键值卡片、PageActionBarSlot 详情操作栏插槽
 * 以及 PageBlockSlot 扩展卡片流；显式透传顶层 entityId 确保跨实体切换时的 Context Healing 自愈。
 */
export function DetailPage({
  pageId,
  entityId,
  entityData,
  title,
  subtitle,
  status,
  headerActions,
  onBack,
  descriptions = [],
  columns = 2,
  children,
  className,
}: DetailPageProps): React.ReactElement {
  const activeStatus = status;
  const activeDescriptions = descriptions;

  const gridColsClass =
    columns === 1
      ? 'grid-cols-1'
      : columns === 3
        ? 'grid-cols-1 sm:grid-cols-3'
        : columns === 4
          ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4'
          : 'grid-cols-1 sm:grid-cols-2';

  // 构建标准上下文对象，确保包含顶层 entityId 与 id 属性
  const slotContext = React.useMemo(() => {
    return {
      entityId,
      id: entityId,
      entityData,
      ...entityData,
    };
  }, [entityId, entityData]);

  const displayTitle = title ?? entityData.name ?? entityData.title ?? String(entityId);
  const displaySubtitle = subtitle ?? entityData.code ?? entityData.account_id ?? entityData.id;

  return (
    <div className={cn('flex flex-col gap-6 w-full p-6', className)}>
      {/* 1. 实体导航头（EntityHeader） */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b">
        <div className="flex items-center gap-3">
          {onBack && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onBack}
              className="h-8 w-8 p-0 rounded-full shrink-0"
              title="返回上一级"
              aria-label="返回上一级"
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>
          )}

          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-xl font-bold tracking-tight text-foreground">{displayTitle}</h1>
              {activeStatus && <div>{activeStatus}</div>}
            </div>
            {displaySubtitle && (
              <div className="text-xs text-muted-foreground mt-0.5 font-mono">{displaySubtitle}</div>
            )}
          </div>
        </div>

        {/* 详情操作栏插槽与内联操作 */}
        <div className="flex items-center gap-2.5 shrink-0">
          {headerActions}
          <PageActionBarSlot pageId={`${pageId}-actions`} context={slotContext} />
        </div>
      </div>

      {/* 2. 主属性键值卡片描述展示 */}
      {activeDescriptions.length > 0 && (
        <Card className="shadow-xs border border-border/60">
          <CardContent className="p-4 sm:p-5">
            <div className={cn('grid gap-3.5 text-sm', gridColsClass)}>
              {activeDescriptions.map((desc, idx) => (
                <div
                  key={`desc-${idx}`}
                  style={{ gridColumn: desc.span ? `span ${desc.span}` : undefined }}
                  className="flex flex-col gap-1.5 p-3 rounded-lg bg-muted/20 border border-border/40 hover:bg-muted/30 transition-colors"
                >
                  <span className="text-xs font-medium text-muted-foreground">{desc.label}</span>
                  <div className="text-sm font-medium text-foreground break-words">
                    {desc.value !== undefined && desc.value !== null && desc.value !== ''
                      ? desc.value
                      : '-'}
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* 3. 自定义子内容（若有） */}
      {children}

      {/* 4. 业务扩展卡片流（显式透传顶层 entityId 确保自愈） */}
      <div className="w-full">
        <PageBlockSlot pageId={pageId} context={slotContext} entity={slotContext} />
      </div>
    </div>
  );
}
