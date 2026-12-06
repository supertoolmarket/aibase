import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { AlertTriangle, Check, Clock, Shield, ShieldCheck, ShieldAlert } from 'lucide-react';
import type { ComplianceTier as ComplianceTierEnum, EditableComplianceSettings } from '@stm/admin-common';
import { Switch } from '../ui/switch.js';
import { Label } from '../ui/label.js';
import { Input } from '../ui/input.js';
import { Skeleton } from '../ui/skeleton.js';
import { Badge } from '../ui/badge.js';
import { Alert, AlertDescription } from '../ui/alert.js';

export type ComplianceTier = `${ComplianceTierEnum}` | ComplianceTierEnum;

export interface ComplianceView {
  tier: ComplianceTier;
  settings: EditableComplianceSettings;
  inherited?: boolean;
  locked?: boolean;
  editable?: boolean;
  tenantSelfService?: boolean;
}

/** 前端预置（与后端 compliance-presets.ts 对齐）：选择层级即批量套用 */
const TIER_PRESET_SETTINGS: Record<'basic' | 'standard' | 'strict', EditableComplianceSettings> = {
  basic: {
    mfaRequired: false,
    elevationRequired: false,
    auditEnabled: true,
    auditRetentionDays: 365,
    accessTokenTtlMin: 30,
    idleTimeoutMin: 0,
    maxSessionsPerAccount: 0,
  },
  standard: {
    mfaRequired: true,
    elevationRequired: true,
    auditEnabled: true,
    auditRetentionDays: 730,
    accessTokenTtlMin: 15,
    idleTimeoutMin: 1440,
    maxSessionsPerAccount: 10,
  },
  strict: {
    mfaRequired: true,
    elevationRequired: true,
    auditEnabled: true,
    auditRetentionDays: 2555,
    accessTokenTtlMin: 5,
    idleTimeoutMin: 480,
    maxSessionsPerAccount: 5,
  },
};

interface TierDef {
  value: 'basic' | 'standard' | 'strict';
  labelKey: string;
  hintKey: string;
  icon: typeof Shield;
}

const TIERS: TierDef[] = [
  { value: 'basic', labelKey: 'tierBasic', hintKey: 'tierBasicHint', icon: Shield },
  { value: 'standard', labelKey: 'tierStandard', hintKey: 'tierStandardHint', icon: ShieldCheck },
  { value: 'strict', labelKey: 'tierStrict', hintKey: 'tierStrictHint', icon: ShieldAlert },
];

const TOGGLES: { key: keyof EditableComplianceSettings }[] = [
  { key: 'mfaRequired' },
  { key: 'auditEnabled' },
  { key: 'elevationRequired' },
];

/** 可被租户继承/覆盖的设置项 */
const INHERITABLE_TOGGLES = TOGGLES.filter((tg) => tg.key !== 'elevationRequired');

export interface StrictGovernance {
  value: { sudoApprovalRequired: boolean };
  operatorCount: number;
  onChange: (next: { sudoApprovalRequired: boolean }) => void;
}

