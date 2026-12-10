import React, { useState } from 'react';
import {
  KeyRound,
  ShieldAlert,
  Send,
  XCircle,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  Loader2,
  PlugZap,
} from 'lucide-react';
import type {
  McpElicitationRequest,
  McpElicitationResponse,
  McpOAuthRequiredPayload,
} from '@supertoolmarket/ai-agent-core';
import { isSafeUrl } from '../utils/sanitize-url';
import { extractErrorMessage } from '../utils/error';

export interface McpElicitationCardProps {
  /** Elicitation 反向交互请求（与 oauthRequired 二选一） */
  request?: McpElicitationRequest;
  /** OAuth 过期重授权请求 */
  oauthRequired?: McpOAuthRequiredPayload;
  /** 提交 Elicitation 表单回调 */
  onSubmitElicitation?: (
    elicitationId: string,
    response: McpElicitationResponse,
  ) => Promise<unknown> | void;
  /** 提交新 OAuth/Bearer 凭据重授权回调 */
  onRefreshOAuth?: (
    serverKey: string,
    token: string,
    pendingRequestId?: string,
  ) => Promise<unknown> | void;
  locale?: string;
  className?: string;
}

/**
 * M22 MCP 反向交互补充表单 (Elicitation) 与 OAuth 重授权交互卡片
 */
