import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Database,
  Loader2,
  ShieldCheck,
  Sliders,
  UserCheck,
} from 'lucide-react';
import type { EditableComplianceSettings } from '@stm/admin-common';
import { apiGet, apiPost } from '../../http/client.js';
import { BoyunjiLogoBoxed } from '../../components/BoyunjiLogo.js';
import { ThemeSwitcher } from '../../layout/ThemeSwitcher.js';
import { ComplianceEditor } from '../../components/compliance/ComplianceEditor.js';
import { useLanguageSwitch } from '../../hooks/use-language-switch.js';
import { SUPPORTED_LANGUAGES } from '../../i18n/index.js';
import { Button } from '../../components/ui/button.js';
import { Input } from '../../components/ui/input.js';
import { Label } from '../../components/ui/label.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.js';
import { Alert, AlertDescription } from '../../components/ui/alert.js';
import { Badge } from '../../components/ui/badge.js';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog.js';

export interface SetupPageProps {
  onCompleted?: () => void | Promise<void>;
}

const STEPS = [
  { id: 1, titleKey: 'ui:setup.steps.1', icon: Database },
  { id: 2, titleKey: 'ui:setup.steps.2', icon: Sliders },
  { id: 3, titleKey: 'ui:setup.steps.3', icon: ShieldCheck },
  { id: 4, titleKey: 'ui:setup.steps.4', icon: UserCheck },
  { id: 5, titleKey: 'ui:setup.steps.5', icon: Building2 },
] as const;

const DEFAULT_COMPLIANCE_SETTINGS: EditableComplianceSettings = {
  mfaRequired: false,
  elevationRequired: false,
  auditEnabled: true,
  auditRetentionDays: 365,
  accessTokenTtlMin: 30,
  idleTimeoutMin: 0,
  maxSessionsPerAccount: 0,
};

const SETUP_STEP_STORAGE_KEY = 'admin2_setup_step';

