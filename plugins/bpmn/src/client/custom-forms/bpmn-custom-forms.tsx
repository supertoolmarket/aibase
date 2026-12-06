import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { useAuthStore } from '@stm/admin-ui';
import { ensureWcAssets } from '../bpmn-wc-loader.js';
import { registerAdminCustomFields } from './bpmn-custom-fields.js';

export type FormUsage = 'apply' | 'approve' | 'resubmit' | 'view' | 'cc' | 'edit';

export interface FormVariable {
  key: string;
  label?: string | Record<string, string>;
  type?: string;
  required?: boolean;
}

export interface FormContext {
  usage: FormUsage;
  nodeKey?: string;
  data?: Record<string, unknown>;
}

export interface HostFormProps {
  context: FormContext;
  value?: Record<string, unknown>;
  readonly?: boolean;
  onChange: (val: Record<string, unknown>) => void;
}

export function SudoApplyForm({ context, value, readonly, onChange }: HostFormProps) {
  const data = value || {};
  const reason = String(data.reason || '');
  const targetTenantId = String(data.targetTenantId || '');
  const minutes = data.requestedMinutes != null ? Number(data.requestedMinutes) : null;

  const isApplyOrResubmit = context?.usage === 'apply' || context?.usage === 'resubmit';
  const isFieldReadonly = Boolean(readonly || !isApplyOrResubmit);

  const tenants = useAuthStore.getState().tenants;
  const targetTenant = tenants.find((t) => t.tenantId === targetTenantId || (t as any).id === targetTenantId);
  const isPlatformTenant = !targetTenantId || targetTenant?.slug === 'platform' || targetTenantId.startsWith('tnt_ggr');
  const targetTenantName = targetTenant ? (targetTenant.name || targetTenant.slug) : targetTenantId;

  const labelStyle: React.CSSProperties = { fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 4 };
  const boxStyle: React.CSSProperties = {
    padding: '8px 10px',
    border: '1px solid #e2e8f0',
    borderRadius: 6,
    background: isFieldReadonly ? '#f8fafc' : '#fff',
    fontSize: 13,
    color: '#334155',
    width: '100%',
    boxSizing: 'border-box',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <div style={labelStyle}>提权原因</div>
        {isFieldReadonly ? (
          <div style={{ ...boxStyle, whiteSpace: 'pre-wrap', minHeight: 40 }}>{reason || '—'}</div>
        ) : (
          <textarea
            style={{ ...boxStyle, minHeight: 72, resize: 'vertical' }}
            defaultValue={reason}
            placeholder="请填写提权原因（至少 8 个字符）"
            onChange={(e) => onChange({ ...data, reason: e.target.value })}
          />
        )}
      </div>
      {!isPlatformTenant && targetTenantName && (
        <div>
          <div style={labelStyle}>目标租户</div>
          <div style={boxStyle}>{targetTenantName}</div>
        </div>
      )}
      <div>
        <div style={labelStyle}>申请时长（分钟）</div>
        {isFieldReadonly ? (
          <div style={boxStyle}>{minutes != null ? `${minutes} 分钟` : '默认上限（60 分钟）'}</div>
        ) : (
          <input
            type="number"
            style={boxStyle}
            defaultValue={minutes != null ? minutes : undefined}
            placeholder="留空=平台默认上限"
            onChange={(e) => onChange({ ...data, requestedMinutes: e.target.value ? Number(e.target.value) : null })}
          />
        )}
      </div>
    </div>
  );
}

