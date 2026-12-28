import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { useTranslation } from 'react-i18next';
import { DepartmentSelect, MemberSelect, useAuthStore, localName, i18n } from '@supertoolmarket/admin-ui';
import { ensureWcAssets } from '../bpmn-wc-loader.js';
import { registerAdminCustomFields } from './bpmn-custom-fields.js';

type FormLang = 'zh' | 'en' | 'ja';

function normalizeFormLang(raw?: string | null): FormLang {
  const l = (raw || i18n?.language || 'zh').toLowerCase();
  if (l.startsWith('en')) return 'en';
  if (l.startsWith('ja')) return 'ja';
  return 'zh';
}

function useFormLang(): FormLang {
  const { i18n: activeI18n } = useTranslation();
  return normalizeFormLang(activeI18n?.language);
}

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
  {
    value: 'annual',
    label: { zh: '年假', en: 'Annual Leave', ja: '年次有給休暇' },
    hint: { zh: '优先抵扣年假额度', en: 'Uses annual balance first', ja: '有給残数から優先消化' },
  },
  {
    value: 'comp',
    label: { zh: '调休', en: 'Comp Time', ja: '振替休日' },
    hint: { zh: '使用加班调休额度', en: 'Uses overtime comp hours', ja: '代休・振休枠を使用' },
  },
  {
    value: 'personal',
    label: { zh: '事假', en: 'Personal Leave', ja: '私用休暇' },
    hint: { zh: '按实际出勤折算', en: 'Prorated by attendance', ja: '実勤務日数に応じて換算' },
  },
  {
    value: 'sick',
    label: { zh: '病假', en: 'Sick Leave', ja: '病気休暇' },
    hint: { zh: '建议附就医凭证说明', en: 'Medical note recommended', ja: '診断書等の添付を推奨' },
  },
  {
    value: 'other',
    label: { zh: '婚/产/其他', en: 'Other Leave', ja: '慶弔・その他' },
    hint: { zh: '专项法定假期', en: 'Statutory / special leave', ja: '法定・特別休暇' },
  },
] as const;

