import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CapabilityScopeContext } from '@supertoolmarket/admin-common';
import { getAccessToken, useTranslation, i18n } from '@supertoolmarket/admin-ui';

export interface OrgIdentityEntry {
  id: string;
  type: 'user' | 'role' | 'dept' | 'group' | string;
  name?: string;
  label?: string;
  code?: string;
}

export interface OrgIdentityPickerOpenOptions {
  type?: string;
  allowedTypes?: string[];
  initialSelected?: OrgIdentityEntry[];
  multiple?: boolean;
  title?: string;
}

export interface OrgIdentityPicker {
  openPicker: (options: OrgIdentityPickerOpenOptions, signal?: AbortSignal) => Promise<OrgIdentityEntry[] | null>;
  resolveNames: (entries: Array<{ type: string; id: string }>) => Promise<OrgIdentityEntry[]>;
  getTypeLabels: () => Record<string, string>;
  getTypeIcons: () => Record<string, string>;
}

export interface OrgAssignmentRuleInstance {
  ruleId: string;
  source: string;
  sourceVersion: number;
  config: Record<string, unknown>;
  bindings?: Record<string, { kind: 'variable' | 'context' | 'fixed'; path: string }>;
}

export interface OrgAssignmentEditRuleRequest {
  rule: OrgAssignmentRuleInstance;
  readOnly?: boolean;
  signal?: AbortSignal;
  sessionRevision?: number;
}

export interface OrgAssignmentUIExtension {
  source: string;
  sourceVersion: number;
  label?: string;
  description?: string;
  selfApprovalOption?: {
    label: string;
    defaultConfig?: Record<string, unknown>;
    fallback?: 'allow' | 'skip';
  };
  editRule?: (req: OrgAssignmentEditRuleRequest) => Promise<
    | {
        action: 'confirm';
        config: Record<string, unknown>;
        bindings?: Record<string, { kind: 'variable' | 'context' | 'fixed'; path: string }>;
      }
    | { action: 'cancel' }
  >;
  summarize?: (rule: OrgAssignmentRuleInstance) => Promise<string>;
  validateConfig?: (rule: OrgAssignmentRuleInstance) => string | null;
}

export interface OrgCcRule {
  source: string;
  version: number;
  config: Record<string, unknown>;
}

export interface OrgEditCcRuleRequest {
  elementId: string;
  elementName?: string;
  rule?: OrgCcRule;
}

export type OrgEditCcRuleResult =
  | { action: 'confirm'; config: Record<string, unknown> }
  | { action: 'cancel' };

export interface OrgCcConfig {
  includeStarter?: boolean;
  includeStarterDeptHeads?: boolean;
  roleIds?: string[];
  roleNames?: string[];
  userIds?: string[];
  userNames?: string[];
  includeSelf?: boolean;
}

export interface OrgCcEditor {
  source: string;
  version: number;
  label?: string;
  description?: string;
  editRule: (req: OrgEditCcRuleRequest) => Promise<OrgEditCcRuleResult>;
  summarize: (rule: OrgCcRule) => string;
}

export interface OrgIdentityPickerCapability {
  readonly scope: { sessionId: string | null; tenantId: string | null; generation: number };
  readonly starterPicker: OrgIdentityPicker;
  readonly approverPicker: OrgIdentityPicker;
  readonly reassignPicker: OrgIdentityPicker;
  readonly assignmentUIExtensions: OrgAssignmentUIExtension[];
  readonly ccEditor: OrgCcEditor;
  readonly dispose: () => void;
}

type OrgTranslateFn = {
  (key: string, defaultValue: string): string;
  (key: string, defaultValue: string, options: Record<string, unknown>): string;
};

const translateWithI18n: OrgTranslateFn = (key: string, defaultValue: string, options?: Record<string, unknown>) =>
  i18n.t(key, { defaultValue, ...options });

function getLocalizedTypeLabels(t: OrgTranslateFn): Record<string, string> {
  return {
    user: t('ui:org.identityPicker.typeUser', '成员'),
    dept: t('ui:org.identityPicker.typeDept', '部门'),
    group: t('ui:org.identityPicker.typeGroup', '用户组'),
    role: t('ui:org.identityPicker.typeRole', '角色'),
  };
}

const TYPE_ICONS: Record<string, string> = {
  user: '👤',
  dept: '🏢',
  group: '👥',
  role: '🏷️',
};

interface FetchItemsResult {
  items: OrgIdentityEntry[];
  permissionError?: string;
  error?: string;
}

async function fetchScopedJson(url: string, signal: AbortSignal): Promise<{ ok: boolean; status: number; data: any }> {
  const token = getAccessToken() || '';
  const res = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal,
  });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  const unpacked = data && typeof data === 'object' && 'data' in data ? data.data : data;
  return { ok: res.ok, status: res.status, data: unpacked };
}

function extractList(data: any): any[] {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.list)) return data.list;
  if (Array.isArray(data?.rows)) return data.rows;
  return [];
}

function toIdentityEntry(raw: any, type: string): OrgIdentityEntry {
  const id = String(raw.id);
  const name = raw.name || raw.nickname || raw.username || raw.displayName || raw.code || id;
  const sub = raw.username || raw.code;
  const label = sub ? `${name} (${sub})` : name;
  return { id, type, name, code: raw.code, label };
}

