import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ShieldCheck, KeyRound, UserCog, Plus, AlertTriangle, HardDriveDownload } from 'lucide-react';
import type { EditableComplianceSettings } from '@supertoolmarket/admin-common';
import { apiGet, apiPut } from '../../http/client.js';
import { Button } from '../../components/ui/button.js';
import { Input } from '../../components/ui/input.js';
import { Label } from '../../components/ui/label.js';
import { Switch } from '../../components/ui/switch.js';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card.js';
import { Alert, AlertDescription } from '../../components/ui/alert.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '../../components/ui/dialog.js';
import { ModalAlert } from '../../components/common/ModalAlert.js';
import { useLocalName } from '../../lib/local-name.js';
import {
  ComplianceEditor,
  type ComplianceTier,
  type ComplianceView,
} from '../../components/compliance/ComplianceEditor.js';
import { useAuthStore } from '../../stores/auth.store.js';

interface AccountRow {
  id: string;
  displayName: string | null;
  identifier?: string | null;
  primaryIdentifier?: string | null;
  name?: string | null;
  i18n_name?: Record<string, string> | null;
}

interface OperatorRow {
  accountId: string;
  displayName: string | null;
  phone: string | null;
  name?: string | null;
  i18n_name?: Record<string, string> | null;
}

interface LoginMethods {
  phone: boolean;
  email: boolean;
  username: boolean;
}

interface AdvancedSecurity {
  sudoApprovalRequired: boolean;
}

interface StorageSecurity {
  downloadRateLimit: number;
}

