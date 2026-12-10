import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  BusinessContextSnapshot,
  BusinessPatchConflict,
  ApplyBusinessPatchResult,
} from '@supertoolmarket/ai-agent-core';

/**
 * 乐观锁版本冲突比对算法
 * 当 baseVersion !== current.version 时，逐字段检测本地当前值与远端拟提交值差异
 */
export function detectVersionConflict(
  current: BusinessContextSnapshot,
  incomingPatch: Record<string, unknown>,
  baseVersion: number,
): ApplyBusinessPatchResult {
  // 1. 版本号完全一致：无冲突，直接应用并递增版本号
  if (baseVersion === current.version) {
    const nextFields = {
      ...current.fields,
      ...incomingPatch,
    };
    return {
      applied: true,
      conflict: false,
      currentVersion: current.version + 1,
      baseVersion,
      conflicts: [],
      nextFields,
    };
  }

  // 2. 版本号不一致（并发冲突）：比对 incomingPatch 中的字段与本地当前字段
  const conflicts: BusinessPatchConflict[] = [];
  for (const [key, incomingVal] of Object.entries(incomingPatch)) {
    const localVal = current.fields[key];
    const isDifferent =
      JSON.stringify(localVal) !== JSON.stringify(incomingVal);
    if (isDifferent) {
      conflicts.push({
        field: key,
        localValue: localVal,
        incomingValue: incomingVal,
      });
    }
  }

  return {
    applied: false,
    conflict: true,
    currentVersion: current.version,
    baseVersion,
    conflicts,
    nextFields: current.fields,
  };
}

export interface BusinessBridgeContextValue {
  /** 当前聚焦的局部业务上下文快照（若无则为 null） */
  activeContext: BusinessContextSnapshot | null;
  /** 注册业务上下文，返回解绑清理函数 */
  registerContext: (
    snapshot: BusinessContextSnapshot,
    handlers?: {
      onApplyPatch?: (patch: Record<string, unknown>, baseVersion: number) => Promise<ApplyBusinessPatchResult | void> | ApplyBusinessPatchResult | void;
      onRefreshLatest?: () => Promise<void> | void;
    },
  ) => () => void;
  /** 手动更新当前上下文中的字段（触发本地版本递增） */
  updateActiveFields: (patch: Record<string, unknown>) => void;
  /** 应用外部（如 AI 生成交互卡片提交）补丁并执行乐观锁校验 */
  applyPatch: (
    incomingPatch: Record<string, unknown>,
    baseVersion: number,
  ) => Promise<ApplyBusinessPatchResult>;
  /** 触发刷新最新数据回调 */
  refreshLatest: () => Promise<void>;
}

type BusinessBridgeActions = Omit<BusinessBridgeContextValue, 'activeContext'>;

const AiBusinessBridgeContext = createContext<BusinessBridgeContextValue | null>(null);
const AiBusinessBridgeActionsContext = createContext<BusinessBridgeActions | null>(null);

export interface AiBusinessBridgeProviderProps {
  children: React.ReactNode;
}

/**
 * 局部业务上下文桥接 Provider
 * 管理全局/视口当前聚焦业务单据或工作台实体的生命周期与并发版本控制
 */
