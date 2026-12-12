import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, RefreshCw, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiGet } from '../../http/client.js';
import { UI_RUNTIME_VERSION } from '../../runtime-version.generated.js';
import { Button } from '../ui/button.js';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog.js';

export interface AboutAibaseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface ServerRuntimeVersion {
  package?: string;
  version?: string;
}

export function AboutAibaseDialog({ open, onOpenChange }: AboutAibaseDialogProps) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [serverVersion, setServerVersion] = useState<string | null>(null);
  const [fetchError, setFetchError] = useState(false);

  const frontendVersion = UI_RUNTIME_VERSION;

  const loadServerVersion = useCallback(async () => {
    setLoading(true);
    setFetchError(false);
    try {
      const res = await apiGet<ServerRuntimeVersion>('/auth/runtime-version', undefined, {
        headers: { 'Cache-Control': 'no-cache' },
      });
      const data = (res as any)?.data ?? res;
      const ver = typeof data?.version === 'string' && data.version.trim() ? data.version.trim() : null;
      setServerVersion(ver);
      if (!ver) setFetchError(true);
    } catch {
      setServerVersion(null);
      setFetchError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void loadServerVersion();
    } else if (typeof document !== 'undefined' && document.body.style.pointerEvents === 'none') {
      document.body.style.pointerEvents = '';
    }
    return () => {
      if (typeof document !== 'undefined' && document.body.style.pointerEvents === 'none') {
        document.body.style.pointerEvents = '';
      }
    };
  }, [open, loadServerVersion]);

  const isMatched = Boolean(serverVersion && serverVersion === frontendVersion);
  const isMismatched = Boolean(serverVersion && serverVersion !== frontendVersion);

  const displayMainVersion = isMatched
    ? `v${serverVersion}`
    : `v${frontendVersion}`;

  const statusText = loading
    ? t('ui:about.checking', '正在核对…')
    : fetchError || !serverVersion
      ? t('ui:about.unconfirmed', '未能确认')
      : isMatched
        ? t('ui:about.matched', '前后端版本一致')
        : t('ui:about.mismatched', '前后端版本不一致，请刷新或联系管理员');

  const handleCopy = async () => {
    const lines = [
      `AIBase ${displayMainVersion}`,
      `Frontend: v${frontendVersion}`,
      `Server: ${serverVersion ? `v${serverVersion}` : 'unconfirmed'}`,
      `Status: ${statusText}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      toast.success(t('ui:about.copied', '版本信息已复制'));
    } catch {
      toast.error(t('ui:about.copyFailed', '复制失败'));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-base">
            {t('ui:about.title', '关于 AIBase')}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-3 py-1 text-sm">
          <div className="flex items-center justify-between border-b pb-2">
            <span className="text-muted-foreground">{t('ui:about.currentVersion', '当前版本')}</span>
            <span className="font-mono font-semibold">{displayMainVersion}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">{t('ui:about.frontend', '前端')}</span>
            <span className="font-mono">v{frontendVersion}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">{t('ui:about.server', '服务端')}</span>
            <span className="font-mono">
              {loading ? '…' : serverVersion ? `v${serverVersion}` : t('ui:about.unconfirmed', '未能确认')}
            </span>
          </div>
          <div className="flex items-start justify-between gap-2 pt-1">
            <span className="shrink-0 text-muted-foreground">{t('ui:about.status', '状态')}</span>
            <span
              className={`flex items-center gap-1 text-right text-xs ${
                isMismatched || fetchError
                  ? 'text-amber-600 dark:text-amber-400'
                  : isMatched
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-muted-foreground'
              }`}
            >
              {isMatched && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
              {(isMismatched || fetchError) && <AlertTriangle className="h-3.5 w-3.5 shrink-0" />}
              <span>{statusText}</span>
            </span>
          </div>
        </div>

        <DialogFooter className="flex-row justify-end gap-2">
          {fetchError && (
            <Button variant="outline" size="sm" onClick={() => void loadServerVersion()} disabled={loading}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              {t('ui:common.retry', '重试')}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => void handleCopy()}>
            <Copy className="mr-1.5 h-3.5 w-3.5" />
            {t('ui:about.copyInfo', '复制信息')}
          </Button>
          <Button size="sm" onClick={() => onOpenChange(false)}>
            {t('ui:common.close', '关闭')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