export function ComplianceEditor({
  load,
  save,
  hidePlatformOnly = false,
  strictGovernance,
}: {
  load: () => Promise<ComplianceView>;
  save: (payload: {
    tier: ComplianceTier;
    settings: EditableComplianceSettings;
    tenantSelfService?: boolean;
  }) => Promise<unknown>;
  hidePlatformOnly?: boolean;
  strictGovernance?: StrictGovernance;
}) {
  const { t } = useTranslation();
  const showPlatformOnly = !hidePlatformOnly && !!strictGovernance;

  const [tier, setTier] = useState<'basic' | 'standard' | 'strict'>('basic');
  const [settings, setSettings] = useState<EditableComplianceSettings>(TIER_PRESET_SETTINGS.basic);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [inherited, setInherited] = useState(false);
  const [editable, setEditable] = useState(true);
  const [selfService, setSelfService] = useState(true);

  const selfServiceRef = useRef(true);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const savingRef = useRef(false);
  const loadedRef = useRef(false);
  const pendingSaveRef = useRef<{ tier: 'basic' | 'standard' | 'strict'; settings: EditableComplianceSettings } | null>(null);

  const getTierLabel = (val: 'basic' | 'standard' | 'strict') => {
    const item = TIERS.find((x) => x.value === val)!;
    return t(`ui:compliance.${item.labelKey}`);
  };

  const getTierHint = (val: 'basic' | 'standard' | 'strict') => {
    const item = TIERS.find((x) => x.value === val)!;
    return t(`ui:compliance.${item.hintKey}`);
  };

  const executeSave = useCallback(async () => {
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    const toSave = pendingSaveRef.current!;
    pendingSaveRef.current = null;

    try {
      await save({
        tier: toSave.tier,
        settings: toSave.settings,
        ...(showPlatformOnly ? { tenantSelfService: selfServiceRef.current } : {}),
      });
      setInherited(false);
      setEditable(true);
      toast.success(t('ui:compliance.saved'));
    } catch (e) {
      const msg = (e as Error).message;
      setSaveError(msg);
      toast.error(msg);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [save, t, showPlatformOnly]);

  const autoSave = useCallback(
    (nextTier: 'basic' | 'standard' | 'strict', s: EditableComplianceSettings, immediate = false, delayMs = 300) => {
      pendingSaveRef.current = { tier: nextTier, settings: s };
      if (saveTimer.current) clearTimeout(saveTimer.current);
      const delay = immediate ? 0 : delayMs;
      saveTimer.current = setTimeout(() => {
        void executeSave();
      }, delay);
    },
    [executeSave],
  );

  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    (async () => {
      try {
        const v = await load();
        const normalizedTier = (v.tier === 'standard' || v.tier === 'strict' ? v.tier : 'basic');
        setTier(normalizedTier);
        setSettings(v.settings);
        setInherited(!!v.inherited);
        if (typeof v.tenantSelfService === 'boolean') {
          setSelfService(v.tenantSelfService);
          selfServiceRef.current = v.tenantSelfService;
        }
        if (typeof v.editable === 'boolean') setEditable(v.editable);
      } catch (e) {
        const msg = (e as Error).message;
        setSaveError(msg);
        toast.error(msg);
      } finally {
        setLoading(false);
      }
    })();
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [load]);

  function applyTier(tierVal: 'basic' | 'standard' | 'strict') {
    if (!editable) return;
    const preset = TIER_PRESET_SETTINGS[tierVal];
    setTier(tierVal);
    setSettings(preset);
    autoSave(tierVal, preset, true);

    if (strictGovernance) {
      const want = tierVal === 'strict';
      const has = strictGovernance.value.sudoApprovalRequired;
      if (want && !has) {
        if (strictGovernance.operatorCount >= 2) {
          strictGovernance.onChange({ sudoApprovalRequired: true });
        } else {
          toast.info(t('ui:platform.strictPresetNotice'));
        }
      } else if (!want && has) {
        strictGovernance.onChange({ sudoApprovalRequired: false });
      }
    }
  }

  function toggle(key: keyof EditableComplianceSettings) {
    if (!editable) return;
    setSettings((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      autoSave(tier, next);
      return next;
    });
  }

  function toggleSelfService(v: boolean) {
    setSelfService(v);
    selfServiceRef.current = v;
    autoSave(tier, settings);
  }

  function setRetentionDays(v: number) {
    const days = Math.max(1, Math.min(3650, v || 1));
    setSettings((prev) => {
      const next = { ...prev, auditRetentionDays: days };
      autoSave(tier, next, false, 500);
      return next;
    });
  }

  function setSessionField(
    key: 'accessTokenTtlMin' | 'idleTimeoutMin' | 'maxSessionsPerAccount',
    v: number,
    max: number,
  ) {
    const val = Math.max(0, Math.min(max, v || 0));
    setSettings((prev) => {
      const next = { ...prev, [key]: val };
      autoSave(tier, next, false, 500);
      return next;
    });
  }

  const tierPreset = TIER_PRESET_SETTINGS[tier];
  const isStrictTier = tier === 'strict';
  const deviations: string[] = [];
  for (const tg of INHERITABLE_TOGGLES) {
    if (settings[tg.key] !== tierPreset[tg.key]) {
      deviations.push(t(`ui:compliance.toggles.${tg.key}`));
    }
  }
  if (settings.auditRetentionDays !== tierPreset.auditRetentionDays) {
    deviations.push(t('ui:compliance.retentionDeviation', { days: tierPreset.auditRetentionDays }));
  }
  if (showPlatformOnly && strictGovernance) {
    if (settings.elevationRequired !== tierPreset.elevationRequired) {
      deviations.push(t('ui:compliance.toggles.elevationRequired'));
    }
    if (strictGovernance.value.sudoApprovalRequired !== isStrictTier) {
      deviations.push(t('ui:platform.sudoApproval'));
    }
  }

  if (loading) return <Skeleton className="h-64 w-full rounded-xl" />;

  return (
    <div className="space-y-6">
      {saveError && (
        <Alert variant="destructive" className="py-2.5 text-xs">
          <AlertTriangle className="size-4" />
          <AlertDescription>{saveError}</AlertDescription>
        </Alert>
      )}

      {/* 继承/锁定状态横幅 */}
      {inherited && !editable && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="leading-relaxed">
            {t('ui:compliance.lockedDesc')}
          </span>
        </div>
      )}
      {inherited && editable && (
        <div className="flex items-center gap-2.5 rounded-lg bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground">
          <Badge variant="outline" className="text-xs shrink-0 font-normal">
            {t('ui:compliance.inheritBadge')}
          </Badge>
          <span>{t('ui:compliance.inheritDesc')}</span>
        </div>
      )}

      {/* 安全等级卡片组 */}
      <div className="space-y-3">
        <div>
          <Label className="text-sm font-semibold text-foreground">
            {t('ui:compliance.tierLabel')}
          </Label>
          <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
            {t('ui:compliance.tierHelp')}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
          {TIERS.map((tItem) => {
            const isSelected = tier === tItem.value;
            const Icon = tItem.icon;
            return (
              <button
                key={tItem.value}
                type="button"
                onClick={() => applyTier(tItem.value)}
                disabled={!editable}
                className={`relative flex items-center justify-between rounded-xl border p-4 text-left transition-all duration-150 cursor-pointer ${
                  isSelected
                    ? 'border-primary/80 bg-primary/[0.04] ring-2 ring-primary/20 shadow-xs'
                    : 'border-border/70 bg-card hover:border-border hover:bg-muted/30'
                } ${!editable ? 'opacity-70 cursor-not-allowed' : ''}`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={`flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors ${
                      isSelected
                        ? 'bg-primary text-primary-foreground shadow-xs'
                        : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    <Icon className="size-4.5" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold leading-tight text-foreground truncate">
                      {getTierLabel(tItem.value)}
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5 truncate">
                      {getTierHint(tItem.value)}
                    </div>
                  </div>
                </div>

                {isSelected && (
                  <div className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground ml-2">
                    <Check className="size-3 stroke-[3]" />
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 偏离预置提示 */}
      {deviations.length > 0 && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-900 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="text-xs leading-relaxed">
            <span className="font-semibold">
              {t('ui:compliance.deviationsLabel', { tier: getTierLabel(tier) })}
            </span>
            <span className="ml-1 text-muted-foreground dark:text-amber-200/80">
              {deviations.join('、')}
            </span>
          </div>
        </div>
      )}

      {/* 安全策略明细 */}
      <div className="rounded-xl border border-border/80 bg-card shadow-xs overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3 bg-muted/30 border-b border-border/40 select-none">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-primary" />
            <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t('ui:compliance.customSettingsTitle')}
            </span>
          </div>
          {!editable && (
            <Badge
              variant="outline"
              className="text-xs shrink-0 border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
            >
              {t('ui:compliance.lockedBadge')}
            </Badge>
          )}
        </div>

        <div className="divide-y divide-border/30">
          <div className="px-5 py-2.5 bg-muted/15 text-xs text-muted-foreground">
            {t('ui:compliance.groupInheritableDesc')}
          </div>

          {INHERITABLE_TOGGLES.map(({ key }) => (
            <div
              key={key}
              className="flex items-center justify-between gap-6 px-5 py-3 hover:bg-muted/20 transition-colors"
            >
              <div className="space-y-0.5 min-w-0 flex-1">
                <Label htmlFor={`cmpl-${key}`} className="text-sm font-medium text-foreground cursor-pointer select-none">
                  {t(`ui:compliance.toggles.${key}`)}
                </Label>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  {t(`ui:compliance.toggles.${key}Desc`)}
                </p>
              </div>
              <div className="w-36 flex items-center justify-end shrink-0">
                <Switch
                  id={`cmpl-${key}`}
                  checked={settings[key] as boolean}
                  disabled={!editable}
                  onCheckedChange={() => toggle(key)}
                />
              </div>
            </div>
          ))}

          {/* 审计日志留存天数 */}
          <div className="flex items-center justify-between gap-6 px-5 py-3 hover:bg-muted/20 transition-colors">
            <div className="space-y-0.5 min-w-0 flex-1">
              <Label htmlFor="cmpl-retention" className="text-sm font-medium text-foreground cursor-pointer select-none">
                {t('ui:compliance.retentionLabel')}
              </Label>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {t('ui:compliance.retentionDesc')}
              </p>
            </div>
            <div className="w-36 flex items-center justify-end shrink-0">
              <div className="relative flex items-center w-full">
                <Input
                  id="cmpl-retention"
                  type="number"
                  min={1}
                  max={3650}
                  disabled={!editable}
                  className="h-8.5 w-full pr-12 text-right font-mono font-medium text-xs rounded-lg"
                  value={settings.auditRetentionDays}
                  onChange={(e) => setRetentionDays(Number(e.target.value))}
                />
                <span className="pointer-events-none absolute right-3 text-xs text-muted-foreground select-none">
                  {t('ui:compliance.unitDays')}
                </span>
              </div>
            </div>
          </div>

          {/* 会话控制子分组条带 */}
          <div className="px-5 py-2 bg-muted/25 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
            <Clock className="size-3 text-muted-foreground/80" />
            <span>{t('ui:compliance.sessionSection')}</span>
          </div>

          {/* 访问令牌有效期 */}
          <div className="flex items-center justify-between gap-6 px-5 py-3 hover:bg-muted/20 transition-colors">
            <div className="space-y-0.5 min-w-0 flex-1">
              <Label htmlFor="cmpl-ttl" className="text-sm font-medium text-foreground cursor-pointer select-none">
                {t('ui:compliance.accessTokenTtl')}
              </Label>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {t('ui:compliance.accessTokenTtlDesc')}
              </p>
            </div>
            <div className="w-36 flex items-center justify-end shrink-0">
              <div className="relative flex items-center w-full">
                <Input
                  id="cmpl-ttl"
                  type="number"
                  min={0}
                  max={1440}
                  disabled={!editable}
                  className="h-8.5 w-full pr-12 text-right font-mono font-medium text-xs rounded-lg"
                  value={settings.accessTokenTtlMin ?? 0}
                  onChange={(e) => setSessionField('accessTokenTtlMin', Number(e.target.value), 1440)}
                />
                <span className="pointer-events-none absolute right-3 text-xs text-muted-foreground select-none">
                  {t('ui:compliance.unitMin')}
                </span>
              </div>
            </div>
          </div>

          {/* 会话空闲超时 */}
          <div className="flex items-center justify-between gap-6 px-5 py-3 hover:bg-muted/20 transition-colors">
            <div className="space-y-0.5 min-w-0 flex-1">
              <Label htmlFor="cmpl-idle" className="text-sm font-medium text-foreground cursor-pointer select-none">
                {t('ui:compliance.idleTimeout')}
              </Label>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {t('ui:compliance.idleTimeoutDesc')}
              </p>
            </div>
            <div className="w-36 flex items-center justify-end shrink-0">
              <div className="relative flex items-center w-full">
                <Input
                  id="cmpl-idle"
                  type="number"
                  min={0}
                  max={43200}
                  disabled={!editable}
                  className="h-8.5 w-full pr-12 text-right font-mono font-medium text-xs rounded-lg"
                  value={settings.idleTimeoutMin ?? 0}
                  onChange={(e) => setSessionField('idleTimeoutMin', Number(e.target.value), 43200)}
                />
                <span className="pointer-events-none absolute right-3 text-xs text-muted-foreground select-none">
                  {t('ui:compliance.unitMin')}
                </span>
              </div>
            </div>
          </div>

          {/* 每账号最大会话数 */}
          <div className="flex items-center justify-between gap-6 px-5 py-3 hover:bg-muted/20 transition-colors">
            <div className="space-y-0.5 min-w-0 flex-1">
              <Label htmlFor="cmpl-maxsess" className="text-sm font-medium text-foreground cursor-pointer select-none">
                {t('ui:compliance.maxSessions')}
              </Label>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {t('ui:compliance.maxSessionsDesc')}
              </p>
            </div>
            <div className="w-36 flex items-center justify-end shrink-0">
              <div className="relative flex items-center w-full">
                <Input
                  id="cmpl-maxsess"
                  type="number"
                  min={0}
                  max={100}
                  disabled={!editable}
                  className="h-8.5 w-full pr-14 text-right font-mono font-medium text-xs rounded-lg"
                  value={settings.maxSessionsPerAccount ?? 0}
                  onChange={(e) => setSessionField('maxSessionsPerAccount', Number(e.target.value), 100)}
                />
                <span className="pointer-events-none absolute right-3 text-xs text-muted-foreground select-none">
                  {t('ui:compliance.unitCount')}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 平台专属治理 */}
      {showPlatformOnly && (
        <div className="rounded-xl border border-border/80 bg-card shadow-xs overflow-hidden">
          <div className="px-5 py-3 bg-muted/30 border-b border-border/40 flex items-center justify-between select-none">
            <div className="flex items-center gap-2">
              <ShieldAlert className="size-4 text-primary" />
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t('ui:platform.advancedSecurityTitle')}
              </span>
            </div>
          </div>

          <div className="divide-y divide-border/30">
            <div className="px-5 py-2.5 bg-muted/15 text-xs text-muted-foreground">
              {t('ui:compliance.groupPlatformOnlyDesc')}
            </div>

            <div className="flex items-center justify-between gap-6 px-5 py-3 hover:bg-muted/20 transition-colors">
              <div className="space-y-0.5 min-w-0 flex-1">
                <Label htmlFor="cmpl-elevationRequired" className="text-sm font-medium text-foreground cursor-pointer select-none">
                  {t('ui:compliance.toggles.elevationRequired')}
                </Label>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  {t('ui:compliance.toggles.elevationRequiredDesc')}
                </p>
              </div>
              <div className="w-36 flex items-center justify-end shrink-0">
                <Switch
                  id="cmpl-elevationRequired"
                  checked={settings.elevationRequired}
                  disabled={!editable}
                  onCheckedChange={() => toggle('elevationRequired')}
                />
              </div>
            </div>

            {strictGovernance && (
              <div
                className="flex items-center justify-between gap-6 px-5 py-3 hover:bg-muted/20 transition-colors"
                style={!isStrictTier ? { opacity: 0.6 } : undefined}
              >
                <div className="space-y-0.5 min-w-0 flex-1">
                  <Label htmlFor="cmpl-sudo-approval" className="text-sm font-medium text-foreground cursor-pointer select-none">
                    {t('ui:platform.sudoApproval')}
                  </Label>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {t('ui:platform.sudoApprovalDesc')}
                  </p>
                  {strictGovernance.operatorCount < 2 ? (
                    <p className="flex items-start gap-1.5 pt-0.5 text-xs font-medium text-red-600 dark:text-red-400">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                      <span>{t('ui:platform.strictNeedAdmins', { count: strictGovernance.operatorCount })}</span>
                    </p>
                  ) : !isStrictTier ? (
                    <p className="text-xs text-muted-foreground/80">
                      {t('ui:platform.sudoApprovalNeedStrict')}
                    </p>
                  ) : null}
                </div>
                <div className="w-36 flex items-center justify-end shrink-0">
                  <Switch
                    id="cmpl-sudo-approval"
                    checked={strictGovernance.value.sudoApprovalRequired}
                    disabled={!isStrictTier}
                    onCheckedChange={(v) => {
                      if (v && strictGovernance.operatorCount < 2) {
                        toast.warning(t('ui:platform.strictNeedAdminsToast'));
                        return;
                      }
                      strictGovernance.onChange({ sudoApprovalRequired: v });
                    }}
                  />
                </div>
              </div>
            )}

            <div
              className="flex items-center justify-between gap-6 px-5 py-3 hover:bg-muted/20 transition-colors"
            >
              <div className="space-y-0.5 min-w-0 flex-1">
                <Label htmlFor="cmpl-self-service" className="text-sm font-medium text-foreground cursor-pointer select-none">
                  {t('ui:platform.tenantSelfService')}
                </Label>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  {t('ui:platform.tenantSelfServiceDesc')}
                </p>
              </div>
              <div className="w-36 flex items-center justify-end shrink-0">
                <Switch
                  id="cmpl-self-service"
                  checked={selfService}
                  disabled={!editable}
                  onCheckedChange={toggleSelfService}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {saving && (
        <div className="flex justify-end pr-2">
          <span className="text-xs text-muted-foreground animate-pulse">{t('common:saving')}</span>
        </div>
      )}
    </div>
  );
}
