import React from 'react';
import { useTranslation } from 'react-i18next';
import { Compass, ArrowLeft } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../../components/ui/card.js';
import { Button } from '../../components/ui/button.js';

export interface NotFoundViewProps {
  onBackToWorkbench?: () => void;
  path?: string;
}

export function NotFoundView({
  onBackToWorkbench,
  path,
}: NotFoundViewProps = {}) {
  const { t } = useTranslation();

  return (
    <div
      data-testid="not-found-view"
      className="flex flex-1 items-center justify-center p-6 min-h-[400px]"
    >
      <Card className="w-full max-w-md border-border bg-card shadow-lg text-center">
        <CardHeader className="flex flex-col items-center pb-2">
          <div className="size-14 rounded-full bg-primary/10 text-primary flex items-center justify-center mb-3">
            <Compass className="size-8" />
          </div>
          <CardTitle className="text-xl font-bold tracking-tight text-foreground">
            404 {t('ui:notFound', '页面未找到')}
          </CardTitle>
          <CardDescription className="text-sm text-muted-foreground mt-1">
            {t('ui:shell.notFoundDesc', '您访问的路由路径不存在或已被移除')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 pt-2">
          {path && (
            <div className="p-2 rounded bg-muted/60 text-xs font-mono text-muted-foreground break-all">
              路径：{path}
            </div>
          )}
          <div className="pt-2">
            <Button
              onClick={onBackToWorkbench}
              data-testid="back-to-workbench-btn"
              className="w-full sm:w-auto gap-2"
            >
              <ArrowLeft className="size-4" />
              <span>{t('ui:forbidden.backToHome', '返回工作台')}</span>
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
