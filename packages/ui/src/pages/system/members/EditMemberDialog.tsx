import React, { useState, useEffect } from 'react';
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
import { apiGet, apiPut } from '../../../http/client.js';
import { useExtensionFormFields } from '../../../framework/extensions/ExtensionContext.js';
import { useFieldPermission } from '../../../hooks/use-field-permission.js';
import { useAuthStore } from '../../../stores/auth.store.js';
import { Loader2, UserCog } from 'lucide-react';

export interface EditMemberDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
  memberId: string | null;
  availableRoles?: Array<{ id: string; name: string; isSuperAdmin?: boolean }>;
}

export function EditMemberDialog({
  open,
  onOpenChange,
  onSuccess,
  memberId,
  availableRoles = [],
}: EditMemberDialogProps) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [formData, setFormData] = useState({
    identifier: '',
    username: '',
    phone: '',
    email: '',
    name: '',
    nickname: '',
    roleIds: [] as string[],
    extensions: {} as Record<string, any>,
  });

  const isSingleTenant = useAuthStore((s) => s.deploymentMode) === 'singleTenant';
  const extensionFields = useExtensionFormFields('member');
  const identifierMode = useFieldPermission('field:member:identifier');
  const nameMode = useFieldPermission('field:member:name');

  useEffect(() => {
    if (!open || !memberId) return;
    setError(null);
    setLoading(true);

    apiGet<any>(`/members/${memberId}`)
      .then((member) => {
        if (member) {
          const idents: Array<{ type: string; value: string }> = Array.isArray(member.identities) ? member.identities : [];
          setFormData({
            identifier: member.identifier || idents[0]?.value || '',
            username: member.username || idents.find((i) => i.type === 'username')?.value || '',
            phone: member.phone || idents.find((i) => i.type === 'phone')?.value || '',
            email: member.email || idents.find((i) => i.type === 'email')?.value || '',
            name: member.name || '',
            nickname: member.nickname || '',
            roleIds: (member.roles || []).map((r: any) => r.id),
            extensions: member.extensions || {},
          });
        }
      })
      .catch((err: any) => {
        setError(err?.message);
      })
      .finally(() => {
        setLoading(false);
      });
  }, [open, memberId]);

  const toggleRole = (roleId: string) => {
    setError(null);
    setFormData((prev) => {
      const exists = prev.roleIds.includes(roleId);
      const nextRoleIds = exists
        ? prev.roleIds.filter((id) => id !== roleId)
        : [...prev.roleIds, roleId];
      return { ...prev, roleIds: nextRoleIds };
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memberId) return;
    setError(null);
    setSubmitting(true);

    try {
      for (const f of extensionFields) {
        if (typeof f.validate === 'function') {
          const valErr = await f.validate(formData.extensions?.[f.name]);
          if (valErr) {
            throw new Error(valErr);
          }
        }
      }

      await apiPut(`/members/${memberId}`, {
        ...(nameMode === 'editable' ? { name: formData.name } : {}),
        ...(isSingleTenant && identifierMode === 'editable'
          ? {
              phone: formData.phone.trim(),
              email: formData.email.trim(),
            }
          : {}),
        nickname: formData.nickname || undefined,
        roleIds: formData.roleIds,
        extensions: formData.extensions,
      });

      window.dispatchEvent(new CustomEvent('admin:org:invalidate', { detail: { memberId } }));

      onOpenChange(false);
      onSuccess();
    } catch (err: any) {
      setError(err?.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[540px] max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserCog className="h-5 w-5 text-primary" />
            <span>{t('ui:membersMgmt.editTitle', '编辑成员信息')}</span>
          </DialogTitle>
        </DialogHeader>

        {/* 系统铁律 4：弹窗内聚 Alert 呈现 */}
        <ModalAlert message={error} onClose={() => setError(null)} />

        {loading ? (
          <div className="py-12 flex flex-col items-center justify-center gap-2 text-muted-foreground">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
            <span className="text-xs">{t('ui:membersMgmt.loadingMember', '正在拉取成员信息与扩展数据...')}</span>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4 py-2">
            {/* 登录标识：单租户下放给租户管理员修改手机号/邮箱；多租户保持只读由平台账号管理统一维护 */}
            {identifierMode !== 'hidden' && (
              isSingleTenant ? (
                <div className="space-y-3">
                  {formData.username && (
                    <div className="space-y-1.5">
                      <Label htmlFor="edit-username">{t('ui:membersMgmt.fieldUsername', '用户名')}</Label>
                      <Input
                        id="edit-username"
                        value={formData.username}
                        disabled
                        className="bg-muted text-muted-foreground font-mono text-xs"
                      />
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="edit-phone">{t('ui:membersMgmt.fieldPhone', '手机号')}</Label>
                      <Input
                        id="edit-phone"
                        value={formData.phone}
                        onChange={(e) => setFormData((prev) => ({ ...prev, phone: e.target.value }))}
                        placeholder={t('ui:membersMgmt.placeholderPhone', '如：13800000001')}
                        disabled={submitting || identifierMode === 'readonly'}
                        readOnly={identifierMode === 'readonly'}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="edit-email">{t('ui:membersMgmt.fieldEmail', '邮箱')}</Label>
                      <Input
                        id="edit-email"
                        type="email"
                        value={formData.email}
                        onChange={(e) => setFormData((prev) => ({ ...prev, email: e.target.value }))}
                        placeholder={t('ui:membersMgmt.placeholderEmail', '如：user@company.com')}
                        disabled={submitting || identifierMode === 'readonly'}
                        readOnly={identifierMode === 'readonly'}
                      />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="edit-identifier">{t('ui:membersMgmt.fieldIdentifier', '手机号 / 账号标识')}</Label>
                  <Input
                    id="edit-identifier"
                    value={formData.identifier}
                    disabled
                    className="bg-muted text-muted-foreground font-mono text-xs"
                  />
                  <p className="text-[11px] text-muted-foreground">{t('ui:membersMgmt.identifierHint', '账号登录标识为全局唯一凭据，禁止在此修改。')}</p>
                </div>
              )
            )}

            {/* 成员姓名 */}
            {nameMode !== 'hidden' && (
              <div className="space-y-1.5">
                <Label htmlFor="edit-name">
                  {t('ui:membersMgmt.fieldNameRequired', '成员姓名 *')}
                  {nameMode === 'readonly' && (
                    <span className="ml-2 text-[11px] font-normal text-muted-foreground">{t('ui:membersMgmt.readonlyTag', '（只读）')}</span>
                  )}
                </Label>
                <Input
                  id="edit-name"
                  value={formData.name}
                  onChange={(e) => setFormData((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder={t('ui:membersMgmt.placeholderName', '如：张三')}
                  disabled={submitting || nameMode === 'readonly'}
                  readOnly={nameMode === 'readonly'}
                  required={nameMode === 'editable'}
                />
              </div>
            )}

            {/* 成员昵称 */}
            <div className="space-y-1.5">
              <Label htmlFor="edit-nickname">{t('ui:membersMgmt.fieldNickname', '成员昵称')}</Label>
              <Input
                id="edit-nickname"
                value={formData.nickname}
                onChange={(e) => setFormData((prev) => ({ ...prev, nickname: e.target.value }))}
                placeholder={t('ui:membersMgmt.placeholderOptional', '选填')}
                disabled={submitting}
              />
            </div>

            {/* 分配角色 */}
            <div className="space-y-1.5">
              <Label>{t('ui:membersMgmt.assignRoles', '分配角色')}</Label>
              <div className="flex flex-wrap gap-2 pt-1">
                {availableRoles.length === 0 ? (
                  <span className="text-xs text-muted-foreground">{t('ui:membersMgmt.noAvailableRoles', '暂无可分配角色')}</span>
                ) : (
                  availableRoles.map((role) => {
                    const selected = formData.roleIds.includes(role.id);
                    return (
                      <button
                        key={role.id}
                        type="button"
                        onClick={() => toggleRole(role.id)}
                        disabled={submitting}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors cursor-pointer ${
                          selected
                            ? 'bg-primary text-primary-foreground border-primary font-semibold'
                            : 'bg-background hover:bg-muted text-muted-foreground border-input'
                        }`}
                      >
                        <span>{role.name}</span>
                        {role.isSuperAdmin && (
                          <span className="text-[10px] opacity-75">{t('ui:membersMgmt.superAdminParen', '(超管)')}</span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* 动态实体表单扩展字段插槽（包含组织架构插件部门兼岗控件） */}
            {extensionFields.length > 0 && (
              <div className="space-y-3 pt-2 border-t border-border/50">
                {extensionFields.map((field) => {
                  const CustomComp = field.component;
                  return (
                    <div key={field.name} className="space-y-1.5" data-testid={`ext-field-${field.name}`}>
                      <Label htmlFor={`ext-${field.name}`}>
                        {field.label} {field.required ? '*' : ''}
                      </Label>
                      {CustomComp ? (
                        <CustomComp
                          value={formData.extensions?.[field.name] ?? field.defaultValue}
                          onChange={(val: any) =>
                            setFormData((prev) => ({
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
                          value={formData.extensions?.[field.name] ?? field.defaultValue ?? ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setFormData((prev) => ({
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

            <DialogFooter className="pt-3 border-t">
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
                ) : (
                  t('ui:membersMgmt.saveChanges', '保存变更')
                )}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
