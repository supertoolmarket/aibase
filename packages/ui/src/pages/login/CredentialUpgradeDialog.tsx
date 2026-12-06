import React from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '../../components/ui/dialog.js';
import { Button } from '../../components/ui/button.js';
import { Input } from '../../components/ui/input.js';
import { Label } from '../../components/ui/label.js';
import { ModalAlert } from '../../components/common/ModalAlert.js';
import { useModalForm } from '../../hooks/use-modal-form.js';
import { apiPost, setAccessToken } from '../../http/client.js';
import { ShieldAlert, Loader2 } from 'lucide-react';

export interface CredentialUpgradeDialogProps {
  open: boolean;
  tenantId: string | null;
  onOpenChange?: (open: boolean) => void;
  onCancel?: () => void;
  onSuccess: () => void | Promise<void>;
}

export function CredentialUpgradeDialog({
  open,
  tenantId,
  onOpenChange,
  onCancel,
  onSuccess,
}: CredentialUpgradeDialogProps) {
  const {
    values,
    submitting,
    error,
    clearError,
    handleChange,
    handleSubmit,
    reset,
  } = useModalForm({
    initialValues: {
      currentPassword: '',
      newPassword: '',
    },
    onSubmit: async (formValues) => {
      if (!tenantId) throw new Error('未指定目标企业租户');
      if (!formValues.currentPassword) throw new Error('请输入当前密码以进行安全核验');

      const res = await apiPost<any>('/auth/verify-credential-upgrade', {
        tenantId,
        currentPassword: formValues.currentPassword,
        newPassword: formValues.newPassword || undefined,
      });

      if (res?.accountToken) {
        setAccessToken(res.accountToken);
      }
    },
    onSuccess: async () => {
      // 成功路径：等待目标租户准入完成，全过程保持 submitting 提交锁定；若目标准入失败抛错，由表单捕获并内聚展示
      await onSuccess();
      reset();
    },
  });

  const handleOpenChange = (nextOpen: boolean) => {
    onOpenChange?.(nextOpen);
    onCancel?.();
  };

  React.useEffect(() => {
    if (open) {
      reset({ currentPassword: '', newPassword: '' });
    }
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base text-amber-600 dark:text-amber-400">
            <ShieldAlert className="h-5 w-5" />
            <span>企业凭据安全合规核验</span>
          </DialogTitle>
        </DialogHeader>

        {/* 系统铁律 4：弹窗内部内聚展示 ModalAlert */}
        <ModalAlert message={error} onClose={clearError} />

        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          <p className="text-xs text-muted-foreground leading-relaxed">
            目标企业启用了更高的安全基准策略。请输入当前密码进行合规核验；若当前密码未达标，请同时输入符合复杂度要求的新密码完成凭据升级。
          </p>

          <div className="space-y-1.5">
            <Label htmlFor="currentPassword">当前账号密码 *</Label>
            <Input
              id="currentPassword"
              name="currentPassword"
              type="password"
              placeholder="请输入当前登录密码"
              value={values.currentPassword}
              onChange={handleChange}
              disabled={submitting}
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="newPassword">升级新密码（仅在当前密码未达标时填写）</Label>
            <Input
              id="newPassword"
              name="newPassword"
              type="password"
              placeholder="至少 8 位，包含英文字母与数字"
              value={values.newPassword}
              onChange={handleChange}
              disabled={submitting}
            />
          </div>

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => handleOpenChange(false)}
            >
              取消
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  核验中...
                </>
              ) : (
                '合规核验并升级'
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
