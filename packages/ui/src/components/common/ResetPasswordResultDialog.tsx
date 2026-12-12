import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, Check, KeyRound, Loader2, ShieldAlert } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog.js';
import { Button } from '../ui/button.js';
import { Alert, AlertDescription } from '../ui/alert.js';
import { ModalAlert } from './ModalAlert.js';

export interface ResetPasswordResultDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  targetLabel: string;
  onConfirm: () => Promise<{ temporaryPassword: string }>;
}

/**
 * Shared two-step dialog to confirm an administrative password reset and display
 * the generated one-time temporary password once.
 */
export function ResetPasswordResultDialog({
  open,
  onOpenChange,
  targetLabel,
  onConfirm,
}: ResetPasswordResultDialogProps) {
  const { t } = useTranslation();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [temporaryPassword, setTemporaryPassword] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const handleOpenChange = (next: boolean) => {
    if (submitting) return;
    if (!next) {
      setError(null);
      setTemporaryPassword(null);
      setCopied(false);
    }
    onOpenChange(next);
  };

  const handleConfirm = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const res = await onConfirm();
      setTemporaryPassword(res.temporaryPassword);
    } catch (err: any) {
      setError(err?.message || t('ui:membersMgmt.resetPasswordFailed', '重置密码失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async () => {
    if (!temporaryPassword) return;
    try {
      await navigator.clipboard.writeText(temporaryPassword);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError(t('ui:common.copyFailed', '复制失败，请手动复制'));
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-primary" />
            <span>{t('ui:membersMgmt.resetPasswordTitle', '重置登录密码')}</span>
          </DialogTitle>
          <DialogDescription>
            {temporaryPassword
              ? t('ui:membersMgmt.resetPasswordDoneDesc', '已生成一次性临时密码，请立即复制并安全转交本人。关闭弹窗后将无法再次查看。')
              : t('ui:membersMgmt.resetPasswordConfirmDesc', {
                  target: targetLabel,
                  defaultValue: `确定为「${targetLabel}」重置密码吗？系统将立即踢出其所有在线会话，并在下次登录时强制要求修改密码。`,
                })}
          </DialogDescription>
        </DialogHeader>

        <ModalAlert message={error} onClose={() => setError(null)} />

        {temporaryPassword ? (
          <div className="space-y-3 py-2">
            <Alert>
              <ShieldAlert className="h-4 w-4" />
              <AlertDescription className="text-xs leading-relaxed">
                {t('ui:membersMgmt.resetPasswordOnceWarning', '此临时密码仅展示一次，且不会记录在审计日志中。')}
              </AlertDescription>
            </Alert>
            <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/50 px-3 py-2.5">
              <code className="font-mono text-base font-semibold tracking-wider select-all">
                {temporaryPassword}
              </code>
              <Button type="button" variant="outline" size="sm" onClick={handleCopy} className="shrink-0 gap-1.5">
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? t('ui:common.copied', '已复制') : t('ui:common.copy', '复制')}</span>
              </Button>
            </div>
          </div>
        ) : null}

        <DialogFooter>
          {temporaryPassword ? (
            <Button type="button" onClick={() => handleOpenChange(false)}>
              {t('common:done', '完成')}
            </Button>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={() => handleOpenChange(false)} disabled={submitting}>
                {t('common:cancel', '取消')}
              </Button>
              <Button type="button" variant="destructive" onClick={handleConfirm} disabled={submitting}>
                {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {t('ui:membersMgmt.confirmResetPassword', '确认重置并踢下线')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
