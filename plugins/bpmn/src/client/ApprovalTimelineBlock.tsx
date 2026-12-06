import * as React from 'react';
import {
  apiGet,
  useAuthStore,
  getSessionScopeGeneration,
  subscribeSessionScopeInvalidation,
} from '@stm/admin-ui';

export interface ApprovalTimelineItem {
  id: string;
  taskDefKey?: string;
  nodeName: string;
  assigneeName?: string | null;
  status: 'completed' | 'pending' | string;
  action: string;
  comment?: string;
  durationMs?: number;
  time?: string | null;
}

export interface ApprovalTimelinePayload {
  instanceId: string;
  procDefKey?: string;
  businessKey?: string;
  businessStatus?: 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'RUNNING' | 'APPROVING' | string;
  status?: 'RUNNING' | 'COMPLETED' | 'TERMINATED' | string;
  items: ApprovalTimelineItem[];
}

export interface ApprovalTimelineBlockProps {
  context?: {
    entityType?: string;
    entityId?: string;
  };
  entityType?: string;
  entityId?: string;
}

function formatTimelineTime(raw?: string | null): string {
  if (!raw) return '';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return String(raw);
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function getStatusBadge(
  businessStatus?: string,
  status?: string,
): { label: string; className: string } {
  const effective = businessStatus || (status === 'COMPLETED' ? 'APPROVED' : status);
  switch (effective) {
    case 'APPROVED':
      return {
        label: '已通过',
        className:
          'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300',
      };
    case 'REJECTED':
      return {
        label: '已驳回',
        className:
          'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300',
      };
    case 'WITHDRAWN':
    case 'RECALLED':
      return {
        label: '已撤回',
        className:
          'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800/70 dark:text-slate-300',
      };
    case 'TERMINATED':
      return {
        label: '已终止',
        className:
          'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300',
      };
    default:
      return {
        label: '审批中',
        className:
          'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300',
      };
  }
}

export function ApprovalTimelineBlock(props: ApprovalTimelineBlockProps) {
  const entityType = props.context?.entityType || props.entityType;
  const entityId = props.context?.entityId || props.entityId;
  const activeTenantId = useAuthStore((s) => s.currentTenant?.id || '');
  const scopeNonce = useAuthStore((s) => `${s.sessionId || ''}:${s.currentTenant?.id || ''}`);

  const [timeline, setTimeline] = React.useState<ApprovalTimelinePayload | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [requestError, setRequestError] = React.useState<string | null>(null);
  const abortControllerRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    const unsubscribeScope = subscribeSessionScopeInvalidation(() => {
      abortControllerRef.current?.abort();
      setTimeline(null);
      setRequestError(null);
      setLoading(false);
    });

    // 切换单据、切租户或会话变更时，立即清空旧数据并中止在途请求
    abortControllerRef.current?.abort();
    setTimeline(null);
    setRequestError(null);

    if (!entityType || !entityId) {
      setLoading(false);
      return () => unsubscribeScope();
    }

    const ac = new AbortController();
    abortControllerRef.current = ac;
    const capturedScopeGen = getSessionScopeGeneration();

    setLoading(true);
    const businessKey = `${entityType}:${entityId}`;

    apiGet<ApprovalTimelinePayload>(
      '/bpmn/timeline',
      { businessKey },
      { signal: ac.signal },
    )
      .then((payload) => {
        if (ac.signal.aborted || getSessionScopeGeneration() !== capturedScopeGen) return;

        if (payload?.instanceId) {
          setTimeline({
            ...payload,
            items: Array.isArray(payload.items) ? payload.items : [],
          });
        } else {
          setTimeline(null);
        }
      })
      .catch((err: any) => {
        if (
          err?.name === 'AbortError' ||
          err?.name === 'CanceledError' ||
          err?.code === 'ERR_CANCELED' ||
          ac.signal.aborted ||
          getSessionScopeGeneration() !== capturedScopeGen
        ) {
          return;
        }
        const httpStatus = err?.status ?? err?.response?.status;
        // 无权访问 (403) 或无关联流程 (404) 友好降级静默收起
        if (httpStatus === 403 || httpStatus === 404) {
          setTimeline(null);
          setRequestError(null);
          return;
        }
        setTimeline(null);
        setRequestError((err as Error)?.message || '加载审批历史失败');
      })
      .finally(() => {
        if (!ac.signal.aborted && getSessionScopeGeneration() === capturedScopeGen) {
          setLoading(false);
        }
      });

    return () => {
      ac.abort();
      unsubscribeScope();
    };
  }, [entityType, entityId, activeTenantId, scopeNonce]);

  if (loading) {
    return null;
  }

  if (requestError) {
    return (
      <div
        className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-xs text-destructive"
        data-testid="bpmn-approval-timeline-error"
      >
        流程审批历史加载失败 ({requestError})
      </div>
    );
  }

  if (!timeline) {
    return null;
  }

  const badge = getStatusBadge(timeline.businessStatus, timeline.status);

  return (
    <div className="rounded-lg border bg-card p-4 shadow-sm" data-testid="bpmn-approval-timeline">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-sm font-medium text-card-foreground">流程审批历史</h3>
        <span
          className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-medium ${badge.className}`}
          data-testid="bpmn-timeline-status"
        >
          {badge.label}
        </span>
      </div>

      {timeline.items.length === 0 ? (
        <div className="py-4 text-center text-xs text-muted-foreground">暂无节点流转记录</div>
      ) : (
        <ol className="relative ml-2 space-y-4 border-l border-border pl-4">
          {timeline.items.map((item) => {
            const isCompleted = item.status === 'completed';
            return (
              <li key={item.id} className="relative" data-testid="bpmn-timeline-item">
                <span
                  className={`absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-background ${
                    isCompleted ? 'bg-emerald-500' : 'bg-amber-500'
                  }`}
                />
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-foreground">{item.nodeName || item.taskDefKey}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[11px] ${
                        isCompleted
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {item.action || (isCompleted ? '已完成' : '待处理')}
                    </span>
                  </div>
                  {item.time && (
                    <span className="text-[11px] text-muted-foreground">{formatTimelineTime(item.time)}</span>
                  )}
                </div>

                {item.assigneeName && (
                  <div className="mt-1 text-xs text-muted-foreground">处理人: {item.assigneeName}</div>
                )}

                {item.comment && (
                  <div className="mt-1.5 rounded bg-muted/60 px-2.5 py-1.5 text-xs text-foreground">
                    意见: {item.comment}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

export default ApprovalTimelineBlock;