export const SetupPage: React.FC<SetupPageProps> = ({ onCompleted }) => {
  const { t } = useTranslation();
  const { current: currentLang, switchLanguage } = useLanguageSwitch();
  const [step, setStep] = useState<number>(() => {
    try {
      const saved = parseInt(sessionStorage.getItem(SETUP_STEP_STORAGE_KEY) || '1', 10);
      return saved >= 1 && saved <= 5 ? saved : 1;
    } catch {
      return 1;
    }
  });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Step 1: DB
  const [dbStatus, setDbStatus] = useState<{
    connected?: boolean;
    tablesCreated?: boolean;
    tableCount?: number;
    info?: { host?: string; port?: string; database?: string; username?: string; hasSavedCredentials?: boolean };
  } | null>(null);
  const [dbHost, setDbHost] = useState('127.0.0.1');
  const [dbPort, setDbPort] = useState('5432');
  const [dbName, setDbName] = useState('aibase');
  const [dbUser, setDbUser] = useState('postgres');
  const [dbPassword, setDbPassword] = useState('');
  const [showOptionalDbRoles, setShowOptionalDbRoles] = useState(false);
  const [appDbUser, setAppDbUser] = useState('admin2_app_user');
  const [appDbPassword, setAppDbPassword] = useState('');
  const [schedulerDbUser, setSchedulerDbUser] = useState('admin2_scheduler_worker');
  const [schedulerDbPassword, setSchedulerDbPassword] = useState('');
  const [createDbIfMissing, setCreateDbIfMissing] = useState(true);
  const [dbActionMsg, setDbActionMsg] = useState<string | null>(null);
  const [envNotice, setEnvNotice] = useState<{ written: boolean; path?: string; content?: string } | null>(null);
  const [dbLoading, setDbLoading] = useState(true);
  const [initLoading, setInitLoading] = useState(false);
  const [overwriteConfirm, setOverwriteConfirm] = useState<{ open: boolean; tableCount: number }>({
    open: false,
    tableCount: 0,
  });

  // Step 2: Mode & Login Methods
  const [mode, setMode] = useState<'singleTenant' | 'multiTenant'>('multiTenant');
  const [loginMethods, setLoginMethods] = useState({
    phone: true,
    email: true,
    username: true,
  });

  // Step 3: Compliance
  const [complianceTier, setComplianceTier] = useState<'basic' | 'standard' | 'strict'>('basic');
  const [complianceSettings, setComplianceSettings] = useState<EditableComplianceSettings>(
    DEFAULT_COMPLIANCE_SETTINGS,
  );

  // Step 4: Admin
  const [adminIdentifier, setAdminIdentifier] = useState('');
  const [adminDisplayName, setAdminDisplayName] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirmPassword, setAdminConfirmPassword] = useState('');

  // Step 5: Tenant
  const [orgName, setOrgName] = useState('我的企业');
  const [createInitialTenant, setCreateInitialTenant] = useState(true);
  const [tenantName, setTenantName] = useState('演示企业');
  const [tenantSlug, setTenantSlug] = useState('demo');
  const [tenantAdminIdentifier, setTenantAdminIdentifier] = useState('');
  const [tenantAdminPassword, setTenantAdminPassword] = useState('');
  const [loadSampleData, setLoadSampleData] = useState(false);

  const loadDbStatus = useCallback(async (retries = 0) => {
    setDbLoading(true);
    try {
      let res: any = null;
      for (let i = 0; i <= retries; i++) {
        try {
          res = await apiGet<any>('/setup/db-status');
          break;
        } catch (err: any) {
          if (i < retries) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
          throw err;
        }
      }
      setDbStatus(res);
      if (res && !res.tablesCreated) {
        setStep(1);
      }
      if (res?.info) {
        if (res.info.host) setDbHost(res.info.host);
        if (res.info.port) setDbPort(String(res.info.port));
        if (res.info.database) setDbName(res.info.database);
        if (res.info.username) setDbUser(res.info.username);
      }
    } catch (err: any) {
      setErrorMsg(err?.message);
    } finally {
      setDbLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDbStatus();
  }, [loadDbStatus]);

  useEffect(() => {
    try {
      sessionStorage.setItem(SETUP_STEP_STORAGE_KEY, String(step));
    } catch {}
  }, [step]);

  const buildDbPayload = () => ({
    host: dbHost.trim() || undefined,
    port: dbPort.trim() || undefined,
    database: dbName.trim() || undefined,
    username: dbUser.trim() || undefined,
    password: dbPassword || undefined,
    appUser: appDbUser.trim() || undefined,
    appPassword: appDbPassword || undefined,
    schedulerUser: schedulerDbUser.trim() || undefined,
    schedulerPassword: schedulerDbPassword || undefined,
    createDatabaseIfMissing: createDbIfMissing,
  });

  const validateDbInputs = (requireRolesDistinct = false): string | null => {
    if (!dbStatus?.info?.hasSavedCredentials && !dbPassword) {
      return t('ui:setup.errDbPasswordRequired');
    }
    if (requireRolesDistinct) {
      const u1 = (appDbUser.trim() || 'admin2_app_user').trim();
      const u2 = (schedulerDbUser.trim() || 'admin2_scheduler_worker').trim();
      if (u1 === u2) {
        return t('ui:setup.errDbRolesSame');
      }
    }
    return null;
  };

  const handleTestDb = async () => {
    setErrorMsg(null);
    setDbActionMsg(null);
    const validationErr = validateDbInputs(false);
    if (validationErr) {
      setErrorMsg(validationErr);
      return;
    }
    setInitLoading(true);
    try {
      const res = await apiPost<any>('/setup/test-db', buildDbPayload());
      if (!res?.ok) {
        await loadDbStatus();
        setErrorMsg(res?.message);
      } else {
        setDbStatus((prev) => ({
          ...prev,
          connected: res.databaseExists !== false,
          tablesCreated: Boolean(res.hasTables),
          tableCount: res.tableCount ?? prev?.tableCount ?? 0,
        }));
        if (res?.message) setDbActionMsg(res.message);
      }
    } catch (err: any) {
      setErrorMsg(err?.message);
    } finally {
      setInitLoading(false);
    }
  };

  const handleInitDb = async (confirmOverwrite: boolean, advanceOnSuccess = false) => {
    setErrorMsg(null);
    setDbActionMsg(null);
    const validationErr = validateDbInputs(true);
    if (validationErr) {
      setErrorMsg(validationErr);
      return;
    }
    setInitLoading(true);
    try {
      const res = await apiPost<any>('/setup/init-db', {
        ...buildDbPayload(),
        confirmOverwrite,
        writeEnvFile: true,
      });
      if (res?.needConfirm || res?.alreadyExists) {
        setOverwriteConfirm({ open: true, tableCount: res.tableCount ?? 0 });
        return;
      }
      setOverwriteConfirm({ open: false, tableCount: 0 });
      if (res?.message) setDbActionMsg(res.message);
      if (res?.ok) {
        setDbStatus((prev) => ({ ...prev, connected: true, tablesCreated: true }));
      }
      if (res?.envContent || res?.envWritten !== undefined) {
        setEnvNotice({
          written: !!res.envWritten,
          path: res.envPath,
          content: res.envContent,
        });
      }
      await loadDbStatus(8);
      if (res?.ok && advanceOnSuccess) {
        setStep(2);
      }
    } catch (err: any) {
      setErrorMsg(err?.message);
    } finally {
      setInitLoading(false);
    }
  };

  const toggleLoginMethod = (key: 'phone' | 'email' | 'username') => {
    setLoginMethods((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      if (!next.phone && !next.email && !next.username) {
        return prev;
      }
      return next;
    });
  };

  const allowedMethodLabels = [
    loginMethods.phone ? t('ui:setup.methodNamePhone') : null,
    loginMethods.email ? t('ui:setup.methodNameEmail') : null,
    loginMethods.username ? t('ui:setup.methodNameUsername') : null,
  ].filter(Boolean) as string[];

  const allowedMethodExamples = [
    loginMethods.phone ? '13800000000' : null,
    loginMethods.email ? 'admin@example.com' : null,
    loginMethods.username ? 'admin' : null,
  ].filter(Boolean) as string[];

  const identifierHintText = allowedMethodLabels.join(t('ui:setup.methodSeparator'));
  const identifierPlaceholder = t('ui:setup.examplePrefix', {
    examples: allowedMethodExamples.join(t('ui:setup.orSeparator')),
  });

  const handleNext = () => {
    setErrorMsg(null);
    if (step === 1 && !dbStatus?.tablesCreated) {
      setErrorMsg(t('ui:setup.errInitDbFirst'));
      return;
    }
    if (step === 4) {
      const idVal = adminIdentifier.trim();
      if (!idVal) {
        setErrorMsg(t('ui:setup.errAdminIdRequired', { methods: identifierHintText }));
        return;
      }
      if (idVal.includes('@') && !loginMethods.email) {
        setErrorMsg(t('ui:setup.errEmailDisabled', { methods: identifierHintText }));
        return;
      }
      if (/^\d+$/.test(idVal) && !loginMethods.phone) {
        setErrorMsg(t('ui:setup.errPhoneDisabled', { methods: identifierHintText }));
        return;
      }
      if (!idVal.includes('@') && !/^\d+$/.test(idVal) && !loginMethods.username) {
        setErrorMsg(t('ui:setup.errUsernameDisabled', { methods: identifierHintText }));
        return;
      }
      if (adminPassword.length < 8 || !/^(?=.*[A-Za-z])(?=.*\d).+$/.test(adminPassword)) {
        setErrorMsg(t('ui:setup.errAdminPwdPolicy'));
        return;
      }
      if (adminPassword !== adminConfirmPassword) {
        setErrorMsg(t('ui:setup.errAdminPwdMismatch'));
        return;
      }
    }
    setStep((s) => Math.min(5, s + 1));
  };

  const handleFinish = async () => {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiPost('/setup', {
        mode,
        admin: {
          identifier: adminIdentifier.trim(),
          password: adminPassword,
          displayName: adminDisplayName.trim() || undefined,
        },
        orgName: mode === 'singleTenant' ? orgName.trim() || '我的企业' : undefined,
        loginMethods,
        complianceTier,
        complianceSettings,
        loadSampleData,
        initialTenant:
          mode === 'multiTenant' && createInitialTenant && tenantName.trim() && tenantAdminIdentifier.trim()
            ? {
                tenantName: tenantName.trim(),
                slug: tenantSlug.trim() || undefined,
                admin: {
                  identifier: tenantAdminIdentifier.trim(),
                  password: tenantAdminPassword || undefined,
                },
              }
            : undefined,
      });
      try {
        sessionStorage.removeItem(SETUP_STEP_STORAGE_KEY);
      } catch {}
      await onCompleted?.();
    } catch (err: any) {
      setErrorMsg(err?.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-muted/30 flex flex-col" data-testid="setup-page">
      {/* 顶栏 */}
      <header className="h-14 border-b bg-background/95 px-6 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <BoyunjiLogoBoxed className="size-7 text-primary" />
          <span className="font-semibold text-sm">{t('ui:setup.headerTitle')}</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg bg-muted p-0.5 gap-0.5">
            {SUPPORTED_LANGUAGES.map((lang) => (
              <button
                key={lang}
                type="button"
                onClick={() => switchLanguage(lang)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-all cursor-pointer ${
                  currentLang === lang
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {t(`ui:lang.${lang}`)}
              </button>
            ))}
          </div>
          <ThemeSwitcher />
        </div>
      </header>

      <main className="flex-1 flex flex-col items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-3xl space-y-5">
          {/* 步骤条 */}
          <div className="grid grid-cols-5 gap-2">
            {STEPS.map((s) => {
              const Icon = s.icon;
              const active = step === s.id;
              const done = step > s.id;
              return (
                <div
                  key={s.id}
                  className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs transition-colors ${
                    active
                      ? 'border-primary bg-primary/10 text-primary font-semibold'
                      : done
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-border bg-card text-muted-foreground'
                  }`}
                >
                  <Icon className="size-4 shrink-0" />
                  <span className="truncate hidden sm:inline">
                    {s.id}. {t(s.titleKey)}
                  </span>
                </div>
              );
            })}
          </div>

          <Card className="shadow-md">
            <CardHeader>
              <CardTitle className="text-lg">
                {t('ui:setup.stepLabel', { step, title: t(STEPS[step - 1].titleKey) })}
              </CardTitle>
              <CardDescription className="text-xs">
                {t('ui:setup.cardDesc')}
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-4">
              {errorMsg && (
                <Alert variant="destructive" data-testid="setup-error-alert">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription className="text-xs ml-2">{errorMsg}</AlertDescription>
                </Alert>
              )}

              {step === 1 && (
                <div className="space-y-4">
                  {dbLoading ? (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground py-6">
                      <Loader2 className="size-4 animate-spin" />
                      <span>{t('ui:setup.dbChecking')}</span>
                    </div>
                  ) : (
                    <div className="rounded-lg border p-4 space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-muted-foreground">{t('ui:setup.tablesStatus')}</span>
                        <Badge variant={dbStatus?.tablesCreated ? 'default' : 'secondary'}>
                          {dbStatus?.tablesCreated
                            ? t('ui:setup.tablesReady', { count: dbStatus.tableCount ?? 0 })
                            : t('ui:setup.tablesPending')}
                        </Badge>
                      </div>
                      {dbStatus?.info?.database && (
                        <div className="flex items-center justify-between">
                          <span className="text-muted-foreground">{t('ui:setup.defaultDbLabel')}</span>
                          <span className="font-mono">
                            {dbStatus.info.host}:{dbStatus.info.port}/{dbStatus.info.database}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="rounded-lg border p-4 space-y-3 bg-muted/20">
                    <div className="text-xs font-medium">{t('ui:setup.dbConfigTitle')}</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-xs">{t('ui:setup.host')}</Label>
                        <Input value={dbHost} onChange={(e) => setDbHost(e.target.value)} placeholder="127.0.0.1" />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">{t('ui:setup.port')}</Label>
                        <Input value={dbPort} onChange={(e) => setDbPort(e.target.value)} placeholder="5432" />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">{t('ui:setup.database')}</Label>
                        <Input value={dbName} onChange={(e) => setDbName(e.target.value)} placeholder={t('ui:setup.databasePlaceholder')} />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">{t('ui:setup.adminUsername')}</Label>
                        <Input value={dbUser} onChange={(e) => setDbUser(e.target.value)} placeholder={t('ui:setup.usernamePlaceholder')} />
                      </div>
                      <div className="space-y-1 sm:col-span-2">
                        <Label className="text-xs">{t('ui:setup.adminPassword')}</Label>
                        <Input
                          type="password"
                          autoComplete="new-password"
                          value={dbPassword}
                          onChange={(e) => setDbPassword(e.target.value)}
                          placeholder={
                            dbStatus?.info?.hasSavedCredentials
                              ? t('ui:setup.passwordPlaceholderSaved')
                              : t('ui:setup.passwordPlaceholder')
                          }
                        />
                      </div>
                    </div>

                    <div className="rounded-md border border-border/70 bg-background/60 p-3 space-y-2.5">
                      <button
                        type="button"
                        onClick={() => setShowOptionalDbRoles((v) => !v)}
                        className="flex w-full items-center justify-between text-left text-xs font-medium text-foreground hover:text-primary transition-colors"
                      >
                        <span>{t('ui:setup.optionalRolesToggle')}</span>
                        <span className="text-[11px] text-muted-foreground">{showOptionalDbRoles ? '−' : '+'}</span>
                      </button>
                      {showOptionalDbRoles && (
                        <div className="space-y-3 pt-1">
                          <p className="text-[11px] text-muted-foreground leading-relaxed">
                            {t('ui:setup.optionalRolesHint')}
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div className="space-y-1">
                              <Label className="text-xs">{t('ui:setup.appDbUser')}</Label>
                              <Input
                                value={appDbUser}
                                onChange={(e) => setAppDbUser(e.target.value)}
                                placeholder="admin2_app_user"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs">{t('ui:setup.appDbPassword')}</Label>
                              <Input
                                type="password"
                                autoComplete="new-password"
                                value={appDbPassword}
                                onChange={(e) => setAppDbPassword(e.target.value)}
                                placeholder={t('ui:setup.reuseAdminPasswordPlaceholder')}
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs">{t('ui:setup.schedulerDbUser')}</Label>
                              <Input
                                value={schedulerDbUser}
                                onChange={(e) => setSchedulerDbUser(e.target.value)}
                                placeholder="admin2_scheduler_worker"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs">{t('ui:setup.schedulerDbPassword')}</Label>
                              <Input
                                type="password"
                                autoComplete="new-password"
                                value={schedulerDbPassword}
                                onChange={(e) => setSchedulerDbPassword(e.target.value)}
                                placeholder={t('ui:setup.reuseAdminPasswordPlaceholder')}
                              />
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    <label className="flex items-center gap-2 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={createDbIfMissing}
                        onChange={(e) => setCreateDbIfMissing(e.target.checked)}
                      />
                      <span>{t('ui:setup.createDbIfMissing')}</span>
                    </label>
                  </div>

                  {dbActionMsg && (
                    <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                      {dbActionMsg}
                    </div>
                  )}

                  {envNotice && (
                    <div className="rounded-lg border p-3 space-y-2 text-xs bg-muted/30">
                      <div className="font-medium">
                        {envNotice.written
                          ? t('ui:setup.envWritten', { path: envNotice.path })
                          : t('ui:setup.envManual')}
                      </div>
                      {envNotice.content && (
                        <pre className="rounded bg-background p-2.5 border text-[11px] font-mono overflow-x-auto select-all">
                          {envNotice.content}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              )}

              {step === 2 && (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label>{t('ui:setup.deploymentMode')}</Label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {(
                        [
                          ['multiTenant', t('ui:setup.multiTenantTitle'), t('ui:setup.multiTenantDesc')],
                          ['singleTenant', t('ui:setup.singleTenantTitle'), t('ui:setup.singleTenantDesc')],
                        ] as const
                      ).map(([val, title, desc]) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setMode(val)}
                          className={`text-left rounded-lg border p-3.5 transition-colors cursor-pointer ${
                            mode === val ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/40'
                          }`}
                        >
                          <div className="font-semibold text-sm">{title}</div>
                          <div className="text-xs text-muted-foreground mt-1">{desc}</div>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label>{t('ui:setup.allowedLoginMethods')}</Label>
                    <div className="flex flex-wrap gap-3">
                      {(
                        [
                          ['phone', t('ui:setup.methodPhone')],
                          ['email', t('ui:setup.methodEmail')],
                          ['username', t('ui:setup.methodUsername')],
                        ] as const
                      ).map(([key, label]) => (
                        <label
                          key={key}
                          className={`inline-flex items-center gap-2 rounded-md border px-3 py-2 text-xs font-medium cursor-pointer transition-colors ${
                            loginMethods[key]
                              ? 'border-primary bg-primary/5 text-foreground'
                              : 'border-border text-muted-foreground hover:bg-muted/40'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={loginMethods[key]}
                            onChange={() => toggleLoginMethod(key)}
                            className="accent-primary"
                          />
                          <span>{label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {step === 3 && (
                <ComplianceEditor
                  load={async () => ({ tier: complianceTier, settings: complianceSettings })}
                  save={async (v) => {
                    setComplianceTier(v.tier as 'basic' | 'standard' | 'strict');
                    setComplianceSettings(v.settings);
                  }}
                />
              )}

              {step === 4 && (
                <div className="space-y-3 max-w-md">
                  <div className="space-y-1.5">
                    <Label htmlFor="setup-admin-id">{t('ui:setup.adminIdLabel', { methods: identifierHintText })}</Label>
                    <Input
                      id="setup-admin-id"
                      placeholder={identifierPlaceholder}
                      value={adminIdentifier}
                      onChange={(e) => setAdminIdentifier(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="setup-admin-name">{t('ui:setup.displayNameLabel')}</Label>
                    <Input
                      id="setup-admin-name"
                      placeholder={mode === 'multiTenant' ? t('ui:setup.displayNameMulti') : t('ui:setup.displayNameSingle')}
                      value={adminDisplayName}
                      onChange={(e) => setAdminDisplayName(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="setup-admin-pwd">{t('ui:setup.adminPwdLabel')}</Label>
                    <Input
                      id="setup-admin-pwd"
                      type="password"
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="setup-admin-pwd2">{t('ui:setup.confirmPwdLabel')}</Label>
                    <Input
                      id="setup-admin-pwd2"
                      type="password"
                      value={adminConfirmPassword}
                      onChange={(e) => setAdminConfirmPassword(e.target.value)}
                    />
                  </div>
                </div>
              )}

              {step === 5 && (
                <div className="space-y-4 max-w-md">
                  {mode === 'singleTenant' ? (
                    <div className="space-y-1.5">
                      <Label htmlFor="setup-org-name">{t('ui:setup.orgNameLabel')}</Label>
                      <Input
                        id="setup-org-name"
                        value={orgName}
                        onChange={(e) => setOrgName(e.target.value)}
                      />
                    </div>
                  ) : (
                    <>
                      <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                        <input
                          type="checkbox"
                          checked={createInitialTenant}
                          onChange={(e) => setCreateInitialTenant(e.target.checked)}
                        />
                        <span>{t('ui:setup.createInitialTenant')}</span>
                      </label>
                      {createInitialTenant && (
                        <div className="space-y-3 pl-2 border-l-2 border-primary/30">
                          <div className="space-y-1.5">
                            <Label>{t('ui:setup.tenantNameLabel')}</Label>
                            <Input value={tenantName} onChange={(e) => setTenantName(e.target.value)} />
                          </div>
                          <div className="space-y-1.5">
                            <Label>{t('ui:setup.tenantSlugLabel')}</Label>
                            <Input value={tenantSlug} onChange={(e) => setTenantSlug(e.target.value)} />
                          </div>
                          <div className="space-y-1.5">
                            <Label>{t('ui:setup.tenantAdminIdLabel', { methods: identifierHintText })}</Label>
                            <Input
                              placeholder={identifierPlaceholder}
                              value={tenantAdminIdentifier}
                              onChange={(e) => setTenantAdminIdentifier(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1.5">
                            <Label>{t('ui:setup.tenantAdminPwdLabel')}</Label>
                            <Input
                              type="password"
                              value={tenantAdminPassword}
                              onChange={(e) => setTenantAdminPassword(e.target.value)}
                            />
                          </div>
                        </div>
                      )}
                    </>
                  )}
                  <label className="flex items-center gap-2 text-xs font-medium cursor-pointer pt-2 border-t">
                    <input
                      type="checkbox"
                      checked={loadSampleData}
                      onChange={(e) => setLoadSampleData(e.target.checked)}
                    />
                    <span>{t('ui:setup.loadSampleData')}</span>
                  </label>
                </div>
              )}

              <div className="flex items-center justify-between pt-4 border-t">
                <div className="flex items-center gap-2">
                  {step > 1 ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={submitting}
                      onClick={() => {
                        setErrorMsg(null);
                        setStep((s) => Math.max(1, s - 1));
                      }}
                    >
                      <ChevronLeft className="size-4 mr-1" />
                      {t('ui:setup.prevStep')}
                    </Button>
                  ) : (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={initLoading}
                        onClick={() => void handleTestDb()}
                      >
                        {t('ui:setup.testDbBtn')}
                      </Button>
                      {dbStatus?.tablesCreated && (
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={initLoading}
                          onClick={() => void handleInitDb(false, false)}
                          data-testid="setup-init-db-btn"
                        >
                          {initLoading && <Loader2 className="size-3.5 mr-1.5 animate-spin" />}
                          {t('ui:setup.recheckTablesBtn')}
                        </Button>
                      )}
                    </>
                  )}
                </div>

                {step === 1 ? (
                  dbStatus?.tablesCreated ? (
                    <Button type="button" onClick={handleNext} data-testid="setup-next-btn">
                      {t('ui:setup.nextStep')}
                      <ChevronRight className="size-4 ml-1" />
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      disabled={initLoading}
                      onClick={() => void handleInitDb(false, true)}
                      data-testid="setup-init-db-btn"
                    >
                      {initLoading && <Loader2 className="size-4 mr-1.5 animate-spin" />}
                      {t('ui:setup.initDbBtn')}
                      <ChevronRight className="size-4 ml-1" />
                    </Button>
                  )
                ) : step < 5 ? (
                  <Button type="button" onClick={handleNext} data-testid="setup-next-btn">
                    {t('ui:setup.nextStep')}
                    <ChevronRight className="size-4 ml-1" />
                  </Button>
                ) : (
                  <Button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleFinish()}
                    data-testid="setup-finish-btn"
                  >
                    {submitting && <Loader2 className="size-4 mr-1.5 animate-spin" />}
                    {t('ui:setup.finishBtn')}
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      </main>

      {/* 已有表防覆盖二次确认弹窗 */}
      <Dialog
        open={overwriteConfirm.open}
        onOpenChange={(open) => setOverwriteConfirm((prev) => ({ ...prev, open }))}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-600">
              <AlertTriangle className="size-5" />
              <span>{t('ui:setup.overwriteTitle')}</span>
            </DialogTitle>
            <DialogDescription>
              {t('ui:setup.overwriteDesc', { count: overwriteConfirm.tableCount })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOverwriteConfirm({ open: false, tableCount: 0 })}
            >
              {t('ui:setup.cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={initLoading}
              onClick={() => void handleInitDb(true, true)}
            >
              {t('ui:setup.confirmOverwrite')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
