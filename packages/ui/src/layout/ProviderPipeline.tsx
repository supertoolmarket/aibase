import React from 'react';
import type { AdminCustomProvider, ProviderLocation } from '@stm/admin-common';

export interface ProviderPipelineProps {
  providers?: AdminCustomProvider[];
  location: ProviderLocation;
  children: React.ReactNode;
}

/**
 * 通用管道式 Provider 链式包裹组件
 * 规则：
 * 1. 仅筛选符合 location 挂载位置的 Provider；
 * 2. 按照 order 升序排序：数值越小越处于外层，数值越大越处于内层；
 * 3. 链式包裹 children。
 */
export function ProviderPipeline({
  providers,
  location,
  children,
}: ProviderPipelineProps) {
  const matched = (providers || []).filter((p) => p.location === location);
  const sorted = [...matched].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  // reduceRight: 逆序包裹使得排在最前面的组件包裹在最外层
  const wrapped = sorted.reduceRight((acc, provider) => {
    const Component = provider.component;
    return <Component key={provider.id}>{acc}</Component>;
  }, children);

  return <>{wrapped}</>;
}

export interface LayoutProvidersWrapperProps {
  providers?: AdminCustomProvider[];
  tenantKey?: string | null;
  children: React.ReactNode;
}

/**
 * 布局级 Provider 隔离容器：
 * 绑定当前租户唯一标识作为 Key，当跨租户切换时触发彻底卸载与重建。
 */
export function LayoutProvidersWrapper({
  providers,
  tenantKey,
  children,
}: LayoutProvidersWrapperProps) {
  return (
    <div key={tenantKey || '__no_tenant__'} className="flex flex-col flex-1 w-full h-full min-h-0">
      <ProviderPipeline providers={providers || []} location="layout">
        {children}
      </ProviderPipeline>
    </div>
  );
}
