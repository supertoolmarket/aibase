import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  TaskStatus,
  parseAiSdkChunk,
  stripSseOptionalLeadingSpace,
  newAiTaskId,
  ErrorCode,
  stableJsonSerialize,
  type CancelStage,
  type ConfirmedWriteOperation,
  type HitlDecisionResponse,
  type HitlTicketRefreshResponse,
  type ToolExecutionMetadata,
  ViewportContextPayload,
  ViewportContextOptions,
  normalizeLocale,
  sanitizeViewportContext,
  serializePageActionsToTools,
  PageActionExecutionContext,
} from '@supertoolmarket/ai-agent-core';
import {
  SessionChatManager,
  mapPersistedMessagesToUi,
  TaskChatContext,
} from '../manager/session-chat-manager';
import { resolveSubpath } from '../utils/safe-chat-fetch';
import { useAiViewportContext } from '../context/AiViewportContext';
import { useAiI18nContext } from '../context/AiI18nContext';

function resolveTaskSubpathUrl(api: string, taskId: string, subpath: string): string {
  const encodedId = encodeURIComponent(taskId);
  const isAbsolute = /^https?:\/\//i.test(api);
  const parsed = new URL(api, isAbsolute ? undefined : 'http://localhost');
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  let tasksBase: string;
  if (cleanPath.endsWith('/chat')) {
    tasksBase = `${cleanPath.slice(0, -'/chat'.length)}/tasks`;
  } else if (cleanPath) {
    tasksBase = `${cleanPath}/tasks`;
  } else {
    tasksBase = '/api/ai-agent/tasks';
  }
  const fullPath = `${tasksBase}/${encodedId}/${subpath.replace(/^\/+/, '')}`;
  return isAbsolute ? `${parsed.origin}${fullPath}` : fullPath;
}

function resolveTaskCancelUrl(api: string, taskId: string): string {
  return resolveTaskSubpathUrl(api, taskId, 'cancel');
}

function isCancelSuccessPayload(json: any, resOk: boolean): boolean {
  return (
    json?.code === ErrorCode.SUCCESS ||
    json?.code === 'SUCCESS' ||
    (resOk && Boolean(json?.data?.cancelStage))
  );
}

export async function parseResponseError(res: Response): Promise<Error & { status?: number; error?: any }> {
  let errBody: any = null;
  try {
    const text = await res.text();
    try {
      errBody = JSON.parse(text);
    } catch {
      errBody = text;
    }
  } catch {
    // ignore
  }

  let errMessage = `Request failed with status ${res.status}`;
  if (typeof errBody === 'string' && errBody) {
    errMessage = errBody;
  } else if (typeof errBody === 'object' && errBody !== null) {
    errMessage = errBody.error?.message || errBody.message || JSON.stringify(errBody);
  }

  const error = new Error(errMessage) as Error & { status?: number; error?: any };
  error.status = res.status;
  if (typeof errBody === 'object' && errBody !== null) {
    if (errBody.error && typeof errBody.error === 'object') {
      error.error = errBody.error;
    } else if (errBody.code || errBody.message) {
      error.error = {
        code: errBody.code,
        message: errBody.message,
        i18nKey: errBody.i18nKey,
        details: errBody.details,
      };
    }
  }
  return error;
}

export function matchesTargetRoute(navUrl: any, targetRoute: string): boolean {
  if (!navUrl || !targetRoute) return false;
  const str = String(navUrl).replace(/^https?:\/\/[^/]+/i, '').split('?')[0].split('#')[0] || '/';
  return str === targetRoute;
}

export interface UseSafeChatOptions {
  api?: string;
  sessionId?: string;
  initialMessages?: any[];
  headers?: Record<string, string>;
  body?: Record<string, any>;
  onFinish?: (message: any, meta: any) => void;
  onError?: (error: Error) => void;
  onToolCall?: (toolCall: { toolCallId: string; toolName: string; args: any }) => Promise<any> | any;
  /** 显式视口上下文覆盖 */
  viewport?: ViewportContextPayload;
  /** 显式视口清洗策略覆盖 */
  viewportOptions?: ViewportContextOptions;
  /** 显式语言环境覆盖 */
  locale?: string;
  /** 当前租户 ID (用于租户切换时触发显式取消与代际隔离) */
  tenantId?: string;
  /** Host-supplied logical pathname for controlled navigation validation. */
  getCurrentPathname?: () => string;
}

