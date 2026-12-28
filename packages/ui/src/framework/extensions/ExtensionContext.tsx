import React, { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  ExtensionRegistry,
  defaultExtensionRegistry,
} from './ExtensionRegistry.js';
import type {
  AdminDashboardExtensionConfig,
  AdminCustomProvider,
} from '@supertoolmarket/admin-common';

export interface ExtensionContextValue {
  registry: ExtensionRegistry;
  resourceVersion: number;
  scopeState: { sessionId: string | null; tenantId: string | null; generation: number };
  scopeAligned: boolean;
}

const EXTENSION_CTX_KEY = Symbol.for('__stm_admin_ui_extension_context__');
const ExtensionContext: React.Context<ExtensionContextValue | null> =
  (globalThis as any)[EXTENSION_CTX_KEY] ??
  ((globalThis as any)[EXTENSION_CTX_KEY] = createContext<ExtensionContextValue | null>(null));
const EMPTY_ARRAY: any[] = [];

export interface ExtensionProviderProps {
  registry?: ExtensionRegistry;
  scopeAligned?: boolean;
  children: React.ReactNode;
}

export function ExtensionProvider({
  registry = defaultExtensionRegistry,
  scopeAligned = true,
  children,
}: ExtensionProviderProps) {
  const version = useSyncExternalStore(
    (callback) => registry.subscribe(callback),
    () => registry.getResourceVersion(),
  );

  const value = useMemo<ExtensionContextValue>(() => {
    return {
      registry,
      resourceVersion: version,
      scopeState: registry.getScopeState(),
      scopeAligned,
    };
  }, [registry, version, scopeAligned]);

  useEffect(() => {
    return () => {
      registry.disposeCapabilities('host-unmount');
    };
  }, [registry]);

  return <ExtensionContext.Provider value={value}>{children}</ExtensionContext.Provider>;
}

export function useExtensionRegistry(): ExtensionRegistry {
  const ctx = useContext(ExtensionContext);
  return ctx ? ctx.registry : defaultExtensionRegistry;
}

export function useExtensionNavItems(): NonNullable<AdminDashboardExtensionConfig['navItems']> {
  const ctx = useContext(ExtensionContext);
  const registry = ctx ? ctx.registry : defaultExtensionRegistry;
  const version = ctx ? ctx.resourceVersion : registry.getResourceVersion();
  const scopeAligned = ctx ? ctx.scopeAligned : true;

  return useMemo(() => (scopeAligned ? registry.getNavItems() : EMPTY_ARRAY), [registry, version, scopeAligned]);
}

export function useExtensionRoutes(): NonNullable<AdminDashboardExtensionConfig['routes']> {
  const ctx = useContext(ExtensionContext);
  const registry = ctx ? ctx.registry : defaultExtensionRegistry;
  const version = ctx ? ctx.resourceVersion : registry.getResourceVersion();
  const scopeAligned = ctx ? ctx.scopeAligned : true;

  return useMemo(() => (scopeAligned ? registry.getRoutes() : EMPTY_ARRAY), [registry, version, scopeAligned]);
}

export function useActionBarItems(
  pageId: string,
): Array<NonNullable<AdminDashboardExtensionConfig['actionBarItems']>[number] & { [key: string]: any }> {
  const ctx = useContext(ExtensionContext);
  const registry = ctx ? ctx.registry : defaultExtensionRegistry;
  const version = ctx ? ctx.resourceVersion : registry.getResourceVersion();
  const scopeAligned = ctx ? ctx.scopeAligned : true;

  return useMemo(() => (scopeAligned ? registry.getActionBarItems(pageId) : EMPTY_ARRAY), [registry, version, pageId, scopeAligned]);
}

export function usePageBlocks(
  pageId: string,
): Array<NonNullable<AdminDashboardExtensionConfig['pageBlocks']>[number] & { [key: string]: any }> {
  const ctx = useContext(ExtensionContext);
  const registry = ctx ? ctx.registry : defaultExtensionRegistry;
  const version = ctx ? ctx.resourceVersion : registry.getResourceVersion();
  const scopeAligned = ctx ? ctx.scopeAligned : true;

  return useMemo(() => (scopeAligned ? registry.getPageBlocks(pageId) : EMPTY_ARRAY), [registry, version, pageId, scopeAligned]);
}