export function AiBusinessBridgeProvider({ children }: AiBusinessBridgeProviderProps) {
  const [activeContext, setActiveContext] = useState<BusinessContextSnapshot | null>(null);
  const activeContextRef = useRef<BusinessContextSnapshot | null>(null);
  activeContextRef.current = activeContext;
  const activeRegistrationTokenRef = useRef<number>(0);

  const activeHandlersRef = useRef<{
    onApplyPatch?: (patch: Record<string, unknown>, baseVersion: number) => Promise<ApplyBusinessPatchResult | void> | ApplyBusinessPatchResult | void;
    onRefreshLatest?: () => Promise<void> | void;
  }>({});

  const registerContext = useCallback(
    (
      snapshot: BusinessContextSnapshot,
      handlers?: {
        onApplyPatch?: (patch: Record<string, unknown>, baseVersion: number) => Promise<ApplyBusinessPatchResult | void> | ApplyBusinessPatchResult | void;
        onRefreshLatest?: () => Promise<void> | void;
      },
    ) => {
      const token = ++activeRegistrationTokenRef.current;
      activeContextRef.current = snapshot;
      setActiveContext(snapshot);
      activeHandlersRef.current = handlers || {};

      return () => {
        if (activeRegistrationTokenRef.current !== token) {
          return;
        }
        activeContextRef.current = null;
        activeHandlersRef.current = {};
        setActiveContext(null);
      };
    },
    [],
  );

  const updateActiveFields = useCallback((patch: Record<string, unknown>) => {
    setActiveContext((prev) => {
      if (!prev) return null;
      const next = {
        ...prev,
        version: prev.version + 1,
        fields: {
          ...prev.fields,
          ...patch,
        },
        updatedAt: new Date().toISOString(),
      };
      activeContextRef.current = next;
      return next;
    });
  }, []);

  const applyPatch = useCallback(
    async (
      incomingPatch: Record<string, unknown>,
      baseVersion: number,
    ): Promise<ApplyBusinessPatchResult> => {
      const current = activeContextRef.current;
      if (!current) {
        return {
          applied: false,
          conflict: true,
          currentVersion: 0,
          baseVersion,
          conflicts: [{ field: 'entity', localValue: null, incomingValue: incomingPatch }],
        };
      }

      // 若挂载组件提供了自定义 onApplyPatch 处理程序
      if (activeHandlersRef.current.onApplyPatch) {
        const customRes = await activeHandlersRef.current.onApplyPatch(incomingPatch, baseVersion);
        if (customRes) return customRes;
      }

      // 执行默认乐观锁冲突检测与状态演进
      const result = detectVersionConflict(current, incomingPatch, baseVersion);
      if (result.applied && result.nextFields) {
        const next: BusinessContextSnapshot = {
          ...current,
          version: result.currentVersion,
          fields: result.nextFields,
          updatedAt: new Date().toISOString(),
        };
        activeContextRef.current = next;
        setActiveContext(next);
      }
      return result;
    },
    [],
  );

  const refreshLatest = useCallback(async () => {
    if (activeHandlersRef.current.onRefreshLatest) {
      await activeHandlersRef.current.onRefreshLatest();
    }
  }, []);

  const actions = useMemo<BusinessBridgeActions>(
    () => ({
      registerContext,
      updateActiveFields,
      applyPatch,
      refreshLatest,
    }),
    [registerContext, updateActiveFields, applyPatch, refreshLatest],
  );

  const value = useMemo<BusinessBridgeContextValue>(
    () => ({
      activeContext,
      ...actions,
    }),
    [activeContext, actions],
  );

  return (
    <AiBusinessBridgeActionsContext.Provider value={actions}>
      <AiBusinessBridgeContext.Provider value={value}>
        {children}
      </AiBusinessBridgeContext.Provider>
    </AiBusinessBridgeActionsContext.Provider>
  );
}

/**
 * 获取当前全局聚焦业务上下文快照 Hook
 */
export function useActiveBusinessContext(): BusinessContextSnapshot | null {
  const ctx = useContext(AiBusinessBridgeContext);
  return ctx?.activeContext ?? null;
}

/**
 * 获取全局业务上下文桥接操作方法 (applyPatch / refreshLatest)
 */
export function useBusinessBridgeContext(): BusinessBridgeContextValue | null {
  return useContext(AiBusinessBridgeContext);
}

/**
 * 业务组件桥接配置项
 */
export interface UseBusinessBridgeOptions {
  /** 实体类型，如 'approval_document' | 'todo_list' */
  entityType: string;
  /** 实体标识，如 'DOC-1024' */
  entityId: string;
  /** 实体展示标题 */
  title?: string;
  /** 当前乐观锁版本号 */
  version: number;
  /** 业务状态 */
  status?: string;
  /** 表单或明细字段 */
  fields: Record<string, unknown>;
  /** 视图筛选条件 */
  filters?: Record<string, unknown>;
  /** 自定义补丁应用逻辑 */
  onApplyPatch?: (patch: Record<string, unknown>, baseVersion: number) => Promise<ApplyBusinessPatchResult | void> | ApplyBusinessPatchResult | void;
  /** 刷新最新数据逻辑 */
  onRefreshLatest?: () => Promise<void> | void;
  /** 是否启用挂载，默认为 true */
  enabled?: boolean;
}

/**
 * 业务页面/单据上下文自动挂载 Hook
 * 组件挂载时自动注册当前业务单据快照，更新时保持同步，卸载时干净清空
 */
export function useBusinessBridge({
  entityType,
  entityId,
  title,
  version,
  status,
  fields,
  filters,
  onApplyPatch,
  onRefreshLatest,
  enabled = true,
}: UseBusinessBridgeOptions) {
  const actions = useContext(AiBusinessBridgeActionsContext);

  const snapshotSignature = JSON.stringify({
    entityType,
    entityId,
    title,
    version,
    status,
    fields,
    filters,
  });

  const snapshot = useMemo<BusinessContextSnapshot>(
    () => ({
      entityType,
      entityId,
      title,
      version,
      status,
      fields,
      filters,
      updatedAt: new Date().toISOString(),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [snapshotSignature],
  );

  const registerContext = actions?.registerContext;
  const handlersRef = useRef({ onApplyPatch, onRefreshLatest });
  handlersRef.current = { onApplyPatch, onRefreshLatest };

  useEffect(() => {
    if (!registerContext || !enabled) return;

    const unregister = registerContext(snapshot, {
      onApplyPatch: (patch, baseVersion) =>
        handlersRef.current.onApplyPatch?.(patch, baseVersion),
      onRefreshLatest: () => handlersRef.current.onRefreshLatest?.(),
    });

    return () => {
      unregister();
    };
  }, [registerContext, enabled, snapshot]);

  return {
    applyPatch: actions?.applyPatch,
    refreshLatest: actions?.refreshLatest,
    updateActiveFields: actions?.updateActiveFields,
  };
}