export function McpElicitationCard({
  request,
  oauthRequired,
  onSubmitElicitation,
  onRefreshOAuth,
  locale = 'zh-CN',
  className = '',
}: McpElicitationCardProps) {
  const isZh = !locale || locale.startsWith('zh');

  // 初始化表单默认值
  const [formValues, setFormValues] = useState<Record<string, unknown>>(() => {
    const init: Record<string, unknown> = {};
    if (request?.schema?.properties) {
      for (const [key, prop] of Object.entries(request.schema.properties)) {
        if (prop.default !== undefined) {
          init[key] = prop.default;
        } else if (prop.type === 'boolean') {
          init[key] = false;
        } else {
          init[key] = '';
        }
      }
    }
    return init;
  });

  const [newToken, setNewToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<'pending' | 'accepted' | 'declined' | 'reauthorized'>(
    request?.status === 'accepted'
      ? 'accepted'
      : request?.status === 'declined'
        ? 'declined'
        : 'pending',
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // 模式 A：OAuth 过期重授权卡片
  if (oauthRequired) {
    const handleOAuthSubmit = async () => {
      if (!onRefreshOAuth) return;
      if (!newToken.trim()) {
        setErrorMsg(isZh ? '请输入有效的授权凭据 (Token)' : 'Please enter a valid token');
        return;
      }
      setSubmitting(true);
      setErrorMsg(null);
      try {
        await onRefreshOAuth(
          oauthRequired.serverKey,
          newToken.trim(),
          oauthRequired.pendingRequestId,
        );
        setStatus('reauthorized');
      } catch (err: any) {
        setErrorMsg(
          err?.message || (isZh ? '重新授权失败，请检查凭据是否有效' : 'Re-authorization failed'),
        );
      } finally {
        setSubmitting(false);
      }
    };

    return (
      <div
        data-testid={`mcp-oauth-card-${oauthRequired.serverKey}`}
        className={`my-3 rounded-xl border border-amber-500/40 bg-card p-4 shadow-sm text-card-foreground space-y-3 ${className}`}
      >
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-border/50">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20">
              <KeyRound className="w-3 h-3" />
              <span>{isZh ? 'MCP 授权过期' : 'MCP Auth Required'}</span>
            </span>
            <span className="font-mono text-xs font-semibold truncate">
              {oauthRequired.displayName || oauthRequired.serverKey}
            </span>
          </div>
          {status === 'reauthorized' && (
            <span
              data-testid="mcp-oauth-reauthorized-badge"
              className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400 font-medium"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              {isZh ? '已重新授权' : 'Re-authorized'}
            </span>
          )}
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed">{oauthRequired.reason}</p>

        {oauthRequired.authUrl &&
          isSafeUrl(oauthRequired.authUrl) &&
          /^https?:\/\//i.test(oauthRequired.authUrl.trim()) && (
            <a
              href={oauthRequired.authUrl.trim()}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
            >
              <span>{isZh ? '前往授权页面获取新凭据' : 'Open authorization URL'}</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          )}

        {errorMsg && (
          <div
            role="alert"
            data-testid="mcp-card-error-alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive flex items-center gap-2"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {status === 'pending' && (
          <div className="space-y-2 pt-1">
            <input
              type="password"
              data-testid="mcp-oauth-token-input"
              value={newToken}
              onChange={(e) => setNewToken(e.target.value)}
              placeholder={isZh ? '粘贴新的 Bearer / OAuth Access Token...' : 'Paste new token...'}
              disabled={submitting}
              className="w-full text-xs rounded-md border border-input bg-background/50 px-2.5 py-1.5 text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <div className="flex justify-end">
              <button
                type="button"
                data-testid="mcp-oauth-retry-btn"
                onClick={handleOAuthSubmit}
                disabled={submitting}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                {submitting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <KeyRound className="w-3.5 h-3.5" />
                )}
                <span>{isZh ? '重新授权并重试' : 'Re-authorize & Retry'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // 模式 B：Elicitation 反向输入表单卡片
  if (!request) return null;

  const properties = request.schema?.properties || {};
  const requiredFields = new Set(request.schema?.required || []);

  const handleFieldChange = (key: string, val: unknown) => {
    setFormValues((prev) => ({ ...prev, [key]: val }));
  };

  const handleElicitationSubmit = async (action: 'accept' | 'decline') => {
    if (!onSubmitElicitation) return;
    setErrorMsg(null);

    if (action === 'accept') {
      for (const reqKey of requiredFields) {
        const v = formValues[reqKey];
        if (v === undefined || v === null || v === '') {
          const title = properties[reqKey]?.title || reqKey;
          setErrorMsg(isZh ? `请填写必填字段: ${title}` : `Required field missing: ${title}`);
          return;
        }
      }
    }

    setSubmitting(true);
    try {
      await onSubmitElicitation(
        request.elicitationId,
        action === 'accept' ? { action: 'accept', content: formValues } : { action: 'decline' },
      );
      setStatus(action === 'accept' ? 'accepted' : 'declined');
    } catch (err: any) {
      setErrorMsg(extractErrorMessage(err, isZh ? '提交失败，请重试' : 'Submission failed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid={`mcp-elicitation-card-${request.elicitationId}`}
      className={`my-3 rounded-xl border border-border/70 bg-card p-4 shadow-sm text-card-foreground space-y-3 ${className}`}
    >
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-border/50">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border bg-primary/10 text-primary border-primary/20">
            <PlugZap className="w-3 h-3" />
            <span>{isZh ? 'MCP 参数补充' : 'MCP Elicitation'}</span>
          </span>
          <span className="font-mono text-xs text-muted-foreground truncate">
            {request.serverKey} / {request.toolName}
          </span>
        </div>

        {status === 'accepted' && (
          <span
            data-testid="mcp-elicitation-accepted-badge"
            className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400 font-medium"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {isZh ? '已提交' : 'Submitted'}
          </span>
        )}
        {status === 'declined' && (
          <span
            data-testid="mcp-elicitation-declined-badge"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground font-medium"
          >
            <XCircle className="w-3.5 h-3.5" />
            {isZh ? '已取消' : 'Declined'}
          </span>
        )}
      </div>

      <div className="space-y-1">
        <h4 className="font-medium text-sm text-foreground">{request.title}</h4>
        <p className="text-xs text-muted-foreground leading-relaxed">{request.message}</p>
      </div>

      {errorMsg && (
        <div
          role="alert"
          data-testid="mcp-card-error-alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive flex items-center gap-2"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {status === 'pending' && (
        <div className="space-y-2.5 pt-1">
          {Object.entries(properties).map(([key, prop]) => {
            const isReq = requiredFields.has(key);
            const labelText = prop.title || key;
            const inputId = `elic-${request.elicitationId}-${key}`;

            if (Array.isArray(prop.enum) && prop.enum.length > 0) {
              return (
                <div key={key} className="space-y-1">
                  <label htmlFor={inputId} className="text-xs font-medium text-foreground">
                    {labelText}
                    {isReq && <span className="text-destructive ml-0.5">*</span>}
                  </label>
                  <select
                    id={inputId}
                    value={String(formValues[key])}
                    onChange={(e) => handleFieldChange(key, e.target.value)}
                    disabled={submitting}
                    className="w-full text-xs rounded-md border border-input bg-background px-2.5 py-1.5 text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  >
                    <option value="">{isZh ? '请选择...' : 'Select...'}</option>
                    {prop.enum.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>
              );
            }

            if (prop.type === 'boolean') {
              return (
                <label key={key} htmlFor={inputId} className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    id={inputId}
                    type="checkbox"
                    checked={Boolean(formValues[key])}
                    onChange={(e) => handleFieldChange(key, e.target.checked)}
                    disabled={submitting}
                    className="rounded border-input"
                  />
                  <span className="font-medium text-foreground">{labelText}</span>
                </label>
              );
            }

            const isNumeric = prop.type === 'number' || prop.type === 'integer';
            return (
              <div key={key} className="space-y-1">
                <label htmlFor={inputId} className="text-xs font-medium text-foreground">
                  {labelText}
                  {isReq && <span className="text-destructive ml-0.5">*</span>}
                </label>
                <input
                  id={inputId}
                  type={isNumeric ? 'number' : 'text'}
                  value={String(formValues[key])}
                  onChange={(e) =>
                    handleFieldChange(
                      key,
                      isNumeric ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value,
                    )
                  }
                  placeholder={prop.description || ''}
                  disabled={submitting}
                  className="w-full text-xs rounded-md border border-input bg-background/50 px-2.5 py-1.5 text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
            );
          })}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/50">
            <button
              type="button"
              data-testid="mcp-elicitation-decline-btn"
              onClick={() => handleElicitationSubmit('decline')}
              disabled={submitting}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-border text-muted-foreground hover:bg-muted text-xs font-medium cursor-pointer disabled:opacity-50"
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>{isZh ? '取消' : 'Decline'}</span>
            </button>
            <button
              type="button"
              data-testid="mcp-elicitation-submit-btn"
              onClick={() => handleElicitationSubmit('accept')}
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium shadow-xs cursor-pointer disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>{isZh ? '提交继续' : 'Submit'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