export function PlatformSettingsPage() {
  const { t } = useTranslation();
  const localName = useLocalName();

  const [complianceTier, setComplianceTier] = useState<string>('basic');

  const [operators, setOperators] = useState<OperatorRow[]>([]);
  const [operatorsLoading, setOperatorsLoading] = useState(true);
  const opLoadAttempts = useRef(0);
  const [addOpOpen, setAddOpOpen] = useState(false);
  const [addOpAccountId, setAddOpAccountId] = useState('');
  const [addOpError, setAddOpError] = useState<string | null>(null);
  const [addOpSaving, setAddOpSaving] = useState(false);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);

  const [loginMethods, setLoginMethods] = useState<LoginMethods>({
    phone: true,
    email: true,
    username: true,
  });
  const [allowRegister, setAllowRegister] = useState<boolean>(false);
  const [loginMethodsLoading, setLoginMethodsLoading] = useState(true);
  const loginSaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const [advancedSecurity, setAdvancedSecurity] = useState<AdvancedSecurity>({
    sudoApprovalRequired: false,
  });
  const advSaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const [storageSecurity, setStorageSecurity] = useState<StorageSecurity>({
    downloadRateLimit: 30,
  });
  const [storageLoading, setStorageLoading] = useState(true);
  const [storageSaving, setStorageSaving] = useState(false);

  const loadPlatformBase = useCallback(async () => {
    try {
      setStorageLoading(true);
      const r = await apiGet<{
        loginMethods?: LoginMethods;
        allowRegister?: boolean;
        advancedSecurity?: AdvancedSecurity;
        storageSecurity?: StorageSecurity;
      }>('/platform-settings');
      if (r?.loginMethods) setLoginMethods(r.loginMethods);
      if (typeof r?.allowRegister === 'boolean') setAllowRegister(r.allowRegister);
      if (r?.advancedSecurity) setAdvancedSecurity(r.advancedSecurity);
      if (r?.storageSecurity) {
        setStorageSecurity({
          downloadRateLimit: r.storageSecurity.downloadRateLimit ?? 30,
        });
      }
    } catch {
      /* ignore */
    } finally {
      setLoginMethodsLoading(false);
      setStorageLoading(false);
    }
  }, []);

  const loadOperators = useCallback(async () => {
    try {
      const [r, accs] = await Promise.all([
        apiGet<OperatorRow[]>('/platform-settings/operators'),
        apiGet<AccountRow[]>('/tenants/accounts').catch(() => []),
      ]);
      setOperators(Array.isArray(r) ? r : []);
      setAccounts(Array.isArray(accs) ? accs : []);
      opLoadAttempts.current = 0;
      setOperatorsLoading(false);
    } catch {
      if (opLoadAttempts.current < 2) {
        opLoadAttempts.current += 1;
        setTimeout(() => {
          void loadOperators();
        }, 800);
      } else {
        setOperatorsLoading(false);
      }
    }
  }, []);

  const loadCompliance = useCallback(async () => {
    try {
      const comp = await apiGet<{ tier?: string }>('/compliance/status');
      if (comp?.tier) setComplianceTier(comp.tier);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    void loadPlatformBase();
    void loadOperators();
    void loadCompliance();
    return () => {
      if (loginSaveTimer.current) clearTimeout(loginSaveTimer.current);
      if (advSaveTimer.current) clearTimeout(advSaveTimer.current);
    };
  }, [loadPlatformBase, loadOperators, loadCompliance]);

  const saveAdvancedSecurity = useCallback(
    (next: AdvancedSecurity) => {
      if (advSaveTimer.current) clearTimeout(advSaveTimer.current);
      advSaveTimer.current = setTimeout(() => {
        apiPut('/platform-settings/advanced-security', next)
          .then(() => toast.success(t('common:success.updated', '已保存')))
          .catch((e) => {
            toast.error((e as Error).message);
            void apiGet<{ advancedSecurity?: AdvancedSecurity }>('/platform-settings').then((r) =>
              setAdvancedSecurity(r.advancedSecurity ?? { sudoApprovalRequired: false }),
            );
          });
      }, 150);
    },
    [t],
  );

  async function handleSaveStorageSecurity() {
    try {
      setStorageSaving(true);
      await apiPut('/platform-settings/storage-security', storageSecurity);
      toast.success(t('common:success.updated', '已保存'));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setStorageSaving(false);
    }
  }

  async function removeOperator(accountId: string) {
    try {
      await apiPut('/platform-settings/operators', { accountId, isOperator: false });
      toast.success(t('ui:platform.removedOperator', '已移除平台运营身份'));
      await loadOperators();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function addOperator() {
    if (!addOpAccountId) return;
    setAddOpSaving(true);
    setAddOpError(null);
    try {
      await apiPut('/platform-settings/operators', { accountId: addOpAccountId, isOperator: true });
      toast.success(t('ui:platform.setOperator', '已添加为平台运营'));
      setAddOpOpen(false);
      setAddOpAccountId('');
      await loadOperators();
    } catch (e) {
      setAddOpError((e as Error).message);
    } finally {
      setAddOpSaving(false);
    }
  }

  function toggleLoginMethod(key: keyof LoginMethods) {
    setLoginMethods((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      if (loginSaveTimer.current) clearTimeout(loginSaveTimer.current);
      loginSaveTimer.current = setTimeout(() => {
        apiPut('/platform-settings', { loginMethods: next })
          .then(() => {
            toast.success(t('common:success.updated', '已保存'));
            void useAuthStore.getState().reloadContext();
          })
          .catch((e) => {
            toast.error((e as Error).message);
            void loadPlatformBase();
          });
      }, 300);
      return next;
    });
  }

  function toggleAllowRegister(next: boolean) {
    setAllowRegister(next);
    apiPut('/platform-settings', { allowRegister: next })
      .then(() => {
        toast.success(t('common:success.updated', '已保存'));
        void useAuthStore.getState().reloadContext();
      })
      .catch((e) => {
        setAllowRegister(!next);
        toast.error((e as Error).message);
      });
  }

  const loadComplianceDefault = useCallback(
    () => apiGet<ComplianceView>('/tenants/compliance-default'),
    [],
  );
  const saveComplianceDefault = useCallback(
    (payload: {
      tier: ComplianceTier;
      settings: EditableComplianceSettings;
      tenantSelfService?: boolean;
    }) =>
      apiPut('/tenants/compliance-default', payload).then((res) => {
        setComplianceTier(payload.tier);
        return res;
      }),
    [],
  );

  const strictGovernanceConfig = useMemo(() => {
    if (operatorsLoading) return undefined;
    return {
      value: advancedSecurity,
      operatorCount: operators.length,
      onChange: (next: AdvancedSecurity) => {
        setAdvancedSecurity(next);
        saveAdvancedSecurity(next);
      },
    };
  }, [operatorsLoading, advancedSecurity, operators.length, saveAdvancedSecurity]);

  return (
    <div
      className="flex flex-1 flex-col gap-6 p-4 md:p-6 overflow-auto max-w-7xl mx-auto w-full"
      data-testid="platform-settings-page"
    >
      {/* 1. 平台默认安全等级 */}
      <Card className="rounded-xl border bg-card shadow-xs">
        <CardHeader className="pb-3 border-b">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <ShieldCheck className="size-4 text-primary" />
            {t('ui:platform.defaultSecurityTitle', '平台默认安全合规等级')}
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            {t('ui:platform.defaultSecurityDesc', '新建租户按此快照初始化，并控制是否允许各租户独立调整安全等级')}
          </p>
        </CardHeader>
        <CardContent className="p-6 pt-5">
          <ComplianceEditor
            load={loadComplianceDefault}
            save={saveComplianceDefault}
            strictGovernance={strictGovernanceConfig}
          />
        </CardContent>
      </Card>

      {/* 2. 平台运营（超管）管理 */}
      <Card className="rounded-xl border bg-card shadow-xs">
        <CardHeader className="pb-3 border-b">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <UserCog className="size-4 text-primary" />
            {t('ui:platform.operatorsTitle', '平台运营官团队')}
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            {t('ui:platform.operatorsDesc', '管理具备全平台治理权限的运营官账号；开启 Sudo 双人互审要求至少 2 名运营官')}
          </p>
        </CardHeader>
        <CardContent className="p-6 pt-5 space-y-3">
          {operatorsLoading ? (
            <Skeleton className="h-12 w-full rounded-lg" />
          ) : (
            <>
              {operators.length <= 1 && complianceTier !== 'basic' && (
                <Alert
                  variant="warning"
                  className="border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200 py-2.5"
                >
                  <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                  <AlertDescription className="text-xs">
                    {t(
                      'ui:platform.singleOperatorWarning',
                      '当前仅 1 名平台运营官，建议至少配置 2 名平台运营官以满足双人互审与职责分离要求。',
                    )}
                  </AlertDescription>
                </Alert>
              )}
              <div className="space-y-2">
                {operators.map((op) => (
                  <div
                    key={op.accountId}
                    className="flex items-center justify-between rounded-lg border px-3.5 py-2.5 bg-card hover:bg-muted/20 transition-colors"
                  >
                    <div>
                      <span className="text-sm font-medium">
                        {localName(op) || op.displayName || t('ui:platform.unnamed', '未命名')}
                      </span>
                      {op.phone && (
                        <span className="ml-2 text-xs text-muted-foreground font-mono">
                          {op.phone}
                        </span>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
                      disabled={operators.length <= 1}
                      onClick={() => void removeOperator(op.accountId)}
                    >
                      {t('ui:platform.remove', '移除')}
                    </Button>
                  </div>
                ))}
              </div>
              {operators.length === 0 && (
                <p className="text-sm text-muted-foreground py-2">
                  {t('ui:platform.noOperators', '暂无平台运营官')}
                </p>
              )}
              <div className="pt-1">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setAddOpOpen(true);
                    setAddOpAccountId('');
                    setAddOpError(null);
                  }}
                >
                  <Plus className="mr-1 h-3.5 w-3.5" />
                  {t('ui:platform.addOperator', '添加平台运营')}
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* 3. 平台统一登录方式 */}
      <Card className="rounded-xl border bg-card shadow-xs">
        <CardHeader className="pb-3 border-b">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <KeyRound className="size-4 text-primary" />
            {t('ui:platform.loginMethodsTitle', '平台统一登录方式')}
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            {t('ui:platform.loginMethodsDesc', '控制全平台开放的身份登录通道，至少保留 1 种开启')}
          </p>
        </CardHeader>
        <CardContent className="p-6 pt-5 space-y-4">
          {loginMethodsLoading ? (
            <Skeleton className="h-24 w-full rounded-lg" />
          ) : (
            <div className="space-y-3">
              {[
                { key: 'phone' as const, label: t('ui:platform.loginPhone', '手机号登录') },
                { key: 'email' as const, label: t('ui:platform.loginEmail', '邮箱登录') },
                { key: 'username' as const, label: t('ui:platform.loginUsername', '用户名登录') },
              ].map(({ key, label }) => (
                <div
                  key={key}
                  className="flex items-center justify-between rounded-lg border p-3.5 bg-muted/15"
                >
                  <Label htmlFor={`plf-login-${key}`} className="text-sm font-medium cursor-pointer">
                    {label}
                  </Label>
                  <Switch
                    id={`plf-login-${key}`}
                    checked={loginMethods[key]}
                    onCheckedChange={() => toggleLoginMethod(key)}
                    disabled={
                      Object.values(loginMethods).filter(Boolean).length === 1 && loginMethods[key]
                    }
                  />
                </div>
              ))}
              <div className="flex items-center justify-between rounded-lg border p-3.5 bg-muted/15">
                <div className="space-y-0.5 pr-4">
                  <Label htmlFor="plf-allow-register" className="text-sm font-medium cursor-pointer">
                    {t('ui:platform.allowRegisterLabel', '开放自助注册')}
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    {t(
                      'ui:platform.allowRegisterDesc',
                      '关闭后登录页隐藏注册入口并禁用自主注册（OA/内部系统推荐保持关闭，由管理员统一开号）',
                    )}
                  </p>
                </div>
                <Switch
                  id="plf-allow-register"
                  checked={allowRegister}
                  onCheckedChange={toggleAllowRegister}
                />
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 4. 存储安全与防泄密 */}
      <Card className="rounded-xl border bg-card shadow-xs">
        <CardHeader className="pb-3 border-b">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <HardDriveDownload className="size-4 text-primary" />
            存储安全与防泄密配置
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            配置全平台附件与文件下载的限流防护策略，防范内部员工或恶意脚本批量拖库、拉取企业机密文件。
          </p>
        </CardHeader>
        <CardContent className="p-6 pt-5">
          {storageLoading ? (
            <Skeleton className="h-20 w-full rounded-lg" />
          ) : (
            <div className="space-y-4 max-w-lg">
              <div className="space-y-2">
                <Label htmlFor="plf-download-rate-limit" className="text-sm font-medium">
                  单用户下载频次上限（次 / 分钟）
                </Label>
                <div className="flex items-center gap-3">
                  <Input
                    id="plf-download-rate-limit"
                    type="number"
                    min="0"
                    max="10000"
                    step="1"
                    className="w-40"
                    value={storageSecurity.downloadRateLimit}
                    onChange={(e) =>
                      setStorageSecurity({
                        downloadRateLimit: Math.max(0, parseInt(e.target.value, 10) || 0),
                      })
                    }
                  />
                  <Button
                    size="sm"
                    disabled={storageSaving}
                    onClick={() => void handleSaveStorageSecurity()}
                  >
                    {storageSaving ? '保存中...' : t('common:save', '保存')}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  默认 30 次/分钟。若设为 0 表示不限流；建议设为 10 ~ 60 次/分钟。超出限额后系统将阻断下载（HTTP 429）并记录安全审计日志。
                </p>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 添加平台运营弹窗 */}
      <Dialog
        open={addOpOpen}
        onOpenChange={(o) => {
          if (!addOpSaving) {
            setAddOpOpen(o);
            setAddOpError(null);
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('ui:platform.addOperator', '添加平台运营')}</DialogTitle>
          </DialogHeader>
          <ModalAlert message={addOpError} onClose={() => setAddOpError(null)} />
          <div className="space-y-4 py-2">
            <div>
              <Label className="text-sm mb-1.5 block">{t('ui:platform.selectAccount', '选择账号')}</Label>
              <select
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs"
                value={addOpAccountId}
                onChange={(e) => setAddOpAccountId(e.target.value)}
              >
                <option value="">{t('ui:platform.selectAccountPlaceholder', '请选择要授予平台运营身份的账号')}</option>
                {accounts
                  .filter((a) => !operators.some((op) => op.accountId === a.id))
                  .map((a) => {
                    const ident = a.identifier ?? a.primaryIdentifier ?? a.id;
                    return (
                      <option key={a.id} value={a.id}>
                        {localName(a) || a.displayName || ident} ({ident})
                      </option>
                    );
                  })}
              </select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddOpOpen(false)} disabled={addOpSaving}>
              {t('common:cancel', '取消')}
            </Button>
            <Button disabled={!addOpAccountId || addOpSaving} onClick={() => void addOperator()}>
              {t('common:confirm', '确认')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default PlatformSettingsPage;
