import type {
  AdminDashboardExtensionConfig,
  AdminCustomProvider,
  DashboardComponent,
  ExtensionCapabilityDeclaration,
} from '@supertoolmarket/admin-common';

export interface ScopedState {
  sessionId: string | null;
  tenantId: string | null;
  generation: number;
}

export interface ScopeCredential {
  sessionId: string;
  tenantId: string;
  generation: number;
}

export type ExtensionListener = (registry: ExtensionRegistry) => void;

export class ExtensionRegistry {
  private staticExtensions: AdminDashboardExtensionConfig[] = [];
  private dynamicExtensions: AdminDashboardExtensionConfig[] = [];
  private listeners: Set<ExtensionListener> = new Set();

  private currentSessionId: string | null = null;
  private currentTenantId: string | null = null;
  private scopeGeneration: number = 0;
  private resourceVersion: number = 0;
  private scopeAbortController: AbortController = new AbortController();
  private activeCapabilities: Map<string, { instance: any; decl: ExtensionCapabilityDeclaration }> = new Map();

  constructor(initialStaticExtensions: AdminDashboardExtensionConfig[] = []) {
    this.staticExtensions = [...initialStaticExtensions];
  }

  public disposeCapabilities(reason: string = 'scope-invalidated'): void {
    try {
      this.scopeAbortController.abort(reason);
    } catch {
      // ignore abort error
    }
    this.scopeAbortController = new AbortController();

    for (const { instance, decl } of this.activeCapabilities.values()) {
      try {
        decl.dispose?.(instance);
      } catch (err) {
        console.error(`[ExtensionRegistry] Capability dispose error (${decl.id}):`, err);
      }
    }
    this.activeCapabilities.clear();
  }

  public registerStaticExtension(ext: AdminDashboardExtensionConfig): void {
    this.staticExtensions.push(ext);
    this.resourceVersion += 1;
    this.notify();
  }

  public setStaticExtensions(exts: AdminDashboardExtensionConfig[]): void {
    if (this.staticExtensions === exts || (this.staticExtensions.length === 0 && exts.length === 0)) {
      return;
    }
    if (this.staticExtensions.length === exts.length && this.staticExtensions.every((e, i) => e === exts[i])) {
      return;
    }
    this.staticExtensions = [...exts];
    this.resourceVersion += 1;
    this.notify();
  }

  public getScopeState(): ScopedState {
    return {
      sessionId: this.currentSessionId,
      tenantId: this.currentTenantId,
      generation: this.scopeGeneration,
    };
  }

  public getResourceVersion(): number {
    return this.resourceVersion;
  }

  public getScopeGeneration(): number {
    return this.scopeGeneration;
  }

  public setScope(sessionId: string | null, tenantId: string | null): void {
    if (this.currentSessionId === sessionId && this.currentTenantId === tenantId) {
      return;
    }
    this.disposeCapabilities('scope-changed');
    this.currentSessionId = sessionId;
    this.currentTenantId = tenantId;
    this.scopeGeneration += 1;
    this.resourceVersion += 1;
    this.dynamicExtensions = [];
    this.notify();
  }

  public invalidateDynamicScope(): void {
    this.disposeCapabilities('scope-invalidated');
    this.currentTenantId = null;
    this.scopeGeneration += 1;
    this.resourceVersion += 1;
    this.dynamicExtensions = [];
    this.notify();
  }

  public createScopedRegistrar(): ((ext: AdminDashboardExtensionConfig) => boolean) | null {
    if (!this.currentSessionId || !this.currentTenantId) {
      return null;
    }
    const cred: ScopeCredential = {
      sessionId: this.currentSessionId,
      tenantId: this.currentTenantId,
      generation: this.scopeGeneration,
    };
    return (ext: AdminDashboardExtensionConfig) => this.registerDynamicExtension(ext, cred);
  }

  public registerDynamicExtension(
    ext: AdminDashboardExtensionConfig,
    scopeToken: number | ScopeCredential,
  ): boolean {
    const token = typeof scopeToken === 'number' ? scopeToken : scopeToken.generation;
    const reqSession = typeof scopeToken === 'object' ? scopeToken.sessionId : undefined;
    const reqTenant = typeof scopeToken === 'object' ? scopeToken.tenantId : undefined;

    if (token !== this.scopeGeneration) {
      console.warn(
        `[ExtensionRegistry] Rejected stale dynamic extension registration. Token: ${token}, CurrentGeneration: ${this.scopeGeneration}`,
      );
      return false;
    }

    if (!this.currentSessionId || !this.currentTenantId) {
      console.warn(
        `[ExtensionRegistry] Cannot register dynamic extension: active session and tenant scope are required.`,
      );
      return false;
    }

    if (reqSession && reqSession !== this.currentSessionId) {
      console.warn(
        `[ExtensionRegistry] Rejected stale dynamic registration: session mismatch (expected ${this.currentSessionId}, got ${reqSession}).`,
      );
      return false;
    }
    if (reqTenant && reqTenant !== this.currentTenantId) {
      console.warn(
        `[ExtensionRegistry] Rejected stale dynamic registration: tenant mismatch (expected ${this.currentTenantId}, got ${reqTenant}).`,
      );
      return false;
    }

    this.dynamicExtensions.push(ext);
    this.resourceVersion += 1;
    this.notify();
    return true;
  }

