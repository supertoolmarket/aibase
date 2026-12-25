import * as React from 'react';
import { ORG_IDENTITY_PICKER_CAPABILITY } from '@supertoolmarket/admin-common';
import type { BpmnElementAttributesMap } from '@supertoolmarket/bpmn2-wc-types';
import {
  useAuthStore,
  getAccessToken,
  useAdminNavigate,
  useAdminSearchParams,
  useRealtimeTopic,
  useExtensionCapability,
  useLanguageSwitch,
  useTheme,
  createHostWcRequestAdapter,
  unwrapAdminEnvelopeResponse,
  subscribeSessionScopeInvalidation,
} from '@supertoolmarket/admin-ui';
import { ApprovalMemberNotice, useMemberlessMaintenance } from './ApprovalMemberBoundary.js';
import { registerAdminCustomForms } from './custom-forms/bpmn-custom-forms.js';

export { unwrapAdminEnvelopeResponse as handleEngineResponse };

interface HostLicensingConfig {
  offlineLicense: string | null;
  licenseKey: string | null;
  gateUrl: string | null;
}

let cachedLicensingConfig: HostLicensingConfig | null = null;
let cachedLicensingConfigPromise: Promise<HostLicensingConfig> | null = null;

function getHostLicensingConfig(): Promise<HostLicensingConfig> {
  if (cachedLicensingConfig) return Promise.resolve(cachedLicensingConfig);
  if (cachedLicensingConfigPromise) return cachedLicensingConfigPromise;
  if (typeof fetch !== 'function') {
    cachedLicensingConfig = { offlineLicense: null, licenseKey: null, gateUrl: null };
    return Promise.resolve(cachedLicensingConfig);
  }
  cachedLicensingConfigPromise = fetch('/api/bpmn/wc/licensing-config', { credentials: 'same-origin' })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      const payload = data?.data ?? data;
      cachedLicensingConfig = {
        offlineLicense:
          typeof payload?.offlineLicense === 'string' && payload.offlineLicense.trim()
            ? payload.offlineLicense
            : null,
        licenseKey:
          typeof payload?.licenseKey === 'string' && payload.licenseKey.trim()
            ? payload.licenseKey.trim()
            : null,
        gateUrl:
          typeof payload?.gateUrl === 'string' && payload.gateUrl.trim()
            ? payload.gateUrl.trim()
            : null,
      };
      return cachedLicensingConfig;
    })
    .catch(() => {
      cachedLicensingConfigPromise = null;
      return { offlineLicense: null, licenseKey: null, gateUrl: null };
    });
  return cachedLicensingConfigPromise;
}

const STM_NAV_PATH_MAP: Record<string, string> = {
  '/bpmn/ops': '/bpm/ops',
  '/bpmn/monitor': '/bpm/monitor',
  '/bpmn/history': '/bpm/history',
  '/bpmn/jobs': '/bpm/jobs',
  '/bpmn/versions': '/bpm/versions',
  '/bpmn/dmn-designer': '/bpm/dmn-designer',
  '/bpmn/task-governance': '/bpm/task-governance',
  '/bpmn/designer': '/bpm/models',
  '/approval/admin': '/bpm/models',
  '/approval/todo': '/bpm/todo',
  '/approval/launch': '/bpm/launch',
  '/approval/my': '/bpm/my',
  '/approval/done': '/bpm/done',
  '/approval/cc': '/bpm/cc',
};

export type BpmnWcTagName = keyof BpmnElementAttributesMap;

export interface BpmnEmbedProps<T extends BpmnWcTagName = BpmnWcTagName> {
  tag: T;
  theme?: string;
  dark?: boolean;
  lang?: 'zh' | 'en' | 'ja';
  attributes?: Record<string, string | undefined>;
  properties?: Record<string, unknown>;
  events?: Record<string, (e: Event) => void>;
  style?: React.CSSProperties;
  className?: string;
}

