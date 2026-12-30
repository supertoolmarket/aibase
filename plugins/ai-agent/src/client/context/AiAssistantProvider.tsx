import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { z } from 'zod';
import {
  ADMIN_NAVIGATE_EVENT,
  apiGet,
  getAccessToken,
  getAdminLogicalPath,
  spaNavigate,
  toast,
  useAuthStore,
  useExtensionRoutes,
  useLanguageSwitch,
} from '@supertoolmarket/admin-ui';
import {
  definePageAction,
  serializeActiveToolsSnapshot,
  type AgentDisplayMode,
  type AiErrorPayload,
  type AiSessionSummary,
  type SkillSessionOverrides,
  type CancelStage,
  type ChatAttachmentPayload,
  type ConfirmedWriteOperation,
  type HitlTicketRefreshResponse,
  type ReasoningEffortLevel,
  type ViewportContextPayload,
  type ApprovalActionCardPayload,
  type ApplyBusinessPatchResult,
  type McpElicitationResponse,
} from '@supertoolmarket/ai-agent-core';
import {
  AiI18nProvider,
  AiViewportProvider,
  AiViewportContext,
  AiBusinessBridgeProvider,
  useActiveBusinessContext,
  useBusinessBridgeContext,
  useAiAssistantState,
  useAiErrorState,
  useAiI18n,
  useRegisterPageActions,
  useSafeChat,
  useViewportInfo,
} from '@supertoolmarket/ai-agent-react';
import type { AiChatMessage } from '@supertoolmarket/ai-agent-ui';
import { admin2SilentAiAdminApi } from './Admin2AiHostAdapter.js';

const {
  updateSessionSkillOverrides,
  archiveAiSession,
  autoTitleAiSession,
  clearAiSessions,
  createAiSession,
  deleteAiSession,
  forkAiSession,
  listAiSessions,
  updateAiSession,
  oauthRefreshMcpServer,
  respondMcpElicitation,
} = admin2SilentAiAdminApi;

const GREETINGS_BY_LOCALE: Record<string, string> = {
  'zh-CN': '您好！我是平台 AI 智能助手，我可以协助您查询待办审批、查阅单据详情、或跳转至目标工作台页面。',
  'en-US':
    'Hello! I am your AI Assistant. I can help inspect pending approvals, summarize workloads, or navigate across workspace pages.',
  'ja-JP':
    'こんにちは！プラットフォームのAIアシスタントです。承認待ちタスクの確認や詳細参照、ページ移動をお手伝いします。',
};

const CORE_ROUTES = [
  { path: '/', label: '工作台首页', requiresPermission: [] as string[] },
  { path: '/workbench', label: '工作台', requiresPermission: [] as string[] },
  { path: '/security', label: '个人安全与授权', requiresPermission: [] as string[] },
  { path: '/system/members', label: '成员管理', requiresPermission: ['system:member:view'] },
  { path: '/system/roles', label: '角色权限', requiresPermission: ['system:role:view'] },
  { path: '/system/settings', label: '系统设置', requiresPermission: ['system:settings:view'] },
];

export interface AiAvailableModelOption {
  modelId: string;
  displayName: string;
  supportedReasoningEfforts?: ReasoningEffortLevel[];
  defaultReasoningEffort?: ReasoningEffortLevel;
}

export interface AiAssistantContextValue {
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  toggleOpen: () => void;
  mode: AgentDisplayMode;
  effectiveMode: AgentDisplayMode;
  setMode: (mode: AgentDisplayMode) => void;
  sidebarWidth: number;
  setSidebarWidth: (width: number) => void;
  unreadCount: number;
  locale: string;
  sessions: AiSessionSummary[];
  currentSessionId: string;
  setCurrentSessionId: (id: string) => void;
  isSessionSidebarOpen: boolean;
  setIsSessionSidebarOpen: (open: boolean) => void;
  enableDeepThinking: boolean;
  setEnableDeepThinking: React.Dispatch<React.SetStateAction<boolean>>;
  reasoningEffort: ReasoningEffortLevel;
  setReasoningEffort: React.Dispatch<React.SetStateAction<ReasoningEffortLevel>>;
  supportedReasoningEfforts: ReasoningEffortLevel[];
  defaultReasoningEffort: ReasoningEffortLevel;
  availableModels: AiAvailableModelOption[];
  selectedModelId: string;
  setSelectedModelId: (modelId: string) => void;
  enableKnowledgeBase: boolean;
  setEnableKnowledgeBase: React.Dispatch<React.SetStateAction<boolean>>;
  skillOverrides: SkillSessionOverrides;
  setSkillOverrides: React.Dispatch<React.SetStateAction<SkillSessionOverrides>>;
  sanitizedViewport: ViewportContextPayload;
  messages: AiChatMessage[];
  isLoading: boolean;
  chatError: AiErrorPayload | null;
  isRetryable: boolean;
  retryCountdown: number;
  cancelStage?: CancelStage;
  confirmedOperations?: ConfirmedWriteOperation[];
  reconcileRequired?: boolean;
  handleSendMessage: (prompt: string, attachments?: ChatAttachmentPayload[]) => Promise<void>;
  handleRegenerateMessage: (params: { messageId: string; disableWriteTools: boolean }) => Promise<void>;
  handleSwitchMessageRevision: (messageId: string, nextIndex: number) => void;
  handleEditResendMessage: (messageId: string, newContent: string) => Promise<void>;
  handleForkFromMessage: (messageId: string) => Promise<void>;
  handleReload: () => void;
  stop: () => void;
  handleCreateSession: () => Promise<void>;
  handleRenameSession: (id: string, title: string) => Promise<void>;
  handleTogglePinSession: (id: string, isPinned: boolean) => Promise<void>;
  handleArchiveSession: (id: string, isArchived: boolean) => Promise<void>;
  handleDeleteSession: (id: string) => Promise<void>;
  handleClearSessions: () => Promise<void>;
  handleCardAction: (action: {
    cardId: string;
    cardType: string;
    action: 'approve' | 'reject' | 'apply_filter' | 'adopt_comment' | 'refresh';
    payload: ApprovalActionCardPayload;
    comment?: string;
    baseVersion?: number;
  }) => Promise<ApplyBusinessPatchResult | void>;
  handleSubmitMcpElicitation: (
    elicitationId: string,
    response: McpElicitationResponse,
  ) => Promise<void>;
  handleRefreshMcpOAuth: (
    serverKey: string,
    token: string,
    pendingRequestId?: string,
  ) => Promise<void>;
  approveHitlTool: (params: {
    toolCallId: string;
    actionTicket?: string;
    modifiedArgs?: Record<string, unknown>;
  }) => Promise<any>;
  rejectHitlTool: (params: { toolCallId: string; reason?: string }) => Promise<any>;
  refreshHitlTicket: (params: {
    toolCallId: string;
    modifiedArgs?: Record<string, unknown>;
  }) => Promise<HitlTicketRefreshResponse | void>;
}