  public purgeDynamicExtensions(): void {
    this.disposeCapabilities('purge-dynamic-extensions');
    this.scopeGeneration += 1;
    this.resourceVersion += 1;
    this.dynamicExtensions = [];
    this.notify();
  }

  public subscribe(listener: ExtensionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener(this);
      } catch (err) {
        console.error('[ExtensionRegistry] Listener error:', err);
      }
    }
  }

  public getAllExtensions(): AdminDashboardExtensionConfig[] {
    return [...this.staticExtensions, ...this.dynamicExtensions];
  }

  public getNavItems(): NonNullable<AdminDashboardExtensionConfig['navItems']> {
    return this.getAllExtensions().flatMap((ext) => ext.navItems || []);
  }

  public getRoutes(): NonNullable<AdminDashboardExtensionConfig['routes']> {
    return this.getAllExtensions().flatMap((ext) => ext.routes || []);
  }

  public getActionBarItems(
    pageId: string,
  ): Array<any> {
    return this.getAllExtensions()
      .flatMap((ext: any) => ext.actionBarItems || ext.actionBars || [])
      .filter((bar: any) => bar.pageId === pageId || bar.slotId === pageId);
  }

  public getPageBlocks(
    pageId: string,
  ): Array<any> {
    return this.getAllExtensions()
      .flatMap((ext: any) => ext.pageBlocks || ext.blocks || [])
      .filter((block: any) => block.pageId === pageId || block.slotId === pageId);
  }

  public getDataTableColumns(pageId: string): any[] {
    return this.getAllExtensions()
      .flatMap((ext) => ext.dataTables || [])
      .filter((dt) => dt.pageId === pageId)
      .flatMap((dt) => dt.columns || []);
  }

  public getProviders(location: 'app' | 'layout'): AdminCustomProvider[] {
    return this.getAllExtensions()
      .flatMap((ext: any) => ext.customProviders || ext.providers || [])
      .filter((p: AdminCustomProvider) => (p.location || 'app') === location);
  }

  public getCustomProviders(): AdminCustomProvider[] {
    return this.getAllExtensions().flatMap((ext: any) => ext.customProviders || ext.providers || []);
  }

  public getHeaderItems(): Array<any> {
    return this.getAllExtensions()
      .flatMap((ext: any) => ext.headerItems || [])
      .sort((a, b) => (a.order || 0) - (b.order || 0));
  }

  public getSidePanels(side: 'right' = 'right'): Array<any> {
    return this.getAllExtensions()
      .flatMap((ext: any) => ext.sidePanels || [])
      .filter((panel: any) => (panel?.side || 'right') === side)
      .sort((a, b) => (a.order || 0) - (b.order || 0));
  }

  public getFormFields(entityType: string): Array<any> {
    return this.getAllExtensions()
      .flatMap((ext: any) => ext.formFields || [])
      .filter((field: any) => field.entityType === entityType);
  }

  public getAiToolCardRenderers(): NonNullable<AdminDashboardExtensionConfig['aiToolCardRenderers']> {
    return this.getAllExtensions()
      .flatMap((ext) => ext.aiToolCardRenderers || [])
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  }

  public hasCapability(id: string): boolean {
    return this.getAllExtensions().some((ext) =>
      (ext.capabilities || []).some((cap) => cap.id === id),
    );
  }

  public getCapability<T = any>(id: string): T | undefined {
    if (!this.currentSessionId || !this.currentTenantId) {
      return undefined;
    }

    const candidates = this.getAllExtensions()
      .flatMap((ext) => ext.capabilities || [])
      .filter((cap) => cap.id === id)
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

    const decl = candidates[0];
    if (!decl) {
      return undefined;
    }

    const cached = this.activeCapabilities.get(id);
    if (cached && cached.decl === decl) {
      return cached.instance as T;
    }
    if (cached) {
      try {
        cached.decl.dispose?.(cached.instance);
      } catch {
        // ignore dispose error
      }
      this.activeCapabilities.delete(id);
    }

    const instance = decl.create({
      sessionId: this.currentSessionId,
      tenantId: this.currentTenantId,
      generation: this.scopeGeneration,
      signal: this.scopeAbortController.signal,
    });
    this.activeCapabilities.set(id, { instance, decl });
    return instance as T;
  }
}

export const defaultExtensionRegistry = new ExtensionRegistry();
