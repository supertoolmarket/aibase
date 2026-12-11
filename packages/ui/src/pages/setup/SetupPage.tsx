import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  FileCheck2,
  Loader2,
  ShieldCheck,
  Sliders,
  Sparkles,
  UserCheck,
  Users,
} from 'lucide-react';
import type { EditableComplianceSettings } from '@supertoolmarket/admin-common';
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

const NO_BROWSER_SAVE_PROPS = {
  autoComplete: 'off',
  spellCheck: false,
  'data-lpignore': 'true',
  'data-1p-ignore': 'true',
  'data-bwignore': 'true',
  'data-form-type': 'other',
} as const;

const SECRET_MASK_STYLE = { WebkitTextSecurity: 'disc' } as React.CSSProperties;

export const SetupPage: React.FC<SetupPageProps> = ({ onCompleted }) => {
  const { t } = useTranslation();
  const { current: currentLang, switchLanguage } = useLanguageSwitch();
  const [wizardPath, setWizardPath] = useState<'choice' | 'quick' | 'manual' | 'quickDone'>(() => {
    try {
      const saved = parseInt(sessionStorage.getItem(SETUP_STEP_STORAGE_KEY) || '1', 10);
      return saved >= 2 && saved <= 5 ? 'manual' : 'choice';
    } catch {
      return 'choice';
    }
  });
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
    runtimeReady?: boolean;
    tableCount?: number;
    info?: { host?: string; port?: string; database?: string; username?: string; hasSavedCredentials?: boolean; appUser?: string; schedulerUser?: string };
  } | null>(null);
  const [dbHost, setDbHost] = useState('127.0.0.1');
  const [dbPort, setDbPort] = useState('5432');
  const [dbName, setDbName] = useState('aibase');
  const [dbUser, setDbUser] = useState('postgres');
  const [dbPassword, setDbPassword] = useState('');
  const [showDbPassword, setShowDbPassword] = useState(false);
  const [showDbConfig, setShowDbConfig] = useState(false);
  const [showAdvancedDbFields, setShowAdvancedDbFields] = useState(false);
  const [verifiedSignature, setVerifiedSignature] = useState<string | null>(null);
  const [showOptionalDbRoles, setShowOptionalDbRoles] = useState(false);
  const [appDbUser, setAppDbUser] = useState('admin2_app_user');
  const [appDbPassword, setAppDbPassword] = useState('');
  const [schedulerDbUser, setSchedulerDbUser] = useState('admin2_scheduler_worker');
  const [schedulerDbPassword, setSchedulerDbPassword] = useState('');
  const [createDbIfMissing, setCreateDbIfMissing] = useState(true);
  const [dbActionMsg, setDbActionMsg] = useState<string | null>(null);
  const [dbActionTone, setDbActionTone] = useState<'success' | 'warning'>('success');
  const [envNotice, setEnvNotice] = useState<{ written: boolean; path?: string; content?: string } | null>(null);
  const [dbLoading, setDbLoading] = useState(true);
  const [initLoading, setInitLoading] = useState(false);
  const [overwriteConfirm, setOverwriteConfirm] = useState<{ open: boolean; tableCount: number; pendingQuick?: boolean }>({
    open: false,
    tableCount: 0,
    pendingQuick: false,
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

  // Quick Experience config state
  const [quickMode, setQuickMode] = useState<'singleTenant' | 'multiTenant'>('singleTenant');
  const [quickPassword, setQuickPassword] = useState('');
  const [showQuickPassword, setShowQuickPassword] = useState(false);
  const [copiedQuickPwd, setCopiedQuickPwd] = useState(false);
  const [copiedQuickAll, setCopiedQuickAll] = useState(false);
  const [downloadedQuick, setDownloadedQuick] = useState(false);
  const [quickResult, setQuickResult] = useState<{
    mode: 'singleTenant' | 'multiTenant';
    credentials: Array<{
      tenantSlug: string;
      tenantName: string;
      roleCode: string;
      roleLabel: string;
      displayName: string;
      username: string;
      phone: string;
      email: string;
      department?: string;
    }>;
    seededPluginItems?: string[];
    seederWarnings?: string[];
  } | null>(null);

  const loadDbStatus = useCallback(async (retries = 0, requireTables = false, silent = false, hydrate = !silent) => {
    if (!silent) {
      setDbLoading(true);
    }
    try {
      let res: any = null;
      for (let i = 0; i <= retries; i++) {
        try {
          res = await apiGet<any>('/setup/db-status');
          if (!requireTables || (!res?.switching && res?.connected && res?.tablesCreated && res?.runtimeReady !== false)) {
            break;
          }
        } catch (err: any) {
          if (i >= retries) {
            throw err;
          }
        }
        if (i < retries) {
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      if (!res?.switching) {
        setDbStatus(res);
        if (hydrate && res && !(res.connected && res.tablesCreated && res.runtimeReady !== false)) {
          setStep(1);
        }
        if (hydrate && res?.info) {
          if (res.info.host) setDbHost(res.info.host);
          if (res.info.port) setDbPort(String(res.info.port));
          if (res.info.database) setDbName(res.info.database);
          if (res.info.username) setDbUser(res.info.username);
          if (res.info.appUser) setAppDbUser(res.info.appUser);
          if (res.info.schedulerUser) setSchedulerDbUser(res.info.schedulerUser);
        }
      }
      return res;
    } catch (err: any) {
      setErrorMsg(err?.message);
      return null;
    } finally {
      if (!silent) {
        setDbLoading(false);
      }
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

  const buildDbPayload = (passwordOverride?: string) => ({
    host: dbHost.trim() || undefined,
    port: dbPort.trim() || undefined,
    database: dbName.trim() || undefined,
    username: dbUser.trim() || undefined,
    password: (passwordOverride !== undefined ? passwordOverride : dbPassword) || undefined,
    appUser: appDbUser.trim() || undefined,
    appPassword: appDbPassword || undefined,
    schedulerUser: schedulerDbUser.trim() || undefined,
    schedulerPassword: schedulerDbPassword || undefined,
    createDatabaseIfMissing: createDbIfMissing,
  });

  const savedHost = dbStatus?.info?.host || '127.0.0.1';
  const savedPort = String(dbStatus?.info?.port || '5432');
  const savedDb = dbStatus?.info?.database || 'aibase';
  const savedUser = dbStatus?.info?.username || 'postgres';
  const dbTargetChanged =
    Boolean(dbStatus?.info?.database) &&
    (dbHost.trim() !== savedHost || dbPort.trim() !== savedPort || dbName.trim() !== savedDb);
  const dbAuthIdentityChanged =
    Boolean(dbStatus?.info?.database || dbStatus?.info?.username) &&
    (dbHost.trim() !== savedHost || dbPort.trim() !== savedPort || dbUser.trim() !== savedUser);
  const dbIdentityChanged = dbTargetChanged || dbAuthIdentityChanged;
  const dbFormDirty = dbIdentityChanged || Boolean(dbPassword);
  const currentDbSignature = `${dbHost.trim()}:${dbPort.trim()}/${dbName.trim()}@${dbUser.trim()}|${dbPassword}`;

  const validateDbInputs = (requireRolesDistinct = false): string | null => {
    if ((!dbStatus?.info?.hasSavedCredentials || dbAuthIdentityChanged) && !dbPassword) {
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
    setDbActionTone('success');
    const validationErr = validateDbInputs(false);
    if (validationErr) {
      setErrorMsg(validationErr);
      return;
    }
    setInitLoading(true);
    try {
      const res = await apiPost<any>('/setup/test-db', buildDbPayload());
      if (!res?.ok) {
        setVerifiedSignature(null);
        setShowDbConfig(true);
        setShowAdvancedDbFields(true);
        setErrorMsg(res?.message);
      } else {
        setVerifiedSignature(currentDbSignature);
        const missingDb = res.databaseExists === false;
        setDbActionTone(missingDb ? 'warning' : 'success');
        if (missingDb) {
          setShowAdvancedDbFields(true);
        }
        // A successful probe may point at a different database. Only db-status
        // after server activation can certify that the wizard's API is ready.
        if (res?.message) setDbActionMsg(res.message);
      }
    } catch (err: any) {
      setVerifiedSignature(null);
      setShowDbConfig(true);
      setShowAdvancedDbFields(true);
      setErrorMsg(err?.message);
    } finally {
      setInitLoading(false);
    }
  };

  const handleInitDb = async (confirmOverwrite: boolean, advanceOnSuccess = false) => {
    setErrorMsg(null);
    setDbActionMsg(null);
    if (dbLoading || initLoading) return;
    const payload = buildDbPayload();
    const validationErr = validateDbInputs(true);
    if (validationErr) {
      setErrorMsg(validationErr);
      return;
    }
    setInitLoading(true);
    try {
      const res = await apiPost<any>('/setup/init-db', {
        ...payload,
        confirmOverwrite,
        writeEnvFile: true,
      });
      if (res?.needConfirm || res?.alreadyExists) {
        setOverwriteConfirm({ open: true, tableCount: res.tableCount ?? 0, pendingQuick: false });
        return;
      }
      setOverwriteConfirm({ open: false, tableCount: 0, pendingQuick: false });
      if (res?.message) setDbActionMsg(res.message);
      if (res?.envContent || res?.envWritten !== undefined) {
        setEnvNotice({
          written: !!res.envWritten,
          path: res.envPath,
          content: res.envContent,
        });
      }
      if (!res?.ok || res?.envWritten === false) {
        setErrorMsg(res?.message || t('ui:setup.quickDbNotReadyErr'));
        return;
      }
      const refreshed = await loadDbStatus(24, true, true);
      if (refreshed?.connected && refreshed?.tablesCreated && refreshed?.runtimeReady !== false && !refreshed?.switching &&
          refreshed.info?.host === payload.host && String(refreshed.info?.port) === String(payload.port) &&
          refreshed.info?.database === payload.database && refreshed.info?.username === payload.username) {
        setVerifiedSignature(currentDbSignature);
        setShowDbConfig(false);
        if (advanceOnSuccess && wizardPath === 'manual') {
          setStep(2);
        }
      } else {
        setErrorMsg(t('ui:setup.quickDbNotReadyErr'));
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
    if (step === 1 && (!dbHealthyAndReady || dbIdentityChanged || (dbFormDirty && verifiedSignature !== currentDbSignature))) {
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
      setErrorMsg(err?.message || t('ui:setup.quickDbNotReadyErr'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickFinish = async (confirmOverwrite = false) => {
    setErrorMsg(null);
    if (quickPassword.length < 8 || !/^(?=.*[A-Za-z])(?=.*\d).+$/.test(quickPassword)) {
      setErrorMsg(t('ui:setup.errQuickPwdPolicy'));
      return;
    }

    let readyForQuick = dbHealthyAndReady && !dbTargetChanged && !(dbFormDirty && verifiedSignature !== currentDbSignature);

    if (!readyForQuick) {
      const triedAutoDefault = !showDbConfig && !dbPassword && !dbStatus?.info?.hasSavedCredentials;
      if (showDbConfig) {
        const validationErr = validateDbInputs(true);
        if (validationErr) {
          setErrorMsg(validationErr);
          return;
        }
      }
      const attemptPassword = triedAutoDefault ? 'postgres' : dbPassword;
      const attemptPayload = buildDbPayload(attemptPassword);

      setSubmitting(true);
      try {
        const testRes = await apiPost<any>('/setup/test-db', attemptPayload);
        if (!testRes?.ok) {
          const reason = testRes?.message || t('ui:setup.quickDbNotReadyErr');
          setVerifiedSignature(null);
          setShowDbConfig(true);
          setShowAdvancedDbFields(true);
          setErrorMsg(triedAutoDefault ? t('ui:setup.quickDbDefaultFailedPrompt', { reason }) : reason);
          return;
        }

        // Automatically initialize tables and persist .env when storage is missing, uninitialized, or fallback-only
        const needsInitDb =
          confirmOverwrite ||
          !testRes?.hasTables ||
          testRes?.databaseExists === false ||
          dbStatus?.runtimeReady === false ||
          !dbStatus?.connected ||
          dbTargetChanged;

        if (needsInitDb) {
          const initRes = await apiPost<any>('/setup/init-db', {
            ...attemptPayload,
            confirmOverwrite,
            writeEnvFile: true,
          });
          if (initRes?.needConfirm || initRes?.alreadyExists) {
            setOverwriteConfirm({ open: true, tableCount: initRes.tableCount ?? 0, pendingQuick: true });
            return;
          }
          setOverwriteConfirm({ open: false, tableCount: 0, pendingQuick: false });
          if (!initRes?.ok) {
            const reason = initRes?.message || t('ui:setup.quickDbNotReadyErr');
            setShowDbConfig(true);
            setShowAdvancedDbFields(true);
            setErrorMsg(triedAutoDefault ? t('ui:setup.quickDbDefaultFailedPrompt', { reason }) : reason);
            return;
          }
          const refreshed = await loadDbStatus(28, true, true);
          if (!refreshed?.connected || !refreshed?.tablesCreated) {
            setShowDbConfig(true);
            setErrorMsg(t('ui:setup.quickDbNotReadyErr'));
            return;
          }
        } else {
          setDbStatus((prev) => ({
            ...prev,
            connected: true,
            tablesCreated: true,
            tableCount: testRes.tableCount ?? prev?.tableCount ?? 0,
          }));
        }

        if (triedAutoDefault && attemptPassword) {
          setDbPassword(attemptPassword);
        }
        setVerifiedSignature(currentDbSignature);
        setShowDbConfig(false);
        readyForQuick = true;
      } catch (testErr: any) {
        const reason = testErr?.message || t('ui:setup.quickDbNotReadyErr');
        setVerifiedSignature(null);
        setShowDbConfig(true);
        setShowAdvancedDbFields(true);
        setErrorMsg(triedAutoDefault ? t('ui:setup.quickDbDefaultFailedPrompt', { reason }) : reason);
        return;
      } finally {
        setSubmitting(false);
      }
    }

    if (!readyForQuick) {
      setShowDbConfig(true);
      setErrorMsg(t('ui:setup.quickDbNotReadyErr'));
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiPost<any>('/setup/quick', {
        mode: quickMode,
        password: quickPassword,
      });
      try {
        sessionStorage.removeItem(SETUP_STEP_STORAGE_KEY);
      } catch {}
      setQuickResult({
        mode: res?.mode || quickMode,
        credentials: Array.isArray(res?.credentials) ? res.credentials : [],
        seededPluginItems: Array.isArray(res?.seededPluginItems) ? res.seededPluginItems : [],
        seederWarnings: Array.isArray(res?.seederWarnings) ? res.seederWarnings : [],
      });
      setWizardPath('quickDone');
    } catch (err: any) {
      const msg = String(err?.message || '');
      setShowDbConfig(true);
      setShowAdvancedDbFields(true);
      setErrorMsg(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyQuickPassword = async () => {
    try {
      await navigator?.clipboard?.writeText(quickPassword);
      setCopiedQuickPwd(true);
      setTimeout(() => setCopiedQuickPwd(false), 2000);
    } catch {}
  };

  const formatWorkflowLabel = (rawItem: string): string => {
    if (rawItem.includes('expense_reimbursement_approval')) {
      return t('ui:setup.workflowExpenseLabel');
    }
    if (rawItem.includes('leave_multi_form_demo')) {
      return t('ui:setup.workflowLeaveLabel');
    }
    return rawItem;
  };

  const buildQuickSummaryText = (): string => {
    if (!quickResult) return '';
    const portalUrl = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
    const modeLabel =
      quickResult.mode === 'multiTenant'
        ? t('ui:setup.quickScopeMultiTitle')
        : t('ui:setup.quickScopeSingleTitle');
    const workflowNames = (quickResult.seededPluginItems || []).map((item) => formatWorkflowLabel(item)).join(' / ');
    const accountLines = quickResult.credentials.map((cred) => {
      const deptPart = cred.department ? ` · ${cred.department}` : '';
      return `- [${cred.tenantName}] ${cred.displayName} (${cred.roleLabel}${deptPart}): ${cred.username} / ${cred.phone} / ${cred.email}`;
    });
    return [
      `=== ${t('ui:setup.quickExportTitle')} ===`,
      portalUrl ? `${t('ui:setup.quickExportUrl')}: ${portalUrl}` : null,
      `${t('ui:setup.quickExportMode')}: ${modeLabel}`,
      `${t('ui:setup.quickExportPwd')}: ${quickPassword}`,
      workflowNames ? `${t('ui:setup.quickExportFlows')}: ${workflowNames}` : null,
      '',
      `${t('ui:setup.quickExportGuide')}:`,
      `  1. ${t('ui:setup.quickGuideStep1')}`,
      `  2. ${t('ui:setup.quickGuideStep2')}`,
      `  3. ${t('ui:setup.quickGuideStep3')}`,
      '',
      `${t('ui:setup.quickExportAccounts')}:`,
      ...accountLines,
      '',
    ]
      .filter((line): line is string => line !== null)
      .join('\n');
  };

  const handleCopyQuickAllInfo = async () => {
    const content = buildQuickSummaryText();
    if (!content) return;
    try {
      await navigator?.clipboard?.writeText(content);
      setCopiedQuickAll(true);
      setTimeout(() => setCopiedQuickAll(false), 2500);
    } catch {}
  };

  const handleDownloadQuickInfo = () => {
    const content = buildQuickSummaryText();
    if (!content || typeof document === 'undefined' || typeof URL?.createObjectURL !== 'function') return;
    try {
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `aibase-trial-accounts-${quickResult?.mode || 'demo'}.txt`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setDownloadedQuick(true);
      setTimeout(() => setDownloadedQuick(false), 2500);
    } catch {}
  };

  const dbHealthyAndReady = Boolean(dbStatus?.connected && dbStatus?.tablesCreated && dbStatus?.runtimeReady !== false);

  const renderDbConnectionSection = (modeContext: 'quick' | 'manual') => {
    const isQuickMode = modeContext === 'quick';
    const showPanelActions = !isQuickMode && Boolean(dbStatus?.tablesCreated);
    const panelDbFormVisible = isQuickMode ? showDbConfig : !dbHealthyAndReady || showDbConfig;
    const advancedDbVisible = showDbConfig || showAdvancedDbFields;
    const targetSummary = `${dbHost.trim()}:${dbPort.trim()}/${dbName.trim()}`;
    return (
      <div className="space-y-3">
        {dbLoading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground py-4">
            <Loader2 className="size-4 animate-spin" />
            <span>{t('ui:setup.dbChecking')}</span>
          </div>
        ) : (
          <div
            className={`rounded-lg px-4 py-2.5 space-y-1.5 text-xs ${
              dbHealthyAndReady ? 'bg-emerald-500/8' : 'bg-muted/50'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className={`size-2 rounded-full shrink-0 ${
                    dbHealthyAndReady ? 'bg-emerald-500' : 'bg-amber-500'
                  }`}
                />
                <span className="font-medium">
                  {dbHealthyAndReady ? t('ui:setup.tablesReady') : t('ui:setup.tablesPending')}
                </span>
                {(dbStatus?.info?.database || dbName) && (
                  <span className="text-muted-foreground text-[11px]">
                    {targetSummary}
                  </span>
                )}
              </div>
              {dbHealthyAndReady || isQuickMode ? (
                <button
                  type="button"
                  data-testid="setup-quick-db-toggle"
                  onClick={() => {
                    setShowDbConfig((v) => !v);
                    setShowAdvancedDbFields(true);
                  }}
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                >
                  <span>{showDbConfig ? t('ui:setup.dbToggleHide') : t('ui:setup.dbToggleModify')}</span>
                  {showDbConfig ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="setup-db-advanced-toggle"
                  onClick={() => setShowAdvancedDbFields((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                >
                  <span>{showAdvancedDbFields ? t('ui:setup.dbAdvancedHide') : t('ui:setup.dbAdvancedToggle')}</span>
                  {showAdvancedDbFields ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                </button>
              )}
            </div>
            {!dbHealthyAndReady && (
              <p className="text-[11px] text-muted-foreground leading-relaxed pl-4">
                {isQuickMode
                  ? showDbConfig
                    ? t('ui:setup.quickDbWarnNeedFix')
                    : t('ui:setup.quickDbDefaultAutoHint')
                  : t('ui:setup.dbPendingSimple', { target: dbName || 'aibase' })}
              </p>
            )}
          </div>
        )}

        {/* Keep DB inputs mounted in DOM inside hidden container when collapsed so automation & advanced overrides work seamlessly */}
        <div hidden={!panelDbFormVisible} className="space-y-4 pt-1">
          <div className="space-y-3">
            {/* Use masked text input (not type="password") so browsers never save/autofill DB secrets into user login */}
            <div className="space-y-1">
              <Label className="text-xs">{t('ui:setup.adminPassword')}</Label>
              <div className="relative">
                <Input
                  name="setup_db_secret"
                  data-testid="setup-db-password"
                  type="text"
                  style={showDbPassword ? undefined : SECRET_MASK_STYLE}
                  {...NO_BROWSER_SAVE_PROPS}
                  value={dbPassword}
                  onChange={(e) => setDbPassword(e.target.value)}
                  placeholder={
                    dbStatus?.info?.hasSavedCredentials
                      ? t('ui:setup.passwordPlaceholderSaved')
                      : t('ui:setup.passwordPlaceholder')
                  }
                  className="pr-9"
                />
                <button
                  type="button"
                  onClick={() => setShowDbPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  aria-label="toggle database password visibility"
                >
                  {showDbPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
            </div>

            <div hidden={!advancedDbVisible} className="space-y-3 pt-2 border-t">
              <div className="text-xs font-medium text-muted-foreground">{t('ui:setup.dbConfigTitle')}</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">{t('ui:setup.host')}</Label>
                  <Input name="setup_db_host" {...NO_BROWSER_SAVE_PROPS} value={dbHost} onChange={(e) => setDbHost(e.target.value)} placeholder="127.0.0.1" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">{t('ui:setup.port')}</Label>
                  <Input name="setup_db_port" {...NO_BROWSER_SAVE_PROPS} value={dbPort} onChange={(e) => setDbPort(e.target.value)} placeholder="5432" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">{t('ui:setup.database')}</Label>
                  <Input name="setup_db_name" {...NO_BROWSER_SAVE_PROPS} value={dbName} onChange={(e) => setDbName(e.target.value)} placeholder={t('ui:setup.databasePlaceholder')} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">{t('ui:setup.adminUsername')}</Label>
                  <Input name="setup_db_role" {...NO_BROWSER_SAVE_PROPS} value={dbUser} onChange={(e) => setDbUser(e.target.value)} placeholder={t('ui:setup.usernamePlaceholder')} />
                </div>
              </div>

              <div className="border-t pt-3 space-y-2.5">
                <button
                  type="button"
                  onClick={() => setShowOptionalDbRoles((v) => !v)}
                  className="flex w-full items-center justify-between text-left text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                >
                  <span>{t('ui:setup.optionalRolesToggle')}</span>
                  <span className="text-[11px]">{showOptionalDbRoles ? '−' : '+'}</span>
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
                          name="setup_app_db_role"
                          {...NO_BROWSER_SAVE_PROPS}
                          value={appDbUser}
                          onChange={(e) => setAppDbUser(e.target.value)}
                          placeholder="admin2_app_user"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">{t('ui:setup.appDbPassword')}</Label>
                        <Input
                          name="setup_app_db_secret"
                          type="text"
                          style={SECRET_MASK_STYLE}
                          {...NO_BROWSER_SAVE_PROPS}
                          value={appDbPassword}
                          onChange={(e) => setAppDbPassword(e.target.value)}
                          placeholder={t('ui:setup.reuseAdminPasswordPlaceholder')}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">{t('ui:setup.schedulerDbUser')}</Label>
                        <Input
                          name="setup_scheduler_db_role"
                          {...NO_BROWSER_SAVE_PROPS}
                          value={schedulerDbUser}
                          onChange={(e) => setSchedulerDbUser(e.target.value)}
                          placeholder="admin2_scheduler_worker"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">{t('ui:setup.schedulerDbPassword')}</Label>
                        <Input
                          name="setup_scheduler_db_secret"
                          type="text"
                          style={SECRET_MASK_STYLE}
                          {...NO_BROWSER_SAVE_PROPS}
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
          </div>

          {(showPanelActions || isQuickMode) && (
            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={initLoading || dbLoading}
                onClick={() => void handleTestDb()}
              >
                {t('ui:setup.testDbBtn')}
              </Button>
              {!isQuickMode &&
                (dbStatus?.tablesCreated ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={initLoading || dbLoading}
                    onClick={() => void handleInitDb(false, false)}
                    data-testid="setup-quick-init-db-btn"
                  >
                    {initLoading && <Loader2 className="size-3.5 mr-1.5 animate-spin" />}
                    {t('ui:setup.recheckTablesBtn')}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    disabled={initLoading || dbLoading}
                    onClick={() => void handleInitDb(false, false)}
                    data-testid="setup-quick-init-db-btn"
                  >
                    {initLoading && <Loader2 className="size-3.5 mr-1.5 animate-spin" />}
                    {t('ui:setup.initDbBtn')}
                  </Button>
                ))}
            </div>
          )}
        </div>

        {dbActionMsg && (
          <div
            className={`rounded-md border px-3 py-2 text-xs ${
              dbActionTone === 'warning'
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
            }`}
          >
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
    );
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
          {wizardPath === 'manual' && (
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
          )}

          {wizardPath === 'choice' && (
            <Card className="shadow-md" data-testid="setup-choice-card">
              <CardHeader className="pb-4">
                <CardTitle className="text-lg">{t('ui:setup.choiceTitle')}</CardTitle>
                <CardDescription className="text-xs leading-relaxed">
                  {t('ui:setup.choiceDesc')}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {errorMsg && (
                  <Alert variant="destructive" data-testid="setup-error-alert">
                    <AlertCircle className="h-4 w-4" />
                    <AlertDescription className="text-xs ml-2">{errorMsg}</AlertDescription>
                  </Alert>
                )}

                <div
                  className={`rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
                    dbHealthyAndReady ? 'bg-emerald-500/8' : 'bg-muted/50'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`size-2 rounded-full shrink-0 ${
                        dbLoading ? 'bg-muted-foreground animate-pulse' : dbHealthyAndReady ? 'bg-emerald-500' : 'bg-amber-500'
                      }`}
                    />
                    <span className="font-medium">
                      {dbLoading
                        ? t('ui:setup.dbChecking')
                        : dbHealthyAndReady
                          ? t('ui:setup.tablesReady')
                          : t('ui:setup.tablesPending')}
                    </span>
                    <span className="text-muted-foreground text-[11px]">
                      {`${dbStatus?.info?.host || dbHost}:${dbStatus?.info?.port || dbPort}/${dbStatus?.info?.database || dbName}`}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" data-testid="setup-quick-choice-banner">
                  <div className="rounded-xl border border-primary/40 bg-primary/5 p-5 flex flex-col justify-between gap-4">
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <Sparkles className="size-4 text-primary" />
                        <Badge variant="secondary" className="text-[11px] bg-primary/10 text-primary border-0">
                          {t('ui:setup.quickChoiceBadge')}
                        </Badge>
                      </div>
                      <div className="text-sm font-semibold text-foreground">{t('ui:setup.quickChoiceTitle')}</div>
                      <div className="text-xs text-muted-foreground leading-relaxed">
                        {t('ui:setup.quickChoiceDesc')}
                      </div>
                    </div>
                    <Button
                      type="button"
                      className="w-full"
                      data-testid="setup-quick-mode-btn"
                      onClick={() => {
                        setErrorMsg(null);
                        setShowDbConfig(false);
                        setWizardPath('quick');
                      }}
                    >
                      {t('ui:setup.quickEnterBtn')}
                      <ChevronRight className="size-4 ml-1" />
                    </Button>
                  </div>

                  <div className="rounded-xl border border-border p-5 flex flex-col justify-between gap-4">
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <Sliders className="size-4 text-muted-foreground" />
                        <Badge variant="outline" className="text-[11px] font-normal">
                          {t('ui:setup.manualChoiceBadge')}
                        </Badge>
                      </div>
                      <div className="text-sm font-semibold text-foreground">{t('ui:setup.manualChoiceTitle')}</div>
                      <div className="text-xs text-muted-foreground leading-relaxed">
                        {t('ui:setup.manualChoiceDesc')}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full"
                      data-testid="setup-manual-mode-btn"
                      onClick={() => {
                        setErrorMsg(null);
                        setWizardPath('manual');
                        setStep(1);
                      }}
                    >
                      {t('ui:setup.manualEnterBtn')}
                      <ChevronRight className="size-4 ml-1" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {wizardPath === 'quick' && (
            <Card className="shadow-md">
              <CardHeader className="pb-4">
                <CardTitle className="flex items-center gap-2 text-lg">
                  <Sparkles className="size-5 text-primary" />
                  <span>{t('ui:setup.quickCardTitle')}</span>
                </CardTitle>
                <CardDescription className="text-xs leading-relaxed">
                  {t('ui:setup.quickCardDesc')}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-5">
                {errorMsg && (
                  <Alert variant="destructive" data-testid="setup-error-alert">
                    <AlertCircle className="h-4 w-4" />
                    <AlertDescription className="text-xs ml-2">{errorMsg}</AlertDescription>
                  </Alert>
                )}

                <div className="rounded-xl bg-muted/40 p-3.5 space-y-2 text-xs text-muted-foreground">
                  <div className="flex items-center gap-2.5 text-foreground/90">
                    <Building2 className="size-4 text-primary shrink-0" />
                    <span>{t('ui:setup.quickFeatureDept')}</span>
                  </div>
                  <div className="flex items-center gap-2.5 text-foreground/90">
                    <Users className="size-4 text-primary shrink-0" />
                    <span>{t('ui:setup.quickFeatureUsers')}</span>
                  </div>
                  <div className="flex items-center gap-2.5 text-foreground/90">
                    <FileCheck2 className="size-4 text-primary shrink-0" />
                    <span>{t('ui:setup.quickFeatureFlows')}</span>
                  </div>
                </div>

                {renderDbConnectionSection('quick')}

                <div className="space-y-2">
                  <Label>{t('ui:setup.deploymentMode')}</Label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {(
                      [
                        ['singleTenant', t('ui:setup.quickScopeSingleTitle'), t('ui:setup.quickScopeSingleDesc')],
                        ['multiTenant', t('ui:setup.quickScopeMultiTitle'), t('ui:setup.quickScopeMultiDesc')],
                      ] as const
                    ).map(([val, title, desc]) => (
                      <button
                        key={val}
                        type="button"
                        data-testid={`setup-quick-mode-${val}`}
                        onClick={() => setQuickMode(val)}
                        className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
                          quickMode === val
                            ? 'border-primary bg-primary/5'
                            : 'border-border hover:bg-muted/40'
                        }`}
                      >
                        <div className="font-semibold text-sm flex items-center justify-between gap-2">
                          <span>{title}</span>
                          {quickMode === val && <CheckCircle2 className="size-4 text-primary shrink-0" />}
                        </div>
                        <div className="text-xs text-muted-foreground mt-1.5 leading-relaxed">{desc}</div>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5 max-w-lg">
                  <Label htmlFor="setup-quick-password">{t('ui:setup.quickPasswordLabel')}</Label>
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <Input
                        id="setup-quick-password"
                        name="setup_trial_shared_passcode"
                        data-testid="setup-quick-password"
                        type="text"
                        style={showQuickPassword ? undefined : SECRET_MASK_STYLE}
                        {...NO_BROWSER_SAVE_PROPS}
                        value={quickPassword}
                        onChange={(e) => setQuickPassword(e.target.value)}
                        placeholder={t('ui:setup.quickPasswordPlaceholder')}
                        className="pr-9"
                      />
                      <button
                        type="button"
                        onClick={() => setShowQuickPassword((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        aria-label="toggle password visibility"
                      >
                        {showQuickPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                      </button>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setQuickPassword('Demo@12345');
                        setShowQuickPassword(true);
                      }}
                    >
                      {t('ui:setup.quickFillDemoPwd')}
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-4 border-t">
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={submitting}
                      data-testid="setup-quick-back-choice-btn"
                      onClick={() => {
                        setErrorMsg(null);
                        setWizardPath('choice');
                      }}
                    >
                      <ChevronLeft className="size-4 mr-1" />
                      {t('ui:setup.quickBackChoice')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={submitting}
                      data-testid="setup-manual-continue-btn"
                      onClick={() => {
                        setErrorMsg(null);
                        setWizardPath('manual');
                        setStep(dbStatus?.tablesCreated ? 2 : 1);
                      }}
                    >
                      {t('ui:setup.quickBackManual')}
                      <ChevronRight className="size-4 ml-1" />
                    </Button>
                  </div>
                  <Button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleQuickFinish(false)}
                    data-testid="setup-quick-finish-btn"
                  >
                    {submitting && <Loader2 className="size-4 mr-1.5 animate-spin" />}
                    {dbHealthyAndReady ? t('ui:setup.quickStartBtn') : t('ui:setup.quickAutoInitStartBtn')}
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          {wizardPath === 'quickDone' && quickResult && (
            <Card className="shadow-md" data-testid="setup-quick-done-card">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="size-5" />
                  <span>{t('ui:setup.quickDoneTitle')}</span>
                </CardTitle>
                <CardDescription className="text-xs leading-relaxed">
                  {t('ui:setup.quickDoneDesc')}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {quickResult.seederWarnings && quickResult.seederWarnings.length > 0 && (
                  <Alert variant="destructive">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertDescription className="text-xs ml-2">
                      {quickResult.seederWarnings.join('；')}
                    </AlertDescription>
                  </Alert>
                )}

                <div className="rounded-xl bg-emerald-500/8 p-4 space-y-2 text-xs">
                  {(
                    [
                      ['1', t('ui:setup.quickGuideStep1')],
                      ['2', t('ui:setup.quickGuideStep2')],
                      ['3', t('ui:setup.quickGuideStep3')],
                    ] as const
                  ).map(([num, text]) => (
                    <div key={num} className="flex items-start gap-2.5">
                      <span className="size-5 rounded-full bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 font-semibold flex items-center justify-center shrink-0 text-[11px]">
                        {num}
                      </span>
                      <span className="leading-5 text-foreground/90">{text}</span>
                    </div>
                  ))}
                </div>

                {quickResult.seededPluginItems && quickResult.seededPluginItems.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 text-xs px-1">
                    <span className="text-muted-foreground">{t('ui:setup.quickSeededWorkflows')}</span>
                    {quickResult.seededPluginItems.map((item) => (
                      <Badge key={item} variant="secondary" className="font-normal">
                        {formatWorkflowLabel(item)}
                      </Badge>
                    ))}
                  </div>
                )}

                <div className="overflow-x-auto rounded-lg border">
                  <table className="w-full text-xs">
                    <thead className="bg-muted/50 text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 text-left font-medium">{t('ui:setup.quickColTenant')}</th>
                        <th className="px-3 py-2 text-left font-medium">{t('ui:setup.quickColRoleDept')}</th>
                        <th className="px-3 py-2 text-left font-medium">{t('ui:setup.quickColIdentifiers')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {quickResult.credentials.map((cred) => (
                        <tr key={`${cred.tenantSlug}-${cred.username}`}>
                          <td className="px-3 py-2 align-top">
                            <div className="font-medium">{cred.tenantName}</div>
                            {quickResult.mode === 'multiTenant' && (
                              <div className="text-[11px] text-muted-foreground">{cred.tenantSlug}</div>
                            )}
                          </td>
                          <td className="px-3 py-2 align-top">
                            <div className="font-medium">{cred.displayName}</div>
                            <div className="text-[11px] text-muted-foreground">
                              {cred.roleLabel}{cred.department ? ` · ${cred.department}` : ''}
                            </div>
                          </td>
                          <td className="px-3 py-2 align-top font-mono text-[11px] space-y-0.5">
                            <div>{cred.username}</div>
                            <div className="text-muted-foreground">{cred.phone}</div>
                            <div className="text-muted-foreground">{cred.email}</div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => void handleCopyQuickPassword()}>
                      <Copy className="size-3.5 mr-1.5" />
                      {copiedQuickPwd ? t('ui:setup.quickPwdCopied') : `${t('ui:setup.quickCopyPwd')} (${quickPassword})`}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="setup-quick-copy-all-btn"
                      onClick={() => void handleCopyQuickAllInfo()}
                    >
                      <Copy className="size-3.5 mr-1.5" />
                      {copiedQuickAll ? t('ui:setup.quickAllInfoCopied') : t('ui:setup.quickCopyAllInfo')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="setup-quick-download-btn"
                      onClick={handleDownloadQuickInfo}
                    >
                      <Download className="size-3.5 mr-1.5" />
                      {downloadedQuick ? t('ui:setup.quickDownloaded') : t('ui:setup.quickDownloadInfo')}
                    </Button>
                  </div>
                  <Button
                    type="button"
                    data-testid="setup-quick-login-btn"
                    onClick={() => void onCompleted?.()}
                  >
                    {t('ui:setup.quickGoLogin')}
                    <ChevronRight className="size-4 ml-1" />
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          {wizardPath === 'manual' && (
          <Card className="shadow-md">
            <CardHeader>
              <CardTitle className="text-lg">
                {step === 1 && dbStatus?.tablesCreated
                  ? t('ui:setup.dbReadyTitle')
                  : t('ui:setup.stepLabel', { step, title: t(STEPS[step - 1].titleKey) })}
              </CardTitle>
              <CardDescription className="text-xs leading-relaxed">
                {step === 1 && dbStatus?.tablesCreated
                  ? dbStatus?.info?.database
                    ? t('ui:setup.dbReadySub', {
                        target: `${dbStatus.info.host}:${dbStatus.info.port}/${dbStatus.info.database}`,
                        count: dbStatus.tableCount ?? 0,
                      })
                    : t('ui:setup.dbReadySubShort')
                  : t('ui:setup.cardDesc')}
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
                  {renderDbConnectionSection('manual')}
                </div>
              )}

              {step === 2 && (
                <div className="space-y-4">
                  <div className="rounded-lg bg-muted/40 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">{t('ui:setup.quickStep2Banner')}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="shrink-0"
                      data-testid="setup-step2-quick-btn"
                      onClick={() => {
                        setErrorMsg(null);
                        setShowDbConfig(false);
                        setWizardPath('quick');
                      }}
                    >
                      <Sparkles className="size-3.5 mr-1.5 text-primary" />
                      {t('ui:setup.quickEnterBtn')}
                    </Button>
                  </div>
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
                      name="setup-login-identifier"
                      autoComplete="section-setup username"
                      placeholder={identifierPlaceholder}
                      value={adminIdentifier}
                      onChange={(e) => setAdminIdentifier(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="setup-admin-name">{t('ui:setup.displayNameLabel')}</Label>
                    <Input
                      id="setup-admin-name"
                      name="setup-display-full-name"
                      {...NO_BROWSER_SAVE_PROPS}
                      autoComplete="section-setup name"
                      placeholder={mode === 'multiTenant' ? t('ui:setup.displayNameMulti') : t('ui:setup.displayNameSingle')}
                      value={adminDisplayName}
                      onChange={(e) => setAdminDisplayName(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="setup-admin-pwd">{t('ui:setup.adminPwdLabel')}</Label>
                    <Input
                      id="setup-admin-pwd"
                      name="setup-new-password"
                      autoComplete="section-setup new-password"
                      type="password"
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="setup-admin-pwd2">{t('ui:setup.confirmPwdLabel')}</Label>
                    <Input
                      id="setup-admin-pwd2"
                      name="setup-confirm-new-password"
                      autoComplete="section-setup new-password"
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
                        variant="ghost"
                        size="sm"
                        disabled={initLoading || dbLoading}
                        data-testid="setup-manual-back-choice-btn"
                        onClick={() => {
                          setErrorMsg(null);
                          setWizardPath('choice');
                        }}
                      >
                        <ChevronLeft className="size-4 mr-1" />
                        {t('ui:setup.quickBackChoice')}
                      </Button>
                      {!dbStatus?.tablesCreated && (
                        <Button
                          type="button"
                          variant="outline"
                          disabled={initLoading || dbLoading}
                          onClick={() => void handleTestDb()}
                        >
                          {t('ui:setup.testDbBtn')}
                        </Button>
                      )}
                    </>
                  )}
                </div>

                {step === 1 && (!dbHealthyAndReady || dbIdentityChanged || (dbFormDirty && verifiedSignature !== currentDbSignature)) ? (
                  <Button
                    type="button"
                    disabled={initLoading || dbLoading}
                    onClick={() => void handleInitDb(false, true)}
                    data-testid="setup-init-db-btn"
                  >
                    {initLoading && <Loader2 className="size-4 mr-1.5 animate-spin" />}
                    {t('ui:setup.initDbBtn')}
                    <ChevronRight className="size-4 ml-1" />
                  </Button>
                ) : step < 5 ? (
                  <Button type="button" disabled={step === 1 && (dbLoading || initLoading)} onClick={handleNext} data-testid="setup-next-btn">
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
          )}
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
              <span className="block mt-2 font-medium">{dbHost}:{dbPort}/{dbName}</span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOverwriteConfirm({ open: false, tableCount: 0, pendingQuick: false })}
            >
              {t('ui:setup.cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={initLoading || submitting}
              onClick={() => {
                if (overwriteConfirm.pendingQuick) {
                  setOverwriteConfirm({ open: false, tableCount: 0, pendingQuick: false });
                  void handleQuickFinish(true);
                } else {
                  void handleInitDb(true, step === 1);
                }
              }}
            >
              {t('ui:setup.confirmOverwrite')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
