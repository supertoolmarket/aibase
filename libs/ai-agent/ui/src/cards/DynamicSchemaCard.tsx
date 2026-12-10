import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  CheckCircle2,
  Send,
  ShieldCheck,
  Table2,
} from 'lucide-react';
import {
  ALLOWED_DYNAMIC_SCHEMA_FIELD_TYPES,
  type DynamicSchemaCardPayload,
  type DynamicSchemaCardSubmitEvent,
  type DynamicSchemaField,
} from '@supertoolmarket/ai-agent-core';

export interface DynamicSchemaCardProps {
  payload: DynamicSchemaCardPayload;
  locale?: string;
  onSubmit?: (event: DynamicSchemaCardSubmitEvent) => Promise<void> | void;
  onCancel?: (cardId: string) => void;
}

const MAX_REGEX_LENGTH = 120;

/**
 * 纯函数声明式表单校验器（支持必填、数值范围、长度与安全正则，杜绝任意脚本执行）
 */
export function validateDynamicSchemaValues(
  fields: DynamicSchemaField[] = [],
  values: Record<string, any> = {},
  isZh: boolean = true,
): Record<string, string> {
  const errors: Record<string, string> = {};

  for (const field of fields) {
    if (!ALLOWED_DYNAMIC_SCHEMA_FIELD_TYPES.has(String(field.type))) {
      continue;
    }
    const raw = values[field.name];
    const strVal = String(raw ?? '').trim();

    if (field.required) {
      if (field.type === 'checkbox') {
        if (!raw) {
          errors[field.name] = isZh ? `请勾选「${field.label}」` : `${field.label} is required`;
          continue;
        }
      } else if (!strVal) {
        errors[field.name] = isZh ? `请填写「${field.label}」` : `${field.label} is required`;
        continue;
      }
    }

    if (!strVal && field.type !== 'checkbox') continue;

    if (field.type === 'number') {
      const num = Number(raw);
      if (!Number.isFinite(num)) {
        errors[field.name] = isZh ? `「${field.label}」必须为有效数字` : `${field.label} must be a valid number`;
        continue;
      }
      if (field.min !== undefined && num < field.min) {
        errors[field.name] = isZh
          ? `「${field.label}」不能小于 ${field.min}`
          : `${field.label} must be >= ${field.min}`;
        continue;
      }
      if (field.max !== undefined && num > field.max) {
        errors[field.name] = isZh
          ? `「${field.label}」不能大于 ${field.max}`
          : `${field.label} must be <= ${field.max}`;
        continue;
      }
    }

    if (field.type === 'text' || field.type === 'textarea') {
      if (field.minLength !== undefined && strVal.length < field.minLength) {
        errors[field.name] = isZh
          ? `「${field.label}」长度不能少于 ${field.minLength} 个字符`
          : `${field.label} must be at least ${field.minLength} characters`;
        continue;
      }
      if (field.maxLength !== undefined && strVal.length > field.maxLength) {
        errors[field.name] = isZh
          ? `「${field.label}」长度不能超过 ${field.maxLength} 个字符`
          : `${field.label} must be at most ${field.maxLength} characters`;
        continue;
      }
      if (field.pattern && field.pattern.length <= MAX_REGEX_LENGTH) {
        try {
          const re = new RegExp(field.pattern);
          if (!re.test(strVal)) {
            errors[field.name] =
              field.patternMessage ||
              (isZh ? `「${field.label}」格式不符合要求` : `${field.label} format is invalid`);
          }
        } catch {
          errors[field.name] = isZh ? '正则表达式非法' : 'Invalid regular expression';
        }
      }
    }
  }

  return errors;
}

/**
 * M32 L2 参数化动态组合卡片 (A2UI · [REQ-01-09-L2])
 * - 严格基于受限声明式控件白名单渲染，禁止 eval 与原始 HTML 注入
 */
