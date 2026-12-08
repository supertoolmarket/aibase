import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { DepartmentSelect, MemberSelect, useAuthStore } from '@supertoolmarket/admin-ui';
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

const LEAVE_TYPE_OPTIONS = [
  { value: 'annual', label: '年假', hint: '优先抵扣年假额度' },
  { value: 'comp', label: '调休', hint: '使用加班调休额度' },
  { value: 'personal', label: '事假', hint: '按实际出勤折算' },
  { value: 'sick', label: '病假', hint: '建议附就医凭证说明' },
  { value: 'other', label: '婚/产/其他', hint: '专项法定假期' },
] as const;

function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function computeInclusiveDays(startDate: string, endDate: string): number | null {
  if (!startDate || !endDate) return null;
  const s = new Date(`${startDate}T00:00:00`);
  const e = new Date(`${endDate}T00:00:00`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) return null;
  return Math.round((e.getTime() - s.getTime()) / (24 * 60 * 60 * 1000)) + 1;
}

function readAuthDefaults() {
  const state = (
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
  const member = state?.member;
  const account = state?.account;
  const memberId = member?.id ? String(member.id) : '';
  const deptId = member?.primaryDeptId ? String(member.primaryDeptId) : '';
  const initialMemberOptions = memberId
    ? [
        {
          id: memberId,
          name: member?.name || account?.displayName || account?.username || member?.username || memberId,
          username: member?.username ?? account?.username ?? undefined,
          identifier: member?.identifier ?? undefined,
        },
      ]
    : undefined;
  return { memberId, deptId, initialMemberOptions };
}

function formatLeaveTypeLabel(val: unknown): string {
  const found = LEAVE_TYPE_OPTIONS.find((item) => item.value === val);
  return found ? found.label : val ? String(val) : '—';
}

const formCardStyle: React.CSSProperties = {
  padding: '14px 16px',
  borderRadius: 10,
  border: '1px solid var(--color-border, #e2e8f0)',
  background: 'var(--color-card, #ffffff)',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
};

const formSectionTitleStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  color: 'var(--color-foreground, #0f172a)',
  letterSpacing: '0.01em',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
};

const fieldLabelStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--color-muted-foreground, #475569)',
  marginBottom: 5,
};

const fieldInputStyle = (isReadonly: boolean): React.CSSProperties => ({
  width: '100%',
  padding: '8px 10px',
  border: '1px solid var(--color-border, #cbd5e1)',
  borderRadius: 8,
  background: isReadonly ? 'var(--color-muted, #f8fafc)' : 'var(--color-background, #ffffff)',
  color: 'var(--color-foreground, #0f172a)',
  fontSize: 13,
  boxSizing: 'border-box',
});