const LEAVE_FORM_COPY: Record<FormLang, Record<string, string>> = {
  zh: {
    secApplicant: '申请人信息',
    secApplicantHint: '默认带出当前登录成员与部门，支持手动切换',
    applicant: '发起人',
    applicantPh: '请选择发起人',
    applicantDept: '发起人部门',
    applicantDeptPh: '请选择所属部门',
    handover: '工作交接人（选填）',
    handoverPh: '请选择请假期间工作对接同事',
    secLeave: '假期类型与时长',
    leaveType: '请假类型',
    startDate: '开始日期',
    endDate: '结束日期',
    requestedDays: '申请天数',
    daysUnit: '天',
    daysPh: '如 1',
    secReason: '事由与紧急联系',
    reason: '请假事由',
    reasonPh: '请详细说明请假事由及近期工作交接安排…',
    contactPhone: '紧急联系电话（选填）',
    contactPhonePh: '请假期间可保持联络的手机号',
    hrSecSummary: '申请与主管审批摘要',
    hrApplicant: '申请人',
    hrDept: '所属部门',
    hrReqDays: '原申请天数',
    hrApprovedDays: '经理核准天数',
    hrPeriod: '请假周期',
    hrReasonLabel: '请假事由：',
    hrMgrRemarkLabel: '经理核准意见：',
    hrSecBalance: '年度假期累计核算',
    hrAnnualAllowance: '参考年度总额 15 天',
    hrYtdUsed: '年内已休',
    hrThisApproved: '本次核准',
    hrYtdAfter: '本次后累计',
    hrRemarkLabel: '人事核算备注（选填）',
    hrRemarkPh: '请填写考勤扣减或年假台账备案说明…',
    errDaysPositive: '申请天数必须大于 0',
    errReasonRequired: '请假事由不能为空',
  },
  en: {
    secApplicant: 'Applicant Information',
    secApplicantHint: 'Auto-filled with your profile & department; editable',
    applicant: 'Applicant',
    applicantPh: 'Select applicant',
    applicantDept: 'Department',
    applicantDeptPh: 'Select department',
    handover: 'Handover Colleague (Optional)',
    handoverPh: 'Select a colleague to cover during your leave',
    secLeave: 'Leave Type & Duration',
    leaveType: 'Leave Type',
    startDate: 'Start Date',
    endDate: 'End Date',
    requestedDays: 'Requested Days',
    daysUnit: 'day(s)',
    daysPh: 'e.g. 1',
    secReason: 'Reason & Emergency Contact',
    reason: 'Leave Reason',
    reasonPh: 'Describe your leave reason and handover plan…',
    contactPhone: 'Emergency Contact (Optional)',
    contactPhonePh: 'Phone number reachable during your leave',
    hrSecSummary: 'Request & Manager Approval Summary',
    hrApplicant: 'Applicant',
    hrDept: 'Department',
    hrReqDays: 'Requested Days',
    hrApprovedDays: 'Manager Approved',
    hrPeriod: 'Leave Period',
    hrReasonLabel: 'Leave Reason: ',
    hrMgrRemarkLabel: 'Manager Remarks: ',
    hrSecBalance: 'Annual Leave Balance Reconciliation',
    hrAnnualAllowance: 'Annual Allowance: 15 days',
    hrYtdUsed: 'YTD Used',
    hrThisApproved: 'This Request',
    hrYtdAfter: 'New YTD Total',
    hrRemarkLabel: 'HR Reconciliation Note (Optional)',
    hrRemarkPh: 'Enter attendance deduction or leave ledger notes…',
    errDaysPositive: 'Requested days must be greater than 0',
    errReasonRequired: 'Leave reason is required',
  },
  ja: {
    secApplicant: '申請者情報',
    secApplicantHint: 'ログイン中のメンバーと部門が自動入力されます（変更可）',
    applicant: '申請者',
    applicantPh: '申請者を選択',
    applicantDept: '所属部門',
    applicantDeptPh: '所属部門を選択',
    handover: '業務引継者（任意）',
    handoverPh: '休暇中の引き継ぎ担当者を選択',
    secLeave: '休暇種別と期間',
    leaveType: '休暇種別',
    startDate: '開始日',
    endDate: '終了日',
    requestedDays: '申請日数',
    daysUnit: '日',
    daysPh: '例: 1',
    secReason: '休暇理由と緊急連絡先',
    reason: '休暇理由',
    reasonPh: '休暇の理由と業務引き継ぎ内容をご記入ください…',
    contactPhone: '緊急連絡先（任意）',
    contactPhonePh: '休暇中に連絡可能な電話番号',
    hrSecSummary: '申請内容・マネージャー承認概要',
    hrApplicant: '申請者',
    hrDept: '所属部門',
    hrReqDays: '申請日数',
    hrApprovedDays: 'マネージャー承認日数',
    hrPeriod: '休暇期間',
    hrReasonLabel: '休暇理由：',
    hrMgrRemarkLabel: 'マネージャー承認コメント：',
    hrSecBalance: '年間休暇累計集計',
    hrAnnualAllowance: '年間基準日数 15 日',
    hrYtdUsed: '当年取得済み',
    hrThisApproved: '今回承認分',
    hrYtdAfter: '今回後累計',
    hrRemarkLabel: '人事集計メモ（任意）',
    hrRemarkPh: '勤怠控除や有給台帳の記録事項を入力…',
    errDaysPositive: '申請日数は 0 より大きい値を入力してください',
    errReasonRequired: '休暇理由は必須です',
  },
};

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
          i18n_name?: Record<string, string> | null;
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
          name: localName(member) || member?.name || account?.displayName || account?.username || member?.username || memberId,
          i18n_name: member?.i18n_name ?? undefined,
          username: member?.username ?? account?.username ?? undefined,
          identifier: member?.identifier ?? undefined,
        },
      ]
    : undefined;
  return { memberId, deptId, initialMemberOptions };
}