export function CustomLeaveForm({ context, value, readonly, onChange }: HostFormProps) {
  const isApplyOrResubmit = context?.usage === 'apply' || context?.usage === 'resubmit';
  const isFieldReadonly = Boolean(readonly || !isApplyOrResubmit);

  const [formData, setFormData] = React.useState<Record<string, unknown>>(() => ({
    days: 1,
    reason: '',
    ...value,
  }));

  const formDataRef = React.useRef(formData);
  formDataRef.current = formData;

  React.useEffect(() => {
    if (isApplyOrResubmit) {
      onChange(formDataRef.current);
    }
  }, [isApplyOrResubmit, onChange]);

  const update = (key: string, val: unknown) => {
    const next = { ...formDataRef.current, [key]: val };
    setFormData(next);
    onChange(next);
  };

  const days = formData.days != null ? Number(formData.days) : null;
  const reason = String(formData.reason || '');

  const labelStyle: React.CSSProperties = { fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 4 };
  const boxStyle: React.CSSProperties = {
    padding: '8px 10px',
    border: '1px solid #e2e8f0',
    borderRadius: 6,
    background: isFieldReadonly ? '#f8fafc' : '#fff',
    fontSize: 13,
    color: '#334155',
    width: '100%',
    boxSizing: 'border-box',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ padding: '10px 14px', borderRadius: 8, background: '#eff6ff', border: '1px solid #bfdbfe', fontSize: 12, color: '#1e40af', lineHeight: 1.6 }}>
        <strong>💡 自定义开发表单变量联动示范：</strong>
        <div>输入的「请假天数」变量 <code>days</code> 将直接影响流程排他网关流向（≤ 3 天 → 部门经理审批，&gt; 3 天 → 总经理审批）。</div>
      </div>

      <div>
        <div style={labelStyle}>
          <span style={{ color: '#dc2626', marginRight: 4 }}>*</span>
          请假天数 (流程变量: <code>days</code>)
        </div>
        {isFieldReadonly ? (
          <div style={boxStyle}>{days != null ? `${days} 天` : '—'}</div>
        ) : (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              type="number"
              style={{ ...boxStyle, width: 140 }}
              value={days != null ? days : ''}
              min="0.5"
              step="0.5"
              placeholder="如：2.5"
              onChange={(e) => update('days', e.target.value === '' ? null : Number(e.target.value))}
            />
            <span style={{ fontSize: 12, color: '#64748b' }}>天</span>
            <div style={{ display: 'flex', gap: 4, marginLeft: 8 }}>
              {[1, 3, 5].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => update('days', d)}
                  style={{
                    padding: '4px 8px',
                    fontSize: 11,
                    borderRadius: 4,
                    border: '1px solid #cbd5e1',
                    background: days === d ? '#2563eb' : '#fff',
                    color: days === d ? '#fff' : 'inherit',
                    cursor: 'pointer',
                  }}
                >
                  快捷 {d} 天
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div>
        <div style={labelStyle}>
          <span style={{ color: '#dc2626', marginRight: 4 }}>*</span>
          请假事由 (流程变量: <code>reason</code>)
        </div>
        {isFieldReadonly ? (
          <div style={{ ...boxStyle, whiteSpace: 'pre-wrap', minHeight: 48 }}>{reason || '—'}</div>
        ) : (
          <textarea
            style={{ ...boxStyle, minHeight: 70, resize: 'vertical' }}
            value={reason}
            placeholder="请详细描述请假事由与交接情况…"
            onChange={(e) => update('reason', e.target.value)}
          />
        )}
      </div>
    </div>
  );
}

let adminCustomFormsRegistered = false;

