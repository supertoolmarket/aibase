import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { apiGet, MemberSelect } from '@stm/admin-ui';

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

export function HostMemberSelectField({ value, onChange, readonly, disabled, field }: HostFormFieldProps) {
  const isMultiple = Boolean(field?.multiple);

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
        value={(value as any) ?? (isMultiple ? [] : '')}
        onChange={handleChange}
        multiple={isMultiple}
        readOnly={readonly}
        disabled={disabled}
        placeholder={(field?.description as string) || (isMultiple ? '请选择人员（支持多选）' : '请选择人员')}
      />
    </div>
  );
}

export function HostDepartmentSelectField({ value, onChange, readonly, disabled, field }: HostFormFieldProps) {
  const isMultiple = Boolean(field?.multiple);
  const [options, setOptions] = React.useState<Array<{ id: string; label: string }>>([]);

  React.useEffect(() => {
    let active = true;
    apiGet<any>('/org/departments')
      .then((res) => {
        if (!active) return;
        const rows = Array.isArray(res) ? res : res?.items || [];
        setOptions(flattenDepts(rows));
      })
      .catch(() => {
        setOptions([]);
      });
    return () => {
      active = false;
    };
  }, []);

  const selectedList = React.useMemo(() => {
    if (Array.isArray(value)) return value.map(String);
    if (typeof value === 'string' && value) return [value];
    return [];
  }, [value]);

  const deptNameMap = React.useMemo(() => {
    const m = new Map<string, string>();
    for (const o of options) m.set(o.id, o.label);
    return m;
  }, [options]);

  if (readonly) {
    const text = selectedList.length > 0 ? selectedList.map((id) => deptNameMap.get(id) || id).join('、') : '—';
    return (
      <div className="w-full rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-foreground">
        {text}
      </div>
    );
  }

  if (isMultiple) {
    return (
      <div className="w-full space-y-1.5">
        <select
          multiple
          disabled={disabled}
          value={selectedList}
          onChange={(e) => {
            const vals = Array.from(e.target.selectedOptions).map((o) => o.value);
            onChange(vals);
          }}
          className="w-full min-h-[88px] rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground"
        >
          {options.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
        {selectedList.length > 0 && (
          <div className="text-xs text-muted-foreground">
            已选：{selectedList.map((id) => deptNameMap.get(id) || id).join('、')}
          </div>
        )}
      </div>
    );
  }

  return (
    <select
      disabled={disabled}
      value={selectedList[0] || ''}
      onChange={(e) => onChange(e.target.value || null)}
      className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
    >
      <option value="">{(field?.description as string) || '请选择部门'}</option>
      {options.map((opt) => (
        <option key={opt.id} value={opt.id}>
          {opt.label}
        </option>
      ))}
    </select>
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

/**
 * 在 Admin 2 宿主中注册人员选择与部门选择扩展表单字段
 */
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
    propertiesPanelEntries: COMMON_PROPERTIES_PANEL_ENTRIES,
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
    propertiesPanelEntries: COMMON_PROPERTIES_PANEL_ENTRIES,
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
