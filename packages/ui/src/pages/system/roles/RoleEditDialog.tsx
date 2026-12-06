import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '../../../components/ui/dialog.js';
import { Button } from '../../../components/ui/button.js';
import { Input } from '../../../components/ui/input.js';
import { Label } from '../../../components/ui/label.js';
import { ModalAlert } from '../../../components/common/ModalAlert.js';
import { useModalForm } from '../../../hooks/use-modal-form.js';
import { apiPost, apiPut } from '../../../http/client.js';
import { Loader2, ShieldCheck } from 'lucide-react';

export interface RoleEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role?: any;
  onSuccess: () => void;
}

export function RoleEditDialog({
  open,
  onOpenChange,
  role,
  onSuccess,
}: RoleEditDialogProps) {
  const { t } = useTranslation();
  const isEdit = !!role?.id;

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
      name: role?.name || '',
      code: role?.code || '',
      description: role?.description || '',
      dataScope: role?.dataScope || 'all',
    },
    onSubmit: async (formValues) => {
      if (isEdit) {
        await apiPut(`/roles/${role.id}`, {
          name: formValues.name,
          description: formValues.description,
          dataScope: formValues.dataScope,
        });
      } else {
        await apiPost('/roles', {
          name: formValues.name,
          code: formValues.code,
          description: formValues.description,
          dataScope: formValues.dataScope,
        });
      }
    },
    onSuccess: () => {
      onOpenChange(false);
      reset();
      onSuccess();
    },
  });

  useEffect(() => {
    if (open) {
      reset({
        name: role?.name || '',
        code: role?.code || '',
        description: role?.description || '',
        dataScope: role?.dataScope || 'all',
      });
    }
  }, [open, role]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-primary" />
            <span>{isEdit ? t('ui:rolesMgmt.editTitle', '编辑角色') : t('ui:rolesMgmt.createTitle', '新建角色')}</span>
          </DialogTitle>
        </DialogHeader>

        {/* 系统铁律 4：弹窗内聚 Alert 呈现 */}
        <ModalAlert message={error} onClose={clearError} />

        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="name">{t('ui:rolesMgmt.fieldNameRequired', '角色名称 *')}</Label>
            <Input
              id="name"
              name="name"
              placeholder={t('ui:rolesMgmt.placeholderName', '如：财务主管')}
              value={values.name}
              onChange={handleChange}
              disabled={submitting}
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="code">{t('ui:rolesMgmt.fieldCodeRequired', '角色编码 *')}</Label>
            <Input
              id="code"
              name="code"
              placeholder={t('ui:rolesMgmt.placeholderCode', '如：finance_manager (英文小写字母/下划线)')}
              value={values.code}
              onChange={handleChange}
              disabled={isEdit || submitting}
              required
            />
            {isEdit && (
              <p className="text-xs text-muted-foreground">{t('ui:rolesMgmt.codeImmutableHint', '角色创建后编码不可修改。')}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="description">{t('ui:rolesMgmt.fieldDescription', '描述说明')}</Label>
            <Input
              id="description"
              name="description"
              placeholder={t('ui:rolesMgmt.placeholderDescription', '请输入角色的职责与职能说明')}
              value={values.description}
              onChange={handleChange}
              disabled={submitting}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="dataScope">{t('ui:rolesMgmt.fieldDataScope', '数据权限范围')}</Label>
            <select
              id="dataScope"
              name="dataScope"
              value={values.dataScope}
              onChange={(e) => handleChange(e as any)}
              disabled={submitting}
              data-testid="role-data-scope-select"
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <option value="all">{t('ui:rolesMgmt.scopeOptionAll', '全部数据（全租户）')}</option>
              <option value="dept_and_sub">{t('ui:rolesMgmt.scopeOptionDeptAndSub', '本部门及子部门数据')}</option>
              <option value="dept">{t('ui:rolesMgmt.scopeOptionDept', '本部门数据')}</option>
              <option value="self">{t('ui:rolesMgmt.scopeOptionSelf', '仅本人数据')}</option>
              <option value="custom">{t('ui:rolesMgmt.scopeOptionCustom', '自定义范围')}</option>
            </select>
            <p className="text-xs text-muted-foreground">
              {t('ui:rolesMgmt.dataScopeHint', '多角色叠加时自动取最宽范围；未启用组织插件时部门范围安全回退为仅本人。')}
            </p>
          </div>

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {t('ui:rolesMgmt.cancel', '取消')}
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t('ui:rolesMgmt.saving', '保存中...')}
                </>
              ) : isEdit ? (
                t('ui:rolesMgmt.saveEdit', '保存修改')
              ) : (
                t('ui:rolesMgmt.createNow', '立即创建')
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
