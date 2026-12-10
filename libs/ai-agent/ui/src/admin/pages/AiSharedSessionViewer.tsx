import React, { useEffect, useState } from 'react';
import { ShieldCheck, Lock, Bot, User, ArrowLeft } from 'lucide-react';
import type { AiSessionShareRecord } from '@supertoolmarket/ai-agent-core';
import { AiMarkdownViewer } from '../../components/AiMarkdownViewer';
import { useAdminLocale, useAiAdmin } from '../context/AiAdminContext';
import { useAiAdminApi } from '../api';

const COPY = {
  zh: {
    invalidToken: '无效的分享链接令牌',
    shareUnavailable: '分享链接不存在、已过期或已被撤销',
    backToWorkspace: '返回工作台',
    readonlyBadge: '租户内只读脱敏快照',
    loadingText: '正在校验分享凭证并加载脱敏快照...',
    accessDeniedTitle: '无法访问该会话快照',
    watermarkPrefix: '水印：',
    viewCountPrefix: '访问次数：',
    signaturePrefix: '防伪签名：',
  },
  en: {
    invalidToken: 'Invalid share link token',
    shareUnavailable: 'Share link does not exist, has expired, or has been revoked',
    backToWorkspace: 'Back to Workspace',
    readonlyBadge: 'Tenant Read-Only Sanitized Snapshot',
    loadingText: 'Verifying share credentials and loading sanitized snapshot...',
    accessDeniedTitle: 'Unable to Access Session Snapshot',
    watermarkPrefix: 'Watermark: ',
    viewCountPrefix: 'Views: ',
    signaturePrefix: 'Signature: ',
  },
  ja: {
    invalidToken: '無効な共有リンクトークンです',
    shareUnavailable: '共有リンクが存在しないか、有効期限切れまたは取り消されています',
    backToWorkspace: 'ワークスペースに戻る',
    readonlyBadge: 'テナント内読み取り専用マスク済みスナップショット',
    loadingText: '共有認証情報を検証し、マスク済みスナップショットを読み込み中...',
    accessDeniedTitle: 'このセッションスナップショットにアクセスできません',
    watermarkPrefix: '透かし：',
    viewCountPrefix: '閲覧回数：',
    signaturePrefix: '改ざん防止署名：',
  },
};

function extractTokenFromLocation(): string {
  const match = window.location.pathname.match(/\/ai-agent\/shared\/([^/?#]+)/);
  return match ? decodeURIComponent(match[1]) : '';
}

export interface AiSharedSessionViewerProps {
  token?: string;
}

export function AiSharedSessionViewer({ token: propToken }: AiSharedSessionViewerProps) {
  const lang = useAdminLocale();
  const c = COPY[lang];
  const { onNavigate } = useAiAdmin();
  const api = useAiAdminApi();
  const [locationToken, setLocationToken] = useState(extractTokenFromLocation);
  const token = propToken ?? locationToken;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [share, setShare] = useState<AiSessionShareRecord | null>(null);

  useEffect(() => {
    if (propToken !== undefined) return;
    const syncLocation = () => setLocationToken(extractTokenFromLocation());
    window.addEventListener('popstate', syncLocation);
    return () => window.removeEventListener('popstate', syncLocation);
  }, [propToken]);

  useEffect(() => {
    if (!token) {
      setError(c.invalidToken);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    void api
      .getSharedAiSessionSnapshot(token)
      .then((data) => setShare(data))
      .catch((err: any) => setError(err?.message || c.shareUnavailable))
      .finally(() => setLoading(false));
  }, [api, token, c.invalidToken, c.shareUnavailable]);

  return (
    <div className="stm-agent-root max-w-4xl mx-auto p-6 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-card hover:bg-muted text-xs cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>{c.backToWorkspace}</span>
        </button>
        <span className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>{c.readonlyBadge}</span>
        </span>
      </div>

      {loading ? (
        <div className="p-8 rounded-xl border border-border bg-card text-center text-sm text-muted-foreground">
          {c.loadingText}
        </div>
      ) : error || !share ? (
        <div
          role="alert"
          className="p-8 rounded-xl border border-destructive/40 bg-destructive/10 text-center space-y-2"
        >
          <Lock className="w-6 h-6 text-destructive mx-auto" />
          <div className="text-sm font-semibold text-destructive">{c.accessDeniedTitle}</div>
          <div className="text-xs text-destructive/80">{error}</div>
        </div>
      ) : (
        <div className="rounded-xl border border-border bg-card overflow-hidden">
          <div className="px-5 py-4 border-b border-border bg-muted/20 space-y-1">
            <h1 className="text-base font-semibold text-foreground">{share.title}</h1>
            <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-muted-foreground">
              <span>
                {c.watermarkPrefix}
                {share.watermarkText}
              </span>
              <span>
                {c.viewCountPrefix}
                {share.viewCount}
              </span>
              <span className="truncate max-w-xs">
                {c.signaturePrefix}
                {share.signatureHash}
              </span>
            </div>
          </div>

          <div className="p-5 space-y-4">
            {share.sanitizedMessages.map((msg) => (
              <div
                key={msg.id}
                className={`flex items-start gap-3 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                {msg.role !== 'user' && (
                  <div className="w-7 h-7 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <Bot className="w-4 h-4" />
                  </div>
                )}
                <div
                  className={`max-w-[85%] rounded-xl px-4 py-2.5 text-sm ${
                    msg.role === 'user'
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted/40 border border-border text-foreground'
                  }`}
                >
                  {msg.role === 'user' ? (
                    <div className="whitespace-pre-wrap break-words">{msg.content}</div>
                  ) : (
                    <AiMarkdownViewer content={msg.content} />
                  )}
                </div>
                {msg.role === 'user' && (
                  <div className="w-7 h-7 rounded-full bg-primary/20 text-primary flex items-center justify-center shrink-0">
                    <User className="w-4 h-4" />
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