export default function BpmnEmbed<T extends BpmnWcTagName = BpmnWcTagName>({
  tag,
  theme,
  dark,
  lang,
  attributes,
  properties,
  events,
  style,
  className,
}: BpmnEmbedProps<T>) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const elementRef = React.useRef<HTMLElement | null>(null);
  const navigate = useAdminNavigate();
  const navigateRef = React.useRef(navigate);
  navigateRef.current = navigate;
  const appliedAttrKeysRef = React.useRef<string[]>([]);
  const appliedPropKeysRef = React.useRef<string[]>([]);
  const { current: hostLang } = useLanguageSwitch();
  const { isDark: hostIsDark, colorTheme: hostColorTheme } = useTheme();
  const effectiveLang: 'zh' | 'en' | 'ja' = lang ?? hostLang;
  const effectiveDark = dark ?? hostIsDark;
  const effectiveTheme = theme ?? (hostColorTheme === 'zinc' ? undefined : hostColorTheme);
  const currentUserId = useAuthStore((s) => s.member?.id || s.account?.id || '');
  const currentDeptId = useAuthStore((s) => s.member?.primaryDeptId || '');
  const [wcReady, setWcReady] = React.useState(false);
  const [hostOfflineLicense, setHostOfflineLicense] = React.useState<string | null>(
    () => cachedLicensingConfig?.offlineLicense ?? null,
  );
  const [hostLicenseKey, setHostLicenseKey] = React.useState<string | null>(
    () => cachedLicensingConfig?.licenseKey ?? null,
  );
  const [hostGateUrl, setHostGateUrl] = React.useState<string | null>(
    () => cachedLicensingConfig?.gateUrl ?? null,
  );
  const [loadError, setLoadError] = React.useState<string | null>(null);

  const initWc = React.useCallback(() => {
    setLoadError(null);
    setWcReady(false);
    Promise.all([registerAdminCustomForms(), getHostLicensingConfig()])
      .then(([, licCfg]) => {
        if (licCfg.offlineLicense) setHostOfflineLicense(licCfg.offlineLicense);
        if (licCfg.licenseKey) setHostLicenseKey(licCfg.licenseKey);
        if (licCfg.gateUrl) setHostGateUrl(licCfg.gateUrl);
        setWcReady(true);
      })
      .catch((err) => {
        setLoadError((err as Error)?.message || '加载流程引擎组件失败');
      });
  }, []);

  React.useEffect(() => {
    initWc();
  }, [initWc]);

  React.useEffect(() => {
    if (!wcReady) return;
    const container = containerRef.current!;
    const abortController = new AbortController();
    let el = elementRef.current;
    if (!el || el.tagName.toLowerCase() !== tag.toLowerCase()) {
      container.innerHTML = '';
      el = document.createElement(tag);
      el.style.display = 'block';
      el.style.height = '100%';
      el.style.width = '100%';
      el.style.minHeight = '0';

      // Set licensing, identity, and runtime attributes BEFORE appendChild so
      // connectedCallback never starts an anonymous/watermarked lease first.
      const initAttrs = attributes ?? {};
      const initLicenseKey = initAttrs['license-key'] || hostLicenseKey || cachedLicensingConfig?.licenseKey || null;
      const initGateUrl = initAttrs['gate-url'] || hostGateUrl || cachedLicensingConfig?.gateUrl || null;
      const initOfflineLicense =
        initAttrs['offline-license'] || hostOfflineLicense || cachedLicensingConfig?.offlineLicense || null;
      const initUserId = initAttrs['user-id'] || currentUserId || null;
      if (initLicenseKey) el.setAttribute('license-key', initLicenseKey);
      if (initGateUrl) el.setAttribute('gate-url', initGateUrl);
      if (initOfflineLicense) el.setAttribute('offline-license', initOfflineLicense);
      if (initUserId) el.setAttribute('user-id', initUserId);
      el.setAttribute('engine-url', '/api');
      const initToken = getAccessToken() || '';
      if (initToken) el.setAttribute('auth-token', initToken);
      el.setAttribute('lang', effectiveLang);
      if (effectiveTheme) el.setAttribute('theme', effectiveTheme);
      if (effectiveDark === true) el.setAttribute('dark', 'true');

      elementRef.current = el;
      appliedAttrKeysRef.current = [];
      appliedPropKeysRef.current = [];
      container.appendChild(el);
    }

    el.setAttribute('engine-url', '/api');
    const token = getAccessToken() || '';
    if (token) {
      el.setAttribute('auth-token', token);
    } else {
      el.removeAttribute('auth-token');
    }
    el.setAttribute('lang', effectiveLang);
    if (effectiveTheme) {
      el.setAttribute('theme', effectiveTheme);
    } else {
      el.removeAttribute('theme');
    }
    if (effectiveDark === true) {
      el.setAttribute('dark', 'true');
    } else {
      el.removeAttribute('dark');
    }

    const effectiveUserId = attributes?.['user-id'] || currentUserId;
    if (effectiveUserId) {
      el.setAttribute('user-id', effectiveUserId);
    } else {
      el.removeAttribute('user-id');
    }

    const effectiveDeptId = attributes?.['dept-id'] || currentDeptId;
    if (effectiveDeptId) {
      el.setAttribute('dept-id', effectiveDeptId);
    } else {
      el.removeAttribute('dept-id');
    }

    (el as any).customRequest = createHostWcRequestAdapter({
      signal: abortController.signal,
      getToken: () => getAccessToken() || el?.getAttribute('auth-token') || null,
      onTokenUpdated: (newToken) => {
        el.setAttribute('auth-token', newToken);
      },
    });

    const cleanups: Array<() => void> = [];

    const onNav = (e: Event) => {
      const customEv = e as CustomEvent<{
        path?: string;
        tab?: string;
        jobId?: string;
        incidentId?: string;
        instanceId?: string;
        procInstId?: string;
        activityId?: string;
        planId?: string;
        batchId?: string;
        sourceDefId?: string;
        targetDefId?: string;
      }>;
      const detail = customEv.detail;
      if (!detail?.path) return;
      customEv.preventDefault();
      const targetPath = STM_NAV_PATH_MAP[detail.path] || detail.path;
      const params = new URLSearchParams();
      if (detail.tab) params.set('tab', detail.tab);
      if (detail.jobId) params.set('jobId', detail.jobId);
      if (detail.incidentId) params.set('incidentId', detail.incidentId);
      if (detail.instanceId) params.set('instanceId', detail.instanceId);
      if (detail.procInstId) params.set('procInstId', detail.procInstId);
      if (detail.activityId) params.set('activityId', detail.activityId);
      if (detail.planId) params.set('planId', detail.planId);
      if (detail.batchId) params.set('batchId', detail.batchId);
      if (detail.sourceDefId) params.set('sourceDefId', detail.sourceDefId);
      if (detail.targetDefId) params.set('targetDefId', detail.targetDefId);
      const qs = params.toString() ? `?${params.toString()}` : '';
      navigateRef.current(`${targetPath}${qs}`);
    };
    el.addEventListener('stm-nav', onNav);
    window.addEventListener('stm-nav', onNav);
    cleanups.push(() => {
      el?.removeEventListener('stm-nav', onNav);
      window.removeEventListener('stm-nav', onNav);
    });

    const unsubScope = subscribeSessionScopeInvalidation(() => {
      abortController.abort(new DOMException('scope-invalidated', 'AbortError'));
      for (const k of appliedPropKeysRef.current) {
        (el as any)[k] = undefined;
      }
      appliedPropKeysRef.current = [];
      const liveToken = getAccessToken() || '';
      if (liveToken) {
        el.setAttribute('auth-token', liveToken);
      } else {
        el.removeAttribute('auth-token');
      }
    });
    cleanups.push(unsubScope);

    return () => {
      abortController.abort(new DOMException('wc-render-cleanup', 'AbortError'));
      for (const k of appliedPropKeysRef.current) {
        (el as any)[k] = undefined;
      }
      appliedPropKeysRef.current = [];
      for (const c of cleanups) c();
    };
  }, [wcReady, tag, currentUserId]);

  React.useEffect(() => {
    const el = elementRef.current;
    if (!wcReady || !el) return;
    const nextAttrs = attributes ?? {};
    for (const prevKey of appliedAttrKeysRef.current) {
      if (!(prevKey in nextAttrs)) {
        el.removeAttribute(prevKey);
      }
    }
    const nextApplied: string[] = [];
    for (const [k, v] of Object.entries(nextAttrs)) {
      if (v !== undefined && v !== null) {
        el.setAttribute(k, v);
        nextApplied.push(k);
      } else {
        el.removeAttribute(k);
      }
    }
    appliedAttrKeysRef.current = nextApplied;

    const effectiveUserId = nextAttrs['user-id'] || currentUserId;
    if (effectiveUserId) {
      el.setAttribute('user-id', effectiveUserId);
    } else {
      el.removeAttribute('user-id');
    }

    const effectiveOfflineLicense = nextAttrs['offline-license'] || hostOfflineLicense;
    if (effectiveOfflineLicense) {
      el.setAttribute('offline-license', effectiveOfflineLicense);
    } else if (!('offline-license' in nextAttrs)) {
      el.removeAttribute('offline-license');
    }

    const effectiveLicenseKey = nextAttrs['license-key'] || hostLicenseKey;
    if (effectiveLicenseKey) {
      el.setAttribute('license-key', effectiveLicenseKey);
    } else if (!('license-key' in nextAttrs)) {
      el.removeAttribute('license-key');
    }

    const effectiveGateUrl = nextAttrs['gate-url'] || hostGateUrl;
    if (effectiveGateUrl) {
      el.setAttribute('gate-url', effectiveGateUrl);
    } else if (!('gate-url' in nextAttrs)) {
      el.removeAttribute('gate-url');
    }
  }, [wcReady, tag, attributes, currentUserId, hostOfflineLicense, hostLicenseKey, hostGateUrl]);

  React.useEffect(() => {
    const el = elementRef.current;
    if (!wcReady || !el) return;
    const nextProps = properties ?? {};
    for (const prevKey of appliedPropKeysRef.current) {
      if (!(prevKey in nextProps)) {
        (el as any)[prevKey] = undefined;
      }
    }
    const nextApplied: string[] = [];
    for (const [k, v] of Object.entries(nextProps)) {
      (el as any)[k] = v;
      nextApplied.push(k);
    }
    appliedPropKeysRef.current = nextApplied;
  }, [wcReady, tag, properties]);

  React.useEffect(() => {
    const el = elementRef.current;
    if (!wcReady || !el || !events) return;
    const cleanups: Array<() => void> = [];
    for (const [evName, handler] of Object.entries(events)) {
      el.addEventListener(evName, handler);
      cleanups.push(() => el.removeEventListener(evName, handler));
    }
    return () => {
      for (const c of cleanups) c();
    };
  }, [wcReady, tag, events]);

  React.useEffect(() => {
    const el = elementRef.current;
    if (!el) return;
    el.setAttribute('lang', effectiveLang);
    if (effectiveTheme) {
      el.setAttribute('theme', effectiveTheme);
    } else {
      el.removeAttribute('theme');
    }
    if (effectiveDark === true) {
      el.setAttribute('dark', 'true');
    } else {
      el.removeAttribute('dark');
    }
  }, [wcReady, effectiveLang, effectiveTheme, effectiveDark]);

  if (loadError) {
    return (
      <div className="m-4 flex items-center justify-between rounded-md border border-destructive/20 bg-destructive/10 p-4 text-sm text-destructive">
        <span>加载流程引擎组件失败：{loadError}</span>
        <button
          type="button"
          className="cursor-pointer rounded border border-destructive/30 px-3 py-1 text-xs hover:bg-destructive/20"
          onClick={initWc}
        >
          重试
        </button>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      style={{ width: '100%', height: '100%', minHeight: 0, overflow: 'hidden', ...style }}
      className={className}
    />
  );
}

