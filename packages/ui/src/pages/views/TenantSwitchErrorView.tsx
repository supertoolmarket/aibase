import React from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, RotateCcw, Building2 } from 'lucide-react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '../../components/ui/card.js';
import { Button } from '../../components/ui/button.js';
import { Alert, AlertDescription } from '../../components/ui/alert.js';

export interface TenantSwitchErrorViewProps {
  errorMessage?: string;
  targetTenantId?: string | null;
  onRetry?: () => void | Promise<void>;
  onReselectTenant?: () => void;
  isRetrying?: boolean;
}

export function TenantSwitchErrorView({
  errorMessage = '切换租户时发生网络异常或服务端错误，请重试或切换其他企业空间。',
  targetTenantId,
  onRetry,
  onReselectTenant,
  isRetrying = false,
}: TenantSwitchErrorViewProps = {}) {
  const { t } = useTranslation();

  return (
    <div
      data-testid="tenant-switch-error-view"
      className="flex flex-1 items-center justify-center p-6 min-h-[400px]"
    >
      <Card className="w-full max-w-lg border-destructive/40 bg-card shadow-lg">
        <CardHeader className="text-center pb-2">
          <div className="mx-auto size-12 rounded-full bg-destructive/10 text-destructive flex items-center justify-center mb-3">
            <AlertCircle className="size-7" />
          </div>
          <CardTitle className="text-lg font-bold text-foreground">
            {t('ui:shell.switchFailed', '租户切换失败')}
          </CardTitle>
          <CardDescription className="text-xs text-muted-foreground mt-1">
            {t('ui:shell.switchFailedDesc', '当前处于安全隔离阻断状态，已暂停加载原租户业务数据')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 pt-2">
          <Alert variant="destructive" className="text-xs">
            <AlertDescription className="break-all font-mono text-xs">
              {errorMessage}
            </AlertDescription>
          </Alert>
          {targetTenantId && (
            <p className="text-xs text-muted-foreground text-center">
              {t('ui:shell.targetTenant', '目标租户标识')}：<span className="font-mono text-foreground">{targetTenantId}</span>
            </p>
          )}
        </CardContent>
        <CardFooter className="flex flex-col sm:flex-row gap-3 justify-center pt-2">
          <Button
            variant="default"
            disabled={isRetrying}
            onClick={onRetry}
            data-testid="retry-switch-tenant-btn"
            className="w-full sm:w-auto gap-2"
          >
            <RotateCcw className={`size-4 ${isRetrying ? 'animate-spin' : ''}`} />
            <span>{t('ui:shell.retrySwitch', '重试切换')}</span>
          </Button>
          <Button
            variant="outline"
            onClick={onReselectTenant}
            data-testid="reselect-tenant-btn"
            className="w-full sm:w-auto gap-2"
          >
            <Building2 className="size-4" />
            <span>{t('ui:shell.reselectTenant', '重新选择租户')}</span>
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}
