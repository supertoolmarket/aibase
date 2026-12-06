import React from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldAlert, ArrowLeft, KeyRound } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../../components/ui/card.js';
import { Button } from '../../components/ui/button.js';
import { spaNavigate } from '../../router/spaNavigate.js';

export interface ForbiddenViewProps {
  onBackToWorkbench?: () => void;
  onGoToSecurity?: () => void;
  sudoRequired?: boolean;
  disabledReason?: string;
  requiredPermissions?: string[];
}

export function ForbiddenView({
  onBackToWorkbench,
  onGoToSecurity,
  sudoRequired,
  disabledReason,
  requiredPermissions = [],
}: ForbiddenViewProps = {}) {
  const { t } = useTranslation();

  const showSudoGuide = Boolean(sudoRequired);

  const handleGoSecurity = () => {
    if (onGoToSecurity) {
      onGoToSecurity();
    } else {
      spaNavigate('/security');
    }
  };

  return (
    <div
      data-testid="forbidden-view"
      className="flex flex-1 items-center justify-center p-6 min-h-[400px]"
    >
      <Card className="w-full max-w-md border-amber-500/30 bg-card shadow-lg text-center">
        <CardHeader className="flex flex-col items-center pb-2">
          <div className="size-14 rounded-full bg-amber-500/10 text-amber-600 flex items-center justify-center mb-3">
            <ShieldAlert className="size-8" />
          </div>
          <CardTitle className="text-xl font-bold tracking-tight text-foreground">
            {disabledReason
              ? t('ui:forbidden.moduleDisabledTitle', '功能模块已停用')
              : showSudoGuide
                ? t('ui:forbidden.sudoTitle', '跨租户安全隔离：需要 Sudo 提权')
                : t('ui:forbidden.title', '403 访问受限')}
          </CardTitle>
          <CardDescription className="text-sm text-muted-foreground mt-1">
            {disabledReason
              ? disabledReason
              : showSudoGuide
                ? t(
                    'ui:forbidden.sudoDesc',
                    '当前处于非系统业务租户，查看或操作该租户数据前，请先在「安全中心」申请 Sudo 临时提权并获批。',
                  )
                : t('ui:forbidden.desc', '暂无该模块访问权限')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 pt-2">
          {requiredPermissions.length > 0 && (
            <div className="p-2 rounded bg-muted/60 text-[11px] font-mono text-muted-foreground">
              {t('ui:shell.requiredPermissions', '所需权限')}：{requiredPermissions.join(', ')}
            </div>
          )}
          <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-2">
            {showSudoGuide && (
              <Button
                onClick={handleGoSecurity}
                data-testid="go-to-security-sudo-btn"
                className="w-full sm:w-auto gap-2 bg-amber-600 hover:bg-amber-700 text-white cursor-pointer"
              >
                <KeyRound className="size-4" />
                <span>{t('ui:forbidden.goToSudo', '前往安全中心申请 Sudo 提权')}</span>
              </Button>
            )}
            <Button
              variant={showSudoGuide ? 'outline' : 'default'}
              onClick={onBackToWorkbench}
              data-testid="back-to-workbench-btn"
              className="w-full sm:w-auto gap-2 cursor-pointer"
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
