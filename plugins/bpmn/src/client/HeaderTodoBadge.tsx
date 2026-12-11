import * as React from 'react';
import { useMemberlessMaintenance } from './ApprovalMemberBoundary.js';
import { SquareCheck } from 'lucide-react';
import { useRealtimeTopic, useAdminNavigate } from '@supertoolmarket/admin-ui';

export interface HeaderTodoBadgeProps {
  initialCount?: number;
  sseClient?: {
    subscribe: (event: string, handler: (data: any) => void) => () => void;
  };
}

export function HeaderTodoBadge(props: HeaderTodoBadgeProps) {
  const maintenance = useMemberlessMaintenance();
  return maintenance ? null : <MemberHeaderTodoBadge {...props}/>;
}

function MemberHeaderTodoBadge({ initialCount = 0, sseClient }: HeaderTodoBadgeProps) {
  const [todoCount, setTodoCount] = React.useState(initialCount);
  const navigate = useAdminNavigate();

  const reqGenRef = React.useRef(0);
  const scopeIdRef = React.useRef(0);
  const loggedOutRef = React.useRef(false);

  const fetchCount = React.useCallback(async () => {
    if (loggedOutRef.current) return;
    const currentGen = ++reqGenRef.current;
    const currentScope = scopeIdRef.current;

    try {
      const token = localStorage.getItem('admin2_accessToken') || '';
      const res = await fetch('/api/bpmn/badges', {
        headers: {
          Authorization: token ? `Bearer ${token}` : '',
        },
      });

      if (!res.ok) return;
      const data = await res.json();
      const count = typeof data?.todoCount === 'number' ? data.todoCount : (data?.data?.todoCount ?? 0);

      if (currentGen === reqGenRef.current && currentScope === scopeIdRef.current) {
        setTodoCount(count);
      }
    } catch {
      // 容错忽略
    }
  }, []);

  const triggerReconcile = React.useCallback(() => {
    void fetchCount();
  }, [fetchCount]);

  useRealtimeTopic('bpm:todo:update', triggerReconcile);
  useRealtimeTopic('realtime:ready', triggerReconcile);
  useRealtimeTopic('realtime:resync', triggerReconcile);
  useRealtimeTopic('realtime:heartbeat-reconcile', triggerReconcile);
  useRealtimeTopic('realtime:visibility-reconcile', triggerReconcile);

  React.useEffect(() => {
    void fetchCount();

    let unsubSse: (() => void) | undefined;
    if (sseClient) {
      const unsub1 = sseClient.subscribe('bpm:todo:update', triggerReconcile);
      const unsub2 = sseClient.subscribe('todo:changed', triggerReconcile);
      unsubSse = () => {
        unsub1?.();
        unsub2?.();
      };
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void fetchCount();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    const onTenantChange = () => {
      loggedOutRef.current = false;
      scopeIdRef.current++;
      setTodoCount(0);
      void fetchCount();
    };
    const onLogout = () => {
      loggedOutRef.current = true;
      scopeIdRef.current++;
      reqGenRef.current++;
      setTodoCount(0);
    };
    window.addEventListener('admin:tenant-changed', onTenantChange);
    window.addEventListener('admin:logout', onLogout);

    return () => {
      unsubSse?.();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('admin:tenant-changed', onTenantChange);
      window.removeEventListener('admin:logout', onLogout);
    };
  }, [fetchCount, sseClient, triggerReconcile]);

  return (
    <button
      type="button"
      className="relative flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer"
      onClick={() => navigate('/bpm/todo')}
      title="待办任务"
      aria-label="待办任务"
    >
      <SquareCheck className="size-[18px] shrink-0" strokeWidth={2} />
      {todoCount > 0 && (
        <span
          data-testid="header-todo-badge"
          className="absolute top-0 right-0 translate-x-1/2 -translate-y-1/2 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-blue-600 px-1 text-[10px] font-bold leading-none text-white ring-2 ring-background shadow-xs tabular-nums animate-in fade-in zoom-in-75 duration-150 select-none pointer-events-none"
        >
          {todoCount > 99 ? '99+' : todoCount}
        </span>
      )}
    </button>
  );
}

export default HeaderTodoBadge;