const AI_ASSISTANT_CTX_KEY = Symbol.for('__stm_admin_ai_assistant_context__');
const AiAssistantContext: React.Context<AiAssistantContextValue | null> =
  (globalThis as any)[AI_ASSISTANT_CTX_KEY] ??
  ((globalThis as any)[AI_ASSISTANT_CTX_KEY] = createContext<AiAssistantContextValue | null>(null));

export function useOptionalAiAssistant(): AiAssistantContextValue | null {
  return useContext(AiAssistantContext);
}

export function useAiAssistant(): AiAssistantContextValue {
  const ctx = useContext(AiAssistantContext);
  if (!ctx) {
    throw new Error('useAiAssistant must be used within AiAssistantProvider');
  }
  return ctx;
}

function mapAdminLangToAiLocale(lang: string | undefined): string {
  if (lang === 'en') return 'en-US';
  if (lang === 'ja') return 'ja-JP';
  return 'zh-CN';
}

function isSessionArchived(session: AiSessionSummary | undefined): boolean {
  return Boolean(session && (session.status === 'archived' || session.isArchived));
}

function readBrowserLocation() {
  if (typeof window === 'undefined') {
    return { pathname: '/', search: '', hash: '' };
  }
  return {
    pathname: getAdminLogicalPath(),
    search: window.location.search || '',
    hash: window.location.hash || '',
  };
}

