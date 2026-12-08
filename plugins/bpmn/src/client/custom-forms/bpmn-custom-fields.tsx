import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { apiGet, MemberSelect, DepartmentSelect, useAuthStore } from '@supertoolmarket/admin-ui';

interface HostFormFieldProps {
  value: unknown;
  onChange: (value: unknown) => void;
  readonly?: boolean;
  disabled?: boolean;
  field?: Record<string, unknown>;
}

interface DeptNode {
  id: string;
  name: string;
  parentId?: string | null;
}

export function flattenDepts(depts: DeptNode[]): Array<{ id: string; label: string }> {
  const byParent = new Map<string, DeptNode[]>();
  for (const d of depts) {
    const pid = d.parentId || '__root__';
    const arr = byParent.get(pid) || [];
    arr.push(d);
    byParent.set(pid, arr);
  }
  const out: Array<{ id: string; label: string }> = [];
  const walk = (pid: string, prefix: string) => {
    for (const node of byParent.get(pid) || []) {
      const label = prefix ? `${prefix} / ${node.name}` : node.name;
      out.push({ id: node.id, label });
      walk(node.id, label);
    }
  };
  walk('__root__', '');
  if (out.length === 0 && depts.length > 0) {
    return depts.map((d) => ({ id: d.id, label: d.name }));
  }
  return out;
}

const CURRENT_USER_TOKENS = new Set(['${currentUser}', '${currentUserId}', '${starter}']);
const CURRENT_DEPT_TOKENS = new Set(['${currentDept}', '${currentDeptId}']);

function readAuthMemberSnapshot() {
  return (
    useAuthStore as unknown as {
      getState?: () => {
        member?: {
          id?: string;
          name?: string | null;
          username?: string | null;
          identifier?: string | null;
          primaryDeptId?: string | null;
        } | null;
        account?: { id?: string; displayName?: string | null; username?: string | null } | null;
      };
    }
  )?.getState?.();
}

export function HostMemberSelectField({ value, onChange, readonly, disabled, field }: HostFormFieldProps) {
  const isMultiple = Boolean(field?.multiple);
  const authState = readAuthMemberSnapshot();
  // Seed current member metadata so defaultValue='${currentUser}' displays a human name immediately
  const initialOptions = authState?.member?.id
    ? [
        {
          id: authState.member.id,
          name:
            authState.member.name ||
            authState.account?.displayName ||
            authState.account?.username ||
            authState.member.username ||
            authState.member.id,
          username: authState.member.username ?? authState.account?.username ?? undefined,
          identifier: authState.member.identifier ?? undefined,
        },
      ]
    : undefined;
  const resolvedValue =
    typeof value === 'string' && CURRENT_USER_TOKENS.has(value.trim())
      ? authState?.member?.id || ''
      : value;

  const handleChange = (val: unknown) => {
    if (isMultiple) {
      onChange(Array.isArray(val) ? val : [val].filter(Boolean));
    } else {
      const single = Array.isArray(val) ? val[0] : val;
      onChange(single ?? null);
    }
  };

  return (
    <div className="w-full">
      <MemberSelect
        value={(resolvedValue as any) ?? (isMultiple ? [] : '')}
        onChange={handleChange}
        multiple={isMultiple}
        readOnly={readonly}
        disabled={disabled}
        initialOptions={initialOptions}
        placeholder={(field?.description as string) || (isMultiple ? '请选择人员（支持多选）' : '请选择人员')}
      />
    </div>
  );
}

export function HostDepartmentSelectField({ value, onChange, readonly, disabled, field }: HostFormFieldProps) {
  const isMultiple = Boolean(field?.multiple);
  const authState = readAuthMemberSnapshot();
  const resolvedValue =
    typeof value === 'string' && CURRENT_DEPT_TOKENS.has(value.trim())
      ? authState?.member?.primaryDeptId || ''
      : value;

  const handleChange = (val: unknown) => {
    if (isMultiple) {
      onChange(Array.isArray(val) ? val : [val].filter(Boolean));
    } else {
      const single = Array.isArray(val) ? val[0] : val;
      onChange(single || null);
    }
  };

  return (
    <div className="w-full">
      <DepartmentSelect
        value={(resolvedValue as any) ?? (isMultiple ? [] : '')}
        onChange={handleChange}
        multiple={isMultiple}
        readOnly={readonly}
        disabled={disabled}
        placeholder={(field?.description as string) || (isMultiple ? '请选择部门（支持多选）' : '请选择部门')}
      />
    </div>
  );
}

let adminCustomFieldsRegistered = false;

const COMMON_PROPERTIES_PANEL_ENTRIES = [
  'id',
  'key',
  'label',
  'description',
  'disabled',
  'readonly',
  'required',
  'multiple',
];

export function registerAdminCustomFields(): void {
  if (adminCustomFieldsRegistered) return;

  const registerFn =
    (window as any).registerHostFormField ||
    (window as any).RtmForms?.registerHostFormField;

  if (typeof registerFn !== 'function') return;

  registerFn('userSelect', {
    type: 'userSelect',
    label: '人员选择',
    group: 'selection',
    keyed: true,
    propertiesPanelEntries: [...COMMON_PROPERTIES_PANEL_ENTRIES, 'defaultCurrentUser'],
    mount: (container: HTMLElement, initialProps: HostFormFieldProps) => {
      const root = createRoot(container);
      const render = (props: HostFormFieldProps) => {
        root.render(<HostMemberSelectField {...props} />);
      };
      render(initialProps);
      return {
        update: (nextProps: HostFormFieldProps) => render(nextProps),
        unmount: () => root.unmount(),
      };
    },
  });

  registerFn('deptSelect', {
    type: 'deptSelect',
    label: '部门选择',
    group: 'selection',
    keyed: true,
    propertiesPanelEntries: [...COMMON_PROPERTIES_PANEL_ENTRIES, 'defaultCurrentDept'],
    mount: (container: HTMLElement, initialProps: HostFormFieldProps) => {
      const root = createRoot(container);
      const render = (props: HostFormFieldProps) => {
        root.render(<HostDepartmentSelectField {...props} />);
      };
      render(initialProps);
      return {
        update: (nextProps: HostFormFieldProps) => render(nextProps),
        unmount: () => root.unmount(),
      };
    },
  });

  adminCustomFieldsRegistered = true;
}

export function resetAdminCustomFields(): void {
  adminCustomFieldsRegistered = false;
}
