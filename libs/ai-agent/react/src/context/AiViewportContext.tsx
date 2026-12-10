import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useRef,
} from 'react';
import {
  ViewportContextPayload,
  ViewportContextOptions,
  PageActionManifest,
  sanitizeViewportUrl,
  sanitizeViewportMetadata,
} from '@supertoolmarket/ai-agent-core';

export interface LocationLike {
  pathname: string;
  search?: string;
  hash?: string;
  state?: any;
}

export interface AiViewportContextValue {
  /** 当前 Provider 绑定的视口清洗配置选项 */
  options?: ViewportContextOptions;
  /** 当前原始未脱敏视口信息 */
  rawViewport: {
    pathname: string;
    search: string;
    hash: string;
    title: string;
    matchedRoute?: string;
    timestamp: string;
  };
  /** 聚合后的业务元数据 */
  mergedMetadata: Record<string, any>;
  /** 注册业务元数据片段 */
  registerMetadata: (sourceId: string, metadata: Record<string, any>) => void;
  /** 注销业务元数据片段 */
  unregisterMetadata: (sourceId: string) => void;
  /** 获取安全脱敏后的视口上下文 Payload */
  getSanitizedViewport: (options?: ViewportContextOptions) => ViewportContextPayload;
  /** 视口代际版本号 (路由切换或租户变更时自增) */
  epochId: number;
  /** 视口页面动作注册版本流水号 (注册表发生增删时单调递增) */
  registrationVersion: number;
  /** 当前视口中已挂载激活的页面动作清单 */
  activePageActions: PageActionManifest[];
  /** 注册视口页面动作（返回清理注销函数） */
  registerPageActions: (actions: PageActionManifest[]) => () => void;
  /** 显式注销页面动作 */
  unregisterPageActions: (actionNames: string[]) => void;
  /** 手动推进视口代际版本号 */
  bumpEpoch: () => number;
}

export const AiViewportContext = createContext<AiViewportContextValue | null>(null);

export interface AiViewportProviderProps {
  /** 宿主 SPA 路由器传出的当前位置对象 (如 react-router 的 useLocation()) */
  location?: LocationLike;
  /** 当前路由匹配规则/模式（如 /approval/:taskId） */
  matchedRoute?: string;
  /** 页面默认标题覆盖（未传时自动读取 document.title） */
  pageTitle?: string;
  /** 全局视口配置选项 */
  options?: ViewportContextOptions;
  children?: React.ReactNode;
}

