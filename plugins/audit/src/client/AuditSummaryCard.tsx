import React, { useState, useEffect } from 'react';
import { toAdminBrowserPath } from '@supertoolmarket/admin-ui';
import { ShieldCheck, Activity, AlertTriangle, ArrowRight } from 'lucide-react';

export interface AuditSummaryCardProps {
  context?: any;
  todayCount?: number;
  todayFailureCount?: number;
  recentLogs?: Array<{
    id: string;
    action: string;
    actorAccountId?: string;
    createdAt: string;
    result: string;
  }>;
}

function getAuthHeaders(): HeadersInit {
  const token =
    (typeof localStorage !== 'undefined'
      ? localStorage.getItem('admin2_accessToken') || localStorage.getItem('token')
      : '') || '';
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export function AuditSummaryCard({
  context,
  todayCount: initialTodayCount,
  todayFailureCount: initialTodayFailure,
  recentLogs: initialRecent,
}: AuditSummaryCardProps) {
  if (!context?.showAuditSummary) {
    return null;
  }

  const [todayCount, setTodayCount] = useState<number>(initialTodayCount ?? 0);
  const [failureCount, setFailureCount] = useState<number>(initialTodayFailure ?? 0);
  const [recentLogs, setRecentLogs] = useState<Array<any>>(initialRecent ?? []);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (initialTodayCount !== undefined && initialRecent !== undefined) {
      return;
    }

    let isMounted = true;
    async function loadRealSummary() {
      setLoading(true);
      try {
        const res = await fetch('/api/audit/summary', {
          headers: getAuthHeaders(),
        });
        if (res.ok) {
          const body = await res.json();
          const payload = body.data || body;
          if (isMounted) {
            setTodayCount(payload.todayCount || 0);
            setFailureCount(payload.failureCount || 0);
            setRecentLogs(payload.recentLogs || []);
          }
        }
      } catch {
        // 请求失败保持零值
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    loadRealSummary();
    return () => {
      isMounted = false;
    };
  }, [initialTodayCount, initialRecent, context]);

  return (
    <div
      data-testid="audit-summary-card"
      className="rounded-xl border bg-card text-card-foreground shadow-sm p-6 space-y-4"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="p-2 rounded-lg bg-primary/10 text-primary">
            <ShieldCheck className="size-5" />
          </div>
          <div>
            <h3 className="text-base font-semibold">合规审计安全视窗</h3>
            <p className="text-xs text-muted-foreground">今日操作追踪与防篡改存证</p>
          </div>
        </div>
        <a
          href={toAdminBrowserPath('/audit')}
          className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
        >
          查看全部 <ArrowRight className="size-3.5" />
        </a>
      </div>

      <div className="grid grid-cols-2 gap-4 pt-2 border-t">
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Activity className="size-3.5 text-emerald-500" />
            <span>今日操作事件</span>
          </div>
          <div className="text-2xl font-bold tracking-tight">
            {loading ? '-' : todayCount}
          </div>
        </div>
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <AlertTriangle className="size-3.5 text-amber-500" />
            <span>今日异常/拒绝</span>
          </div>
          <div className="text-2xl font-bold tracking-tight">
            {loading ? '-' : failureCount}
          </div>
        </div>
      </div>

      <div className="space-y-2 pt-2 border-t">
        <div className="text-xs font-medium text-muted-foreground">近期安全与写操作动向</div>
        <div className="space-y-1.5">
          {recentLogs.length === 0 ? (
            <div className="text-xs text-muted-foreground py-2 text-center">今日暂无审计操作记录</div>
          ) : (
            recentLogs.map((log) => (
              <div
                key={log.id}
                className="flex items-center justify-between text-xs py-1 px-2 rounded-md hover:bg-muted/50 transition-colors"
              >
                <div className="flex items-center gap-2 truncate">
                  <span
                    className={`size-1.5 rounded-full ${
                      log.result === 'success'
                        ? 'bg-emerald-500'
                        : log.result === 'denied'
                          ? 'bg-amber-500'
                          : 'bg-rose-500'
                    }`}
                  />
                  <span className="font-mono font-medium truncate">{log.action}</span>
                  <span className="text-muted-foreground font-mono text-[11px]">
                    ({log.actorAccountId || '匿名'})
                  </span>
                </div>
                <span className="text-muted-foreground text-[11px] whitespace-nowrap">
                  {log.createdAt ? new Date(log.createdAt).toLocaleTimeString() : '-'}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
export default AuditSummaryCard;