export async function registerAdminCustomForms(): Promise<void> {
  await ensureWcAssets();
  registerAdminCustomFields();

  if (adminCustomFormsRegistered) return;

  const register = (window as any).registerHostForm;
  if (typeof register !== 'function') {
    return;
  }

  register('sudo_apply', {
    name: 'Sudo 提权申请表单',
    description: '申请跨租户或系统高级运维操作临时权限',
    category: '系统安全',
    tags: ['提权', '安全', '运维'],
    recommendedFor: ['approval_sudo'],
    mount: (container: HTMLElement, initialProps: HostFormProps) => {
      let latestData = { ...initialProps.value };
      const root = createRoot(container);
      const render = (props: HostFormProps) => {
        root.render(
          <SudoApplyForm
            {...props}
            onChange={(val) => {
              latestData = val;
              props.onChange?.(val);
            }}
          />,
        );
      };
      render(initialProps);
      return {
        unmount: () => root.unmount(),
        handle: {
          update: (nextProps: HostFormProps) => {
            latestData = { ...latestData, ...nextProps.value };
            render({ ...initialProps, ...nextProps });
          },
          prepareSubmit: (action?: string) => {
            if (action !== 'reject') {
              const reason = (latestData.reason as string)?.trim();
              if (!reason) return { ok: false, errors: ['请填写提权原因'] };
              if (reason.length < 8) return { ok: false, errors: ['提权原因至少需要 8 个字符'] };
            }
            return { ok: true, data: latestData };
          },
        },
      };
    },
    variables: [
      { key: 'reason', label: { zh_cn: '提权原因', en_us: 'Elevation Reason', ja_jp: '昇格理由' }, type: 'string', required: true },
      { key: 'targetTenantId', label: { zh_cn: '目标租户', en_us: 'Target Tenant', ja_jp: '対象テナント' }, type: 'string' },
      { key: 'requestedMinutes', label: { zh_cn: '申请时长(分钟)', en_us: 'Duration (Minutes)', ja_jp: '申請時間(分)' }, type: 'number' },
    ],
  });

  const mountLeave = (container: HTMLElement, initialProps: HostFormProps) => {
    let latestData: Record<string, unknown> = {
      days: 1,
      reason: '',
      ...initialProps.value,
    };
    const root = createRoot(container);
    const render = (props: HostFormProps) => {
      root.render(
        <CustomLeaveForm
          {...props}
          onChange={(val) => {
            latestData = val;
            props.onChange?.(val);
          }}
        />,
      );
    };
    render(initialProps);
    return {
      unmount: () => root.unmount(),
      handle: {
        update: (nextProps: HostFormProps) => {
          latestData = { ...latestData, ...nextProps.value };
          render(nextProps);
        },
        prepareSubmit: (action?: string) => {
          if (action !== 'reject') {
            const days = latestData.days != null ? Number(latestData.days) : 0;
            if (!days || days <= 0) return { ok: false, errors: ['请假天数必须大于 0'] };
            const reason = (latestData.reason as string)?.trim();
            if (!reason) return { ok: false, errors: ['请假事由不能为空'] };
          }
          return { ok: true, data: latestData };
        },
      },
    };
  };

  const leaveVars: FormVariable[] = [
    { key: 'days', label: { zh_cn: '请假天数', en_us: 'Leave Days', ja_jp: '休暇日数' }, type: 'number', required: true },
    { key: 'reason', label: { zh_cn: '请假事由', en_us: 'Leave Reason', ja_jp: '休暇理由' }, type: 'string', required: true },
  ];

  register('custom_leave_flow', {
    name: '请假申请表单 (React)',
    description: '员工请假申请详细信息，包含天数与请假事由',
    category: '人事行政',
    tags: ['请假', '人事', '考勤'],
    recommendedFor: ['leave_flow', 'annual_leave_flow', 'custom_leave_flow'],
    mount: mountLeave,
    variables: leaveVars,
  });

  register('leave_apply_demo', {
    name: '请假申请表 (React 自定义)',
    description: '请假多表单验证示例-申请节点',
    category: '人事行政',
    tags: ['多表单', '请假'],
    recommendedFor: ['leave_multi_form_demo'],
    mount: (container: HTMLElement, initialProps: HostFormProps) => {
      const initialDays = Number(initialProps.value?.requestedDays ?? initialProps.context?.data?.requestedDays ?? 1);
      const initialReason = String(initialProps.value?.reason ?? initialProps.context?.data?.reason ?? '');
      let latestData: Record<string, unknown> = {
        requestedDays: initialDays,
        reason: initialReason,
        leaveDays: initialDays,
        ...initialProps.value,
      };
      const root = createRoot(container);
      const render = (props: HostFormProps) => {
        const data = { ...latestData, ...props.value };
        const reqDays = data.requestedDays != null ? Number(data.requestedDays) : null;
        const rsn = String(data.reason || '');
        const isReadonly = props.readonly || props.context?.usage === 'view' || props.context?.usage === 'cc';

        root.render(
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ padding: '10px 14px', borderRadius: 8, background: '#eff6ff', border: '1px solid #bfdbfe', fontSize: 12, color: '#1e40af' }}>
              <strong>🏖️ 请假申请 (React 自定义表单)</strong>
              <div>申请天数将自动初始化核准天数 <code>leaveDays = requestedDays</code>。</div>
            </div>
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 4 }}>
                <span style={{ color: '#dc2626', marginRight: 4 }}>*</span>申请天数 (<code>requestedDays</code>)
              </div>
              {isReadonly ? (
                <div style={{ padding: '8px 10px', border: '1px solid #e2e8f0', borderRadius: 6, background: '#f8fafc', fontSize: 13 }}>{reqDays != null ? `${reqDays} 天` : '—'}</div>
              ) : (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    type="number"
                    style={{ width: 140, padding: '8px 10px', border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 13 }}
                    value={reqDays != null ? reqDays : ''}
                    min="0.5"
                    step="0.5"
                    placeholder="如 3"
                    onChange={(e) => {
                      const num = e.target.value === '' ? null : Number(e.target.value);
                      latestData = { ...latestData, requestedDays: num, leaveDays: num };
                      props.onChange({ ...latestData });
                      render(props);
                    }}
                  />
                  <span style={{ fontSize: 12, color: '#64748b' }}>天</span>
                </div>
              )}
            </div>
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 4 }}>
                <span style={{ color: '#dc2626', marginRight: 4 }}>*</span>请假事由 (<code>reason</code>)
              </div>
              {isReadonly ? (
                <div style={{ padding: '8px 10px', border: '1px solid #e2e8f0', borderRadius: 6, background: '#f8fafc', fontSize: 13, whiteSpace: 'pre-wrap' }}>{rsn || '—'}</div>
              ) : (
                <textarea
                  style={{ width: '100%', minHeight: 70, padding: '8px 10px', border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 13, boxSizing: 'border-box' }}
                  value={rsn}
                  placeholder="请详细描述请假事由…"
                  onChange={(e) => {
                    latestData = { ...latestData, reason: e.target.value };
                    props.onChange({ ...latestData });
                    render(props);
                  }}
                />
              )}
            </div>
          </div>,
        );
      };
      render(initialProps);
      return {
        unmount: () => root.unmount(),
        handle: {
          update: (nextProps: HostFormProps) => {
            latestData = { ...latestData, ...nextProps.value };
            render({ ...initialProps, ...nextProps });
          },
          prepareSubmit: (action?: string) => {
            if (action !== 'reject') {
              const days = latestData.requestedDays != null ? Number(latestData.requestedDays) : 0;
              if (!days || days <= 0) return { ok: false, errors: ['申请天数必须大于 0'] };
              const reason = (latestData.reason as string)?.trim();
              if (!reason) return { ok: false, errors: ['请假事由不能为空'] };
            }
            return {
              ok: true,
              data: {
                requestedDays: Number(latestData.requestedDays),
                reason: latestData.reason,
                leaveDays: Number(latestData.requestedDays),
              },
            };
          },
        },
      };
    },
    variables: [
      { key: 'requestedDays', label: { zh_cn: '申请天数', en_us: 'Requested Days', ja_jp: '申請日数' }, type: 'number', required: true },
      { key: 'reason', label: { zh_cn: '请假事由', en_us: 'Reason', ja_jp: '休暇理由' }, type: 'string', required: true },
      { key: 'leaveDays', label: { zh_cn: '核准天数', en_us: 'Approved Days', ja_jp: '承認日数' }, type: 'number' },
    ],
  });

  register('leave_hr_demo', {
    name: '人事核算表 (React 自定义)',
    description: '请假多表单验证示例-人事核算与累计节点',
    category: '人事行政',
    tags: ['多表单', '人事'],
    recommendedFor: ['leave_multi_form_demo'],
    mount: (container: HTMLElement, initialProps: HostFormProps) => {
      const flowData = { ...initialProps.context?.data, ...initialProps.value };
      const leaveDays = flowData.leaveDays != null ? Number(flowData.leaveDays) : 0;
      let latestData: Record<string, unknown> = {
        yearUsedDays: 8,
        yearTotalDays: 8 + leaveDays,
        hrRemark: String(flowData.hrRemark || ''),
      };
      const root = createRoot(container);
      const render = (props: HostFormProps) => {
        const curFlow = { ...props.context?.data, ...props.value };
        const curLeaveDays = curFlow.leaveDays != null ? Number(curFlow.leaveDays) : 0;
        const curReqDays = curFlow.requestedDays != null ? Number(curFlow.requestedDays) : null;
        const curMgrRemark = String(curFlow.managerRemark || '');
        const total = 8 + curLeaveDays;
        const isReadonly = props.readonly || props.context?.usage === 'view' || props.context?.usage === 'cc';

        root.render(
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ padding: '10px 14px', borderRadius: 8, background: '#fdf4ff', border: '1px solid #f0abfc', fontSize: 12, color: '#701a75' }}>
              <strong>📊 人事核算与年假累计 (React 自定义表单)</strong>
              <div>展示前序经理核准数据，自动计算年度累计天数。</div>
            </div>
            <div style={{ padding: '10px 14px', borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0', fontSize: 12, color: '#334155' }}>
              <div>申请天数：{curReqDays != null ? `${curReqDays} 天` : '—'}</div>
              <div style={{ fontWeight: 600, color: '#2563eb' }}>经理核准天数：{curLeaveDays} 天</div>
              {curMgrRemark && <div>经理核准说明：{curMgrRemark}</div>}
            </div>
            <div style={{ padding: '12px 14px', borderRadius: 8, background: '#eff6ff', border: '1px dashed #93c5fd', fontSize: 13, color: '#1e40af' }}>
              <div>年内已休：<strong>8 天</strong> + 本次核准：<strong>{curLeaveDays} 天</strong></div>
              <div style={{ marginTop: 4, fontSize: 14, fontWeight: 700 }}>本次后年度累计：{total} 天</div>
            </div>
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#475569', marginBottom: 4 }}>人事核算备注 (<code>hrRemark</code>)</div>
              {isReadonly ? (
                <div style={{ padding: '8px 10px', border: '1px solid #e2e8f0', borderRadius: 6, background: '#f8fafc', fontSize: 13 }}>{(latestData.hrRemark as string) || '—'}</div>
              ) : (
                <textarea
                  style={{ width: '100%', minHeight: 60, padding: '8px 10px', border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 13, boxSizing: 'border-box' }}
                  value={(latestData.hrRemark as string) || ''}
                  placeholder="请填写人事核算备注（选填）…"
                  onChange={(e) => {
                    latestData = { ...latestData, hrRemark: e.target.value };
                    props.onChange({ yearUsedDays: 8, yearTotalDays: total, hrRemark: e.target.value });
                    render(props);
                  }}
                />
              )}
            </div>
          </div>,
        );
      };
      render(initialProps);
      return {
        unmount: () => root.unmount(),
        handle: {
          update: (nextProps: HostFormProps) => {
            const nextFlow = { ...nextProps.context?.data, ...nextProps.value };
            const nextLeaveDays = nextFlow.leaveDays != null ? Number(nextFlow.leaveDays) : 0;
            latestData = {
              yearUsedDays: 8,
              yearTotalDays: 8 + nextLeaveDays,
              hrRemark: String(nextFlow.hrRemark ?? latestData.hrRemark),
              ...nextProps.value,
            };
            render({ ...initialProps, ...nextProps });
          },
          prepareSubmit: () => {
            const leave = Number(initialProps.context?.data?.leaveDays ?? initialProps.value?.leaveDays ?? 0);
            return {
              ok: true,
              data: {
                yearUsedDays: 8,
                yearTotalDays: 8 + leave,
                hrRemark: String(latestData.hrRemark || ''),
              },
            };
          },
        },
      };
    },
    variables: [
      { key: 'requestedDays', label: { zh_cn: '申请天数', en_us: 'Requested Days', ja_jp: '申請日数' }, type: 'number' },
      { key: 'leaveDays', label: { zh_cn: '核准天数', en_us: 'Approved Days', ja_jp: '承認日数' }, type: 'number' },
      { key: 'managerRemark', label: { zh_cn: '经理说明', en_us: 'Manager Remark', ja_jp: 'マネージャー備考' }, type: 'string' },
      { key: 'yearUsedDays', label: { zh_cn: '年内已休天数', en_us: 'Year Used Days', ja_jp: '年内取得済日数' }, type: 'number', required: true },
      { key: 'yearTotalDays', label: { zh_cn: '本次后累计天数', en_us: 'Year Total Days', ja_jp: '今回後累計日数' }, type: 'number', required: true },
      { key: 'hrRemark', label: { zh_cn: '人事备注', en_us: 'HR Remark', ja_jp: '人事備考' }, type: 'string' },
    ],
  });

  adminCustomFormsRegistered = true;
}

export function resetAdminCustomForms(): void {
  adminCustomFormsRegistered = false;
}