export interface BpmnWcPageOptions {
  refreshOnTopic?: string;
  searchParamAttrs?: string[];
  searchParamAliases?: Record<string, string[]>;
  orgPickerMode?: 'manage' | 'monitor' | 'runtime';
  injectTenantId?: boolean;
  injectJobPermissions?: boolean;
  handleNavigationEvents?: boolean;
  cardContainer?: boolean;
  memberOnlyTitleKey?: string;
}

export function createBpmnWcPage<T extends BpmnWcTagName>(tag: T, options: BpmnWcPageOptions = {}): React.FC {
  const {
    refreshOnTopic,
    searchParamAttrs,
    searchParamAliases,
    orgPickerMode,
    injectTenantId,
    injectJobPermissions,
    handleNavigationEvents,
    cardContainer,
    memberOnlyTitleKey,
  } = options;

  const BpmnWcPage: React.FC = () => {
    const memberlessMaintenance = useMemberlessMaintenance();
    const [revision, setRevision] = React.useState(0);
    const bumpRevision = React.useCallback(() => setRevision((v) => v + 1), []);
    const [searchParams] = useAdminSearchParams();
    const navigate = useAdminNavigate();
    const orgPicker = useExtensionCapability<any>(ORG_IDENTITY_PICKER_CAPABILITY);
    const currentTenantId = useAuthStore((s) => s.currentTenant?.id);
    const permissions = useAuthStore((s) => s.permissions);
    const roles = useAuthStore((s) => s.roles);

    useRealtimeTopic(refreshOnTopic || '__noop__', bumpRevision);

    const attributes = React.useMemo(() => {
      const attrs: Record<string, string | undefined> = {};
      if (refreshOnTopic) {
        attrs['refresh-key'] = String(revision);
      }
      if (injectTenantId && currentTenantId) {
        attrs['tenant-id'] = currentTenantId;
      }
      if (injectJobPermissions) {
        const isSuper = permissions.includes('*') || roles.some((r) => r.isSuperAdmin);
        const canManage = isSuper || permissions.includes('bpmn:process:monitor') || permissions.includes('bpmn:jobs:manage');
        const canSystemManage = permissions.includes('bpmn:jobs:system-manage') || roles.some((r) => r.code === 'platform_operator');
        attrs['can-manage'] = canManage ? 'true' : 'false';
        attrs['can-system-manage'] = canSystemManage ? 'true' : 'false';
      }
      if (searchParamAttrs?.length) {
        for (const key of searchParamAttrs) {
          attrs[key] = searchParams.get(key) ?? undefined;
        }
      }
      if (searchParamAliases) {
        for (const [attrName, candidates] of Object.entries(searchParamAliases)) {
          for (const paramKey of candidates) {
            const val = searchParams.get(paramKey);
            if (val != null) {
              attrs[attrName] = val;
              break;
            }
          }
        }
      }
      return Object.keys(attrs).length > 0 ? attrs : undefined;
    }, [revision, searchParams, currentTenantId, permissions, roles]);

    const properties = React.useMemo(() => {
      if (!orgPickerMode || !orgPicker) return undefined;
      if (orgPickerMode === 'manage') {
        return {
          starterPicker: orgPicker.starterPicker,
          approverPicker: orgPicker.approverPicker,
          reassignPicker: orgPicker.reassignPicker,
          assignmentUIExtensions: orgPicker.assignmentUIExtensions,
          ccEditor: orgPicker.ccEditor,
        };
      }
      return {
        reassignPicker: orgPicker.reassignPicker,
        approverPicker: orgPicker.approverPicker,
      };
    }, [orgPicker]);

    const events = React.useMemo(() => {
      if (!handleNavigationEvents) return undefined;
      return {
        'navigate-launch': () => navigate('/bpm/launch'),
        'navigate-todo': (e: Event) => {
          e.preventDefault();
          const customEv = e as CustomEvent<{ restoredTaskId?: string }>;
          const taskId = customEv.detail?.restoredTaskId;
          navigate(taskId ? `/bpm/todo?taskId=${encodeURIComponent(taskId)}` : '/bpm/todo');
        },
      };
    }, [navigate]);

    if (memberOnlyTitleKey && memberlessMaintenance) return <ApprovalMemberNotice titleKey={memberOnlyTitleKey}/>;

    if (cardContainer) {
      return (
        <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden p-3 md:p-4">
          <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-border bg-card shadow-xs">
            <BpmnEmbed tag={tag} attributes={attributes} properties={properties} events={events} />
          </div>
        </div>
      );
    }

    return (
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
        <BpmnEmbed tag={tag} attributes={attributes} properties={properties} events={events} />
      </div>
    );
  };

  BpmnWcPage.displayName = `BpmnWcPage(${tag})`;
  return BpmnWcPage;
}