export function useExtensionDataTableColumns(
  pageId: string,
): any[] {
  const ctx = useContext(ExtensionContext);
  const registry = ctx ? ctx.registry : defaultExtensionRegistry;
  const version = ctx ? ctx.resourceVersion : registry.getResourceVersion();
  const scopeAligned = ctx ? ctx.scopeAligned : true;

  return useMemo(() => (scopeAligned ? registry.getDataTableColumns(pageId) : EMPTY_ARRAY), [registry, version, pageId, scopeAligned]);
}

export function useCustomProviders(location: 'app' | 'layout'): AdminCustomProvider[] {
  const ctx = useContext(ExtensionContext);
  const registry = ctx ? ctx.registry : defaultExtensionRegistry;
  const version = ctx ? ctx.resourceVersion : registry.getResourceVersion();
  const scopeAligned = ctx ? ctx.scopeAligned : true;

  return useMemo(() => (scopeAligned ? registry.getProviders(location) : EMPTY_ARRAY), [registry, version, location, scopeAligned]);
}

export function useExtensionHeaderItems(): Array<any> {
  const ctx = useContext(ExtensionContext);
  const registry = ctx ? ctx.registry : defaultExtensionRegistry;
  const version = ctx ? ctx.resourceVersion : registry.getResourceVersion();
  const scopeAligned = ctx ? ctx.scopeAligned : true;

  return useMemo(() => (scopeAligned ? registry.getHeaderItems() : EMPTY_ARRAY), [registry, version, scopeAligned]);
}

export function useExtensionSidePanels(side: 'right' = 'right'): Array<any> {
  const ctx = useContext(ExtensionContext);
  const registry = ctx ? ctx.registry : defaultExtensionRegistry;
  const version = ctx ? ctx.resourceVersion : registry.getResourceVersion();
  const scopeAligned = ctx ? ctx.scopeAligned : true;

  return useMemo(() => (scopeAligned ? registry.getSidePanels(side) : EMPTY_ARRAY), [registry, version, side, scopeAligned]);
}

export function useExtensionFormFields(entityType: string): Array<any> {
  const ctx = useContext(ExtensionContext);
  const registry = ctx ? ctx.registry : defaultExtensionRegistry;
  const version = ctx ? ctx.resourceVersion : registry.getResourceVersion();
  const scopeAligned = ctx ? ctx.scopeAligned : true;

  return useMemo(() => (scopeAligned ? registry.getFormFields(entityType) : EMPTY_ARRAY), [registry, version, entityType, scopeAligned]);
}

export function useExtensionAiToolCardRenderers(): NonNullable<AdminDashboardExtensionConfig['aiToolCardRenderers']> {
  const ctx = useContext(ExtensionContext);
  const registry = ctx ? ctx.registry : defaultExtensionRegistry;
  const version = ctx ? ctx.resourceVersion : registry.getResourceVersion();
  const scopeAligned = ctx ? ctx.scopeAligned : true;

  return useMemo(
    () => (scopeAligned ? registry.getAiToolCardRenderers() : EMPTY_ARRAY),
    [registry, version, scopeAligned],
  );
}

export function useExtensionCapability<T = any>(id: string): T | undefined {
  const ctx = useContext(ExtensionContext);
  const registry = ctx ? ctx.registry : defaultExtensionRegistry;
  const version = ctx ? ctx.resourceVersion : registry.getResourceVersion();
  const scope = ctx ? ctx.scopeState : registry.getScopeState();
  const scopeAligned = ctx ? ctx.scopeAligned : true;

  return useMemo(
    () => (scopeAligned ? registry.getCapability<T>(id) : undefined),
    [registry, version, scope.sessionId, scope.tenantId, scope.generation, id, scopeAligned],
  );
}
