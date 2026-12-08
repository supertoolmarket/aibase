import React from 'react';
import type { AdminCustomProvider, ProviderLocation } from '@supertoolmarket/admin-common';

export interface ProviderPipelineProps {
  providers?: AdminCustomProvider[];
  location: ProviderLocation;
  children: React.ReactNode;
}

export function ProviderPipeline({
  providers,
  location,
  children,
}: ProviderPipelineProps) {
  const matched = (providers || []).filter((p) => p.location === location);
  const sorted = [...matched].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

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
