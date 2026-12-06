import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetFooter,
} from '../../../components/ui/sheet.js';
import { Button } from '../../../components/ui/button.js';
import { Badge } from '../../../components/ui/badge.js';
import { ModalAlert } from '../../../components/common/ModalAlert.js';
import { apiGet, apiPost } from '../../../http/client.js';
import { useAuthStore } from '../../../stores/auth.store.js';
import { permLabel, permModuleLabel } from '../../../lib/permission-labels.js';
import { KeyRound, Loader2, CheckSquare, Square, MinusSquare } from 'lucide-react';

export interface PermissionModule {
  module: string;
  name: string;
  permissions: Array<{ code: string; name: string; type?: 'menu' | 'operation' | 'field' }>;
}

type FieldModeValue = 'editable' | 'readonly' | 'hidden';

export interface RolePermissionSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: any;
  onSuccess?: () => void;
}

export function RolePermissionSheet({
  open,
  onOpenChange,
  role,
  onSuccess,
}: RolePermissionSheetProps) {
  const { t } = useTranslation();
  const [tree, setTree] = useState<PermissionModule[]>([]);
  const [selectedPerms, setSelectedPerms] = useState<string[]>([]);
  const [fieldModes, setFieldModes] = useState<Record<string, FieldModeValue>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !role?.id) return;
    setError(null);
    setLoading(true);

    Promise.all([
      apiGet<PermissionModule[]>('/roles/permissions/tree'),
      apiGet<any>(`/roles/${role.id}`),
    ])
      .then(([treeData, roleDetail]) => {
        if (Array.isArray(treeData)) setTree(treeData);
        if (roleDetail?.permissions) {
          setSelectedPerms(roleDetail.permissions);
        } else {
          setSelectedPerms([]);
        }
        setFieldModes(roleDetail?.fieldModes || {});
      })
      .catch((err) => {
        setError(err.message);
      })
      .finally(() => {
        setLoading(false);
      });
  }, [open, role?.id]);

  const togglePerm = (code: string) => {
    setError(null);
    setSelectedPerms((prev) =>
      prev.includes(code) ? prev.filter((p) => p !== code) : [...prev, code],
    );
  };

  const toggleModuleAll = (module: PermissionModule) => {
    setError(null);
    const moduleCodes = module.permissions.map((p) => p.code);
    const allSelected = moduleCodes.every((c) => selectedPerms.includes(c));

    if (allSelected) {
      // 全选 -> 全取消
      setSelectedPerms((prev) => prev.filter((c) => !moduleCodes.includes(c)));
    } else {
      // 未全选 -> 全选
      setSelectedPerms((prev) => Array.from(new Set([...prev, ...moduleCodes])));
    }
  };

  const setFieldMode = (code: string, mode: FieldModeValue) => {
    setError(null);
    setFieldModes((prev) => ({ ...prev, [code]: mode }));
    setSelectedPerms((prev) => (prev.includes(code) ? prev : [...prev, code]));
  };

  const handleSave = async () => {
    if (!role?.id) return;
    setSaving(true);
    setError(null);
    try {
      const relevantFieldModes: Record<string, FieldModeValue> = {};
      for (const code of selectedPerms) {
        if (code.startsWith('field:')) {
          relevantFieldModes[code] = fieldModes[code] || 'editable';
        }
      }
      await apiPost(`/roles/${role.id}/permissions`, {
        permissions: selectedPerms,
        fieldModes: relevantFieldModes,
      });
      await useAuthStore.getState().refreshPermissions();
      onOpenChange(false);
      onSuccess?.();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="sm:max-w-[560px] flex flex-col p-6" side="right">
        <SheetHeader className="pb-3 border-b border-border/40">
          <SheetTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-primary" />
            <span>{t('ui:rolesMgmt.permSheetTitle', '配置角色权限')}</span>
            {role?.name && (
              <Badge variant="secondary" className="ml-1 text-xs">
                {role.name}
              </Badge>
            )}
          </SheetTitle>
        </SheetHeader>

        {/* 系统铁律 4：抽屉内聚 Alert 呈现 */}
        <ModalAlert message={error} onClose={() => setError(null)} />

        <div className="flex-1 overflow-y-auto py-4 space-y-4">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-16 text-muted-foreground gap-2">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
              <span className="text-sm">{t('ui:rolesMgmt.loadingTree', '正在加载微内核权限树...')}</span>
            </div>
          ) : (
            tree.map((mod) => {
              const moduleCodes = mod.permissions.map((p) => p.code);
              const selectedCount = moduleCodes.filter((c) => selectedPerms.includes(c)).length;
              const allChecked = selectedCount === moduleCodes.length && moduleCodes.length > 0;
              const someChecked = selectedCount > 0 && selectedCount < moduleCodes.length;
              const modKey = permModuleLabel(mod.module);
              const modDisplayName = modKey ? t(modKey, { defaultValue: mod.name }) : mod.name;

              return (
                <div
                  key={mod.module}
                  className="rounded-lg border border-border/60 bg-card p-3 space-y-2.5 shadow-sm"
                >
                  <div className="flex items-center justify-between border-b border-border/40 pb-2">
                    <button
                      type="button"
                      onClick={() => toggleModuleAll(mod)}
                      className="flex items-center gap-2 font-medium text-sm text-foreground hover:text-primary transition-colors"
                    >
                      {allChecked ? (
                        <CheckSquare className="h-4 w-4 text-primary" />
                      ) : someChecked ? (
                        <MinusSquare className="h-4 w-4 text-primary" />
                      ) : (
                        <Square className="h-4 w-4 text-muted-foreground" />
                      )}
                      <span>{modDisplayName}</span>
                    </button>
                    <span className="text-xs text-muted-foreground">
                      {selectedCount} / {mod.permissions.length}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {mod.permissions.map((p) => {
                      const checked = selectedPerms.includes(p.code);
                      const isField = p.type === 'field' || p.code.startsWith('field:');
                      if (isField) {
                        const mode: FieldModeValue = checked ? (fieldModes[p.code] || 'editable') : 'editable';
                        return (
                          <div
                            key={p.code}
                            className={`col-span-2 flex items-center justify-between gap-2 p-2 rounded-md border text-xs ${
                              checked
                                ? 'border-primary/40 bg-primary/5 text-foreground'
                                : 'border-border/40 bg-background text-muted-foreground'
                            }`}
                          >
                            <label className="flex items-center gap-2 cursor-pointer min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => togglePerm(p.code)}
                                className="rounded border-input text-primary focus:ring-primary h-3.5 w-3.5"
                              />
                              <span className="truncate font-medium">
                                {t(permLabel(p.code), { defaultValue: p.name })}
                              </span>
                              <code className="text-[10px] text-muted-foreground font-mono hidden sm:inline">
                                {p.code}
                              </code>
                            </label>
                            <div className="inline-flex rounded-md border border-border overflow-hidden shrink-0">
                              {(
                                [
                                  ['editable', t('ui:security.fieldModeEditable', '可编辑')],
                                  ['readonly', t('ui:security.fieldModeReadonly', '只读')],
                                  ['hidden', t('ui:security.fieldModeHidden', '隐藏')],
                                ] as const
                              ).map(([val, label]) => (
                                <button
                                  key={val}
                                  type="button"
                                  data-testid={`field-mode-${p.code}-${val}`}
                                  onClick={() => setFieldMode(p.code, val)}
                                  className={`px-2 py-0.5 text-[11px] transition-colors cursor-pointer ${
                                    checked && mode === val
                                      ? val === 'hidden'
                                        ? 'bg-rose-600 text-white'
                                        : val === 'readonly'
                                          ? 'bg-sky-600 text-white'
                                          : 'bg-primary text-primary-foreground'
                                      : 'bg-background hover:bg-muted text-muted-foreground'
                                  }`}
                                >
                                  {label}
                                </button>
                              ))}
                            </div>
                          </div>
                        );
                      }
                      return (
                        <label
                          key={p.code}
                          className={`flex items-center gap-2 p-2 rounded-md border text-xs cursor-pointer transition-colors ${
                            checked
                              ? 'border-primary/40 bg-primary/5 text-foreground font-medium'
                              : 'border-border/40 bg-background hover:bg-muted/40 text-muted-foreground'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => togglePerm(p.code)}
                            className="rounded border-input text-primary focus:ring-primary h-3.5 w-3.5"
                          />
                          <span className="truncate">
                            {t(permLabel(p.code), { defaultValue: p.name })}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <SheetFooter className="pt-3 border-t border-border/40">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t('ui:rolesMgmt.cancel', '取消')}
          </Button>
          <Button onClick={handleSave} disabled={saving || loading}>
            {saving ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t('ui:rolesMgmt.saving', '保存中...')}
              </>
            ) : (
              t('ui:rolesMgmt.savePermConfig', '保存权限配置')
            )}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