export function useSafeChat(options: UseSafeChatOptions = {}) {
  const {
    api = '/api/ai-agent/chat',
    sessionId = 'default',
    initialMessages = [],
    headers = {},
    body = {},
    onFinish,
    onError,
    onToolCall,
    viewport: explicitViewport,
    locale: explicitLocale,
  } = options;

  const optionsRef = useRef(options);
  optionsRef.current = options;

  const viewportContext = useAiViewportContext();
  const i18nContext = useAiI18nContext();

  const viewportContextRef = useRef(viewportContext);
  viewportContextRef.current = viewportContext;

  const i18nContextRef = useRef(i18nContext);
  i18nContextRef.current = i18nContext;

  const getLatestViewportOptions = useCallback((): ViewportContextOptions => {
    const opts = optionsRef.current;
    return Object.assign(
      {},
      viewportContextRef.current.options,
      opts.viewportOptions,
      opts.body?.viewportOptions
    );
  }, []);

  const getLatestViewport = useCallback((): ViewportContextPayload => {
    const opts = optionsRef.current;
    const combinedOptions = getLatestViewportOptions();
    const raw =
      opts.viewport ??
      opts.body?.viewport ??
      viewportContextRef.current.getSanitizedViewport(combinedOptions);
    return sanitizeViewportContext(raw, combinedOptions);
  }, [getLatestViewportOptions]);

  const getLatestLocale = useCallback((): string => {
    const opts = optionsRef.current;
    return normalizeLocale(opts.locale ?? opts.body?.locale ?? i18nContextRef.current.locale);
  }, []);

  const getLatestHeaders = useCallback((): Record<string, string> => {
    const opts = optionsRef.current;
    const loc = getLatestLocale();
    return {
      'Accept-Language': loc,
      ...(opts.headers || {}),
    };
  }, [getLatestLocale]);

  const effectiveViewport = getLatestViewport();
  const effectiveLocale = getLatestLocale();

  const effectiveHeaders = useMemo(
    () => getLatestHeaders(),
    [getLatestHeaders, headers, explicitLocale, body.locale, i18nContext.locale]
  );

  const manager = SessionChatManager.getInstance(sessionId);
  const [, setTick] = useState<number>(0);
  const rerender = useCallback(() => setTick((t) => t + 1), []);

  const activeTask = manager.activeTask;
  const activeTaskId = activeTask?.taskId || null;

  const isInitialMountRef = useRef(true);
  const resumeRef = useRef<((targetTaskId?: string, isErrorRetry?: boolean) => Promise<void>) | null>(null);
  const executeClientToolsRef = useRef<((taskId: string) => Promise<any>) | null>(null);

  // 🌟 Plan 06 严格四元组受控代际迁移意向登记
  const controlledTransitionRef = useRef<{
    taskId: string;
    toolCallId: string;
    fromEpoch: number;
    targetRoute: string;
    allowed: boolean;
    navigationGrantRemaining: number;
  } | null>(null);

  useEffect(() => {
    const revokeTransition = () => {
      // 用户点击浏览器前进/后退或菜单外部跳转，属于非受控外部漂移，立即撤销受控放行许可
      if (controlledTransitionRef.current) {
        controlledTransitionRef.current.allowed = false;
        controlledTransitionRef.current = null;
      }
    };
    window.addEventListener('popstate', revokeTransition);

      const handleHistoryMutation = (navUrl: any) => {
        const transition = controlledTransitionRef.current;
        if (!transition || !transition.allowed) {
          revokeTransition();
          return;
        }
        // 仅授权一次绑定任务、调用和目标位置的 history 操作
        if (
          transition.navigationGrantRemaining > 0 &&
          matchesTargetRoute(navUrl, transition.targetRoute)
        ) {
          transition.navigationGrantRemaining -= 1;
        } else {
          // 其余任何导航操作立即撤销许可
          revokeTransition();
        }
      };

      // 监听菜单点击等外部路由 pushState / replaceState 变更
      const originalPushState = window.history.pushState;
      const originalReplaceState = window.history.replaceState;

      window.history.pushState = function (...args: any[]) {
        handleHistoryMutation(args[2]);
        return originalPushState.apply(this, args as any);
      };

      window.history.replaceState = function (...args: any[]) {
        handleHistoryMutation(args[2]);
        return originalReplaceState.apply(this, args as any);
      };

      return () => {
        window.removeEventListener('popstate', revokeTransition);
        window.history.pushState = originalPushState;
        window.history.replaceState = originalReplaceState;
      };
  }, []);

  // 1. 严格模式租约保护生命周期：挂载增加引用计数，卸载 50ms 防抖清理
  useEffect(() => {
    manager.acquire();

    // 检查并补偿重入时未确认的服务端取消请求 (TC-V06-08)
    if (activeTaskId && manager.needsCancelCompensation(activeTaskId)) {
      fetch(resolveTaskCancelUrl(api, activeTaskId), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-agent-task-id': activeTaskId,
          ...effectiveHeaders,
        },
        body: JSON.stringify({ taskId: activeTaskId, reason: 'unconfirmed_cancel_compensation' }),
      })
        .then(async (res) => {
          if (res.ok) {
            const data = await res.json().catch(() => ({}));
            if (isCancelSuccessPayload(data, res.ok)) {
              manager.acknowledgeCancel(activeTaskId, data?.data);
              rerender();
            }
          }
        })
        .catch(() => {});
    } else if (
      isInitialMountRef.current &&
      activeTaskId &&
      (activeTask?.status === TaskStatus.RUNNING ||
        activeTask?.status === TaskStatus.WAITING_INPUT ||
        (activeTask?.status === TaskStatus.WAITING_APPROVAL &&
          activeTask.clientRequiredTools.size > 0))
    ) {
      // 挂载初始化时检查是否有已缓存待提交或待执行的客户端工具，优先触发工具执行与提交流程
      if (
        (activeTask?.status === TaskStatus.WAITING_INPUT ||
          activeTask?.status === TaskStatus.WAITING_APPROVAL) &&
        activeTask.clientRequiredTools.size > 0
      ) {
        executeClientToolsRef.current?.(activeTaskId)?.catch((err) => {
          onError?.(err);
        });
      } else if (activeTask?.status === TaskStatus.RUNNING) {
        resumeRef.current?.(activeTaskId).catch(() => {});
      }
    }
    isInitialMountRef.current = false;

    return () => {
      manager.release();
    };
  }, [manager, activeTaskId, activeTask?.status, api, headers, rerender]);

  // 会话切换与历史水合 (TC-REACT-001 ~ TC-REACT-003)
  useEffect(() => {
    let cancelled = false;
    if (sessionId && sessionId !== 'default') {
      if (manager.activeTask?.status === TaskStatus.RUNNING) {
        return;
      }
      manager
        .switchSession(sessionId, {
          tenantId: options.tenantId,
          headers: getLatestHeaders(),
        })
        .then((res) => {
          if (cancelled) return;
          // 有效水合后正常通知 React 渲染最新状态 (TC-REACT-002)
          rerender();
          if (res && typeof res === 'object' && 'hasActiveTask' in res && res.hasActiveTask) {
            const active = manager.activeTask;
            if (active) {
              if (
                (active.status === TaskStatus.WAITING_INPUT ||
                  active.status === TaskStatus.WAITING_APPROVAL) &&
                active.clientRequiredTools.size > 0
              ) {
                executeClientToolsRef.current?.(active.taskId)?.catch((err) => {
                  onError?.(err);
                });
              } else if (active.status === TaskStatus.RUNNING && !active.isExplicitlyStopped) {
                resumeRef.current?.(active.taskId).catch((err) => {
                  onError?.(err);
                });
              }
            }
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [sessionId, manager, options.tenantId]);

  // 租户切换清场防护：当检测到 tenantId 发生变化时，使用旧凭证向服务端发送取消请求并推进 epochId
  const lastActiveTaskRef = useRef<{
    taskId: string;
    tenantId?: string;
    headers: Record<string, string>;
    api: string;
  } | null>(null);

  useEffect(() => {
    if (activeTaskId && activeTask?.status === TaskStatus.RUNNING) {
      lastActiveTaskRef.current = {
        taskId: activeTaskId,
        tenantId: activeTask.tenantId || options.tenantId,
        headers: { ...effectiveHeaders },
        api,
      };
    }
  }, [activeTaskId, activeTask?.status, activeTask?.tenantId, options.tenantId, effectiveHeaders, api]);

  const prevTenantIdRef = useRef<string | undefined>(options.tenantId);
  useEffect(() => {
    if (
      prevTenantIdRef.current &&
      options.tenantId &&
      prevTenantIdRef.current !== options.tenantId
    ) {
      const oldTenantId = prevTenantIdRef.current;
      prevTenantIdRef.current = options.tenantId;

      const lastTask = lastActiveTaskRef.current;
      if (lastTask && lastTask.taskId && lastTask.tenantId === oldTenantId) {
        const cancelCtrl = new AbortController();
        const timer = setTimeout(() => cancelCtrl.abort(), 1000);
        fetch(resolveTaskCancelUrl(api, lastTask.taskId), {
          method: 'POST',
          signal: cancelCtrl.signal,
          headers: {
            'Content-Type': 'application/json',
            'x-agent-task-id': lastTask.taskId,
            'x-tenant-id': oldTenantId,
            ...lastTask.headers,
          },
          body: JSON.stringify({ taskId: lastTask.taskId, reason: 'tenant_switch' }),
        })
          .catch(() => {})
          .finally(() => clearTimeout(timer));
      } else if (activeTaskId) {
        const cancelCtrl = new AbortController();
        const timer = setTimeout(() => cancelCtrl.abort(), 1000);
        fetch(resolveTaskCancelUrl(api, activeTaskId), {
          method: 'POST',
          signal: cancelCtrl.signal,
          headers: {
            'Content-Type': 'application/json',
            'x-agent-task-id': activeTaskId,
            'x-tenant-id': oldTenantId,
            ...effectiveHeaders,
          },
          body: JSON.stringify({ taskId: activeTaskId, reason: 'tenant_switch' }),
        })
          .catch(() => {})
          .finally(() => clearTimeout(timer));
      }
      lastActiveTaskRef.current = null;
      viewportContextRef.current.bumpEpoch();
    } else {
      prevTenantIdRef.current = options.tenantId;
    }
  }, [options.tenantId, activeTaskId, api, effectiveHeaders]);

  // 注册全局回调绑定
  useEffect(() => {
    if (!activeTask) return;
    const finishCb = (msg: any, meta: any) => {
      rerender();
      onFinish?.(msg, meta);
    };
    const errorCb = (err: Error) => {
      rerender();
      onError?.(err);
    };

    activeTask.onFinishCallbacks.add(finishCb);
    activeTask.onErrorCallbacks.add(errorCb);

    return () => {
      activeTask.onFinishCallbacks.delete(finishCb);
      activeTask.onErrorCallbacks.delete(errorCb);
    };
  }, [activeTask, onFinish, onError, rerender]);

  /**
   * 客户端工具执行与 /client-tools 闭环提交
   */
  const executeClientTools = useCallback(
    async (taskId: string) => {
      const task = manager.getOrCreateTaskContext(taskId);

      // 如果当前已有正在执行的客户端工具提交流程，标记重检并等待在途流程完成，杜绝直接丢弃调用
      if (task.activeClientToolsPromise) {
        task.needsClientToolsReschedule = true;
        try {
          await task.activeClientToolsPromise;
        } catch {
          // ignore
        }
        // 旧流程结束后，若任务未终止且仍有待处理或待提交的工具，由当前有效租约接力调度
        if (
          manager.subscriberCount > 0 &&
          !task.isExplicitlyStopped &&
          !task.hasFatalError &&
          (task.status as any) !== TaskStatus.CANCELLED &&
          task.clientRequiredTools.size > 0
        ) {
          task.needsClientToolsReschedule = false;
          return executeClientTools(taskId);
        }
        return;
      }

      // 若当前无待处理工具，直接安全退出，避免分配悬挂 Promise
      if (task.clientRequiredTools.size === 0) {
        return;
      }

      const runExecution = async () => {
        if (!task.abortController || task.abortController.signal.aborted) {
          task.abortController = new AbortController();
        }
        const executionSignal = task.abortController.signal;

        const isAborted = (): boolean =>
          Boolean(
            task.isExplicitlyStopped ||
            task.hasFatalError ||
            (task.status as any) === TaskStatus.CANCELLED ||
            executionSignal.aborted ||
            task.abortController?.signal?.aborted
          );

        if (isAborted()) {
          return;
        }

        const asstMsg = task.messages.filter((m: any) => m.role === 'assistant').pop();
        const invocations = asstMsg?.toolInvocations || [];
        const clientResults: Array<{ toolCallId: string; result: any; isError?: boolean }> = [];

        if (!task.activeToolPromises) {
          task.activeToolPromises = new Map();
        }

        for (const toolCallId of Array.from(task.clientRequiredTools)) {
          // 1. 复用已执行的终态结果，杜绝重复调用具有副作用的工具 (TC-V06-IDEMPOTENT)
          const existing = task.toolResults.get(toolCallId);
          if (existing && (existing.status === 'SUCCESS' || existing.status === 'FAILED')) {
            clientResults.push({
              toolCallId,
              result: existing.result ?? null,
              isError: existing.status === 'FAILED',
              ...(existing.retryable !== undefined ? { retryable: existing.retryable } : {}),
            });
            continue;
          }

          // 2. 检查是否有跨重入或在途的共享 Promise，杜绝组件卸载重入触发重复执行
          let toolPromise = task.activeToolPromises.get(toolCallId);
          if (!toolPromise) {
            const inv = invocations.find((item: any) => item.toolCallId === toolCallId);
            toolPromise = (async () => {
              let result: any;
              let isSuccess = true;
              let errorCode: number | string | undefined;
              let errorMessage: string | undefined;
              let retryable: boolean | undefined;

              const currentEpoch = viewportContextRef.current.epochId;
              const isTaskEpochStale =
                Boolean(inv?.toolName?.startsWith('ui_')) &&
                task.epochId !== undefined &&
                task.epochId !== currentEpoch;

              if (!inv) {
                isSuccess = false;
                result = { error: `Tool invocation not found for toolCallId: ${toolCallId}` };
                errorCode = 4001;
                errorMessage = result.error;
                retryable = false;
              } else if (isTaskEpochStale) {
                // 🌟 任务推演期间视口代际已跃迁：严禁调用新视口闭包，直接返回不可重试失效
                isSuccess = false;
                errorCode = 4001;
                errorMessage = 'PAGE_ACTION_UNMOUNTED: 视口环境已变更 (epoch 不匹配)，动作已失效';
                retryable = false;
                result = {
                  success: false,
                  error: 'PAGE_ACTION_UNMOUNTED',
                  message: '视口环境已变更 (epoch 不匹配)，动作已失效',
                };
              } else {
                let parsedArgs = inv.args;
                if (typeof parsedArgs === 'string') {
                  try {
                    parsedArgs = JSON.parse(parsedArgs);
                  } catch {}
                }

                // 🌟 Plan 06 受控代际迁移登记：若本次调用为 ui_navigate，提前记录严格四元组意向并单次授权内部导航
                if (inv.toolName === 'ui_navigate') {
                  controlledTransitionRef.current = {
                    taskId: task.taskId,
                    toolCallId,
                    fromEpoch: currentEpoch,
                    targetRoute: parsedArgs?.route || '/',
                    allowed: true,
                    navigationGrantRemaining: 1,
                  };
                }

                // 🌟 优先在当前视口活动页面动作中匹配 (80% 界面视口动作联动)
                const pageAction = viewportContextRef.current.activePageActions.find(
                  (a) => a.name === inv.toolName
                );

                if (pageAction) {
                  // 🌟 Plan 06 闸口二：执行前二次复核 available
                  const isActionAvailable =
                    typeof pageAction.available === 'function'
                      ? Boolean(pageAction.available())
                      : pageAction.available !== false;

                  if (!isActionAvailable) {
                    isSuccess = false;
                    errorCode = 4005;
                    errorMessage =
                      'ACTION_UNAVAILABLE_IN_CURRENT_STATE: 动作在当前视口状态下不可用，请先通过 ui_switch_tab 切换至对应页签或视图';
                    retryable = false;
                    result = {
                      success: false,
                      isError: true,
                      errorCode: 4005,
                      errorMessage,
                      retryable: false,
                      message: errorMessage,
                    };
                  } else {
                    const startEpoch = viewportContextRef.current.epochId;
                    const actionCtrl = new AbortController();
                    const onAbort = () => actionCtrl.abort();
                    executionSignal.addEventListener('abort', onAbort, { once: true });

                    const actionContext: PageActionExecutionContext = {
                      signal: actionCtrl.signal,
                      epochId: startEpoch,
                      isStale: () => viewportContextRef.current.epochId !== startEpoch || executionSignal.aborted,
                    };
                    try {
                      const actionRes = await pageAction.execute(parsedArgs, actionContext);
                      
                      // 🌟 Plan 06 严格四元组受控代际跃迁校验（核验源代际与目标代际）
                      const transition = controlledTransitionRef.current;
                      const isAborted = executionSignal.aborted;
                      const isEpochChanged = viewportContextRef.current.epochId !== startEpoch;
                      const currentPath = optionsRef.current.getCurrentPathname?.() ?? window.location.pathname;
                      const actionAny = actionRes as any;
                      const isControlledNav =
                        !isAborted &&
                        Boolean(transition) &&
                        transition!.allowed &&
                        transition!.taskId === task.taskId &&
                        transition!.toolCallId === toolCallId &&
                        inv.toolName === 'ui_navigate' &&
                        startEpoch === transition!.fromEpoch &&
                        actionRes?.success === true &&
                        actionAny?.navigated === true &&
                        actionAny?.epoch > transition!.fromEpoch &&
                        currentPath === transition!.targetRoute &&
                        viewportContextRef.current.epochId === actionAny?.epoch;

                      if (isAborted) {
                        controlledTransitionRef.current = null;
                        actionCtrl.abort();
                        isSuccess = false;
                        errorCode = 4001;
                        errorMessage = 'TASK_ABORTED: 任务已被取消';
                        retryable = false;
                        result = { success: false, error: 'TASK_ABORTED', message: errorMessage };
                      } else if (isEpochChanged && !isControlledNav) {
                        controlledTransitionRef.current = null;
                        actionCtrl.abort();
                        isSuccess = false;
                        errorCode = 4001;
                        errorMessage = 'PAGE_ACTION_UNMOUNTED: 视口在动作执行期间已发生切换，结果已作废';
                        retryable = false;
                        result = {
                          success: false,
                          error: 'PAGE_ACTION_UNMOUNTED',
                          message: '视口在动作执行期间已发生切换，结果已作废',
                        };
                      } else {
                        if (isControlledNav) {
                          // 🌟 受控代际成功放行：同步更新客户端任务代际
                          task.epochId = viewportContextRef.current.epochId;
                          controlledTransitionRef.current = null;
                        }
                        result = actionRes === undefined ? null : actionRes;
                        isSuccess = actionRes?.success !== false && !actionRes?.isError;
                        if (actionRes?.errorCode !== undefined) errorCode = actionRes.errorCode;
                        if (actionRes?.errorMessage !== undefined) errorMessage = actionRes.errorMessage;
                        if (actionRes?.retryable !== undefined) retryable = actionRes.retryable;
                      }
                    } catch (actionErr: any) {
                      controlledTransitionRef.current = null;
                      isSuccess = false;
                      result = {
                        success: false,
                        error: actionErr?.message || String(actionErr),
                      };
                      errorMessage = result.error;
                      if (actionErr?.retryable !== undefined) {
                        retryable = actionErr.retryable;
                      }
                    } finally {
                      executionSignal.removeEventListener('abort', onAbort);
                    }
                  }
                } else if (inv.toolName?.startsWith('ui_')) {
                  // 🌟 视口动作但组件已卸载或页面已离开：严禁静默丢弃，必须返回非重试失败，杜绝循环死锁
                  isSuccess = false;
                  errorCode = 4001;
                  errorMessage = 'PAGE_ACTION_UNMOUNTED: 目标视口动作已卸载或页面已跳转，无法执行操作';
                  retryable = false;
                  result = {
                    success: false,
                    error: 'PAGE_ACTION_UNMOUNTED',
                    message: '目标视口动作已卸载或页面已跳转，无法执行操作',
                  };
                } else if (onToolCall) {
                  try {
                    const rawResult = await onToolCall({
                      toolCallId,
                      toolName: inv.toolName,
                      args: parsedArgs,
                    });
                    result = rawResult === undefined ? null : rawResult;
                    if (result && typeof result === 'object') {
                      if (result.success === false || result.isError === true) {
                        isSuccess = false;
                      }
                      if (result.errorCode !== undefined) errorCode = result.errorCode;
                      if (result.errorMessage !== undefined) errorMessage = result.errorMessage;
                      if (result.retryable !== undefined) retryable = result.retryable;
                    }
                  } catch (callErr: any) {
                    isSuccess = false;
                    result = { error: callErr?.message || String(callErr) };
                  }
                } else {
                  isSuccess = false;
                  result = { error: `No onToolCall handler configured to execute tool: ${inv.toolName || toolCallId}` };
                  errorCode = 4004;
                  errorMessage = result.error;
                  retryable = false;
                }
              }

              // 先将执行结果立刻持久化到 task.toolResults 与 invocation 中
              task.toolResults.set(toolCallId, {
                status: isSuccess ? 'SUCCESS' : 'FAILED',
                result,
                error: isSuccess ? undefined : String(errorMessage),
                retryable,
              });
              if (inv) {
                inv.state = 'result';
                inv.result = result;
              }
              return { result, isSuccess, errorCode, errorMessage, retryable };
            })();

            task.activeToolPromises.set(toolCallId, toolPromise);
          }

          let outcome: {
            result: any;
            isSuccess: boolean;
            errorCode?: number | string;
            errorMessage?: string;
            retryable?: boolean;
          };
          try {
            outcome = await toolPromise;
          } finally {
            task.activeToolPromises.delete(toolCallId);
          }

          clientResults.push({
            toolCallId,
            result: outcome.result,
            isError: !outcome.isSuccess,
            ...(outcome.errorCode !== undefined ? { errorCode: outcome.errorCode } : {}),
            ...(outcome.errorMessage !== undefined ? { errorMessage: outcome.errorMessage } : {}),
            ...(outcome.retryable !== undefined ? { retryable: outcome.retryable } : {}),
          });

          if (isAborted()) {
            return;
          }
        }

        const firstRequiredToolId = clientResults[0]?.toolCallId;
        const toolMeta = task.pendingTools.get(firstRequiredToolId);
        let stepId = toolMeta?.stepId;
        if (!stepId) {
          stepId = String(task.stepCount || 1);
        }
        const submitRes = await fetch(resolveSubpath(api, 'client-tools'), {
          method: 'POST',
          signal: executionSignal,
          headers: {
            'Content-Type': 'application/json',
            'x-agent-task-id': taskId,
            ...getLatestHeaders(),
          },
          body: JSON.stringify({ taskId, stepId, clientResults }),
        });

        if (!submitRes.ok) {
          const err = await parseResponseError(submitRes);
          // 提交失败属于网络临时异常，保留任务 WAITING_INPUT 状态以便重试，不写入永久 FAILED
          task.recoveryError = err.message;
          rerender();
          onError?.(err);
          throw err;
        }

        const submitJson = await submitRes.json().catch(() => null);
        const isCancelled = submitJson?.data?.cancelled === true;
        const isWaitingApproval = submitJson?.data?.waitingApproval === true;

        for (const item of clientResults) {
          task.clientRequiredTools.delete(item.toolCallId);
          task.pendingTools.delete(item.toolCallId);
        }

        // 严格防覆盖：若任务在提交期间已取消、致命失败、显式停止或仍在等待同一步 HITL 批准，不得覆盖权威状态
        if (isCancelled) {
          task.status = TaskStatus.CANCELLED;
        } else if (
          !task.isExplicitlyStopped &&
          !task.hasFatalError &&
          isWaitingApproval &&
          task.hitlRequiredTools.size > 0
        ) {
          task.recoveryError = null;
          task.status = TaskStatus.WAITING_APPROVAL;
        } else if (
          !task.isExplicitlyStopped &&
          !task.hasFatalError &&
          task.status === TaskStatus.WAITING_INPUT
        ) {
          task.recoveryError = null;
          task.status = TaskStatus.RUNNING;
        }

        rerender();
      };

      const executionPromise = runExecution();
      task.activeClientToolsPromise = executionPromise;
      task.isExecutingClientTools = true;

      try {
        await executionPromise;
      } catch (err: any) {
        if (err.name === 'AbortError') return;
        task.recoveryError = err?.message || 'Client tools execution error';
        rerender();
        onError?.(err);
        throw err;
      } finally {
        if (task.activeClientToolsPromise === executionPromise) {
          task.activeClientToolsPromise = undefined;
        }
        task.isExecutingClientTools = false;
      }

      // 释放执行锁后再按需发起续流，杜绝与长连接读取相互阻塞产生死锁
      if (
        manager.subscriberCount > 0 &&
        task.status === TaskStatus.RUNNING &&
        !task.isExplicitlyStopped &&
        !task.hasFatalError
      ) {
        resumeRef.current?.(taskId, false).catch(() => {});
      }
    },
    [manager, onToolCall, api, headers, rerender, onError, getLatestHeaders]
  );
  executeClientToolsRef.current = executeClientTools;

  // 流解析核心辅助器：按 SSE 事件消费权威序号与数据帧
  const readAndProcessStream = useCallback(
    async (
      reader: ReadableStreamDefaultReader<Uint8Array>,
      taskId: string,
      startSeq: number = 0,
      isResumeStream: boolean = false
    ) => {
      const decoder = new TextDecoder('utf-8');
      let currentEventSeq = startSeq;
      let hasCurrentEventId = false;
      let currentEventName = '';
      let buffer = '';

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (let rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;

            if (line.startsWith('event:')) {
              currentEventName = line.slice(6).trim();
              continue;
            }

            if (line.startsWith('id:')) {
              const idVal = line.slice(3).trim();
              const colonIdx = idVal.lastIndexOf(':');
              const seqStr = colonIdx >= 0 ? idVal.slice(colonIdx + 1) : idVal;
              const parsedSeq = parseInt(seqStr, 10);
              if (!isNaN(parsedSeq)) {
                currentEventSeq = parsedSeq;
                hasCurrentEventId = true;
              }
              continue;
            }

            let dataPayload = line;
            if (line.startsWith('data:')) {
              dataPayload = stripSseOptionalLeadingSpace(line).slice(5);
            } else if (line.startsWith(':')) {
              // 忽略 ping / 注释分块
              continue;
            }

            if (
              currentEventName === 'snapshot_reset' ||
              dataPayload.includes('"type":"snapshot_reset"')
            ) {
              try {
                const resetData = JSON.parse(dataPayload);
                const taskContext = manager.getOrCreateTaskContext(taskId);
                const resetSeq = Number(resetData?.resetSeq ?? resetData?.snapshotSeq ?? currentEventSeq);
                const incomingEpoch = Number(
                  resetData?.streamEpoch ?? resetData?.snapshot?.streamEpoch ?? taskContext.streamEpoch,
                );
                const currentEpoch = taskContext.streamEpoch!;

                // 序号去重与陈旧快照拒绝：同一代际下小于等于 lastSeq 才忽略；高流代际重连允许 seq 归零穿透
                if (incomingEpoch <= currentEpoch && resetSeq <= taskContext.lastSeq) {
                  hasCurrentEventId = false;
                  currentEventName = '';
                  continue;
                }

                if (incomingEpoch > currentEpoch) {
                  taskContext.streamEpoch = incomingEpoch;
                }

                if (resetData?.snapshot) {
                  manager.hydrateSnapshot(resetData.snapshot);
                }

                taskContext.lastSeq = resetSeq;
                currentEventSeq = resetSeq;
                hasCurrentEventId = false;
                currentEventName = '';
                rerender();
                continue;
              } catch {
                // ignore
              }
            }

            const parsed = parseAiSdkChunk(dataPayload);
            if (parsed) {
              const taskContext = manager.getOrCreateTaskContext(taskId);
              let effectiveSeq: number;
              if (hasCurrentEventId) {
                if (currentEventSeq <= taskContext.lastSeq) {
                  // 重复事件回放：安全跳过，绝不伪造成新序号重复提交
                  hasCurrentEventId = false;
              currentEventName = '';
                  continue;
                }
                effectiveSeq = currentEventSeq;
              } else {
                effectiveSeq = taskContext.lastSeq + 1;
              }
              hasCurrentEventId = false;
              currentEventName = '';

              const res = manager.processChunk(taskId, {
                seq: effectiveSeq,
                type: `${parsed.type}:`,
                payload: parsed.payload,
                raw: dataPayload,
              });

              if (!res.success) {
                // 分块应用失败，绝对不得推进游标！释放当前 reader 连接
                try {
                  await reader.cancel();
                } catch {}
                if (res.needReconnect) {
                  await resumeRef.current?.(taskId, true);
                } else {
                  taskContext.status = TaskStatus.FAILED;
                  taskContext.recoveryError = `Failed to process stream chunk ${parsed.type}: at seq ${effectiveSeq}`;
                  rerender();
                  const err = new Error(taskContext.recoveryError);
                  onError?.(err);
                }
                return;
              }

              // 有效分块推进游标，重置连续失败重试计数
              resumeRetryMapRef.current.delete(taskId);
              currentEventSeq = effectiveSeq;
              rerender();

              // 步骤明确封口 (isStepFinished) 且处于 WAITING_INPUT / WAITING_APPROVAL 时立即调度待决客户端工具执行
              if (
                taskContext.isStepFinished &&
                (taskContext.status === TaskStatus.WAITING_INPUT ||
                  taskContext.status === TaskStatus.WAITING_APPROVAL) &&
                taskContext.clientRequiredTools.size > 0
              ) {
                executeClientTools(taskId).catch((err) => {
                  onError?.(err);
                });
              }
            }
          }
        }

        const currentTask = manager.getOrCreateTaskContext(taskId);
        if (
          currentTask.isStepFinished &&
          (currentTask.status === TaskStatus.WAITING_INPUT ||
            currentTask.status === TaskStatus.WAITING_APPROVAL) &&
          currentTask.clientRequiredTools.size > 0
        ) {
          executeClientTools(taskId).catch((err) => {
            onError?.(err);
          });
        } else if (currentTask.status === TaskStatus.RUNNING && !currentTask.isExplicitlyStopped) {
          // 未收到权威完成帧或服务端工具自动续步中，提前遭遇 EOF，主动接续后续流
          if (!isResumeStream) {
            try {
              await resumeRef.current?.(taskId, false);
            } catch (rErr: any) {
              currentTask.status = TaskStatus.FAILED;
              currentTask.recoveryError = rErr?.message || 'Connection closed unexpectedly';
              rerender();
              onError?.(rErr);
            }
          } else {
            currentTask.status = TaskStatus.FAILED;
            currentTask.recoveryError = 'Resume stream closed without completion';
            rerender();
            onError?.(new Error('Resume stream closed without completion'));
          }
        }
      } catch (err: any) {
        const currentTask = manager.getOrCreateTaskContext(taskId);
        if (err.name === 'AbortError' || currentTask.isExplicitlyStopped) {
          return;
        }
        // 网络异常断开且非用户主动取消时，尝试自适应续流
        if (currentTask.status === TaskStatus.RUNNING) {
          if (!isResumeStream) {
            try {
              await resumeRef.current?.(taskId, true);
            } catch (rErr: any) {
              currentTask.status = TaskStatus.FAILED;
              currentTask.recoveryError = rErr?.message || 'Connection lost';
              rerender();
              onError?.(rErr);
            }
          } else {
            currentTask.status = TaskStatus.FAILED;
            currentTask.recoveryError = err?.message || 'Resume stream read error';
            rerender();
            onError?.(err);
          }
        }
      }
    },
    [manager, rerender, onError, executeClientTools]
  );

  const resumeRetryMapRef = useRef<Map<string, number>>(new Map());

  /**
   * 断点续流请求：支持 410 快照降级与自适应状态接续
   */
  const resume = useCallback(
    async (targetTaskId?: string | { taskId?: string; lastSeq?: number }, isErrorRetry: boolean = false) => {
      const tid =
        typeof targetTaskId === 'string'
          ? targetTaskId
          : targetTaskId?.taskId || activeTaskId;
      if (!tid) return;

      const task = manager.getOrCreateTaskContext(tid);
      manager.setActiveTask(tid);
      if (task.isExplicitlyStopped || task.hasFatalError) return;

      if (isErrorRetry) {
        const retries = (resumeRetryMapRef.current.get(tid) || 0) + 1;
        if (retries > 3) {
          const err = new Error('Max resume retry attempts exceeded');
          task.status = TaskStatus.FAILED;
          task.recoveryError = err.message;
          rerender();
          onError?.(err);
          throw err;
        }
        resumeRetryMapRef.current.set(tid, retries);
      }

      // 若任务正处于等待输入态且存在待提交/待执行的客户端工具（包括卸载期间已完成并缓存于 toolResults 的工具），优先调度工具提交与执行
      if (
        task.status === TaskStatus.WAITING_INPUT &&
        task.clientRequiredTools.size > 0
      ) {
        await executeClientTools(tid);
        return;
      }

      if (!task.abortController || task.abortController.signal.aborted) {
        task.abortController = new AbortController();
      }
      const signal = task.abortController.signal;
      const lastSeq = task.lastSeq;

      try {
        const currentHeaders = getLatestHeaders();
        const res = await fetch(resolveSubpath(api, 'resume'), {
          method: 'POST',
          signal,
          headers: {
            'Content-Type': 'application/json',
            'x-agent-task-id': tid,
            'Last-Event-ID': `${tid}:${lastSeq}`,
            ...currentHeaders,
          },
          body: JSON.stringify({
            ...body,
            taskId: tid,
            lastSeq,
            streamEpoch: task.streamEpoch,
          }),
        });

        if (res.status === 410) {
          // 410 Gone: 缓冲覆盖，优先从持久化会话历史降级，若无会话则从快照端点获取
          const targetSessionId = options?.sessionId || (body as any)?.sessionId || manager.sessionId;

          if (targetSessionId) {
            const isRelative = !/^https?:\/\//i.test(api);
            const historyUrl = `${isRelative ? '' : new URL(api).origin}/api/ai-agent/sessions/${encodeURIComponent(targetSessionId)}/messages`;
            try {
              const histRes = await fetch(historyUrl, {
                signal,
                headers: {
                  ...currentHeaders,
                },
              });
              if (histRes.ok) {
                const histJson = await histRes.json();
                const payload = histJson?.data ?? histJson;
                const { messages: histMessages, activeTask: histActiveTask } = payload;
                if (Array.isArray(histMessages)) {
                  // 活动任务身份校验与统一切换接管 (TC-REACT-002, 解决旧 tid 强行绑死异任务水合失败)
                  const targetTaskId = histActiveTask?.taskId || tid;
                  const activeContext = manager.setActiveTask(targetTaskId);
                  activeContext.messages = mapPersistedMessagesToUi(histMessages);

                  if (histActiveTask) {
                    manager.hydrateSnapshot({
                      ...histActiveTask,
                      taskId: targetTaskId,
                      messages:
                        Array.isArray(histActiveTask.messages) && histActiveTask.messages.length > 0
                          ? histActiveTask.messages
                          : activeContext.messages,
                    });

                    rerender();

                    // 若水合后存在未决客户端工具，立即调度执行
                    if (
                      (activeContext.status === TaskStatus.WAITING_INPUT ||
                        activeContext.status === TaskStatus.WAITING_APPROVAL) &&
                      activeContext.clientRequiredTools.size > 0
                    ) {
                      executeClientTools(targetTaskId).catch((err) => {
                        onError?.(err);
                      });
                      return;
                    }

                    // 若快照指示任务仍在运行，无缝触发后续事件流订阅
                    if (activeContext.status === TaskStatus.RUNNING && !activeContext.isExplicitlyStopped) {
                      const newLastSeq = activeContext.lastSeq;
                      const followUpRes = await fetch(resolveSubpath(api, 'resume'), {
                        method: 'POST',
                        signal: activeContext.abortController?.signal,
                        headers: {
                          'Content-Type': 'application/json',
                          'x-agent-task-id': targetTaskId,
                          'Last-Event-ID': `${targetTaskId}:${newLastSeq}`,
                          ...currentHeaders,
                        },
                        body: JSON.stringify({
                          ...body,
                          taskId: targetTaskId,
                          lastSeq: newLastSeq,
                          streamEpoch: activeContext.streamEpoch,
                        }),
                      });

                      if (followUpRes.ok && followUpRes.body) {
                        const reader = followUpRes.body.getReader();
                        await readAndProcessStream(reader, targetTaskId, newLastSeq, true);
                      } else {
                        const err = await parseResponseError(followUpRes);
                        activeContext.status = TaskStatus.FAILED;
                        activeContext.recoveryError = err.message;
                        rerender();
                        onError?.(err);
                        throw err;
                      }
                    }
                    return;
                  } else {
                    // 无活动任务时完成终态收口 (TC-REACT-002, 解决持续 loading)
                    activeContext.status = TaskStatus.COMPLETED;
                    rerender();
                    return;
                  }
                }
              }
            } catch {
              // 降级至快照端点
            }
          }

          const isRelative = !/^https?:\/\//i.test(api);
          const sUrl = new URL(resolveSubpath(api, 'snapshot'), isRelative ? 'http://localhost' : undefined);
          sUrl.searchParams.set('taskId', tid);
          const targetSnapshotUrl = isRelative ? `${sUrl.pathname}${sUrl.search}` : sUrl.toString();

          const snapshotRes = await fetch(targetSnapshotUrl, {
            signal,
            headers: {
              ...currentHeaders,
            },
          });
          if (snapshotRes.ok) {
            const snapshotJson = await snapshotRes.json();
            if (snapshotJson?.data) {
              manager.hydrateSnapshot(snapshotJson.data);
              rerender();

              // 若水合后存在未决客户端工具，立即调度执行
              if (
                (task.status === TaskStatus.WAITING_INPUT ||
                  task.status === TaskStatus.WAITING_APPROVAL) &&
                task.clientRequiredTools.size > 0
              ) {
                executeClientTools(tid).catch((err) => {
                  onError?.(err);
                });
              }

              if (snapshotJson.data.status === TaskStatus.RUNNING || snapshotJson.data.status === TaskStatus.WAITING_INPUT) {
                const newLastSeq = snapshotJson.data.snapshotSeq || 0;
                // 从快照权威游标继续续流 (纳入受控重试状态机并标记 isResumeStream: true)
                const followUpRes = await fetch(resolveSubpath(api, 'resume'), {
                  method: 'POST',
                  signal,
                  headers: {
                    'Content-Type': 'application/json',
                    'x-agent-task-id': tid,
                    'Last-Event-ID': `${tid}:${newLastSeq}`,
                    ...currentHeaders,
                  },
                  body: JSON.stringify({
                    ...body,
                    taskId: tid,
                    lastSeq: newLastSeq,
                    streamEpoch: task.streamEpoch,
                  }),
                });
                if (followUpRes.ok && followUpRes.body) {
                  const reader = followUpRes.body.getReader();
                  await readAndProcessStream(reader, tid, newLastSeq, true);
                } else {
                  const err = await parseResponseError(followUpRes);
                  task.status = TaskStatus.FAILED;
                  task.recoveryError = err.message;
                  rerender();
                  onError?.(err);
                  throw err;
                }
              }
              return;
            }
          }
          const err = new Error('Resume failed with status 410: Task snapshot recovery failed (410 Gone)');
          task.status = TaskStatus.FAILED;
          task.recoveryError = err.message;
          rerender();
          onError?.(err);
          throw err;
        }

        if (!res.ok) {
          const err = await parseResponseError(res);
          task.status = TaskStatus.FAILED;
          task.recoveryError = err.message;
          rerender();
          onError?.(err);
          throw err;
        }

        if (res.body) {
          const reader = res.body.getReader();
          await readAndProcessStream(reader, tid, lastSeq, true);
        }
      } catch (err: any) {
        if (err.name === 'AbortError' || task.isExplicitlyStopped) {
          return;
        }
        task.status = TaskStatus.FAILED;
        task.recoveryError = err?.message || 'Resume failed';
        rerender();
        onError?.(err);
        throw err;
      }
    },
    [activeTaskId, manager, api, headers, readAndProcessStream, rerender, onError, executeClientTools, getLatestHeaders]
  );
  resumeRef.current = resume;

  /**
   * 发送消息并建立推演长连接流：继承历史多轮消息与标准 UUID v4
   */
  const sendMessage = useCallback(
    async (prompt: string, sendOpts?: { taskId?: string; baseMessages?: any[]; body?: Record<string, any> }) => {
      // 统一使用当前 Hook 绑定的权威 manager 与 sessionId (Finding 3)
      const effectiveSessionId = optionsRef.current.sessionId || 'default';
      const requestedSessionId = sendOpts?.body?.sessionId || optionsRef.current.body?.sessionId;
      const requestedThreadId = sendOpts?.body?.threadId || optionsRef.current.body?.threadId;

      if (requestedSessionId && requestedSessionId !== effectiveSessionId) {
        throw new Error(
          `Session ID mismatch: sendOpts.body.sessionId (${requestedSessionId}) does not match active hook session (${effectiveSessionId})`
        );
      }
      if (requestedThreadId && requestedThreadId !== effectiveSessionId) {
        throw new Error(
          `Thread ID mismatch: sendOpts.body.threadId (${requestedThreadId}) does not match active hook session (${effectiveSessionId})`
        );
      }

      manager.invalidateHydration();

      const taskId = sendOpts?.taskId || newAiTaskId();

      const previousMessages = sendOpts?.baseMessages ?? manager.getMessages();
      const task = manager.setActiveTask(taskId);
      task.status = TaskStatus.RUNNING;
      task.lastSeq = 0;
      task.streamEpoch = 1;
      task.epochId = viewportContextRef.current.epochId;
      task.tenantId = options.tenantId;

      const userMessage = {
        id: `msg_user_${Date.now()}`,
        role: 'user',
        content: prompt,
      };

      // 从会话历史完整继承前序问答，并追加新一轮用户消息
      task.messages = [...previousMessages, userMessage];
      manager.syncTaskToSession(sessionId, taskId);
      rerender();

      const controller = new AbortController();
      task.abortController = controller;

      try {
        const currentViewport = getLatestViewport();
        const currentLocale = getLatestLocale();
        const currentHeaders = getLatestHeaders();

        const now = Date.now().toString();
        const res = await fetch(api, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            'x-agent-task-id': taskId,
            'x-agent-task-timestamp': now,
            'x-agent-timestamp': now,
            ...currentHeaders,
          },
          body: JSON.stringify({
            ...(optionsRef.current.body || {}),
            ...(sendOpts?.body || {}),
            sessionId: effectiveSessionId,
            threadId: effectiveSessionId,
            taskId,
            prompt,
            messages: task.messages,
            viewport:
              sendOpts?.body?.viewport ??
              optionsRef.current.body?.viewport ??
              currentViewport,
            viewportOptions: getLatestViewportOptions(),
            locale: currentLocale,
            tools: serializePageActionsToTools(
              viewportContextRef.current.activePageActions,
              optionsRef.current.body?.tools,
              sendOpts?.body?.tools
            ),
          }),
        });

        if (!res.ok) {
          throw await parseResponseError(res);
        }

        if (res.body) {
          const reader = res.body.getReader();
          await readAndProcessStream(reader, taskId, 0);
        }
      } catch (err: any) {
        if (err.name === 'AbortError') {
          return;
        }
        task.status = TaskStatus.FAILED;
        task.recoveryError = err?.message || 'Chat request failed';
        rerender();
        onError?.(err);
      }
    },
    [manager, sessionId, api, headers, body, readAndProcessStream, onError, rerender, getLatestHeaders, getLatestViewport, getLatestLocale]
  );

  /**
   * 重新生成 / 重试：
   * 区分未完成任务的断线恢复与失败任务的重新生成。
   * 若任务收到致命错误或已失败，使用新任务 ID 重发原问题，并正确维护原轮次历史；
   * 若任务处于未完成可恢复状态，则调用 resume 续流。
   */
  const reload = useCallback(async () => {
    const currentMessages = activeTask?.messages || initialMessages;
    const lastUserIndex = currentMessages.map((m: any) => m.role).lastIndexOf('user');
    if (lastUserIndex === -1) return;

    const lastUserMessage = currentMessages[lastUserIndex];
    const prompt = typeof lastUserMessage.content === 'string' ? lastUserMessage.content : '';
    const baseMessages = currentMessages.slice(0, lastUserIndex);

    const tid = activeTaskId;
    const currentTask = tid ? manager.getOrCreateTaskContext(tid) : null;

    const isResumable =
      currentTask &&
      !currentTask.hasFatalError &&
      !currentTask.isExplicitlyStopped &&
      (currentTask.status === TaskStatus.RUNNING || currentTask.status === TaskStatus.WAITING_INPUT);

    if (isResumable && tid) {
      try {
        await resume(tid);
        return;
      } catch {
        // 断点续流失败降级为重新生成
      }
    }

    const newTaskId = newAiTaskId();
    await sendMessage(prompt, { taskId: newTaskId, baseMessages });
  }, [manager, activeTaskId, resume, sendMessage, activeTask, initialMessages]);

  /**
   * 用户显式停止：瞬时中断客户端流并向服务端发送显式取消请求，权威核验确认
   */
  const stop = useCallback(
    async (targetTaskId?: string) => {
      const tid = targetTaskId || activeTaskId;
      if (!tid) return;

      manager.userStop(tid);
      rerender();

      try {
        const cancelRes = await fetch(resolveTaskCancelUrl(api, tid), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-agent-task-id': tid,
            ...effectiveHeaders,
          },
          body: JSON.stringify({ taskId: tid, reason: 'user_abort' }),
        });
        if (cancelRes.ok) {
          const json = await cancelRes.json().catch(() => ({}));
          if (isCancelSuccessPayload(json, cancelRes.ok)) {
            manager.acknowledgeCancel(tid, json?.data);
            rerender();
          }
        }
      } catch {
        // 补偿机制在重入时会保证重试取消
      }
    },
    [activeTaskId, manager, api, effectiveHeaders, rerender]
  );

  const setMessages = useCallback(
    (messages: any[] | ((prev: any[]) => any[])) => {
      if (activeTask) {
        const next = typeof messages === 'function' ? messages(activeTask.messages) : messages;
        activeTask.messages = next;
        rerender();
      }
    },
    [activeTask, rerender]
  );

  /**
   * M13: 刷新或微调参数后重新绑定 HITL 防伪票据
   */
  const refreshHitlTicket = useCallback(
    async (params: {
      taskId?: string;
      toolCallId: string;
      modifiedArgs?: Record<string, any>;
    }): Promise<HitlTicketRefreshResponse> => {
      const tid = params.taskId || activeTaskId;
      if (!tid) {
        throw new Error('No active taskId for HITL ticket refresh');
      }
      const res = await fetch(resolveTaskSubpathUrl(api, tid, 'hitl-ticket'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-agent-task-id': tid,
          ...getLatestHeaders(),
        },
        body: JSON.stringify({
          taskId: tid,
          toolCallId: params.toolCallId,
          ...(params.modifiedArgs !== undefined ? { args: params.modifiedArgs } : {}),
        }),
      });
      if (!res.ok) {
        throw await parseResponseError(res);
      }
      const json = await res.json();
      const data = json?.data as HitlTicketRefreshResponse;
      if (data?.actionTicket) {
        manager.updateHitlPendingArgs(tid, params.toolCallId, {
          args: data.args,
          actionTicket: data.actionTicket,
          ticketExpiresAt: data.ticketExpiresAt,
          proposalVersion: data.proposalVersion,
        });
        rerender();
      }
      return data;
    },
    [activeTaskId, api, getLatestHeaders, manager, rerender],
  );

  /**
   * M13: 批准执行 HITL 工具（若修改了参数或本地票据过期，先自动换绑新票据，再提交决策并自动续流）
   */
  const approveHitlTool = useCallback(
    async (params: {
      taskId?: string;
      toolCallId: string;
      actionTicket?: string;
      modifiedArgs?: Record<string, any>;
    }): Promise<HitlDecisionResponse> => {
      const tid = params.taskId || activeTaskId;
      if (!tid) {
        throw new Error('No active taskId for HITL approval');
      }
      const task = manager.getOrCreateTaskContext(tid);
      const pendingMeta = task.pendingTools.get(params.toolCallId);
      let effectiveArgs =
        params.modifiedArgs !== undefined ? params.modifiedArgs : (pendingMeta?.args ?? {});
      let effectiveTicket = params.actionTicket || pendingMeta?.actionTicket;

      const argsModified =
        params.modifiedArgs !== undefined &&
        stableJsonSerialize(params.modifiedArgs) !== stableJsonSerialize(pendingMeta?.args ?? {});
      const isTicketExpired = Boolean(
        pendingMeta?.ticketExpiresAt && pendingMeta.ticketExpiresAt <= Date.now(),
      );

      if (argsModified || isTicketExpired || !effectiveTicket) {
        const refreshed = await refreshHitlTicket({
          taskId: tid,
          toolCallId: params.toolCallId,
          modifiedArgs: effectiveArgs,
        });
        effectiveTicket = refreshed.actionTicket;
        effectiveArgs = refreshed.args;
      }

      const res = await fetch(resolveTaskSubpathUrl(api, tid, 'hitl-decision'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-agent-task-id': tid,
          'x-action-ticket': effectiveTicket,
          ...getLatestHeaders(),
        },
        body: JSON.stringify({
          taskId: tid,
          toolCallId: params.toolCallId,
          decision: 'approve',
          actionTicket: effectiveTicket,
          args: effectiveArgs,
        }),
      });
      if (!res.ok) {
        throw await parseResponseError(res);
      }

      const json = await res.json();
      const data = json?.data as HitlDecisionResponse;
      const nextStatus = (data?.status || TaskStatus.RUNNING) as TaskStatus;
      manager.settleHitlToolResult(tid, params.toolCallId, {
        args: effectiveArgs,
        result: data?.result,
        nextStatus,
      });
      rerender();

      if (nextStatus === TaskStatus.WAITING_INPUT && task.clientRequiredTools.size > 0) {
        await executeClientTools(tid);
      } else if (nextStatus === TaskStatus.RUNNING || data?.joined === true) {
        await resumeRef.current?.(tid, false).catch(() => {});
      }

      return data;
    },
    [activeTaskId, api, executeClientTools, getLatestHeaders, manager, refreshHitlTicket, rerender],
  );

  /**
   * M13: 拒绝执行 HITL 工具并收敛至 TaskStatus.REJECTED
   */
  const rejectHitlTool = useCallback(
    async (params: {
      taskId?: string;
      toolCallId: string;
      reason?: string;
    }): Promise<HitlDecisionResponse> => {
      const tid = params.taskId || activeTaskId;
      if (!tid) {
        throw new Error('No active taskId for HITL rejection');
      }
      const res = await fetch(resolveTaskSubpathUrl(api, tid, 'hitl-decision'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-agent-task-id': tid,
          ...getLatestHeaders(),
        },
        body: JSON.stringify({
          taskId: tid,
          toolCallId: params.toolCallId,
          decision: 'reject',
          reason: params.reason,
        }),
      });
      if (!res.ok) {
        throw await parseResponseError(res);
      }
      const json = await res.json();
      const data = json?.data as HitlDecisionResponse;
      manager.settleHitlToolResult(tid, params.toolCallId, {
        result: data?.result,
        nextStatus: TaskStatus.REJECTED,
      });
      rerender();
      return data;
    },
    [activeTaskId, api, getLatestHeaders, manager, rerender],
  );

  const pendingHitlTools: ToolExecutionMetadata[] = useMemo(() => {
    if (!activeTask) return [];
    const list: ToolExecutionMetadata[] = [];
    for (const id of activeTask.hitlRequiredTools) {
      const meta = activeTask.pendingTools.get(id);
      if (meta) list.push(meta);
    }
    return list;
  }, [activeTask, activeTask?.messages, activeTask?.status]);

  return {
    messages: activeTask?.messages || initialMessages,
    status: activeTask?.status || null,
    isLoading: manager.isCurrentLoading,
    error: activeTask?.recoveryError || null,
    taskId: activeTaskId,
    cancelStage: activeTask?.cancelStage,
    confirmedOperations: activeTask?.confirmedOperations,
    reconcileRequired: activeTask?.reconcileRequired,
    pendingHitlTools,
    viewport: effectiveViewport,
    locale: effectiveLocale,
    sendMessage,
    stop,
    resume,
    reload,
    executeClientTools,
    approveHitlTool,
    rejectHitlTool,
    refreshHitlTicket,
    setMessages,
  };
}
