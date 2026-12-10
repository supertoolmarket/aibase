import { useLayoutEffect, useRef, useMemo } from 'react';
import { PageActionManifest } from '@supertoolmarket/ai-agent-core';
import { useAiViewportContext } from '../context/AiViewportContext';

/**
 * 视口页面动作注册 Hook (80% 界面动作协同驱动核心)
 *
 * 在组件生命周期内声明式挂载 PageAction 清单：
 * 1. 挂载时通过 useLayoutEffect 在 DOM 更新后、Paint 前同步注入 AiViewportContext；
 * 2. 卸载或依赖变更时自动注销（Clean-up）；
 * 3. 内部对 available 与 execute 闭包进行无损代理，确保即使外部组件因状态变更反复重渲染，
 *    底层调用的始终是最新的函数闭包与最新状态，同时避免产生无谓的反注册重注销抖动。
 */
export function useRegisterPageActions(
  actions: PageActionManifest[],
  deps?: React.DependencyList
): void {
  const { registerPageActions, epochId, registrationVersion, rawViewport } = useAiViewportContext();
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const epochIdRef = useRef(epochId);
  epochIdRef.current = epochId;
  const versionRef = useRef(registrationVersion);
  versionRef.current = registrationVersion;

  // 代理包装 available 与 execute，绑定最新闭包引用，消除 React 闭包陈旧
  const proxiedActions = useMemo(() => {
    return actions.map((action) => ({
      ...action,
      available: () => {
        const latest = actionsRef.current.find((a) => a.name === action.name);
        const target = latest ?? action;
        if (typeof target.available === 'function') {
          try {
            return Boolean(target.available());
          } catch {
            return false;
          }
        }
        if (typeof target.available === 'boolean') {
          return target.available;
        }
        return true;
      },
      execute: (args: any, context?: any) => {
        const latest = actionsRef.current.find((a) => a.name === action.name);
        if (latest && typeof latest.execute === 'function') {
          return latest.execute(args, context);
        }
        return action.execute(args, context);
      },
    }));
    // 当显式提供 deps 时按 deps 刷新；未提供时按动作名称签名刷新
  }, deps ?? [actions.map((a) => a?.name || '').join(',')]);

  // 1. 注册/注销动作列表（依赖 proxiedActions 与 registerPageActions）
  useLayoutEffect(() => {
    const unregister = registerPageActions(proxiedActions);
    return unregister;
  }, [proxiedActions, registerPageActions]);

  // 2. 无论因动作注册变更还是因同页 URL/查询参数变异，均派发携带完整位置、代际和有效版本的就绪确认
  useLayoutEffect(() => {
    const curPath = rawViewport?.pathname || '/';
    const curSearch = rawViewport?.search || '';
    window.dispatchEvent(
      new CustomEvent('page-actions-ready', {
        detail: {
          pathname: curPath,
          search: curSearch,
          epochId: epochIdRef.current,
          registrationVersion: versionRef.current,
          count: proxiedActions.length,
          actions: proxiedActions.map((a) => a.name),
        },
      })
    );
  }, [proxiedActions, rawViewport?.pathname, rawViewport?.search]);
}
