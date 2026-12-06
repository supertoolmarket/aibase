import React from 'react';
import { Construction, Sparkles } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../../components/ui/card.js';
import { Badge } from '../../components/ui/badge.js';
import { PageActionBarSlot } from '../../framework/slots/PageActionBarSlot.js';
import { PageBlockSlot } from '../../framework/slots/PageBlockSlot.js';

export interface PlaceholderViewProps {
  title?: string;
  description?: string;
  moduleCode?: string;
}

export function PlaceholderView({
  title = '模块加载中',
  description = '该模块已在规划蓝图中，即将在 M2-04 交付标准卡片与数据表容器。',
  moduleCode,
}: PlaceholderViewProps = {}) {
  const pageId = moduleCode || 'placeholder';

  return (
    <div
      data-testid="placeholder-view"
      className="p-6 max-w-5xl mx-auto space-y-6"
    >
      <div className="flex items-center justify-between pb-2 border-b border-border/60">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <span>{title}</span>
            <Badge variant="outline" className="text-xs font-normal">
              规划中
            </Badge>
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            系统管理微内核基础视图
          </p>
        </div>
        <div className="flex items-center gap-2">
          <PageActionBarSlot pageId={pageId} />
        </div>
      </div>

      <PageBlockSlot pageId={pageId} />

      <Card className="border-dashed border-2 border-border/80 bg-muted/20">
        <CardHeader className="flex flex-col items-center text-center pb-2">
          <div className="size-12 rounded-full bg-primary/10 text-primary flex items-center justify-center mb-2">
            <Construction className="size-6" />
          </div>
          <CardTitle className="text-lg font-semibold text-foreground">
            模块开发中
          </CardTitle>
          <CardDescription className="max-w-md text-xs text-muted-foreground mt-1">
            {description}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex justify-center pb-6">
          <div className="flex items-center gap-2 text-xs text-muted-foreground bg-background px-3 py-1.5 rounded-full border border-border">
            <Sparkles className="size-3.5 text-primary" />
            <span>M2-04 将接入声明式插槽引擎与数据表扩展</span>
            {moduleCode && <span className="font-mono text-[10px]">({moduleCode})</span>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