function getEntryDisplayName(entry?: Partial<OrgIdentityEntry> | null, fallback = ''): string {
  return entry?.name || entry?.label || entry?.id || fallback;
}

function toNamedList(ids?: string[] | null, names?: string[] | null): Array<{ id: string; name: string }> {
  const idList = Array.isArray(ids) ? ids : [];
  const nameList = Array.isArray(names) ? names : [];
  return idList.map((id, idx) => ({ id, name: nameList[idx] || id }));
}

async function loadIdentityOptionsByType(
  type: string,
  signal: AbortSignal,
  tr: OrgTranslateFn = translateWithI18n,
): Promise<FetchItemsResult> {
  if (signal.aborted) {
    return { items: [] };
  }

  try {
    if (type === 'user') {
      const res = await fetchScopedJson('/api/members?pageSize=100', signal);
      if (res.status === 403) {
        return {
          items: [],
          permissionError: tr(
            'ui:org.identityPicker.errPermUser',
            '当前账号缺少成员列表查看权限（sys:member:list），请联系管理员授权',
          ),
        };
      }
      if (!res.ok) return { items: [], error: tr('ui:org.identityPicker.errLoadUser', '加载成员列表失败') };
      return {
        items: extractList(res.data).map((m: any) => toIdentityEntry(m, 'user')),
      };
    }

    if (type === 'dept') {
      const res = await fetchScopedJson('/api/org/departments/options?pageSize=100', signal);
      if (res.status === 403) {
        return {
          items: [],
          permissionError: tr(
            'ui:org.identityPicker.errPermDept',
            '当前账号缺少部门查看权限（org:department:view），无法加载部门列表',
          ),
        };
      }
      if (!res.ok) return { items: [], error: tr('ui:org.identityPicker.errLoadDept', '加载部门列表失败') };
      return {
        items: extractList(res.data).map((d: any) => toIdentityEntry(d, 'dept')),
      };
    }

    if (type === 'group') {
      const res = await fetchScopedJson('/api/org/groups?pageSize=100', signal);
      if (res.status === 403) {
        return {
          items: [],
          permissionError: tr(
            'ui:org.identityPicker.errPermGroup',
            '当前账号缺少用户组查看权限（org:group:view），无法加载用户组列表',
          ),
        };
      }
      if (!res.ok) return { items: [], error: tr('ui:org.identityPicker.errLoadGroup', '加载用户组列表失败') };
      return {
        items: extractList(res.data).map((g: any) => toIdentityEntry(g, 'group')),
      };
    }

    if (type === 'role') {
      const res = await fetchScopedJson('/api/roles?pageSize=100', signal);
      if (res.status === 403) {
        return {
          items: [],
          permissionError: tr(
            'ui:org.identityPicker.errPermRole',
            '当前账号缺少角色查看权限（sys:role:list），无法加载角色列表',
          ),
        };
      }
      if (!res.ok) return { items: [], error: tr('ui:org.identityPicker.errLoadRole', '加载角色列表失败') };
      return {
        items: extractList(res.data).map((r: any) => toIdentityEntry(r, 'role')),
      };
    }
  } catch (err: any) {
    if (signal.aborted || err?.name === 'AbortError') {
      return { items: [] };
    }
    return { items: [], error: err?.message || tr('ui:org.identityPicker.errLoadGeneric', '加载组织数据异常') };
  }

  return { items: [] };
}

interface PickerModalProps {
  title: string;
  allowedTypes: string[];
  multiple: boolean;
  initialSelected: OrgIdentityEntry[];
  scopeSignal: AbortSignal;
  onConfirm: (entries: OrgIdentityEntry[]) => void;
  onCancel: () => void;
}