export function DynamicSchemaCard({
  payload,
  locale = 'zh-CN',
  onSubmit,
  onCancel,
}: DynamicSchemaCardProps) {
  const isZh = !locale || locale.startsWith('zh');
  const safeFields = useMemo(
    () =>
      (payload.fields || []).filter((f) =>
        ALLOWED_DYNAMIC_SCHEMA_FIELD_TYPES.has(String(f.type)),
      ),
    [payload.fields],
  );
  const ignoredCount = (payload.fields?.length || 0) - safeFields.length;

  const initialValues = useMemo(() => {
    const init: Record<string, any> = {};
    for (const f of safeFields) {
      if (f.defaultValue !== undefined) {
        init[f.name] = f.defaultValue;
      } else if (f.type === 'checkbox') {
        init[f.name] = false;
      } else {
        init[f.name] = '';
      }
    }
    return init;
  }, [safeFields]);

  const [values, setValues] = useState<Record<string, any>>(initialValues);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(Boolean(payload.readOnly));

  const maxChartValue = useMemo(() => {
    if (!payload.chart?.items?.length) return 1;
    return Math.max(1, ...payload.chart.items.map((i) => Math.abs(Number(i.value) || 0)));
  }, [payload.chart]);

  const handleFieldChange = (name: string, nextVal: any) => {
    setValues((prev) => ({ ...prev, [name]: nextVal }));
    if (fieldErrors[name]) {
      setFieldErrors((prev) => {
        const copy = { ...prev };
        delete copy[name];
        return copy;
      });
    }
    if (submitError) setSubmitError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const errs = validateDynamicSchemaValues(safeFields, values, isZh);
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      setSubmitError(
        isZh
          ? `请修正表单中的 ${Object.keys(errs).length} 处校验错误后再提交`
          : `Please fix ${Object.keys(errs).length} validation error(s)`,
      );
      return;
    }

    const normalizedValues: Record<string, any> = {};
    for (const f of safeFields) {
      const raw = values[f.name];
      if (f.type === 'number' && raw !== '' && raw !== undefined && raw !== null) {
        normalizedValues[f.name] = Number(raw);
      } else {
        normalizedValues[f.name] = raw;
      }
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      await onSubmit?.({
        cardId: payload.cardId,
        surfaceId: payload.surfaceId || 'default',
        actionName: payload.actionName || 'submit_form',
        values: normalizedValues,
        submittedAt: new Date().toISOString(),
      });
      setSubmitted(true);
    } catch (err: any) {
      setSubmitError(err?.message || (isZh ? '提交失败，请重试' : 'Submission failed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid={`dynamic-schema-card-${payload.cardId}`}
      className="mt-2 rounded-xl border border-border bg-card text-card-foreground shadow-xs overflow-hidden text-xs"
    >
      {/* 卡片头部 */}
      <div className="px-4 py-3 border-b border-border/70 bg-muted/20 flex items-start justify-between gap-2">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-1.5 font-semibold text-sm text-foreground">
            <ShieldCheck className="w-4 h-4 text-primary shrink-0" />
            <span className="truncate">{payload.title}</span>
          </div>
          {payload.description && (
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              {payload.description}
            </p>
          )}
        </div>
        {submitted && (
          <span
            data-testid={`dynamic-schema-submitted-${payload.cardId}`}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[11px] font-medium shrink-0"
          >
            <CheckCircle2 className="w-3 h-3" />
            <span>{isZh ? '已提交' : 'Submitted'}</span>
          </span>
        )}
      </div>

      <div className="p-4 space-y-4">
        {/* 1. 键值摘要指标网格 */}
        {Array.isArray(payload.summaryItems) && payload.summaryItems.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {payload.summaryItems.map((item, idx) => (
              <div
                key={`kv-${idx}`}
                className={`rounded-lg border px-2.5 py-2 ${
                  item.highlight
                    ? 'border-primary/40 bg-primary/5'
                    : 'border-border/70 bg-muted/20'
                }`}
              >
                <div className="text-[10px] text-muted-foreground truncate">{item.label}</div>
                <div className="font-semibold text-xs text-foreground mt-0.5 truncate">
                  {item.value}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* 2. 结构化数据表 */}
        {payload.table && payload.table.columns.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
              <Table2 className="w-3.5 h-3.5" />
              <span>{isZh ? '数据明细' : 'Details'}</span>
            </div>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-left border-collapse text-[11px]">
                <thead className="bg-muted/40">
                  <tr>
                    {payload.table.columns.map((col) => (
                      <th key={col.key} className="px-2.5 py-1.5 font-medium text-muted-foreground">
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {payload.table.rows.map((row, rIdx) => (
                    <tr key={`row-${rIdx}`} className="border-t border-border/60 odd:bg-background even:bg-muted/10">
                      {payload.table!.columns.map((col) => (
                        <td key={col.key} className="px-2.5 py-1.5 text-foreground">
                          {row[col.key] === null || row[col.key] === undefined ? '-' : String(row[col.key])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 3. 轻量声明式柱状图 */}
        {payload.chart && payload.chart.items.length > 0 && (
          <div className="space-y-2 rounded-lg border border-border/70 bg-muted/10 p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-foreground">
              <BarChart3 className="w-3.5 h-3.5 text-primary" />
              <span>{payload.chart.title || (isZh ? '数据分布' : 'Distribution')}</span>
            </div>
            <div className="space-y-1.5">
              {payload.chart.items.map((item, idx) => {
                const pct = Math.min(100, Math.round((Math.abs(Number(item.value) || 0) / maxChartValue) * 100));
                return (
                  <div key={`bar-${idx}`} className="space-y-0.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-muted-foreground truncate">{item.label}</span>
                      <span className="font-mono font-medium text-foreground">
                        {item.value}
                        {item.unit ? ` ${item.unit}` : ''}
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                      <div
                        className="h-full rounded-full bg-primary transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 未知控件安全忽略提示 */}
        {ignoredCount > 0 && (
          <div
            data-testid={`dynamic-schema-ignored-notice-${payload.cardId}`}
            className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300"
          >
            {isZh
              ? `已安全过滤 ${ignoredCount} 个非白名单控件类型。`
              : `Safely ignored ${ignoredCount} unsupported field type(s).`}
          </div>
        )}

        {/* 4. 受限声明式交互表单 */}
        {safeFields.length > 0 && (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3" noValidate>
            {submitError && (
              <div
                role="alert"
                data-testid={`dynamic-schema-error-${payload.cardId}`}
                className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11px] text-destructive"
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{submitError}</span>
              </div>
            )}

            <div className="space-y-2.5">
              {safeFields.map((field) => {
                const errMsg = fieldErrors[field.name];
                const disabled = submitted || submitting;
                return (
                  <div key={field.name} className="space-y-1">
                    {field.type !== 'checkbox' && (
                      <label
                        htmlFor={`a2ui-${payload.cardId}-${field.name}`}
                        className="block text-[11px] font-medium text-foreground"
                      >
                        {field.label}
                        {field.required && <span className="text-destructive ml-0.5">*</span>}
                      </label>
                    )}

                    {field.type === 'textarea' ? (
                      <textarea
                        id={`a2ui-${payload.cardId}-${field.name}`}
                        rows={3}
                        disabled={disabled}
                        value={values[field.name]}
                        placeholder={field.placeholder}
                        onChange={(e) => handleFieldChange(field.name, e.target.value)}
                        className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
                      />
                    ) : field.type === 'select' ? (
                      <select
                        id={`a2ui-${payload.cardId}-${field.name}`}
                        disabled={disabled}
                        value={values[field.name]}
                        onChange={(e) => handleFieldChange(field.name, e.target.value)}
                        className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
                      >
                        <option value="">{field.placeholder || (isZh ? '请选择...' : 'Select...')}</option>
                        {field.options?.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    ) : field.type === 'checkbox' ? (
                      <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer">
                        <input
                          id={`a2ui-${payload.cardId}-${field.name}`}
                          type="checkbox"
                          disabled={disabled}
                          checked={Boolean(values[field.name])}
                          onChange={(e) => handleFieldChange(field.name, e.target.checked)}
                        />
                        <span>
                          {field.label}
                          {field.required && <span className="text-destructive ml-0.5">*</span>}
                        </span>
                      </label>
                    ) : (
                      <input
                        id={`a2ui-${payload.cardId}-${field.name}`}
                        type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text'}
                        disabled={disabled}
                        value={values[field.name]}
                        placeholder={field.placeholder}
                        onChange={(e) => handleFieldChange(field.name, e.target.value)}
                        className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
                      />
                    )}

                    {field.helperText && !errMsg && (
                      <div className="text-[10px] text-muted-foreground">{field.helperText}</div>
                    )}
                    {errMsg && (
                      <div className="text-[10px] text-destructive">{errMsg}</div>
                    )}
                  </div>
                );
              })}
            </div>

            {!submitted && (
              <div className="flex items-center justify-end gap-2 pt-1">
                {onCancel && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => onCancel(payload.cardId)}
                    className="px-3 py-1.5 rounded-md border border-border bg-background hover:bg-muted text-xs cursor-pointer disabled:opacity-50"
                  >
                    {payload.cancelLabel || (isZh ? '取消' : 'Cancel')}
                  </button>
                )}
                <button
                  type="submit"
                  data-testid={`dynamic-schema-submit-${payload.cardId}`}
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary text-primary-foreground font-medium hover:bg-primary/90 text-xs cursor-pointer disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>
                    {submitting
                      ? isZh
                        ? '提交中...'
                        : 'Submitting...'
                      : payload.submitLabel || (isZh ? '确认提交' : 'Submit')}
                  </span>
                </button>
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