export function AiViewportProvider({
  location: externalLocation,
  matchedRoute,
  pageTitle,
  options,
  children,
}: AiViewportProviderProps) {
  // 1. 本地状态维护当前路由信息
  const [internalLocation, setInternalLocation] = useState<LocationLike>(() => ({
    pathname: window.location.pathname,
    search: window.location.search,
    hash: window.location.hash,
  }));

  // 2. 双轨监听：当宿主未传入 externalLocation 时，监听原生 popstate 与 hashchange
  useEffect(() => {
    if (externalLocation) return;

    const handleLocationChange = () => {
      setInternalLocation({
        pathname: window.location.pathname,
        search: window.location.search,
        hash: window.location.hash,
      });
    };

    window.addEventListener('popstate', handleLocationChange);
    window.addEventListener('hashchange', handleLocationChange);

    return () => {
      window.removeEventListener('popstate', handleLocationChange);
      window.removeEventListener('hashchange', handleLocationChange);
    };
  }, [externalLocation]);

  // 当前激活的 location 对象
  const activeLocation = externalLocation || internalLocation;

  // 3. 视口代际版本号 (页面级路由切换或主动清场时自增，同页面内筛选参数变化不推进 epoch)
  const [epochId, setEpochId] = useState<number>(1);
  const lastPathnameRef = useRef(activeLocation.pathname || '/');

  useLayoutEffect(() => {
    const currentPathname = activeLocation.pathname || '/';
    if (currentPathname !== lastPathnameRef.current) {
      lastPathnameRef.current = currentPathname;
      setEpochId((e) => e + 1);
    }
  }, [activeLocation.pathname]);

  // 🌟 Plan 06：位置提交确认 (Location Commit)
  // 当视口 pathname 或 search 发生变化时派发 viewport-location-committed 事件，
  // 将位置提交确认与动作注册变更解耦，支持无动作页面与同页查询参数变更导航
  useLayoutEffect(() => {
    window.dispatchEvent(
      new CustomEvent('viewport-location-committed', {
        detail: {
          pathname: activeLocation.pathname || '/',
          search: activeLocation.search || '',
          epochId,
          registrationVersion: registrationVersionRef.current,
          count: pageActionsMapRef.current.size,
        },
      })
    );
  }, [activeLocation.pathname, activeLocation.search, epochId]);

  const bumpEpoch = useCallback(() => {
    let nextVal = 1;
    setEpochId((e) => {
      nextVal = e + 1;
      return nextVal;
    });
    return nextVal;
  }, []);

  // 4. 视口页面动作注册表与版本流水号 (Page Actions & Registration Version)
  const pageActionsMapRef = useRef<Map<string, PageActionManifest>>(new Map());
  const [pageActionsMap, setPageActionsMap] = useState<Map<string, PageActionManifest>>(new Map());
  const registrationVersionRef = useRef<number>(1);
  const [registrationVersion, setRegistrationVersion] = useState<number>(1);

  const bumpRegistrationVersion = useCallback(() => {
    registrationVersionRef.current += 1;
    setRegistrationVersion(registrationVersionRef.current);
    return registrationVersionRef.current;
  }, []);

  const registerPageActions = useCallback((actions: PageActionManifest[]) => {
    if (!Array.isArray(actions) || actions.length === 0) {
      return () => {};
    }
    const names = actions.filter((a) => a && a.name).map((a) => a.name);
    for (const action of actions) {
      if (action?.name) {
        pageActionsMapRef.current.set(action.name, action);
      }
    }
    setPageActionsMap(new Map(pageActionsMapRef.current));
    bumpRegistrationVersion();

    return () => {
      let changed = false;
      for (const name of names) {
        if (pageActionsMapRef.current.has(name)) {
          pageActionsMapRef.current.delete(name);
          changed = true;
        }
      }
      if (changed) {
        setPageActionsMap(new Map(pageActionsMapRef.current));
        bumpRegistrationVersion();
      }
    };
  }, [bumpRegistrationVersion]);

  const unregisterPageActions = useCallback((actionNames: string[]) => {
    if (!Array.isArray(actionNames) || actionNames.length === 0) return;
    let changed = false;
    for (const name of actionNames) {
      if (pageActionsMapRef.current.has(name)) {
        pageActionsMapRef.current.delete(name);
        changed = true;
      }
    }
    if (changed) {
      setPageActionsMap(new Map(pageActionsMapRef.current));
      bumpRegistrationVersion();
    }
  }, [bumpRegistrationVersion]);

  const activePageActions = useMemo(
    () => Array.from(pageActionsMap.values()),
    [pageActionsMap]
  );

  // 5. 业务元数据注册表
  const [metadataMap, setMetadataMap] = useState<Record<string, Record<string, any>>>({});

  const registerMetadata = useCallback((sourceId: string, metadata: Record<string, any>) => {
    setMetadataMap((prev) => ({
      ...prev,
      [sourceId]: metadata,
    }));
  }, []);

  const unregisterMetadata = useCallback((sourceId: string) => {
    setMetadataMap((prev) => {
      if (!(sourceId in prev)) return prev;
      const next = { ...prev };
      delete next[sourceId];
      return next;
    });
  }, []);

  // 聚合各组件注册的元数据
  const mergedMetadata = useMemo(() => {
    const combined: Record<string, any> = {};
    for (const piece of Object.values(metadataMap)) {
      Object.assign(combined, piece);
    }
    return combined;
  }, [metadataMap]);

  // 页面标题获取
  const currentTitle = pageTitle ?? document.title;

  // 4. 计算脱敏后的 Payload
  const getSanitizedViewport = useCallback(
    (customOptions?: ViewportContextOptions): ViewportContextPayload => {
      const mergedOptions = { ...options, ...customOptions };
      const rawPath = activeLocation.pathname || '/';
      const rawSearch = activeLocation.search || '';
      const rawHash = activeLocation.hash || '';

      const { fullUrl, search: cleanSearch, hash: cleanHash } = sanitizeViewportUrl(
        rawPath,
        rawSearch,
        rawHash,
        mergedOptions
      );

      const cleanMetadata = sanitizeViewportMetadata(mergedMetadata, mergedOptions);
      const currentActions = Array.from(pageActionsMapRef.current.values());

      return {
        pathname: rawPath,
        search: cleanSearch,
        hash: cleanHash,
        fullUrl,
        title: currentTitle,
        matchedRoute,
        metadata: Object.keys(cleanMetadata).length > 0 ? cleanMetadata : undefined,
        pageActions: currentActions.length > 0 ? currentActions : undefined,
        timestamp: new Date().toISOString(),
      };
    },
    [activeLocation, currentTitle, matchedRoute, mergedMetadata, options]
  );

  const contextValue: AiViewportContextValue = useMemo(
    () => ({
      options,
      rawViewport: {
        pathname: activeLocation.pathname,
        search: activeLocation.search || '',
        hash: activeLocation.hash || '',
        title: currentTitle,
        matchedRoute,
        timestamp: new Date().toISOString(),
      },
      mergedMetadata,
      registerMetadata,
      unregisterMetadata,
      getSanitizedViewport,
      epochId,
      registrationVersion,
      get activePageActions() {
        return Array.from(pageActionsMapRef.current.values());
      },
      registerPageActions,
      unregisterPageActions,
      bumpEpoch,
    }),
    [
      options,
      activeLocation,
      currentTitle,
      matchedRoute,
      mergedMetadata,
      registerMetadata,
      unregisterMetadata,
      getSanitizedViewport,
      epochId,
      registrationVersion,
      pageActionsMap,
      registerPageActions,
      unregisterPageActions,
      bumpEpoch,
    ]
  );

  return (
    <AiViewportContext.Provider value={contextValue}>
      {children}
    </AiViewportContext.Provider>
  );
}

export function useAiViewportContext(): AiViewportContextValue {
  const ctx = useContext(AiViewportContext);
  if (!ctx) {
    // 优雅兜底模式：若未在最外层包裹 AiViewportProvider，自动返回安全空对象
    return {
      options: undefined,
      rawViewport: {
        pathname: window.location.pathname,
        search: window.location.search,
        hash: window.location.hash,
        title: document.title,
        timestamp: new Date().toISOString(),
      },
      mergedMetadata: {},
      registerMetadata: () => {},
      unregisterMetadata: () => {},
      getSanitizedViewport: () => ({
        pathname: window.location.pathname,
        search: '',
        hash: '',
        fullUrl: window.location.pathname,
        title: document.title,
        timestamp: new Date().toISOString(),
      }),
      epochId: 1,
      registrationVersion: 1,
      activePageActions: [],
      registerPageActions: () => () => {},
      unregisterPageActions: () => {},
      bumpEpoch: () => 1,
    };
  }
  return ctx;
}
