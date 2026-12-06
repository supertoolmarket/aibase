import React, { useState } from 'react';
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
import { Badge } from '../../../components/ui/badge.js';
import { ModalAlert } from '../../../components/common/ModalAlert.js';
import { useModalForm } from '../../../hooks/use-modal-form.js';
import { apiPost } from '../../../http/client.js';
import { useExtensionFormFields } from '../../../framework/extensions/ExtensionContext.js';
import { Loader2, UserPlus, CheckCircle2 } from 'lucide-react';

export interface CreateMemberDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
  availableRoles?: Array<{ id: string; name: string; isSuperAdmin?: boolean }>;
}

export function CreateMemberDialog({
  open,
  onOpenChange,
  onSuccess,
  availableRoles = [],
}: CreateMemberDialogProps) {
  const { t } = useTranslation();
  const [isExisting, setIsExisting] = useState(false);
  const [checkingPhone, setCheckingPhone] = useState(false);
  const extensionFields = useExtensionFormFields('member');

  const {
    values,
    setValues,
    submitting,
    error,
    clearError,
    handleChange,
    handleSubmit,
    reset,
  } = useModalForm({
    initialValues: {
      username: '',
      email: '',
      phone: '',
      name: '',
      nickname: '',
      password: '',
      roleIds: [] as string[],
      mode: 'direct' as 'direct' | 'invite',
      extensions: {} as Record<string, any>,
    },
    onSubmit: async (formValues) => {
      const username = formValues.username.trim();
      const email = formValues.email.trim();
      const phone = formValues.phone.trim();
      if (!username && !email && !phone) {
        throw new Error(t('ui:membersMgmt.identityRequiredError', '用户名、邮箱、手机号至少填写一项'));
      }

      // 客户端扩展字段验证
      for (const f of extensionFields) {
        if (typeof f.validate === 'function') {
          const valErr = await f.validate(formValues.extensions?.[f.name]);
          if (valErr) {
            throw new Error(valErr);
          }
        }
      }

      await apiPost('/members', {
        username: username || undefined,
        email: email || undefined,
        phone: phone || undefined,
        name: formValues.name,
        nickname: formValues.nickname || undefined,
        password: isExisting ? undefined : formValues.password,
        roleIds: formValues.roleIds,
        mode: isExisting ? formValues.mode : 'direct',
        extensions: formValues.extensions,
      });
    },
    onSuccess: () => {
      onOpenChange(false);
      reset();
      setIsExisting(false);
      onSuccess();
    },
  });

  const handleIdentityBlur = async (rawVal: string) => {
    const val = rawVal.trim();
    if (!val || val.length < 3) return;
    setCheckingPhone(true);
    try {
      const res = await apiPost<{ exists: boolean; account?: { displayName?: string } }>(
        '/members/check-phone',
        { phone: val },
      );
      if (res?.exists) {
        setIsExisting(true);
        if (res.account?.displayName && !values.name) {
          setValues((prev) => ({ ...prev, name: res.account!.displayName! }));
        }
      } else {
        setIsExisting(false);
      }
    } catch {
      // Ignore check errors
    } finally {
      setCheckingPhone(false);
    }
  };

  const toggleRole = (roleId: string) => {
    clearError();
    setValues((prev) => {
      const exists = prev.roleIds.includes(roleId);
      const nextRoleIds = exists
        ? prev.roleIds.filter((id) => id !== roleId)
        : [...prev.roleIds, roleId];
      return { ...prev, roleIds: nextRoleIds };
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserPlus className="h-5 w-5 text-primary" />
            <span>{t('ui:membersMgmt.createTitle', '添加租户成员')}</span>
          </DialogTitle>
        </DialogHeader>

        {/* 系统铁律 4：弹窗内聚 Alert 呈现 */}
        <ModalAlert message={error} onClose={clearError} />

        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          {/* 独立登录标识：用户名 / 手机号 / 邮箱 */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-medium text-muted-foreground">
                {t('ui:membersMgmt.credentialsLabel', '登录凭据（用户名、邮箱、手机号至少填写一项）')}
              </Label>
              {checkingPhone && (
                <span className="text-xs text-muted-foreground flex items-center gap-1">
                  <Loader2 className="h-3 w-3 animate-spin" /> {t('ui:membersMgmt.checkingAccount', '检测账号中...')}
                </span>
              )}
              {isExisting && (
                <Badge variant="outline" className="text-xs border-green-500/30 text-green-600 bg-green-500/10">
                  <CheckCircle2 className="h-3 w-3 mr-1" /> {t('ui:membersMgmt.existingAccountBadge', '已注册平台账号')}
                </Badge>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="username">{t('ui:membersMgmt.fieldUsername', '用户名')}</Label>
                <Input
                  id="username"
                  name="username"
                  placeholder={t('ui:membersMgmt.placeholderUsername', '如：zhangsan')}
                  value={values.username}
                  onChange={handleChange}
                  onBlur={(e) => handleIdentityBlur(e.target.value)}
                  disabled={submitting}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="phone">{t('ui:membersMgmt.fieldPhone', '手机号')}</Label>
                <Input
                  id="phone"
                  name="phone"
                  placeholder={t('ui:membersMgmt.placeholderPhone', '如：13800000000')}
                  value={values.phone}
                  onChange={handleChange}
                  onBlur={(e) => handleIdentityBlur(e.target.value)}
                  disabled={submitting}
                />
              </div>
            </div>

            <div className="space-y-1">
              <Label htmlFor="email">{t('ui:membersMgmt.fieldEmail', '邮箱')}</Label>
              <Input
                id="email"
                name="email"
                type="email"
                placeholder={t('ui:membersMgmt.placeholderEmail', '如：zhangsan@company.com')}
                value={values.email}
                onChange={handleChange}
                onBlur={(e) => handleIdentityBlur(e.target.value)}
                disabled={submitting}
              />
            </div>
          </div>

          {/* 成员姓名 */}
          <div className="space-y-1.5">
            <Label htmlFor="name">{t('ui:membersMgmt.fieldNameRequired', '成员姓名 *')}</Label>
            <Input
              id="name"
              name="name"
              placeholder={t('ui:membersMgmt.placeholderName', '如：张三')}
              value={values.name}
              onChange={handleChange}
              disabled={submitting}
              required
            />
          </div>

          {/* 双轨分支 A：未注册新账号需设置初始密码 */}
          {!isExisting ? (
            <div className="space-y-1.5">
              <Label htmlFor="password">{t('ui:membersMgmt.fieldPasswordRequired', '初始登录密码 *')}</Label>
              <Input
                id="password"
                name="password"
                type="password"
                placeholder={t('ui:membersMgmt.placeholderPassword', '至少 8 位，包含字母数字')}
                value={values.password}
                onChange={handleChange}
                disabled={submitting}
                required
              />
              <p className="text-xs text-muted-foreground">{t('ui:membersMgmt.passwordHint', '新用户首次登录后将强制要求修改初始密码。')}</p>
            </div>
          ) : (
            /* 双轨分支 B：已注册账号支持直接加入或邀请确认，禁止改密码 */
            <div className="space-y-1.5 rounded-lg border border-border/60 bg-muted/30 p-3">
              <Label className="text-xs font-medium text-foreground">{t('ui:membersMgmt.joinModeLabel', '加入模式（已有账号禁止修改其全局密码）')}</Label>
              <div className="flex items-center gap-4 pt-1">
                <label className="flex items-center gap-1.5 text-sm cursor-pointer">
                  <input
                    type="radio"
                    name="mode"
                    value="direct"
                    checked={values.mode === 'direct'}
                    onChange={() => setValues((prev) => ({ ...prev, mode: 'direct' }))}
                    disabled={submitting}
                  />
                  <span>{t('ui:membersMgmt.joinModeDirect', '直接加入 (立即生效)')}</span>
                </label>
                <label className="flex items-center gap-1.5 text-sm cursor-pointer">
                  <input
                    type="radio"
                    name="mode"
                    value="invite"
                    checked={values.mode === 'invite'}
                    onChange={() => setValues((prev) => ({ ...prev, mode: 'invite' }))}
                    disabled={submitting}
                  />
                  <span>{t('ui:membersMgmt.joinModeInvite', '邀请确认 (待用户接受)')}</span>
                </label>
              </div>
            </div>
          )}

          {/* 分配角色 */}
          <div className="space-y-1.5">
            <Label>{t('ui:membersMgmt.assignRoles', '分配角色')}</Label>
            <div className="flex flex-wrap gap-2 pt-1">
              {availableRoles.map((role) => {
                const selected = values.roleIds.includes(role.id);
                return (
                  <button
                    key={role.id}
                    type="button"
                    onClick={() => toggleRole(role.id)}
                    disabled={submitting}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                      selected
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-background hover:bg-muted text-muted-foreground border-input'
                    }`}
                  >
                    <span>{role.name}</span>
                    {role.isSuperAdmin && (
                      <span className="text-[10px] opacity-75">{t('ui:membersMgmt.superAdminParen', '(超管)')}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 动态实体表单扩展字段插槽 */}
          {extensionFields.length > 0 && (
            <div className="space-y-3 pt-1 border-t border-border/50">
              {extensionFields.map((field) => {
                const CustomComp = field.component;
                return (
                  <div key={field.name} className="space-y-1.5" data-testid={`ext-field-${field.name}`}>
                    <Label htmlFor={`ext-${field.name}`}>
                      {field.label} {field.required ? '*' : ''}
                    </Label>
                    {CustomComp ? (
                      <CustomComp
                        value={values.extensions?.[field.name] ?? field.defaultValue}
                        onChange={(val: any) =>
                          setValues((prev) => ({
                            ...prev,
                            extensions: { ...prev.extensions, [field.name]: val },
                          }))
                        }
                        disabled={submitting}
                      />
                    ) : (
                      <Input
                        id={`ext-${field.name}`}
                        name={`extensions.${field.name}`}
                        type={field.type || 'text'}
                        placeholder={field.placeholder || t('ui:membersMgmt.extFieldPlaceholder', { label: field.label, defaultValue: `请输入${field.label}` })}
                        value={values.extensions?.[field.name] ?? field.defaultValue ?? ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          setValues((prev) => ({
                            ...prev,
                            extensions: { ...prev.extensions, [field.name]: val },
                          }));
                        }}
                        disabled={submitting}
                        required={field.required}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {t('ui:membersMgmt.cancel', '取消')}
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t('ui:membersMgmt.saving', '保存中...')}
                </>
              ) : isExisting && values.mode === 'invite' ? (
                t('ui:membersMgmt.sendInvite', '发送邀请')
              ) : (
                t('ui:membersMgmt.createNow', '立即创建')
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