function OrgIdentityPickerModal({
  title,
  allowedTypes,
  multiple,
  initialSelected,
  scopeSignal,
  onConfirm,
  onCancel,
}: PickerModalProps) {
  const { t } = useTranslation('ui');
  const typeLabels = getLocalizedTypeLabels(t);
  const [activeType, setActiveType] = React.useState<string>(allowedTypes[0] || 'user');
  const [keyword, setKeyword] = React.useState('');
  const [items, setItems] = React.useState<OrgIdentityEntry[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [alertMessage, setAlertMessage] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState<OrgIdentityEntry[]>(initialSelected);

  React.useEffect(() => {
    if (scopeSignal.aborted) {
      onCancel();
      return;
    }
    const onScopeAbort = () => onCancel();
    scopeSignal.addEventListener('abort', onScopeAbort, { once: true });
    return () => scopeSignal.removeEventListener('abort', onScopeAbort);
  }, [scopeSignal, onCancel]);

  React.useEffect(() => {
    const localAc = new AbortController();
    const onScopeAbort = () => localAc.abort(scopeSignal.reason);
    if (scopeSignal.aborted) {
      localAc.abort(scopeSignal.reason);
      return;
    }
    scopeSignal.addEventListener('abort', onScopeAbort, { once: true });

    setLoading(true);
    setAlertMessage(null);
    void loadIdentityOptionsByType(activeType, localAc.signal).then((result) => {
      if (localAc.signal.aborted || scopeSignal.aborted) return;
      setItems(result.items);
      if (result.items.length > 0) {
        setSelected((prev) => {
          if (prev.length === 0) return prev;
          let changed = false;
          const seen = new Set<string>();
          const next: OrgIdentityEntry[] = [];
          for (const entry of prev) {
            if (entry.type !== activeType) {
              const key = `${entry.type}:${entry.id}`;
              if (!seen.has(key)) {
                seen.add(key);
                next.push(entry);
              }
              continue;
            }
            const exact = result.items.find((item) => item.id === entry.id);
            const kw = entry.id.trim().toLowerCase();
            const fallback =
              !exact && kw
                ? result.items.find(
                    (item) =>
                      item.code?.trim().toLowerCase() === kw ||
                      item.name?.trim().toLowerCase() === kw ||
                      item.label?.trim().toLowerCase() === kw,
                  )
                : undefined;
            const resolved = exact || fallback;
            if (resolved) {
              if (resolved.id !== entry.id || resolved.name !== entry.name) {
                changed = true;
              }
              const key = `${resolved.type}:${resolved.id}`;
              if (!seen.has(key)) {
                seen.add(key);
                next.push({ ...resolved });
              } else {
                changed = true;
              }
            } else {
              const key = `${entry.type}:${entry.id}`;
              if (!seen.has(key)) {
                seen.add(key);
                next.push(entry);
              }
            }
          }
          return changed ? next : prev;
        });
      }
      if (result.permissionError) {
        setAlertMessage(result.permissionError);
      } else if (result.error) {
        setAlertMessage(result.error);
      }
      setLoading(false);
    });

    return () => {
      localAc.abort('tab-changed');
      scopeSignal.removeEventListener('abort', onScopeAbort);
    };
  }, [activeType, scopeSignal]);

  const filtered = React.useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return items;
    return items.filter((item) =>
      [item.name, item.code, item.id].filter(Boolean).join(' ').toLowerCase().includes(kw),
    );
  }, [items, keyword]);

  const isSelected = (entry: OrgIdentityEntry) =>
    selected.some((s) => s.id === entry.id && s.type === entry.type);

  const toggleItem = (entry: OrgIdentityEntry) => {
    if (!multiple) {
      setSelected([entry]);
      return;
    }
    setSelected((prev) =>
      prev.some((s) => s.id === entry.id && s.type === entry.type)
        ? prev.filter((s) => !(s.id === entry.id && s.type === entry.type))
        : [...prev, entry],
    );
  };

  return (
    <div
      className="fixed inset-0 z-[200010] flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[82vh] w-full max-w-xl flex-col rounded-lg border bg-background shadow-2xl">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <h3 className="text-sm font-semibold">{title}</h3>
          <button type="button" onClick={onCancel} className="rounded px-2 py-1 text-xs hover:bg-muted">
            {t('ui:org.identityPicker.btnClose', '关闭')}
          </button>
        </div>

        {allowedTypes.length > 1 && (
          <div className="flex gap-1 border-b px-4 pt-2">
            {allowedTypes.map((tp) => (
              <button
                key={tp}
                type="button"
                onClick={() => setActiveType(tp)}
                className={`border-b-2 px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeType === tp
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                {TYPE_ICONS[tp] ? `${TYPE_ICONS[tp]} ` : ''}
                {typeLabels[tp] || tp}
              </button>
            ))}
          </div>
        )}

        <div className="p-4 space-y-3 overflow-y-auto flex-1 min-h-0">
          {alertMessage && (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {alertMessage}
            </div>
          )}

          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={t('ui:org.identityPicker.searchPlaceholder', '搜索{{type}}名称或编码...', {
              type: typeLabels[activeType] || t('ui:org.identityPicker.typeFallback', '对象'),
            })}
            className="w-full rounded-md border bg-background px-3 py-1.5 text-xs outline-none focus:ring-2 focus:ring-primary/30"
          />

          <div className="max-h-72 overflow-y-auto rounded-md border divide-y">
            {loading ? (
              <div className="p-4 text-center text-xs text-muted-foreground">
                {t('ui:org.identityPicker.loading', '正在加载组织数据...')}
              </div>
            ) : filtered.length === 0 ? (
              <div className="p-4 text-center text-xs text-muted-foreground">
                {t('ui:org.identityPicker.empty', '暂无可选数据')}
              </div>
            ) : (
              filtered.map((item) => {
                const checked = isSelected(item);
                return (
                  <label
                    key={`${item.type}:${item.id}`}
                    className="flex cursor-pointer items-center gap-2 px-3 py-2 text-xs hover:bg-muted/50"
                  >
                    <input
                      type={multiple ? 'checkbox' : 'radio'}
                      checked={checked}
                      onChange={() => toggleItem(item)}
                    />
                    <span className="font-medium">{item.name}</span>
                    {item.code && <span className="text-muted-foreground">({item.code})</span>}
                  </label>
                );
              })
            )}
          </div>
        </div>

        <div className="flex items-center justify-between border-t px-4 py-3">
          <span className="text-xs text-muted-foreground">
            {t('ui:org.identityPicker.selectedCount', '已选 {{count}} 项', { count: selected.length })}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md border px-3 py-1.5 text-xs hover:bg-muted"
            >
              {t('ui:org.common.cancel', '取消')}
            </button>
            <button
              type="button"
              onClick={() => onConfirm(selected)}
              className="rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground hover:opacity-90"
            >
              {t('ui:org.identityPicker.btnConfirm', '确定')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface CcConfigModalProps {
  elementId: string;
  elementName?: string;
  initialConfig: OrgCcConfig;
  scopeSignal: AbortSignal;
  onPickRoles: (initial: Array<{ id: string; name: string }>) => Promise<Array<{ id: string; name: string }> | null>;
  onPickUsers: (initial: Array<{ id: string; name: string }>) => Promise<Array<{ id: string; name: string }> | null>;
  onConfirm: (config: OrgCcConfig) => void;
  onCancel: () => void;
}

function OrgCcConfigModal({
  elementId,
  elementName,
  initialConfig,
  scopeSignal,
  onPickRoles,
  onPickUsers,
  onConfirm,
  onCancel,
}: CcConfigModalProps) {
  const { t } = useTranslation('ui');
  const [includeStarter, setIncludeStarter] = React.useState<boolean>(!!initialConfig.includeStarter);
  const [includeStarterDeptHeads, setIncludeStarterDeptHeads] = React.useState<boolean>(
    !!initialConfig.includeStarterDeptHeads,
  );
  const [includeSelf, setIncludeSelf] = React.useState<boolean>(!!initialConfig.includeSelf);

  const [roles, setRoles] = React.useState<Array<{ id: string; name: string }>>(() =>
    toNamedList(initialConfig.roleIds, initialConfig.roleNames),
  );

  const [users, setUsers] = React.useState<Array<{ id: string; name: string }>>(() =>
    toNamedList(initialConfig.userIds, initialConfig.userNames),
  );

  React.useEffect(() => {
    if (scopeSignal.aborted) {
      onCancel();
      return;
    }
    const onScopeAbort = () => onCancel();
    scopeSignal.addEventListener('abort', onScopeAbort, { once: true });
    return () => scopeSignal.removeEventListener('abort', onScopeAbort);
  }, [scopeSignal, onCancel]);

  const handlePickRoles = async () => {
    const picked = await onPickRoles(roles);
    if (picked && !scopeSignal.aborted) {
      setRoles(picked);
    }
  };

  const handlePickUsers = async () => {
    const picked = await onPickUsers(users);
    if (picked && !scopeSignal.aborted) {
      setUsers(picked);
    }
  };

  const handleSave = () => {
    const config: OrgCcConfig = {
      includeStarter: includeStarter || undefined,
      includeStarterDeptHeads: includeStarterDeptHeads || undefined,
      roleIds: roles.length > 0 ? roles.map((r) => r.id) : undefined,
      roleNames: roles.length > 0 ? roles.map((r) => r.name) : undefined,
      userIds: users.length > 0 ? users.map((u) => u.id) : undefined,
      userNames: users.length > 0 ? users.map((u) => u.name) : undefined,
      includeSelf: includeSelf || undefined,
    };
    onConfirm(config);
  };

  return (
    <div
      className="fixed inset-0 z-[200000] flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[85vh] w-full max-w-xl flex-col rounded-lg border bg-background shadow-2xl">
        <div className="flex items-center justify-between border-b px-5 py-3.5">
          <div>
            <h3 className="text-sm font-semibold">{t('ui:org.identityPicker.ccModalTitle', '配置抄送收件规则')}</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t('ui:org.identityPicker.ccCurrentNode', '当前节点：{{node}}', { node: elementName || elementId })}
            </p>
          </div>
          <button type="button" onClick={onCancel} className="rounded px-2 py-1 text-xs hover:bg-muted">
            {t('ui:org.identityPicker.btnClose', '关闭')}
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
          <div className="space-y-2.5 rounded-md border bg-muted/20 p-3">
            <div className="font-medium text-muted-foreground">
              {t('ui:org.identityPicker.ccSectionFlow', '流程关系')}
            </div>
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                checked={includeStarter}
                onChange={(e) => setIncludeStarter(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <span className="block font-medium text-foreground">
                  {t('ui:org.identityPicker.ccIncludeStarter', '抄送流程发起人')}
                </span>
                <span className="text-muted-foreground">
                  {t('ui:org.identityPicker.ccIncludeStarterDesc', '节点触发抄送时自动知会本次申请的发起人')}
                </span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                checked={includeStarterDeptHeads}
                onChange={(e) => setIncludeStarterDeptHeads(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <span className="block font-medium text-foreground">
                  {t('ui:org.identityPicker.ccIncludeStarterDeptHeads', '抄送发起人直属部门主管')}
                </span>
                <span className="text-muted-foreground">
                  {t(
                    'ui:org.identityPicker.ccIncludeStarterDeptHeadsDesc',
                    '自动解析发起人主部门及兼任部门的负责人',
                  )}
                </span>
              </span>
            </label>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-medium">
                {t('ui:org.identityPicker.ccSpecifiedRoles', '指定角色（{{count}}）', { count: roles.length })}
              </span>
              <button
                type="button"
                onClick={() => void handlePickRoles()}
                className="rounded-md border px-2.5 py-1 text-xs hover:bg-muted"
              >
                {t('ui:org.identityPicker.ccPickRolesBtn', '选择角色')}
              </button>
            </div>
            {roles.length === 0 ? (
              <div className="rounded-md border border-dashed p-2.5 text-center text-muted-foreground">
                {t('ui:org.identityPicker.ccNoRoles', '未配置角色抄送')}
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5 rounded-md border p-2">
                {roles.map((r) => (
                  <span
                    key={r.id}
                    className="inline-flex items-center gap-1 rounded bg-secondary px-2 py-0.5 text-xs"
                  >
                    {r.name}
                    <button
                      type="button"
                      onClick={() => setRoles((prev) => prev.filter((item) => item.id !== r.id))}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-medium">
                {t('ui:org.identityPicker.ccSpecifiedUsers', '指定成员（{{count}}）', { count: users.length })}
              </span>
              <button
                type="button"
                onClick={() => void handlePickUsers()}
                className="rounded-md border px-2.5 py-1 text-xs hover:bg-muted"
              >
                {t('ui:org.identityPicker.ccPickUsersBtn', '选择成员')}
              </button>
            </div>
            {users.length === 0 ? (
              <div className="rounded-md border border-dashed p-2.5 text-center text-muted-foreground">
                {t('ui:org.identityPicker.ccNoUsers', '未配置固定成员抄送')}
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5 rounded-md border p-2">
                {users.map((u) => (
                  <span
                    key={u.id}
                    className="inline-flex items-center gap-1 rounded bg-secondary px-2 py-0.5 text-xs"
                  >
                    {u.name}
                    <button
                      type="button"
                      onClick={() => setUsers((prev) => prev.filter((item) => item.id !== u.id))}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-md border bg-muted/15 p-3">
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                checked={includeSelf}
                onChange={(e) => setIncludeSelf(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <span className="block font-medium text-foreground">
                  {t('ui:org.identityPicker.ccIncludeSelf', '包含当前操作人')}
                </span>
                <span className="text-muted-foreground">
                  {t(
                    'ui:org.identityPicker.ccIncludeSelfDesc',
                    '默认排除当前办理任务的操作人本人；勾选后即使本人是收件人也正常抄送',
                  )}
                </span>
              </span>
            </label>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t px-5 py-3">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md border px-3 py-1.5 text-xs hover:bg-muted"
          >
            {t('ui:org.common.cancel', '取消')}
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground hover:opacity-90"
          >
            {t('ui:org.identityPicker.ccBtnSave', '确认保存')}
          </button>
        </div>
      </div>
    </div>
  );
}

export function createOrgIdentityPickerCapability(
  ctx: CapabilityScopeContext,
): OrgIdentityPickerCapability {
  let disposed = false;
  const localAbort = new AbortController();
  const activeModalCleanups = new Set<() => void>();

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const cleanup of Array.from(activeModalCleanups)) {
      try {
        cleanup();
      } catch {
        // ignore
      }
    }
    activeModalCleanups.clear();
    try {
      localAbort.abort('org-capability-disposed');
    } catch {
      // ignore
    }
  };

  if (ctx.signal.aborted) {
    dispose();
  } else {
    ctx.signal.addEventListener('abort', dispose, { once: true });
  }

  const resolveNames = async (
    entries: Array<{ type: string; id: string }>,
  ): Promise<OrgIdentityEntry[]> => {
    if (!entries?.length) return [];
    if (disposed || localAbort.signal.aborted || ctx.signal.aborted) {
      return entries.map((e) => ({ id: e.id, type: e.type, name: e.id }));
    }

    const types = Array.from(new Set(entries.map((e) => e.type || 'user')));
    const map = new Map<string, OrgIdentityEntry>();

    await Promise.all(
      types.map(async (tp) => {
        const result = await loadIdentityOptionsByType(tp, localAbort.signal);
        if (disposed || localAbort.signal.aborted) return;
        for (const item of result.items) {
          map.set(`${tp}:${item.id}`, item);
        }
      }),
    );

    if (disposed || localAbort.signal.aborted) {
      return entries.map((e) => ({ id: e.id, type: e.type, name: e.id }));
    }

    return entries.map((e) => {
      const hit = map.get(`${e.type || 'user'}:${e.id}`);
      return hit ?? { id: e.id, type: e.type, name: e.id };
    });
  };

  const openModal = (
    options: OrgIdentityPickerOpenOptions,
    defaults: { allowedTypes: string[]; multiple: boolean; titleKey: string; titleFallback: string },
    externalSignal?: AbortSignal,
  ): Promise<OrgIdentityEntry[] | null> => {
    if (disposed || localAbort.signal.aborted || externalSignal?.aborted || typeof document === 'undefined') {
      return Promise.resolve(null);
    }

    return new Promise<OrgIdentityEntry[] | null>((resolve) => {
      let settled = false;
      const hostEl = document.createElement('div');
      hostEl.setAttribute('data-admin2-org-picker', String(ctx.generation));
      document.body.appendChild(hostEl);
      const root: Root = createRoot(hostEl);

      const onExternalAbort = () => finish(null);
      if (externalSignal) {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }

      const finish = (result: OrgIdentityEntry[] | null) => {
        if (settled) return;
        settled = true;
        if (externalSignal) {
          externalSignal.removeEventListener('abort', onExternalAbort);
        }
        activeModalCleanups.delete(cleanup);
        queueMicrotask(() => {
          try {
            root.unmount();
          } catch {
            // ignore
          }
          hostEl.remove();
        });
        resolve(disposed || localAbort.signal.aborted || externalSignal?.aborted ? null : result);
      };

      const cleanup = () => finish(null);
      activeModalCleanups.add(cleanup);

      const allowedTypes =
        options.allowedTypes && options.allowedTypes.length > 0
          ? options.allowedTypes
          : options.type
            ? [options.type]
            : defaults.allowedTypes;

      root.render(
        React.createElement(OrgIdentityPickerModal, {
          title: options.title || translateWithI18n(defaults.titleKey, defaults.titleFallback),
          allowedTypes,
          multiple: options.multiple ?? defaults.multiple,
          initialSelected: options.initialSelected || [],
          scopeSignal: localAbort.signal,
          onConfirm: (selected) => finish(selected),
          onCancel: () => finish(null),
        }),
      );
    });
  };

  const makePicker = (defaults: {
    allowedTypes: string[];
    multiple: boolean;
    titleKey: string;
    titleFallback: string;
  }): OrgIdentityPicker => ({
    openPicker: (options, signal?: AbortSignal) => openModal(options || {}, defaults, signal),
    resolveNames,
    getTypeLabels: () => getLocalizedTypeLabels(translateWithI18n),
    getTypeIcons: () => ({ ...TYPE_ICONS }),
  });

  const starterPicker = makePicker({
    allowedTypes: ['user', 'dept', 'group', 'role'],
    multiple: true,
    titleKey: 'ui:org.identityPicker.starterTitle',
    titleFallback: '选择可发起流程的组织或成员',
  });

  const approverPicker = makePicker({
    allowedTypes: ['user', 'dept', 'group', 'role'],
    multiple: true,
    titleKey: 'ui:org.identityPicker.approverTitle',
    titleFallback: '选择审批人 / 组织对象',
  });

  const reassignPicker = makePicker({
    allowedTypes: ['user'],
    multiple: false,
    titleKey: 'ui:org.identityPicker.reassignTitle',
    titleFallback: '选择任务改派接收人',
  });

  const assignmentUIExtensions: OrgAssignmentUIExtension[] = [
    {
      source: 'admin.users',
      sourceVersion: 1,
      label: translateWithI18n('ui:org.identityPicker.extUsersLabel', '指定成员'),
      description: translateWithI18n('ui:org.identityPicker.extUsersDesc', '指派给特定的系统成员'),
      editRule: async ({ rule, signal }) => {
        const rawUserIds = Array.isArray(rule.config?.userIds)
          ? (rule.config.userIds as string[])
          : [];
        const initialSelected: OrgIdentityEntry[] = rawUserIds.map((id) => ({
          type: 'user',
          id,
          name: id,
        }));
        if (initialSelected.length > 0) {
          const named = await resolveNames(initialSelected);
          for (let i = 0; i < initialSelected.length; i++) {
            initialSelected[i].name = getEntryDisplayName(named[i], initialSelected[i].name);
          }
        }
        const pickUsersTitle = translateWithI18n('ui:org.identityPicker.pickUsersTitle', '选择指定成员');
        const res = await openModal(
          {
            type: 'user',
            allowedTypes: ['user'],
            multiple: true,
            initialSelected,
            title: pickUsersTitle,
          },
          {
            allowedTypes: ['user'],
            multiple: true,
            titleKey: 'ui:org.identityPicker.pickUsersTitle',
            titleFallback: '选择指定成员',
          },
          signal,
        );
        if (!res || res.length === 0) return { action: 'cancel' };
        return {
          action: 'confirm',
          config: {
            ...rule.config,
            userIds: res.map((item) => item.id),
            userNames: res.map((item) => getEntryDisplayName(item)),
          },
        };
      },
      validateConfig: (rule) => {
        const hasBinding = Boolean(rule.bindings?.userIds || rule.bindings?.['/userIds']);
        if (hasBinding) return null;
        const userIds = Array.isArray(rule.config?.userIds)
          ? (rule.config.userIds as unknown[]).filter(
              (id) => typeof id === 'string' && id.trim().length > 0,
            )
          : [];
        if (userIds.length === 0) {
          return translateWithI18n('ui:org.identityPicker.summaryNoUsers', '未指定成员');
        }
        return null;
      },
      summarize: async (rule) => {
        const userIds = Array.isArray(rule.config?.userIds) ? (rule.config.userIds as string[]) : [];
        if (!userIds.length) return translateWithI18n('ui:org.identityPicker.summaryNoUsers', '未指定成员');
        const sep = translateWithI18n('ui:org.identityPicker.listSeparator', '、');
        const userNames = Array.isArray(rule.config?.userNames)
          ? (rule.config.userNames as string[])
          : undefined;
        if (userNames && userNames.length === userIds.length) {
          return translateWithI18n('ui:org.identityPicker.summaryUsers', '指定成员：{{names}}', {
            names: userNames.join(sep),
          });
        }
        const resolved = await resolveNames(userIds.map((id) => ({ type: 'user', id })));
        return translateWithI18n('ui:org.identityPicker.summaryUsers', '指定成员：{{names}}', {
          names: resolved.map((r) => getEntryDisplayName(r)).join(sep),
        });
      },
    },
    {
      source: 'admin.role',
      sourceVersion: 1,
      label: translateWithI18n('ui:org.identityPicker.extRoleLabel', '指定角色'),
      description: translateWithI18n('ui:org.identityPicker.extRoleDesc', '指派给拥有该角色的所有成员'),
      editRule: async ({ rule, signal }) => {
        const roleId = rule.config?.roleId as string | undefined;
        const roleName = (rule.config?.roleName as string | undefined) || roleId || '';
        const initialSelected: OrgIdentityEntry[] = roleId
          ? [{ type: 'role', id: roleId, name: roleName }]
          : [];
        const pickRoleTitle = translateWithI18n('ui:org.identityPicker.pickRoleTitle', '选择角色');
        const res = await openModal(
          {
            type: 'role',
            allowedTypes: ['role'],
            multiple: false,
            initialSelected,
            title: pickRoleTitle,
          },
          {
            allowedTypes: ['role'],
            multiple: false,
            titleKey: 'ui:org.identityPicker.pickRoleTitle',
            titleFallback: '选择角色',
          },
          signal,
        );
        if (!res || res.length === 0) return { action: 'cancel' };
        const picked = res[0];
        return {
          action: 'confirm',
          config: {
            ...rule.config,
            roleId: picked.id,
            roleName: getEntryDisplayName(picked),
          },
        };
      },
      validateConfig: (rule) => {
        const hasBinding = Boolean(rule.bindings?.roleId || rule.bindings?.['/roleId']);
        if (hasBinding) return null;
        const roleId = typeof rule.config?.roleId === 'string' ? rule.config.roleId.trim() : '';
        if (!roleId) {
          return translateWithI18n('ui:org.identityPicker.summaryNoRole', '未选择角色');
        }
        return null;
      },
      summarize: async (rule) => {
        const roleId = rule.config?.roleId as string | undefined;
        if (!roleId) return translateWithI18n('ui:org.identityPicker.summaryNoRole', '未选择角色');
        if (rule.config?.roleName) {
          return translateWithI18n('ui:org.identityPicker.summaryRole', '角色：{{name}}', {
            name: String(rule.config.roleName),
          });
        }
        const resolved = await resolveNames([{ type: 'role', id: roleId }]);
        return translateWithI18n('ui:org.identityPicker.summaryRole', '角色：{{name}}', {
          name: getEntryDisplayName(resolved[0], roleId),
        });
      },
    },
    {
      source: 'admin.group',
      sourceVersion: 1,
      label: translateWithI18n('ui:org.identityPicker.extGroupLabel', '指定用户组'),
      description: translateWithI18n('ui:org.identityPicker.extGroupDesc', '指派给特定用户组内的成员'),
      editRule: async ({ rule, signal }) => {
        const groupId = rule.config?.groupId as string | undefined;
        const groupName = (rule.config?.groupName as string | undefined) || groupId || '';
        const initialSelected: OrgIdentityEntry[] = groupId
          ? [{ type: 'group', id: groupId, name: groupName }]
          : [];
        const pickGroupTitle = translateWithI18n('ui:org.identityPicker.pickGroupTitle', '选择用户组');
        const res = await openModal(
          {
            type: 'group',
            allowedTypes: ['group'],
            multiple: false,
            initialSelected,
            title: pickGroupTitle,
          },
          {
            allowedTypes: ['group'],
            multiple: false,
            titleKey: 'ui:org.identityPicker.pickGroupTitle',
            titleFallback: '选择用户组',
          },
          signal,
        );
        if (!res || res.length === 0) return { action: 'cancel' };
        const picked = res[0];
        return {
          action: 'confirm',
          config: {
            ...rule.config,
            groupId: picked.id,
            groupName: getEntryDisplayName(picked),
          },
        };
      },
      validateConfig: (rule) => {
        const hasBinding = Boolean(rule.bindings?.groupId || rule.bindings?.['/groupId']);
        if (hasBinding) return null;
        const groupId = typeof rule.config?.groupId === 'string' ? rule.config.groupId.trim() : '';
        if (!groupId) {
          return translateWithI18n('ui:org.identityPicker.summaryNoGroup', '未选择用户组');
        }
        return null;
      },
      summarize: async (rule) => {
        const groupId = rule.config?.groupId as string | undefined;
        if (!groupId) return translateWithI18n('ui:org.identityPicker.summaryNoGroup', '未选择用户组');
        if (rule.config?.groupName) {
          return translateWithI18n('ui:org.identityPicker.summaryGroup', '用户组：{{name}}', {
            name: String(rule.config.groupName),
          });
        }
        const resolved = await resolveNames([{ type: 'group', id: groupId }]);
        return translateWithI18n('ui:org.identityPicker.summaryGroup', '用户组：{{name}}', {
          name: getEntryDisplayName(resolved[0], groupId),
        });
      },
    },
    {
      source: 'admin.starterDeptHeads',
      sourceVersion: 1,
      label: translateWithI18n('ui:org.identityPicker.extStarterDeptHeadsLabel', '发起人部门主管'),
      description: translateWithI18n('ui:org.identityPicker.extStarterDeptHeadsDesc', '流程发起人所在直属部门的负责人'),
      summarize: async () =>
        translateWithI18n('ui:org.identityPicker.summaryStarterDeptHeads', '发起人所在部门负责人'),
      selfApprovalOption: {
        label: translateWithI18n('ui:org.identityPicker.selfApprovalTransferDeptHead', '移交部门负责人审批'),
        defaultConfig: { scope: 'primary' },
      },
    },
  ];

  const openCcModal = (req: OrgEditCcRuleRequest): Promise<OrgEditCcRuleResult> => {
    if (disposed || localAbort.signal.aborted || typeof document === 'undefined') {
      return Promise.resolve({ action: 'cancel' });
    }

    return new Promise<OrgEditCcRuleResult>((resolve) => {
      let settled = false;
      const hostEl = document.createElement('div');
      hostEl.setAttribute('data-admin2-org-cc-modal', String(ctx.generation));
      document.body.appendChild(hostEl);
      const root: Root = createRoot(hostEl);

      const finish = (result: OrgEditCcRuleResult) => {
        if (settled) return;
        settled = true;
        activeModalCleanups.delete(cleanup);
        queueMicrotask(() => {
          try {
            root.unmount();
          } catch {
            // ignore
          }
          hostEl.remove();
        });
        resolve(disposed || localAbort.signal.aborted ? { action: 'cancel' } : result);
      };

      const cleanup = () => finish({ action: 'cancel' });
      activeModalCleanups.add(cleanup);

      root.render(
        React.createElement(OrgCcConfigModal, {
          elementId: req.elementId,
          elementName: req.elementName,
          initialConfig: ((req.rule?.config ?? {}) as OrgCcConfig),
          scopeSignal: localAbort.signal,
          onPickRoles: async (initial) => {
            const initialSelected: OrgIdentityEntry[] = initial.map((r) => ({
              type: 'role',
              id: r.id,
              name: r.name,
            }));
            const picked = await approverPicker.openPicker({
              type: 'role',
              allowedTypes: ['role'],
              multiple: true,
              title: translateWithI18n('ui:org.identityPicker.pickCcRolesTitle', '选择抄送角色'),
              initialSelected,
            });
            if (!picked) return null;
            return picked.map((p) => ({ id: p.id, name: getEntryDisplayName(p) }));
          },
          onPickUsers: async (initial) => {
            const initialSelected: OrgIdentityEntry[] = initial.map((u) => ({
              type: 'user',
              id: u.id,
              name: u.name,
            }));
            const picked = await approverPicker.openPicker({
              type: 'user',
              allowedTypes: ['user'],
              multiple: true,
              title: translateWithI18n('ui:org.identityPicker.pickCcUsersTitle', '选择抄送成员'),
              initialSelected,
            });
            if (!picked) return null;
            return picked.map((p) => ({ id: p.id, name: getEntryDisplayName(p) }));
          },
          onConfirm: (config) => finish({ action: 'confirm', config: config as Record<string, unknown> }),
          onCancel: () => finish({ action: 'cancel' }),
        }),
      );
    });
  };

  const ccEditor: OrgCcEditor = {
    source: 'admin.cc',
    version: 1,
    label: translateWithI18n('ui:org.identityPicker.ccEditorLabel', '审批抄送规则'),
    description: translateWithI18n(
      'ui:org.identityPicker.ccEditorDesc',
      '支持配置抄送发起人、直属部门主管、指定角色及成员',
    ),
    editRule: (req) => openCcModal(req),
    summarize: (rule) => {
      const cfg = (rule.config ?? {}) as OrgCcConfig;
      const parts: string[] = [];
      const sep = translateWithI18n('ui:org.identityPicker.listSeparator', '、');
      if (cfg.includeStarter) {
        parts.push(translateWithI18n('ui:org.identityPicker.ccSummaryStarter', '发起人'));
      }
      if (cfg.includeStarterDeptHeads) {
        parts.push(translateWithI18n('ui:org.identityPicker.ccSummaryStarterDeptHeads', '发起人直属主管'));
      }
      if (Array.isArray(cfg.roleNames) && cfg.roleNames.length > 0) {
        parts.push(
          translateWithI18n('ui:org.identityPicker.ccSummaryRolesNamed', '角色: {{names}}', {
            names: cfg.roleNames.join(sep),
          }),
        );
      } else if (Array.isArray(cfg.roleIds) && cfg.roleIds.length > 0) {
        parts.push(
          translateWithI18n('ui:org.identityPicker.ccSummaryRolesCount', '角色({{count}}个)', {
            count: cfg.roleIds.length,
          }),
        );
      }
      if (Array.isArray(cfg.userNames) && cfg.userNames.length > 0) {
        parts.push(
          translateWithI18n('ui:org.identityPicker.ccSummaryUsersNamed', '成员: {{names}}', {
            names: cfg.userNames.join(sep),
          }),
        );
      } else if (Array.isArray(cfg.userIds) && cfg.userIds.length > 0) {
        parts.push(
          translateWithI18n('ui:org.identityPicker.ccSummaryUsersCount', '成员({{count}}人)', {
            count: cfg.userIds.length,
          }),
        );
      }
      if (parts.length === 0) {
        return translateWithI18n('ui:org.identityPicker.ccSummaryEmpty', '(未配置收件人)');
      }
      const joiner = translateWithI18n('ui:org.identityPicker.ccSummaryJoiner', '；');
      const summary = parts.join(joiner);
      return cfg.includeSelf
        ? translateWithI18n('ui:org.identityPicker.ccSummaryIncludeSelf', '{{summary}}（含操作人）', {
            summary,
          })
        : summary;
    },
  };

  return {
    scope: {
      sessionId: ctx.sessionId,
      tenantId: ctx.tenantId,
      generation: ctx.generation,
    },
    starterPicker,
    approverPicker,
    reassignPicker,
    assignmentUIExtensions,
    ccEditor,
    dispose,
  };
}

export {
  fetchScopedJson,
  extractList,
  loadIdentityOptionsByType,
  toIdentityEntry,
  getEntryDisplayName,
  toNamedList,
  OrgIdentityPickerModal,
  OrgCcConfigModal,
};