function formatLeaveTypeLabel(val: unknown, lang: FormLang = 'zh'): string {
  const found = LEAVE_TYPE_OPTIONS.find((item) => item.value === val);
  return found ? found.label[lang] : val ? String(val) : '—';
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
  const lang = useFormLang();
  const copy = LEAVE_FORM_COPY[lang];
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Section 1: Applicant & Handover using native AIBase MemberSelect & DepartmentSelect */}
      <div style={formCardStyle}>
        <div style={formSectionTitleStyle}>
          <span>{copy.secApplicant}</span>
          <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--color-muted-foreground, #64748b)' }}>
            {copy.secApplicantHint}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <div style={fieldLabelStyle}>
              <span style={{ color: '#dc2626', marginRight: 3 }}>*</span>{copy.applicant}
            </div>
            <MemberSelect
              value={applicantId}
              readOnly={isReadonly}
              initialOptions={authDefaults.initialMemberOptions}
              placeholder={copy.applicantPh}
              onChange={(val) => {
                const nextId = Array.isArray(val) ? (val[0] || '') : String(val || '');
                updatePatch({ applicantId: nextId });
              }}
            />
          </div>

          <div>
            <div style={fieldLabelStyle}>
              <span style={{ color: '#dc2626', marginRight: 3 }}>*</span>{copy.applicantDept}
            </div>
            <DepartmentSelect
              value={applicantDeptId}
              readOnly={isReadonly}
              placeholder={copy.applicantDeptPh}
              onChange={(val) => {
                const nextDept = Array.isArray(val) ? (val[0] || '') : String(val || '');
                updatePatch({ applicantDeptId: nextDept });
              }}
            />
          </div>
        </div>

        <div>
          <div style={fieldLabelStyle}>{copy.handover}</div>
          <MemberSelect
            value={handoverUserId}
            readOnly={isReadonly}
            placeholder={copy.handoverPh}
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
          <span>{copy.secLeave}</span>
        </div>

        <div>
          <div style={fieldLabelStyle}>
            <span style={{ color: '#dc2626', marginRight: 3 }}>*</span>{copy.leaveType}
          </div>
          {isReadonly ? (
            <div style={fieldInputStyle(true)}>{formatLeaveTypeLabel(leaveType, lang)}</div>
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
                      {opt.label[lang]}
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--color-muted-foreground, #64748b)', marginTop: 2 }}>
                      {opt.hint[lang]}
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
              <span style={{ color: '#dc2626', marginRight: 3 }}>*</span>{copy.startDate}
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
              <span style={{ color: '#dc2626', marginRight: 3 }}>*</span>{copy.endDate}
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
            <span style={{ color: '#dc2626', marginRight: 3 }}>*</span>{copy.requestedDays}
          </div>
          {isReadonly ? (
            <div style={fieldInputStyle(true)}>{reqDays != null ? `${reqDays} ${copy.daysUnit}` : '—'}</div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="number"
                  style={{ ...fieldInputStyle(false), width: 112 }}
                  value={reqDays != null ? reqDays : ''}
                  min="0.5"
                  step="0.5"
                  placeholder={copy.daysPh}
                  onChange={(e) => {
                    const num = e.target.value === '' ? null : Number(e.target.value);
                    updatePatch({ requestedDays: num, leaveDays: num });
                  }}
                />
                <span style={{ fontSize: 12.5, color: 'var(--color-muted-foreground, #64748b)' }}>{copy.daysUnit}</span>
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
                      {d} {copy.daysUnit}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Section 3: Reason & Emergency Contact */}
      <div style={formCardStyle}>
        <div style={formSectionTitleStyle}>
          <span>{copy.secReason}</span>
        </div>

        <div>
          <div style={fieldLabelStyle}>
            <span style={{ color: '#dc2626', marginRight: 3 }}>*</span>{copy.reason}
          </div>
          {isReadonly ? (
            <div style={{ ...fieldInputStyle(true), whiteSpace: 'pre-wrap', minHeight: 54 }}>{reason || '—'}</div>
          ) : (
            <textarea
              style={{ ...fieldInputStyle(false), minHeight: 82, resize: 'vertical' }}
              value={reason}
              placeholder={copy.reasonPh}
              onChange={(e) => updatePatch({ reason: e.target.value })}
            />
          )}
        </div>

        <div>
          <div style={fieldLabelStyle}>{copy.contactPhone}</div>
          {isReadonly ? (
            <div style={fieldInputStyle(true)}>{contactPhone || '—'}</div>
          ) : (
            <input
              type="tel"
              style={fieldInputStyle(false)}
              value={contactPhone}
              placeholder={copy.contactPhonePh}
              onChange={(e) => updatePatch({ contactPhone: e.target.value })}
            />
          )}
        </div>
      </div>
    </div>
  );
}

export function LeaveHrDemoForm({ context, value, readonly, onChange }: HostFormProps) {
  const lang = useFormLang();
  const copy = LEAVE_FORM_COPY[lang];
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
  const leaveTypeLabel = formatLeaveTypeLabel(curFlow.leaveType, lang);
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
          <span>{copy.hrSecSummary}</span>
          <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background: 'rgba(37, 99, 235, 0.1)', color: '#2563eb' }}>
            {leaveTypeLabel}
          </span>
        </div>

        {(applicantId || applicantDeptId) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {applicantId && (
              <div>
                <div style={fieldLabelStyle}>{copy.hrApplicant}</div>
                <MemberSelect value={applicantId} readOnly />
              </div>
            )}
            {applicantDeptId && (
              <div>
                <div style={fieldLabelStyle}>{copy.hrDept}</div>
                <DepartmentSelect value={applicantDeptId} readOnly />
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          <div style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--color-muted, #f8fafc)', border: '1px solid var(--color-border, #e2e8f0)' }}>
            <div style={{ fontSize: 11, color: 'var(--color-muted-foreground, #64748b)' }}>{copy.hrReqDays}</div>
            <div style={{ fontSize: 14, fontWeight: 600, marginTop: 2 }}>{curReqDays != null ? `${curReqDays} ${copy.daysUnit}` : '—'}</div>
          </div>
          <div style={{ padding: '8px 10px', borderRadius: 8, background: 'rgba(37, 99, 235, 0.06)', border: '1px solid rgba(37, 99, 235, 0.2)' }}>
            <div style={{ fontSize: 11, color: '#2563eb' }}>{copy.hrApprovedDays}</div>
            <div style={{ fontSize: 14, fontWeight: 700, color: '#2563eb', marginTop: 2 }}>{curLeaveDays} {copy.daysUnit}</div>
          </div>
          <div style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--color-muted, #f8fafc)', border: '1px solid var(--color-border, #e2e8f0)' }}>
            <div style={{ fontSize: 11, color: 'var(--color-muted-foreground, #64748b)' }}>{copy.hrPeriod}</div>
            <div style={{ fontSize: 12, fontWeight: 500, marginTop: 3 }}>
              {startDate && endDate ? `${startDate} ~ ${endDate}` : '—'}
            </div>
          </div>
        </div>

        {curReason && (
          <div style={{ fontSize: 12.5, color: 'var(--color-muted-foreground, #475569)', lineHeight: 1.5 }}>
            <strong style={{ color: 'var(--color-foreground, #0f172a)' }}>{copy.hrReasonLabel}</strong>
            {curReason}
          </div>
        )}
        {curMgrRemark && (
          <div style={{ fontSize: 12.5, color: 'var(--color-muted-foreground, #475569)', lineHeight: 1.5 }}>
            <strong style={{ color: 'var(--color-foreground, #0f172a)' }}>{copy.hrMgrRemarkLabel}</strong>
            {curMgrRemark}
          </div>
        )}
      </div>

      {/* Annual Leave Balance Card */}
      <div style={formCardStyle}>
        <div style={formSectionTitleStyle}>
          <span>{copy.hrSecBalance}</span>
          <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--color-muted-foreground, #64748b)' }}>{copy.hrAnnualAllowance}</span>
        </div>
        <div className="grid grid-cols-3 gap-2.5 text-center">
          <div style={{ padding: '10px 8px', borderRadius: 8, background: 'var(--color-muted, #f8fafc)' }}>
            <div style={{ fontSize: 11, color: 'var(--color-muted-foreground, #64748b)' }}>{copy.hrYtdUsed}</div>
            <div style={{ fontSize: 16, fontWeight: 700, marginTop: 2 }}>{yearUsedDays} {copy.daysUnit}</div>
          </div>
          <div style={{ padding: '10px 8px', borderRadius: 8, background: 'rgba(37, 99, 235, 0.08)' }}>
            <div style={{ fontSize: 11, color: '#2563eb' }}>{copy.hrThisApproved}</div>
            <div style={{ fontSize: 16, fontWeight: 700, color: '#2563eb', marginTop: 2 }}>+{curLeaveDays} {copy.daysUnit}</div>
          </div>
          <div style={{ padding: '10px 8px', borderRadius: 8, background: 'rgba(16, 185, 129, 0.08)' }}>
            <div style={{ fontSize: 11, color: '#059669' }}>{copy.hrYtdAfter}</div>
            <div style={{ fontSize: 16, fontWeight: 700, color: '#059669', marginTop: 2 }}>{total} {copy.daysUnit}</div>
          </div>
        </div>
        <div style={{ height: 6, borderRadius: 999, background: 'var(--color-muted, #e2e8f0)', overflow: 'hidden' }}>
          <div style={{ width: `${progressPct}%`, height: '100%', background: total > 15 ? '#f59e0b' : '#2563eb', borderRadius: 999, transition: 'width 0.2s ease' }} />
        </div>
      </div>

      {/* HR Remark */}
      <div style={formCardStyle}>
        <div style={fieldLabelStyle}>{copy.hrRemarkLabel}</div>
        {isReadonly ? (
          <div style={fieldInputStyle(true)}>{hrRemark || '—'}</div>
        ) : (
          <textarea
            style={{ ...fieldInputStyle(false), minHeight: 68, resize: 'vertical' }}
            value={hrRemark}
            placeholder={copy.hrRemarkPh}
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

const SUDO_FORM_VARIABLES: FormVariable[] = [
  { key: 'reason', label: { zh_cn: '提权原因', en_us: 'Elevation Reason', ja_jp: '昇格理由' }, type: 'string', required: true },
  { key: 'targetTenantId', label: { zh_cn: '目标租户', en_us: 'Target Tenant', ja_jp: '対象テナント' }, type: 'string' },
  { key: 'requestedMinutes', label: { zh_cn: '申请时长(分钟)', en_us: 'Duration (Minutes)', ja_jp: '申請時間(分)' }, type: 'number' },
];

const CUSTOM_LEAVE_FORM_VARIABLES: FormVariable[] = [
  { key: 'days', label: { zh_cn: '请假天数', en_us: 'Leave Days', ja_jp: '休暇日数' }, type: 'number', required: true },
  { key: 'reason', label: { zh_cn: '请假事由', en_us: 'Leave Reason', ja_jp: '休暇理由' }, type: 'string', required: true },
];

const LEAVE_APPLY_DEMO_VARIABLES: FormVariable[] = [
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
];

const LEAVE_HR_DEMO_VARIABLES: FormVariable[] = [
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
];

export interface AdminCustomFormEntry {
  key: string;
  name: string;
  Component: React.ComponentType<HostFormProps>;
  variables: FormVariable[];
  validate?: (data: Record<string, unknown>) => string[];
  normalizeSubmitData?: (data: Record<string, unknown>) => Record<string, unknown>;
}

const ADMIN_CUSTOM_FORM_ENTRIES: Record<string, AdminCustomFormEntry> = {
  sudo_apply: {
    key: 'sudo_apply',
    name: 'Sudo 提权申请表单',
    Component: SudoApplyForm,
    variables: SUDO_FORM_VARIABLES,
    validate: (data) => {
      const reason = (data.reason as string)?.trim();
      if (!reason) return ['请填写提权原因'];
      if (reason.length < 8) return ['提权原因至少需要 8 个字符'];
      return [];
    },
  },
  custom_leave_flow: {
    key: 'custom_leave_flow',
    name: '请假申请表单 (React)',
    Component: CustomLeaveForm,
    variables: CUSTOM_LEAVE_FORM_VARIABLES,
    validate: (data) => {
      const days = data.days != null ? Number(data.days) : 0;
      const errors: string[] = [];
      if (!days || days <= 0) errors.push('请假天数必须大于 0');
      const reason = (data.reason as string)?.trim();
      if (!reason) errors.push('请假事由不能为空');
      return errors;
    },
  },
  leave_apply_demo: {
    key: 'leave_apply_demo',
    name: '请假申请表 (React 自定义)',
    Component: LeaveApplyDemoForm,
    variables: LEAVE_APPLY_DEMO_VARIABLES,
    validate: (data) => {
      const copy = LEAVE_FORM_COPY[normalizeFormLang()];
      const days = data.requestedDays != null ? Number(data.requestedDays) : 0;
      const errors: string[] = [];
      if (!days || days <= 0) errors.push(copy.errDaysPositive);
      const reason = (data.reason as string)?.trim();
      if (!reason) errors.push(copy.errReasonRequired);
      return errors;
    },
    normalizeSubmitData: (data) => ({
      ...data,
      requestedDays: Number(data.requestedDays),
      leaveDays: Number(data.requestedDays),
    }),
  },
  leave_hr_demo: {
    key: 'leave_hr_demo',
    name: '人事核算表 (React 自定义)',
    Component: LeaveHrDemoForm,
    variables: LEAVE_HR_DEMO_VARIABLES,
  },
};

/**
 * Resolve a built-in React custom form entry by raw formKey (supports optional "custom:" prefix).
 */
export function resolveAdminCustomFormEntry(formKey?: string | null): AdminCustomFormEntry | null {
  if (!formKey || typeof formKey !== 'string') return null;
  const trimmed = formKey.trim();
  if (!trimmed) return null;
  const normalized = trimmed.startsWith('custom:') ? trimmed.slice('custom:'.length) : trimmed;
  return ADMIN_CUSTOM_FORM_ENTRIES[normalized] ?? ADMIN_CUSTOM_FORM_ENTRIES[trimmed] ?? null;
}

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
    variables: SUDO_FORM_VARIABLES,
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

  register('custom_leave_flow', {
    name: '请假申请表单 (React)',
    description: '员工请假申请详细信息，包含天数与请假事由',
    category: '人事行政',
    tags: ['请假', '人事', '考勤'],
    recommendedFor: ['leave_flow', 'annual_leave_flow', 'custom_leave_flow'],
    mount: mountLeave,
    variables: CUSTOM_LEAVE_FORM_VARIABLES,
  });

  register('leave_apply_demo', {
    name: '请假申请表 (React 自定义)',
    description: '包含发起人/部门联动、请假类型、起止日期与工作交接',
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
              const copy = LEAVE_FORM_COPY[normalizeFormLang()];
              const days = latestData.requestedDays != null ? Number(latestData.requestedDays) : 0;
              if (!days || days <= 0) return { ok: false, errors: [copy.errDaysPositive] };
              const reason = (latestData.reason as string)?.trim();
              if (!reason) return { ok: false, errors: [copy.errReasonRequired] };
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
    variables: LEAVE_APPLY_DEMO_VARIABLES,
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
    variables: LEAVE_HR_DEMO_VARIABLES,
  });

  adminCustomFormsRegistered = true;
}

export function resetAdminCustomForms(): void {
  adminCustomFormsRegistered = false;
}