function AiAssistantRuntime({ children }: { children?: React.ReactNode }) {
  const account = useAuthStore((s) => s.account);
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const permissions = useAuthStore((s) => s.permissions);
  const roles = useAuthStore((s) => s.roles);
  const isSwitchingTenant = useAuthStore((s) => s.isSwitchingTenant);
  const extensionRoutes = useExtensionRoutes();
  const { locale: aiLocale } = useAiI18n();

  const isSuperUser = useMemo(() => {
    if (permissions.includes('*')) return true;
    return roles.some((r) => r.isSuperAdmin);
  }, [permissions, roles]);

  const accessibleRoutes = useMemo(() => {
    const allowed = new Set<string>();
    const hasAccess = (reqs?: string[]) => {
      if (!reqs || reqs.length === 0) return true;
      if (isSuperUser) return true;
      return reqs.some((code) => permissions.includes(code));
    };

    for (const r of CORE_ROUTES) {
      if (hasAccess(r.requiresPermission)) {
        allowed.add(r.path);
      }
    }
    for (const r of extensionRoutes) {
      if (hasAccess(r.requiresPermission)) {
        allowed.add(r.path);
      }
    }
    return allowed;
  }, [extensionRoutes, isSuperUser, permissions]);

  const accessibleRoutesRef = useRef<Set<string>>(accessibleRoutes);
  useEffect(() => {
    accessibleRoutesRef.current = accessibleRoutes;
  }, [accessibleRoutes]);

  const knownRoutes = useMemo(() => {
    const all = new Set<string>();
    for (const r of CORE_ROUTES) all.add(r.path);
    for (const r of extensionRoutes) all.add(r.path);
    return all;
  }, [extensionRoutes]);

  const knownRoutesRef = useRef<Set<string>>(knownRoutes);
  useEffect(() => {
    knownRoutesRef.current = knownRoutes;
  }, [knownRoutes]);

  const viewportCtx = useContext(AiViewportContext);
  const viewportContextRef = useRef(viewportCtx);
  viewportContextRef.current = viewportCtx;

  const dynamicSystemPrompt = useMemo(() => {
    const routesSummary = Array.from(accessibleRoutes)
      .sort()
      .map((p) => `- ${p}`)
      .join('\n');

    return `【当前用户受权页面拓扑】
以下路径为当前登录用户在当前租户下明确拥有权限访问的页面路由：
${routesSummary || '- /'}

【核心推演与决策原则】
1. 权限优先与意图路由：仅允许规划跳转至上方【当前用户受权页面拓扑】中列出的受权页面；无权页面严禁调用 ui_navigate 盲目跳转。
2. 跨路由跳转：若用户要求打开其他页面，优先调用 ui_navigate 跳转（首页使用 "/"）。
3. 人工确认与安全边界：调用标记为 HITL_CONFIRM 的高敏写工具会暂停任务并弹出人工确认卡片，严禁在用户批准前声称已执行完成；HUMAN_ONLY 操作需引导用户前往对应业务页面人工完成。`;
  }, [accessibleRoutes]);

  const navigateAction = useMemo(
    () =>
      definePageAction({
        name: 'ui_navigate',
        label: '跨路由页面导航',
        description:
          '【系统全局动作】驱动客户端跳转至系统指定页面。当用户需要访问其他工作台页面或待办中心时调用。',
        parameters: z.object({
          route: z.string().describe('目标页面路由路径，如 "/"、"/bpm/todo" 或 "/system/messages"'),
          query: z.record(z.string(), z.string()).optional().describe('可选 URL Query 参数'),
          reason: z.string().optional().describe('跳转业务说明'),
        }),
        execute: async ({ route, query }, actionCtx) => {
          const targetRoute = route?.trim() || '/';
          if (!knownRoutesRef.current.has(targetRoute)) {
            return {
              success: false,
              isError: true,
              errorCode: 4004,
              errorMessage: `ROUTE_NOT_FOUND: 目标路由 "${targetRoute}" 不存在`,
              retryable: false,
              message: `未能找到目标页面 "${targetRoute}"，请核对路由地址。`,
            };
          }
          if (!accessibleRoutesRef.current.has(targetRoute)) {
            return {
              success: false,
              isError: true,
              errorCode: 4003,
              errorMessage: `FORBIDDEN_ROUTE: 当前账号无权访问 "${targetRoute}"`,
              retryable: false,
              message: `您当前账号未被授予访问 "${targetRoute}" 页面的权限。`,
            };
          }

          const currentPath =
            typeof window !== 'undefined' ? getAdminLogicalPath() : '/';
          const currentSearch =
            typeof window !== 'undefined' ? window.location.search || '' : '';
          let qs = '';
          if (query && Object.keys(query).length > 0) {
            qs = `?${new URLSearchParams(query).toString()}`;
          }
          const fullTargetUrl = `${targetRoute}${qs}`;
          const isPathChanging = currentPath !== targetRoute;
          const isAlreadyThere = !isPathChanging && currentSearch === qs;
          const startEpoch = actionCtx?.epochId ?? viewportContextRef.current?.epochId ?? 1;

          if (isAlreadyThere) {
            const activeTools = serializeActiveToolsSnapshot(
              viewportContextRef.current?.activePageActions || [],
            );
            return {
              success: true,
              navigated: false,
              currentRoute: targetRoute,
              epoch: startEpoch,
              activeToolsSnapshot: activeTools,
              message: `当前已位于目标页面 ${targetRoute}。`,
            };
          }

          let committedEpoch = startEpoch;
          try {
            const waitCommit = new Promise<number>((resolve, reject) => {
              let timer: any = null;
              let settled = false;

              const cleanup = () => {
                if (timer) clearTimeout(timer);
                actionCtx?.signal?.removeEventListener('abort', onAbort);
                window.removeEventListener('viewport-location-committed', onCommitted);
                window.removeEventListener('page-actions-ready', onCommitted);
              };

              const onAbort = () => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(new Error('NAVIGATION_ABORTED'));
              };

              const onCommitted = (ev: Event) => {
                if (settled) return;
                const detail = (ev as CustomEvent)?.detail;
                if (!detail) return;
                const evPath = detail.pathname || '/';
                const evSearch = detail.search || '';
                const evEpoch = typeof detail.epochId === 'number' ? detail.epochId : startEpoch;
                const pathMatched = evPath === targetRoute;
                const searchMatched = evSearch === qs;
                const epochValid = isPathChanging ? evEpoch > startEpoch : evEpoch >= startEpoch;
                if (pathMatched && searchMatched && epochValid) {
                  settled = true;
                  cleanup();
                  resolve(evEpoch);
                }
              };

              if (actionCtx?.signal?.aborted) {
                onAbort();
                return;
              }

              actionCtx?.signal?.addEventListener('abort', onAbort, { once: true });
              window.addEventListener('viewport-location-committed', onCommitted);
              window.addEventListener('page-actions-ready', onCommitted);

              timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(new Error('NAVIGATION_TIMEOUT'));
              }, 3000);

              spaNavigate(fullTargetUrl, { emitPopstate: false });
            });

            committedEpoch = await waitCommit;
          } catch (err: any) {
            const isAborted =
              actionCtx?.signal?.aborted || err?.message === 'NAVIGATION_ABORTED';
            const diagBrowserPath =
              typeof window !== 'undefined' ? getAdminLogicalPath() : '/';
            const diagViewportPath = viewportContextRef.current?.rawViewport?.pathname || '/';
            const diagCurrentEpoch = viewportContextRef.current?.epochId ?? 0;
            return {
              success: false,
              isError: true,
              errorCode: isAborted ? 4001 : 4008,
              errorMessage: isAborted
                ? 'TASK_ABORTED: 页面跳转已被取消'
                : `NAVIGATION_TIMEOUT: 跳转至 ${targetRoute} 超时 (browser=${diagBrowserPath}, viewport=${diagViewportPath}, startEpoch=${startEpoch}, currentEpoch=${diagCurrentEpoch})`,
              retryable: false,
              message: isAborted
                ? '页面跳转已取消。'
                : `页面跳转至 ${targetRoute} 超时，请检查网络或手动访问。`,
            };
          }

          const resolvedEpoch = Math.max(
            viewportContextRef.current?.epochId ?? 0,
            committedEpoch,
          );
          const activeTools = serializeActiveToolsSnapshot(
            viewportContextRef.current?.activePageActions || [],
          );
          return {
            success: true,
            navigated: true,
            currentRoute: targetRoute,
            epoch: resolvedEpoch,
            activeToolsSnapshot: activeTools,
            message: `已成功跳转至 ${targetRoute}，新页面视口已就绪。`,
          };
        },
      }),
    [],
  );

  useRegisterPageActions([navigateAction], []);

  const [sessions, setSessions] = useState<AiSessionSummary[]>([]);
  const sessionsRef = useRef<AiSessionSummary[]>(sessions);
  sessionsRef.current = sessions;
  const [currentSessionId, setCurrentSessionId] = useState<string>('');
  const [isSessionSidebarOpen, setIsSessionSidebarOpen] = useState(false);
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffortLevel>('medium');
  const [supportedReasoningEfforts, setSupportedReasoningEfforts] = useState<
    ReasoningEffortLevel[]
  >(['off', 'low', 'medium', 'high']);
  const [defaultReasoningEffort, setDefaultReasoningEffort] =
    useState<ReasoningEffortLevel>('medium');
  const [availableModels, setAvailableModels] = useState<AiAvailableModelOption[]>([]);
  const [selectedModelId, setSelectedModelIdState] = useState<string>('');
  const setSelectedModelId = useCallback(
    (nextModelId: string) => {
      setSelectedModelIdState(nextModelId);
      const target = availableModels.find((m) => m.modelId === nextModelId);
      if (target) {
        const nextSupported = target.supportedReasoningEfforts ?? [];
        const nextDefault =
          target.defaultReasoningEffort ??
          (nextSupported.includes('medium') ? 'medium' : 'off');
        setSupportedReasoningEfforts(nextSupported);
        setDefaultReasoningEffort(nextDefault);
        setReasoningEffort((prev) =>
          nextSupported.includes(prev) ? prev : nextDefault,
        );
      }
    },
    [availableModels],
  );
  const enableDeepThinking = reasoningEffort !== 'off';
  const setEnableDeepThinking = useCallback(
    (action: React.SetStateAction<boolean>) => {
      setReasoningEffort((prev) => {
        const prevBool = prev !== 'off';
        const nextBool = typeof action === 'function' ? action(prevBool) : action;
        return nextBool ? (prev === 'off' ? 'medium' : prev) : 'off';
      });
    },
    [],
  );

  useEffect(() => {
    if (!account?.id || !currentTenant?.id || isSwitchingTenant) return;
    let cancelled = false;
    apiGet<{
      models?: Array<{
        modelId: string;
        displayName?: string;
        supportedReasoningEfforts?: ReasoningEffortLevel[];
        defaultReasoningEffort?: ReasoningEffortLevel;
      }>;
    }>('/ai-agent/chat/capabilities', undefined, { suppressSudoPrompt: true })
      .then((res) => {
        if (cancelled) return;
        const rawModels = Array.isArray(res) ? res : res?.models || [];
        const modelsList = rawModels.map((m: any) => ({
          modelId: m.modelId,
          displayName: m.displayName || m.modelId,
          supportedReasoningEfforts: m.supportedReasoningEfforts,
          defaultReasoningEffort: m.defaultReasoningEffort,
        }));
        if (modelsList.length > 0) {
          setAvailableModels(modelsList);
        }
        const primary = modelsList[0];
        if (primary) {
          setSelectedModelIdState(primary.modelId);
          const nextSupported = Array.isArray(primary.supportedReasoningEfforts)
            ? primary.supportedReasoningEfforts
            : undefined;
          if (nextSupported) {
            setSupportedReasoningEfforts(nextSupported);
          }
          const resolvedDefault =
            primary.defaultReasoningEffort ??
            (nextSupported?.includes('medium') ? 'medium' : 'off');
          setDefaultReasoningEffort(resolvedDefault);
          setReasoningEffort(resolvedDefault);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [account?.id, currentTenant?.id, isSwitchingTenant]);
  const [enableKnowledgeBase, setEnableKnowledgeBase] = useState(true);
  const [skillOverrides, setSkillOverrides] = useState<SkillSessionOverrides>({});

  const fetchVersionRef = useRef(0);
  const pendingPromptRef = useRef<{
    prompt: string;
    attachments?: ChatAttachmentPayload[];
    sessionId: string;
    accountId?: string;
    tenantId?: string;
    version: number;
  } | null>(null);

  const fetchSessions = useCallback(async () => {
    const version = ++fetchVersionRef.current;
    try {
      const res = await listAiSessions({ pageSize: 100 });
      if (version !== fetchVersionRef.current) return;
      if (res && Array.isArray(res.items)) {
        setSessions(res.items);
        if (res.items.length > 0) {
          const firstActive = res.items.find((item) => !isSessionArchived(item));
          setCurrentSessionId((prev) =>
            prev && res.items.some((item) => item.id === prev) ? prev : firstActive?.id || '',
          );
        }
      }
    } catch {
      // ignore initial fetch error when backend AI plugin or auth is settling
    }
  }, []);

  const effectiveSessionId = currentSessionId || '';

  const {
    isOpen,
    setIsOpen,
    toggleOpen,
    mode,
    effectiveMode,
    setMode,
    sidebarWidth,
    setSidebarWidth,
    unreadCount,
    incrementUnread,
  } = useAiAssistantState({
    sessionId: effectiveSessionId,
    defaultMode: 'sidebar',
    persistPreferences: true,
    enableShortcut: Boolean(account?.id && currentTenant?.id && !isSwitchingTenant),
  });

  const {
    error: chatError,
    isRetryable,
    retryCountdown,
    catchError,
    clearError,
  } = useAiErrorState({
    sessionId: effectiveSessionId,
  });

  const sanitizedViewport = useViewportInfo();
  const businessBridge = useBusinessBridgeContext();
  const activeBusinessContext = useActiveBusinessContext();
  const effectiveViewport = useMemo(
    () => ({
      ...sanitizedViewport,
      ...(activeBusinessContext ? { businessContext: activeBusinessContext } : {}),
    }),
    [sanitizedViewport, activeBusinessContext],
  );
  const activeSessionIdRef = useRef(effectiveSessionId);
  useEffect(() => {
    activeSessionIdRef.current = effectiveSessionId;
  }, [effectiveSessionId]);

  const token = getAccessToken();
  const headers = useMemo(() => {
    return token ? { Authorization: `Bearer ${token}` } : undefined;
  }, [token]);

  const requestBody = useMemo(
    () => ({
      sessionId: effectiveSessionId,
      threadId: effectiveSessionId,
      modelId: selectedModelId === 'deepseek-chat' && enableDeepThinking ? 'deepseek-reasoner' : selectedModelId,
      reasoningEffort,
      system: dynamicSystemPrompt,
      viewport: effectiveViewport,
    }),
    [effectiveSessionId, enableDeepThinking, reasoningEffort, dynamicSystemPrompt, effectiveViewport],
  );

  const initialMessages = useMemo<AiChatMessage[]>(
    () => [
      {
        id: 'init-greeting',
        role: 'assistant',
        content: GREETINGS_BY_LOCALE[aiLocale] || GREETINGS_BY_LOCALE['zh-CN'],
      },
    ],
    [aiLocale],
  );

  const {
    messages,
    isLoading,
    cancelStage,
    confirmedOperations,
    reconcileRequired,
    sendMessage,
    setMessages,
    stop,
    reload: triggerReload,
    approveHitlTool,
    rejectHitlTool,
    refreshHitlTicket,
  } = useSafeChat({
    getCurrentPathname: getAdminLogicalPath,
    sessionId: effectiveSessionId,
    tenantId: currentTenant?.id,
    api: '/api/ai-agent/chat',
    headers,
    body: requestBody,
    initialMessages,
    onError: (err) => {
      if (activeSessionIdRef.current !== effectiveSessionId) return;
      catchError(err);
    },
    onFinish: (message) => {
      if (activeSessionIdRef.current !== effectiveSessionId) return;
      if (!isOpen) {
        incrementUnread(message.id);
      }
    },
  });

  const stopRef = useRef(stop);
  stopRef.current = stop;
  const clearErrorRef = useRef(clearError);
  clearErrorRef.current = clearError;

  useEffect(() => {
    fetchVersionRef.current++;
    pendingPromptRef.current = null;
    stopRef.current();
    clearErrorRef.current();
    setSessions([]);
    setCurrentSessionId('');

    if (account?.id && currentTenant?.id && !isSwitchingTenant) {
      fetchSessions();
    }
  }, [account?.id, currentTenant?.id, isSwitchingTenant, fetchSessions]);

  useEffect(() => {
    if (
      pendingPromptRef.current &&
      pendingPromptRef.current.sessionId === effectiveSessionId &&
      pendingPromptRef.current.accountId === account?.id &&
      pendingPromptRef.current.tenantId === currentTenant?.id &&
      pendingPromptRef.current.version === fetchVersionRef.current
    ) {
      const { prompt, attachments, sessionId } = pendingPromptRef.current;
      pendingPromptRef.current = null;
      sendMessage(prompt, {
        body: {
          sessionId,
          threadId: sessionId,
          modelId: selectedModelId === 'deepseek-chat' && enableDeepThinking ? 'deepseek-reasoner' : selectedModelId,
          system: dynamicSystemPrompt,
          viewport: effectiveViewport,
          ...(enableKnowledgeBase ? { knowledgeBase: { enabled: true } } : {}),
          ...(Object.keys(skillOverrides).length > 0 ? { skillOverrides } : {}),
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
        },
      }).catch((err) => {
        catchError(err);
      });
    }
  }, [
    effectiveSessionId,
    sendMessage,
    account?.id,
    currentTenant?.id,
    enableDeepThinking,
    enableKnowledgeBase,
    skillOverrides,
    dynamicSystemPrompt,
    effectiveViewport,
    catchError,
  ]);

  const handleCreateSession = useCallback(async () => {
    const capturedAccountId = account?.id;
    const capturedTenantId = currentTenant?.id;
    const capturedVersion = fetchVersionRef.current;

    try {
      const newSession = await createAiSession({ title: '新对话' });
      if (
        capturedVersion !== fetchVersionRef.current ||
        capturedAccountId !== account?.id ||
        capturedTenantId !== currentTenant?.id
      ) {
        return;
      }
      if (newSession?.id) {
        setSessions((prev) => [newSession, ...prev]);
        setCurrentSessionId(newSession.id);
      }
    } catch (e: any) {
      if (
        capturedVersion !== fetchVersionRef.current ||
        capturedAccountId !== account?.id ||
        capturedTenantId !== currentTenant?.id
      ) {
        return;
      }
      toast.error(e?.message || '创建会话失败');
    }
  }, [account?.id, currentTenant?.id, isSwitchingTenant]);

  const handleRenameSession = useCallback(async (id: string, title: string) => {
    try {
      await updateAiSession(id, { title });
      setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, title } : s)));
    } catch (e: any) {
      toast.error(e?.message || '重命名会话失败');
    }
  }, []);

  const handleTogglePinSession = useCallback(async (id: string, isPinned: boolean) => {
    try {
      await updateAiSession(id, { pinned: isPinned });
      setSessions((prev) =>
        prev.map((s) => (s.id === id ? { ...s, isPinned, pinned: isPinned } : s)),
      );
    } catch (e: any) {
      toast.error(e?.message || '置顶状态切换失败');
    }
  }, []);

  const handleArchiveSession = useCallback(
    async (id: string, isArchived: boolean) => {
      try {
        await archiveAiSession(id, isArchived);
        const nextStatus = isArchived ? 'archived' : 'active';
        const nextSessions = sessionsRef.current.map((s) =>
          s.id === id ? { ...s, isArchived, status: nextStatus } : s,
        );
        sessionsRef.current = nextSessions;
        setSessions(nextSessions);
        if (isArchived && id === activeSessionIdRef.current) {
          const nextActive = nextSessions.find((s) => !isSessionArchived(s));
          setCurrentSessionId(nextActive?.id || '');
        }
        const isZh = !aiLocale || aiLocale.startsWith('zh');
        toast.success(
          isArchived
            ? isZh
              ? '会话已归档'
              : 'Conversation archived'
            : isZh
              ? '会话已恢复'
              : 'Conversation restored',
        );
      } catch (e: any) {
        toast.error(e?.message || '归档状态切换失败');
      }
    },
    [aiLocale],
  );

  const handleClearSessions = useCallback(async () => {
    try {
      const res = await clearAiSessions();
      const remaining = sessions.filter((s) => isSessionArchived(s));
      setSessions(remaining);
      setCurrentSessionId('');
      toast.success(`已清空 ${res?.count ?? 0} 个历史会话`);
    } catch (e: any) {
      toast.error(e?.message || '清空历史会话失败');
    }
  }, [sessions]);

  const handleCardAction = useCallback(
    async (action: {
      cardId: string;
      cardType: string;
      action: 'approve' | 'reject' | 'apply_filter' | 'adopt_comment' | 'refresh';
      payload: ApprovalActionCardPayload;
      comment?: string;
      baseVersion?: number;
    }): Promise<ApplyBusinessPatchResult | void> => {
      if (action.action === 'refresh') {
        await businessBridge?.refreshLatest();
        toast.info('已刷新最新单据状态');
        return;
      }

      const patch: Record<string, unknown> =
        action.action === 'apply_filter'
          ? { ...(action.payload.filterParams || {}) }
          : action.action === 'adopt_comment'
            ? { comment: action.comment }
            : {
                status: action.action === 'approve' ? 'approved' : 'rejected',
                comment: action.comment,
              };

      if (businessBridge?.activeContext) {
        const baseVer = action.baseVersion ?? businessBridge.activeContext.version;
        const result = await businessBridge.applyPatch(patch, baseVer);
        if (result.conflict) {
          toast.warning('检测到并发修改冲突，请核对差异并刷新最新数据');
          return result;
        }

        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('ai-card-action', { detail: action }));
        }
        if (action.action === 'approve') {
          toast.success(`已提交同意审批 (${action.payload.entityId})`);
        } else if (action.action === 'reject') {
          toast.info(`已提交驳回审批 (${action.payload.entityId})`);
        } else if (action.action === 'apply_filter') {
          toast.success('已应用推荐筛选条件');
        } else if (action.action === 'adopt_comment') {
          toast.success('已采纳建议审批意见');
        }
        return result;
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ai-card-action', { detail: action }));
      }
      if (action.action === 'approve') {
        toast.success(`已提交同意审批 (${action.payload.entityId})`);
      } else if (action.action === 'reject') {
        toast.info(`已提交驳回审批 (${action.payload.entityId})`);
      } else if (action.action === 'apply_filter') {
        toast.success('已应用推荐筛选条件');
      } else if (action.action === 'adopt_comment') {
        toast.success('已采纳建议审批意见');
      }
    },
    [businessBridge],
  );

  const handleSubmitMcpElicitation = useCallback(
    async (elicitationId: string, response: McpElicitationResponse) => {
      await respondMcpElicitation(elicitationId, response);
      toast.success(response.action === 'accept' ? '已提交 MCP 补充参数' : '已取消 MCP 参数请求');
    },
    [],
  );

  const handleRefreshMcpOAuth = useCallback(
    async (serverKey: string, token: string, pendingRequestId?: string) => {
      await oauthRefreshMcpServer(serverKey, token, pendingRequestId);
      toast.success(`MCP 服务 (${serverKey}) 凭据已刷新并重连`);
    },
    [],
  );

  const handleDeleteSession = useCallback(
    async (id: string) => {
      try {
        await deleteAiSession(id);
        setSessions((prev) => prev.filter((s) => s.id !== id));
        if (currentSessionId === id) {
          setCurrentSessionId('');
        }
      } catch (e: any) {
        toast.error(e?.message || '删除会话失败');
      }
    },
    [currentSessionId],
  );

  const handleSendMessage = useCallback(
    async (prompt: string, attachments?: ChatAttachmentPayload[]) => {
      clearError();
      if (!currentSessionId) {
        const capturedAccountId = account?.id;
        const capturedTenantId = currentTenant?.id;
        const capturedVersion = fetchVersionRef.current;

        try {
          const newSession = await createAiSession({
            title: prompt.slice(0, 30) || '新对话',
          });
          if (
            capturedVersion !== fetchVersionRef.current ||
            capturedAccountId !== account?.id ||
            capturedTenantId !== currentTenant?.id
          ) {
            return;
          }
          if (newSession?.id) {
            if (Object.keys(skillOverrides).length > 0) {
              await updateSessionSkillOverrides(newSession.id, skillOverrides).catch(() => {});
            }
            pendingPromptRef.current = {
              prompt,
              attachments,
              sessionId: newSession.id,
              accountId: capturedAccountId,
              tenantId: capturedTenantId,
              version: capturedVersion,
            };
            setSessions((prev) => [newSession, ...prev]);
            setCurrentSessionId(newSession.id);

            void autoTitleAiSession(newSession.id, prompt)
              .then((res) => {
                if (res?.title) {
                  setSessions((prev) =>
                    prev.map((s) => (s.id === newSession.id ? { ...s, title: res.title } : s)),
                  );
                }
              })
              .catch(() => {});
          }
        } catch (e: any) {
          if (
            capturedVersion !== fetchVersionRef.current ||
            capturedAccountId !== account?.id ||
            capturedTenantId !== currentTenant?.id
          ) {
            return;
          }
          toast.error(e?.message || '创建会话失败');
        }
        return;
      }

      const activeSess = sessions.find((s) => s.id === currentSessionId);
      if (activeSess && isSessionArchived(activeSess)) {
        const nextSessions = sessionsRef.current.map((s) =>
          s.id === currentSessionId ? { ...s, isArchived: false, status: 'active' } : s,
        );
        sessionsRef.current = nextSessions;
        setSessions(nextSessions);
        void archiveAiSession(currentSessionId, false).catch(() => {});
      }
      if (activeSess && (activeSess.title === '新对话' || !activeSess.title)) {
        void autoTitleAiSession(currentSessionId, prompt)
          .then((res) => {
            if (res?.title) {
              setSessions((prev) =>
                prev.map((s) => (s.id === currentSessionId ? { ...s, title: res.title } : s)),
              );
            }
          })
          .catch(() => {});
      }

      await sendMessage(prompt, {
        body: {
          sessionId: currentSessionId,
          threadId: currentSessionId,
          modelId: selectedModelId === 'deepseek-chat' && enableDeepThinking ? 'deepseek-reasoner' : selectedModelId,
          system: dynamicSystemPrompt,
          viewport: effectiveViewport,
          ...(enableKnowledgeBase ? { knowledgeBase: { enabled: true } } : {}),
          ...(Object.keys(skillOverrides).length > 0 ? { skillOverrides } : {}),
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
        },
      });
    },
    [
      clearError,
      sendMessage,
      currentSessionId,
      sessions,
      account?.id,
      currentTenant?.id,
      enableDeepThinking,
      reasoningEffort,
      supportedReasoningEfforts,
      defaultReasoningEffort,
      availableModels,
      selectedModelId,
      setSelectedModelId,
      enableKnowledgeBase,
      skillOverrides,
      dynamicSystemPrompt,
      effectiveViewport,
    ],
  );

  const pendingRegenerateRef = useRef<{
    targetMessageId: string;
    disableWriteTools: boolean;
    previousRevisions: any[];
  } | null>(null);

  const handleRegenerateMessage = useCallback(
    async ({ messageId, disableWriteTools }: { messageId: string; disableWriteTools: boolean }) => {
      if (!currentSessionId) return;
      clearError();
      const targetIdx = messages.findIndex((m) => m.id === messageId);
      if (targetIdx < 0) return;
      const targetMsg = messages[targetIdx] as any;
      let userIdx = -1;
      for (let i = targetIdx - 1; i >= 0; i--) {
        if (messages[i]?.role === 'user') {
          userIdx = i;
          break;
        }
      }
      if (userIdx < 0) return;
      const userPrompt = messages[userIdx]?.content || '';
      if (!userPrompt) return;

      const existingRevs =
        Array.isArray(targetMsg.revisions) && targetMsg.revisions.length > 0
          ? targetMsg.revisions
          : [
              {
                id: targetMsg.id,
                content: targetMsg.content || '',
                createdAt: targetMsg.createdAt
                  ? String(targetMsg.createdAt)
                  : new Date().toISOString(),
                disableWriteTools: false,
              },
            ];

      pendingRegenerateRef.current = {
        targetMessageId: messageId,
        disableWriteTools,
        previousRevisions: existingRevs,
      };

      await sendMessage(userPrompt, {
        baseMessages: messages.slice(0, userIdx),
        body: {
          sessionId: currentSessionId,
          threadId: currentSessionId,
          modelId: selectedModelId === 'deepseek-chat' && enableDeepThinking ? 'deepseek-reasoner' : selectedModelId,
          system: dynamicSystemPrompt,
          viewport: effectiveViewport,
          ...(enableKnowledgeBase ? { knowledgeBase: { enabled: true } } : {}),
          ...(Object.keys(skillOverrides).length > 0 ? { skillOverrides } : {}),
          regenerate: {
            targetMessageId: messageId,
            disableWriteTools,
          },
        },
      });
    },
    [
      clearError,
      currentSessionId,
      messages,
      sendMessage,
      enableDeepThinking,
      dynamicSystemPrompt,
      effectiveViewport,
      enableKnowledgeBase,
      skillOverrides,
    ],
  );

  useEffect(() => {
    const pending = pendingRegenerateRef.current;
    if (!pending || isLoading) return;
    const lastIdx = messages.length - 1;
    const lastMsg = lastIdx >= 0 ? (messages[lastIdx] as any) : null;
    if (!lastMsg || lastMsg.role !== 'assistant') return;
    pendingRegenerateRef.current = null;
    const newRev = {
      id: `${lastMsg.id}_rev_${pending.previousRevisions.length}`,
      content: lastMsg.content || '',
      createdAt: new Date().toISOString(),
      disableWriteTools: pending.disableWriteTools,
    };
    const mergedRevs = [...pending.previousRevisions, newRev];
    setMessages((prev) =>
      prev.map((m, idx) =>
        idx === prev.length - 1
          ? {
              ...m,
              revisions: mergedRevs,
              activeRevisionIndex: mergedRevs.length - 1,
            }
          : m,
      ),
    );
  }, [isLoading, messages, setMessages]);

  const handleSwitchMessageRevision = useCallback(
    (messageId: string, nextIndex: number) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                activeRevisionIndex: nextIndex,
              }
            : m,
        ),
      );
    },
    [setMessages],
  );

  const handleEditResendMessage = useCallback(
    async (messageId: string, newContent: string) => {
      if (!currentSessionId) {
        await handleSendMessage(newContent);
        return;
      }
      clearError();
      const idx = messages.findIndex((m) => m.id === messageId);
      const baseMessages = idx >= 0 ? messages.slice(0, idx) : [];
      await sendMessage(newContent, {
        baseMessages,
        body: {
          sessionId: currentSessionId,
          threadId: currentSessionId,
          modelId: selectedModelId === 'deepseek-chat' && enableDeepThinking ? 'deepseek-reasoner' : selectedModelId,
          system: dynamicSystemPrompt,
          viewport: effectiveViewport,
          ...(enableKnowledgeBase ? { knowledgeBase: { enabled: true } } : {}),
          ...(Object.keys(skillOverrides).length > 0 ? { skillOverrides } : {}),
        },
      });
    },
    [
      currentSessionId,
      handleSendMessage,
      clearError,
      messages,
      sendMessage,
      enableDeepThinking,
      dynamicSystemPrompt,
      effectiveViewport,
      enableKnowledgeBase,
      skillOverrides,
    ],
  );

  const handleForkFromMessage = useCallback(
    async (messageId: string) => {
      if (!currentSessionId) return;
      try {
        const res = await forkAiSession(currentSessionId, { messageId });
        if (res?.newSession?.id) {
          setSessions((prev) => {
            const exists = prev.some((s) => s.id === res.newSession.id);
            return exists ? prev : [res.newSession, ...prev];
          });
          setCurrentSessionId(res.newSession.id);
        }
      } catch (err: any) {
        toast.error(err?.message || '创建分支会话失败');
      }
    },
    [currentSessionId],
  );

  const handleReload = useCallback(() => {
    clearError();
    triggerReload().catch((err) => {
      catchError(err);
    });
  }, [clearError, triggerReload, catchError]);

  const value = useMemo<AiAssistantContextValue>(
    () => ({
      isOpen,
      setIsOpen,
      toggleOpen,
      mode,
      effectiveMode,
      setMode,
      sidebarWidth,
      setSidebarWidth,
      unreadCount,
      locale: aiLocale,
      sessions,
      currentSessionId: effectiveSessionId,
      setCurrentSessionId,
      isSessionSidebarOpen,
      setIsSessionSidebarOpen,
      enableDeepThinking,
      setEnableDeepThinking,
      reasoningEffort,
      setReasoningEffort,
      supportedReasoningEfforts,
      defaultReasoningEffort,
      availableModels,
      selectedModelId,
      setSelectedModelId,
      enableKnowledgeBase,
      setEnableKnowledgeBase,
      skillOverrides,
      setSkillOverrides,
      sanitizedViewport: effectiveViewport,
      messages,
      isLoading,
      chatError,
      isRetryable,
      retryCountdown,
      cancelStage,
      confirmedOperations,
      reconcileRequired,
      handleSendMessage,
      handleRegenerateMessage,
      handleSwitchMessageRevision,
      handleEditResendMessage,
      handleForkFromMessage,
      handleReload,
      stop,
      handleCreateSession,
      handleRenameSession,
      handleTogglePinSession,
      handleArchiveSession,
      handleDeleteSession,
      handleClearSessions,
      handleCardAction,
      handleSubmitMcpElicitation,
      handleRefreshMcpOAuth,
      approveHitlTool,
      rejectHitlTool,
      refreshHitlTicket,
    }),
    [
      isOpen,
      setIsOpen,
      toggleOpen,
      mode,
      effectiveMode,
      setMode,
      sidebarWidth,
      setSidebarWidth,
      unreadCount,
      aiLocale,
      sessions,
      effectiveSessionId,
      isSessionSidebarOpen,
      enableDeepThinking,
      reasoningEffort,
      supportedReasoningEfforts,
      defaultReasoningEffort,
      availableModels,
      selectedModelId,
      setSelectedModelId,
      enableKnowledgeBase,
      skillOverrides,
      effectiveViewport,
      messages,
      isLoading,
      chatError,
      isRetryable,
      retryCountdown,
      cancelStage,
      confirmedOperations,
      reconcileRequired,
      handleSendMessage,
      handleRegenerateMessage,
      handleSwitchMessageRevision,
      handleEditResendMessage,
      handleForkFromMessage,
      handleReload,
      stop,
      handleCreateSession,
      handleRenameSession,
      handleTogglePinSession,
      handleArchiveSession,
      handleDeleteSession,
      handleClearSessions,
      handleCardAction,
      handleSubmitMcpElicitation,
      handleRefreshMcpOAuth,
      approveHitlTool,
      rejectHitlTool,
      refreshHitlTicket,
    ],
  );

  return <AiAssistantContext.Provider value={value}>{children}</AiAssistantContext.Provider>;
}

export function AiAssistantProvider({ children }: { children?: React.ReactNode }) {
  const { current: currentLang } = useLanguageSwitch();
  const aiLocale = mapAdminLangToAiLocale(currentLang);
  const [locationState, setLocationState] = useState(readBrowserLocation);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => setLocationState(readBrowserLocation());
    window.addEventListener('popstate', sync);
    window.addEventListener(ADMIN_NAVIGATE_EVENT, sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener(ADMIN_NAVIGATE_EVENT, sync);
    };
  }, []);

  return (
    <AiI18nProvider locale={aiLocale}>
      <AiViewportProvider location={locationState}>
        <AiBusinessBridgeProvider>
          <AiAssistantRuntime>{children}</AiAssistantRuntime>
        </AiBusinessBridgeProvider>
      </AiViewportProvider>
    </AiI18nProvider>
  );
}
