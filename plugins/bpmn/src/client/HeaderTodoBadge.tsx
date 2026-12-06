import * as React from 'react';
import { SquareCheck } from 'lucide-react';
import { useRealtimeTopic, useAdminNavigate } from '@stm/admin-ui';

export interface HeaderTodoBadgeProps {
  initialCount?: number;
  sseClient?: {
    subscribe: (event: string, handler: (data: any) => void) => () => void;
  };
}

export function HeaderTodoBadge({ initialCount = 0, sseClient }: HeaderTodoBadgeProps) {
  const [todoCount, setTodoCount] = React.useState(initialCount);
  const navigate = useAdminNavigate();

  const reqGenRef = React.useRef(0);
  const scopeIdRef = React.useRef(0);

  const fetchCount = React.useCallback(async () => {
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

      // 请求代数与作用域核查：仅当为最新请求且处于当前作用域时才更新状态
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

  // 1. 订阅微内核实时总线事件（彻底废除私设 60s 轮询）
  useRealtimeTopic('bpm:todo:update', triggerReconcile);
  useRealtimeTopic('realtime:ready', triggerReconcile);
  useRealtimeTopic('realtime:resync', triggerReconcile);
  useRealtimeTopic('realtime:heartbeat-reconcile', triggerReconcile);
  useRealtimeTopic('realtime:visibility-reconcile', triggerReconcile);

  React.useEffect(() => {
    void fetchCount();

    // 外部注入 sseClient 监听
    let unsubSse: (() => void) | undefined;
    if (sseClient) {
      const unsub1 = sseClient.subscribe('bpm:todo:update', triggerReconcile);
      const unsub2 = sseClient.subscribe('todo:changed', triggerReconcile);
      unsubSse = () => {
        unsub1?.();
        unsub2?.();
      };
    }

    // 2. 窗口激活对账
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void fetchCount();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    // 3. 监听租户切换与登出事件，重置作用域
    const onScopeChange = () => {
      scopeIdRef.current++;
      setTodoCount(0);
      void fetchCount();
    };
    window.addEventListener('admin:tenant-changed', onScopeChange);
    window.addEventListener('admin:logout', onScopeChange);

    return () => {
      unsubSse?.();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('admin:tenant-changed', onScopeChange);
      window.removeEventListener('admin:logout', onScopeChange);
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