export function LeaveApplyDemoForm({ context, value, readonly, onChange }: HostFormProps) {
  const authDefaults = React.useMemo(() => readAuthDefaults(), []);
  const isApplyOrResubmit = !context?.usage || context.usage === 'apply' || context.usage === 'resubmit';
  const isReadonly = Boolean(readonly || !isApplyOrResubmit);
  const today = React.useMemo(() => getTodayIsoDate(), []);

  const merged = React.useMemo<Record<string, unknown>>(() => {
    const base = { ...context?.data, ...value };
    const hasExplicitReqDays = Object.prototype.hasOwnProperty.call(base, 'requestedDays');
    const defaultDays = hasExplicitReqDays ? base.requestedDays : 1;
    return {
      applicantId: base.applicantId ?? authDefaults.memberId,
      applicantDeptId: base.applicantDeptId ?? authDefaults.deptId,
      handoverUserId: base.handoverUserId ?? '',
      leaveType: base.leaveType ?? 'annual',
      startDate: base.startDate ?? today,
      endDate: base.endDate ?? today,
      requestedDays: defaultDays,
      leaveDays: base.leaveDays ?? defaultDays,
      reason: base.reason ?? '',
      contactPhone: base.contactPhone ?? '',
      ...base,
    };
  }, [authDefaults.deptId, authDefaults.memberId, context?.data, today, value]);

  const [formData, setFormData] = React.useState<Record<string, unknown>>(merged);
  const didEmitInitialRef = React.useRef(false);
  React.useEffect(() => {
    setFormData(merged);
  }, [merged]);

  React.useEffect(() => {
    if (!didEmitInitialRef.current && isApplyOrResubmit) {
      didEmitInitialRef.current = true;
      onChange(merged);
    }
  }, [isApplyOrResubmit, merged, onChange]);

  const updatePatch = (patch: Record<string, unknown>) => {
    const next = { ...formData, ...patch };
    setFormData(next);
    onChange(next);
  };

  const applicantId = String(formData.applicantId || '');
  const applicantDeptId = String(formData.applicantDeptId || '');
  const handoverUserId = String(formData.handoverUserId || '');
  const leaveType = String(formData.leaveType || 'annual');
  const startDate = String(formData.startDate || today);
  const endDate = String(formData.endDate || today);
  const reqDays = formData.requestedDays != null && formData.requestedDays !== '' ? Number(formData.requestedDays) : null;
  const reason = String(formData.reason || '');
  const contactPhone = String(formData.contactPhone || '');
  const needsDirectorReview = reqDays != null && reqDays > 3;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Section 1: Applicant & Handover using native AIBase MemberSelect & DepartmentSelect */}
      <div style={formCardStyle}>
        <div style={formSectionTitleStyle}>
          <span>申请人信息</span>
          <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--color-muted-foreground, #64748b)' }}>
            默认带出当前登录成员与部门，支持手动切换
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <div style={fieldLabelStyle}>
              <span style={{ color: '#dc2626', marginRight: 3 }}>*</span>发起人
            </div>
            <MemberSelect
              value={applicantId}
              readOnly={isReadonly}
              initialOptions={authDefaults.initialMemberOptions}
              placeholder="请选择发起人"
              onChange={(val) => {
                const nextId = Array.isArray(val) ? (val[0] || '') : String(val || '');
                updatePatch({ applicantId: nextId });
              }}
            />
          </div>

          <div>
            <div style={fieldLabelStyle}>
              <span style={{ color: '#dc2626', marginRight: 3 }}>*</span>发起人部门
            </div>
            <DepartmentSelect
              value={applicantDeptId}
              readOnly={isReadonly}
              placeholder="请选择所属部门"
              onChange={(val) => {
                const nextDept = Array.isArray(val) ? (val[0] || '') : String(val || '');
                updatePatch({ applicantDeptId: nextDept });
              }}
            />
          </div>
        </div>

        <div>
          <div style={fieldLabelStyle}>工作交接人（选填）</div>
          <MemberSelect
            value={handoverUserId}
            readOnly={isReadonly}
            placeholder="请选择请假期间工作对接同事"
            onChange={(val) => {
              const nextId = Array.isArray(val) ? (val[0] || '') : String(val || '');
              updatePatch({ handoverUserId: nextId });
            }}
          />
        </div>
      </div>

      {/* Section 2: Leave Type, Dates & Duration */}
      <div style={formCardStyle}>
        <div style={formSectionTitleStyle}>
          <span>假期类型与时长</span>
        </div>

        <div>
          <div style={fieldLabelStyle}>
            <span style={{ color: '#dc2626', marginRight: 3 }}>*</span>请假类型
          </div>
          {isReadonly ? (
            <div style={fieldInputStyle(true)}>{formatLeaveTypeLabel(leaveType)}</div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {LEAVE_TYPE_OPTIONS.map((opt) => {
                const selected = leaveType === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => updatePatch({ leaveType: opt.value })}
                    style={{
                      textAlign: 'left',
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: selected ? '1.5px solid #2563eb' : '1px solid var(--color-border, #e2e8f0)',
                      background: selected ? 'rgba(37, 99, 235, 0.08)' : 'var(--color-background, #ffffff)',
                      cursor: 'pointer',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    <div style={{ fontSize: 12.5, fontWeight: selected ? 700 : 600, color: selected ? '#2563eb' : 'var(--color-foreground, #0f172a)' }}>
                      {opt.label}
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--color-muted-foreground, #64748b)', marginTop: 2 }}>
                      {opt.hint}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <div style={fieldLabelStyle}>
              <span style={{ color: '#dc2626', marginRight: 3 }}>*</span>开始日期
            </div>
            {isReadonly ? (
              <div style={fieldInputStyle(true)}>{startDate || '—'}</div>
            ) : (
              <input
                type="date"
                style={fieldInputStyle(false)}
                value={startDate}
                onChange={(e) => {
                  const nextStart = e.target.value;
                  const diff = computeInclusiveDays(nextStart, endDate);
                  updatePatch({
                    startDate: nextStart,
                    ...(diff != null ? { requestedDays: diff, leaveDays: diff } : {}),
                  });
                }}
              />
            )}
          </div>

          <div>
            <div style={fieldLabelStyle}>
              <span style={{ color: '#dc2626', marginRight: 3 }}>*</span>结束日期
            </div>
            {isReadonly ? (
              <div style={fieldInputStyle(true)}>{endDate || '—'}</div>
            ) : (
              <input
                type="date"
                style={fieldInputStyle(false)}
                value={endDate}
                min={startDate || undefined}
                onChange={(e) => {
                  const nextEnd = e.target.value;
                  const diff = computeInclusiveDays(startDate, nextEnd);
                  updatePatch({
                    endDate: nextEnd,
                    ...(diff != null ? { requestedDays: diff, leaveDays: diff } : {}),
                  });
                }}
              />
            )}
          </div>
        </div>

        <div>
          <div style={fieldLabelStyle}>
            <span style={{ color: '#dc2626', marginRight: 3 }}>*</span>申请天数
          </div>
          {isReadonly ? (
            <div style={fieldInputStyle(true)}>{reqDays != null ? `${reqDays} 天` : '—'}</div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="number"
                  style={{ ...fieldInputStyle(false), width: 112 }}
                  value={reqDays != null ? reqDays : ''}
                  min="0.5"
                  step="0.5"
                  placeholder="如 1"
                  onChange={(e) => {
                    const num = e.target.value === '' ? null : Number(e.target.value);
                    updatePatch({ requestedDays: num, leaveDays: num });
                  }}
                />
                <span style={{ fontSize: 12.5, color: 'var(--color-muted-foreground, #64748b)' }}>天</span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {[0.5, 1, 2, 3, 5].map((d) => {
                  const active = reqDays === d;
                  return (
                    <button
                      key={d}
                      type="button"
                      onClick={() => updatePatch({ requestedDays: d, leaveDays: d })}
                      style={{
                        padding: '5px 10px',
                        fontSize: 11.5,
                        fontWeight: active ? 600 : 500,
                        borderRadius: 6,
                        border: active ? '1px solid #2563eb' : '1px solid var(--color-border, #cbd5e1)',
                        background: active ? '#2563eb' : 'var(--color-background, #ffffff)',
                        color: active ? '#ffffff' : 'var(--color-foreground, #334155)',
                        cursor: 'pointer',
                      }}
                    >
                      {d} 天
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Dynamic routing preview strip without internal variable names */}
        <div
          style={{
            padding: '8px 12px',
            borderRadius: 8,
            fontSize: 12,
            lineHeight: 1.5,
            border: needsDirectorReview ? '1px solid rgba(217, 119, 6, 0.35)' : '1px solid rgba(37, 99, 235, 0.25)',
            background: needsDirectorReview ? 'rgba(245, 158, 11, 0.08)' : 'rgba(59, 130, 246, 0.06)',
            color: needsDirectorReview ? '#b45309' : '#1d4ed8',
          }}
        >
          {needsDirectorReview
            ? '审批路线预览：部门经理核准 → 总监复核（超过 3 天自动加签）→ 人事备案'
            : '审批路线预览：部门经理核准 → 人事备案（3 天以内免总监复核）'}
        </div>
      </div>

      {/* Section 3: Reason & Emergency Contact */}
      <div style={formCardStyle}>
        <div style={formSectionTitleStyle}>
          <span>事由与紧急联系</span>
        </div>

        <div>
          <div style={fieldLabelStyle}>
            <span style={{ color: '#dc2626', marginRight: 3 }}>*</span>请假事由
          </div>
          {isReadonly ? (
            <div style={{ ...fieldInputStyle(true), whiteSpace: 'pre-wrap', minHeight: 54 }}>{reason || '—'}</div>
          ) : (
            <textarea
              style={{ ...fieldInputStyle(false), minHeight: 82, resize: 'vertical' }}
              value={reason}
              placeholder="请详细说明请假事由及近期工作交接安排…"
              onChange={(e) => updatePatch({ reason: e.target.value })}
            />
          )}
        </div>

        <div>
          <div style={fieldLabelStyle}>紧急联系电话（选填）</div>
          {isReadonly ? (
            <div style={fieldInputStyle(true)}>{contactPhone || '—'}</div>
          ) : (
            <input
              type="tel"
              style={fieldInputStyle(false)}
              value={contactPhone}
              placeholder="请假期间可保持联络的手机号"
              onChange={(e) => updatePatch({ contactPhone: e.target.value })}
            />
          )}
        </div>
      </div>
    </div>
  );
}

export function LeaveHrDemoForm({ context, value, readonly, onChange }: HostFormProps) {
  const flowData = { ...context?.data, ...value };
  const initialLeaveDays = flowData.leaveDays != null ? Number(flowData.leaveDays) : 0;
  const [hrRemark, setHrRemark] = React.useState<string>(String(flowData.hrRemark || ''));
  const curFlow = { ...context?.data, ...value };
  const curLeaveDays = curFlow.leaveDays != null ? Number(curFlow.leaveDays) : initialLeaveDays;
  const curReqDays = curFlow.requestedDays != null ? Number(curFlow.requestedDays) : null;
  const curMgrRemark = String(curFlow.managerRemark || '');
  const curReason = String(curFlow.reason || '');
  const applicantId = String(curFlow.applicantId || '');
  const applicantDeptId = String(curFlow.applicantDeptId || '');
  const leaveTypeLabel = formatLeaveTypeLabel(curFlow.leaveType);
  const startDate = String(curFlow.startDate || '');
  const endDate = String(curFlow.endDate || '');
  const yearUsedDays = 8;
  const total = yearUsedDays + curLeaveDays;
  const progressPct = Math.min(100, Math.round((total / 15) * 100));
  const isReadonly = Boolean(readonly || context?.usage === 'view' || context?.usage === 'cc');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Approval & Applicant Summary Card */}
      <div style={formCardStyle}>
        <div style={formSectionTitleStyle}>
          <span>申请与主管审批摘要</span>
          <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background: 'rgba(37, 99, 235, 0.1)', color: '#2563eb' }}>
            {leaveTypeLabel}
          </span>
        </div>

        {(applicantId || applicantDeptId) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {applicantId && (
              <div>
                <div style={fieldLabelStyle}>申请人</div>
                <MemberSelect value={applicantId} readOnly />
              </div>
            )}
            {applicantDeptId && (
              <div>
                <div style={fieldLabelStyle}>所属部门</div>
                <DepartmentSelect value={applicantDeptId} readOnly />
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          <div style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--color-muted, #f8fafc)', border: '1px solid var(--color-border, #e2e8f0)' }}>
            <div style={{ fontSize: 11, color: 'var(--color-muted-foreground, #64748b)' }}>原申请天数</div>
            <div style={{ fontSize: 14, fontWeight: 600, marginTop: 2 }}>{curReqDays != null ? `${curReqDays} 天` : '—'}</div>
          </div>
          <div style={{ padding: '8px 10px', borderRadius: 8, background: 'rgba(37, 99, 235, 0.06)', border: '1px solid rgba(37, 99, 235, 0.2)' }}>
            <div style={{ fontSize: 11, color: '#2563eb' }}>经理核准天数</div>
            <div style={{ fontSize: 14, fontWeight: 700, color: '#2563eb', marginTop: 2 }}>{curLeaveDays} 天</div>
          </div>
          <div style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--color-muted, #f8fafc)', border: '1px solid var(--color-border, #e2e8f0)' }}>
            <div style={{ fontSize: 11, color: 'var(--color-muted-foreground, #64748b)' }}>请假周期</div>
            <div style={{ fontSize: 12, fontWeight: 500, marginTop: 3 }}>
              {startDate && endDate ? `${startDate} ~ ${endDate}` : '—'}
            </div>
          </div>
        </div>

        {curReason && (
          <div style={{ fontSize: 12.5, color: 'var(--color-muted-foreground, #475569)', lineHeight: 1.5 }}>
            <strong style={{ color: 'var(--color-foreground, #0f172a)' }}>请假事由：</strong>
            {curReason}
          </div>
        )}
        {curMgrRemark && (
          <div style={{ fontSize: 12.5, color: 'var(--color-muted-foreground, #475569)', lineHeight: 1.5 }}>
            <strong style={{ color: 'var(--color-foreground, #0f172a)' }}>经理核准意见：</strong>
            {curMgrRemark}
          </div>
        )}
      </div>

      {/* Annual Leave Balance Card */}
      <div style={formCardStyle}>
        <div style={formSectionTitleStyle}>
          <span>年度假期累计核算</span>
          <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--color-muted-foreground, #64748b)' }}>参考年度总额 15 天</span>
        </div>
        <div className="grid grid-cols-3 gap-2.5 text-center">
          <div style={{ padding: '10px 8px', borderRadius: 8, background: 'var(--color-muted, #f8fafc)' }}>
            <div style={{ fontSize: 11, color: 'var(--color-muted-foreground, #64748b)' }}>年内已休</div>
            <div style={{ fontSize: 16, fontWeight: 700, marginTop: 2 }}>{yearUsedDays} 天</div>
          </div>
          <div style={{ padding: '10px 8px', borderRadius: 8, background: 'rgba(37, 99, 235, 0.08)' }}>
            <div style={{ fontSize: 11, color: '#2563eb' }}>本次核准</div>
            <div style={{ fontSize: 16, fontWeight: 700, color: '#2563eb', marginTop: 2 }}>+{curLeaveDays} 天</div>
          </div>
          <div style={{ padding: '10px 8px', borderRadius: 8, background: 'rgba(16, 185, 129, 0.08)' }}>
            <div style={{ fontSize: 11, color: '#059669' }}>本次后累计</div>
            <div style={{ fontSize: 16, fontWeight: 700, color: '#059669', marginTop: 2 }}>{total} 天</div>
          </div>
        </div>
        <div style={{ height: 6, borderRadius: 999, background: 'var(--color-muted, #e2e8f0)', overflow: 'hidden' }}>
          <div style={{ width: `${progressPct}%`, height: '100%', background: total > 15 ? '#f59e0b' : '#2563eb', borderRadius: 999, transition: 'width 0.2s ease' }} />
        </div>
      </div>

      {/* HR Remark */}
      <div style={formCardStyle}>
        <div style={fieldLabelStyle}>人事核算备注（选填）</div>
        {isReadonly ? (
          <div style={fieldInputStyle(true)}>{hrRemark || '—'}</div>
        ) : (
          <textarea
            style={{ ...fieldInputStyle(false), minHeight: 68, resize: 'vertical' }}
            value={hrRemark}
            placeholder="请填写考勤扣减或年假台账备案说明…"
            onChange={(e) => {
              const nextRemark = e.target.value;
              setHrRemark(nextRemark);
              onChange({ yearUsedDays, yearTotalDays: total, hrRemark: nextRemark });
            }}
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
    description: '包含发起人/部门联动、请假类型、起止日期、工作交接与动态审批路线提示',
    category: '人事行政',
    tags: ['多表单', '请假'],
    recommendedFor: ['leave_multi_form_demo'],
    mount: (container: HTMLElement, initialProps: HostFormProps) => {
      const authDefaults = readAuthDefaults();
      const mergedInitial = { ...initialProps.context?.data, ...initialProps.value };
      const hasExplicitReqDays = Object.prototype.hasOwnProperty.call(mergedInitial, 'requestedDays');
      const initialDays = hasExplicitReqDays ? mergedInitial.requestedDays : 1;
      const today = getTodayIsoDate();
      let latestData: Record<string, unknown> = {
        applicantId: mergedInitial.applicantId ?? authDefaults.memberId,
        applicantDeptId: mergedInitial.applicantDeptId ?? authDefaults.deptId,
        handoverUserId: mergedInitial.handoverUserId ?? '',
        leaveType: mergedInitial.leaveType ?? 'annual',
        startDate: mergedInitial.startDate ?? today,
        endDate: mergedInitial.endDate ?? today,
        requestedDays: initialDays,
        leaveDays: mergedInitial.leaveDays ?? initialDays,
        reason: String(mergedInitial.reason ?? ''),
        contactPhone: String(mergedInitial.contactPhone ?? ''),
        ...initialProps.value,
      };
      let currentProps: HostFormProps = initialProps;
      const root = createRoot(container);
      const render = (props: HostFormProps) => {
        currentProps = props;
        root.render(
          <LeaveApplyDemoForm
            {...props}
            value={{ ...latestData, ...props.value }}
            onChange={(val) => {
              latestData = { ...latestData, ...val };
              props.onChange?.(latestData);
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
            render({ ...currentProps, ...nextProps, value: latestData });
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
                ...latestData,
                requestedDays: Number(latestData.requestedDays),
                leaveDays: Number(latestData.requestedDays),
              },
            };
          },
        },
      };
    },
    variables: [
      { key: 'applicantId', label: { zh_cn: '发起人', en_us: 'Applicant', ja_jp: '申請者' }, type: 'string', required: true },
      { key: 'applicantDeptId', label: { zh_cn: '发起人部门', en_us: 'Department', ja_jp: '所属部署' }, type: 'string', required: true },
      { key: 'handoverUserId', label: { zh_cn: '工作交接人', en_us: 'Handover To', ja_jp: '引継担当者' }, type: 'string' },
      { key: 'leaveType', label: { zh_cn: '请假类型', en_us: 'Leave Type', ja_jp: '休暇種別' }, type: 'string', required: true },
      { key: 'startDate', label: { zh_cn: '开始日期', en_us: 'Start Date', ja_jp: '開始日' }, type: 'string', required: true },
      { key: 'endDate', label: { zh_cn: '结束日期', en_us: 'End Date', ja_jp: '終了日' }, type: 'string', required: true },
      { key: 'requestedDays', label: { zh_cn: '申请天数', en_us: 'Requested Days', ja_jp: '申請日数' }, type: 'number', required: true },
      { key: 'reason', label: { zh_cn: '请假事由', en_us: 'Reason', ja_jp: '休暇理由' }, type: 'string', required: true },
      { key: 'contactPhone', label: { zh_cn: '紧急联系电话', en_us: 'Emergency Phone', ja_jp: '緊急連絡先' }, type: 'string' },
      { key: 'leaveDays', label: { zh_cn: '核准天数', en_us: 'Approved Days', ja_jp: '承認日数' }, type: 'number' },
    ],
  });

  register('leave_hr_demo', {
    name: '人事核算表 (React 自定义)',
    description: '汇总申请人信息、经理核准结果并自动计算年度累计假期',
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
      let currentProps: HostFormProps = initialProps;
      const root = createRoot(container);
      const render = (props: HostFormProps) => {
        currentProps = props;
        root.render(
          <LeaveHrDemoForm
            {...props}
            value={{ ...latestData, ...props.value }}
            onChange={(val) => {
              latestData = { ...latestData, ...val };
              props.onChange?.(latestData);
            }}
          />,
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
            render({ ...currentProps, ...nextProps, value: latestData });
          },
          prepareSubmit: () => {
            const rawLeave = currentProps.context?.data?.leaveDays ?? currentProps.value?.leaveDays;
            const leave = rawLeave != null ? Number(rawLeave) : 0;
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
      { key: 'applicantId', label: { zh_cn: '发起人', en_us: 'Applicant', ja_jp: '申請者' }, type: 'string' },
      { key: 'applicantDeptId', label: { zh_cn: '发起人部门', en_us: 'Department', ja_jp: '所属部署' }, type: 'string' },
      { key: 'leaveType', label: { zh_cn: '请假类型', en_us: 'Leave Type', ja_jp: '休暇種別' }, type: 'string' },
      { key: 'startDate', label: { zh_cn: '开始日期', en_us: 'Start Date', ja_jp: '開始日' }, type: 'string' },
      { key: 'endDate', label: { zh_cn: '结束日期', en_us: 'End Date', ja_jp: '終了日' }, type: 'string' },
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
