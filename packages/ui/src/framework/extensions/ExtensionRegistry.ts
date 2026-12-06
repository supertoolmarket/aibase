import type {
  AdminDashboardExtensionConfig,
  AdminCustomProvider,
  DashboardComponent,
  ExtensionCapabilityDeclaration,
} from '@stm/admin-common';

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

/**
 * 前端插件扩展注册中心（ExtensionRegistry）
 * 支持应用级静态扩展（全局常驻）与租户级动态扩展（会话+租户强绑定、代数屏障拦截在途脏写）
 */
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

  /**
   * 同步回收当前作用域内全部已实例化的前端能力（切租户开始、登出开始、会话失效或宿主卸载时调用）
   */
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

  /**
   * 注册应用根级静态扩展（全局常驻，跨租户通用）
   */
  public registerStaticExtension(ext: AdminDashboardExtensionConfig): void {
    this.staticExtensions.push(ext);
    this.resourceVersion += 1;
    this.notify();
  }

  /**
   * 批量设置静态扩展
   */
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

  /**
   * 获取当前作用域代数快照
   */
  public getScopeState(): ScopedState {
    return {
      sessionId: this.currentSessionId,
      tenantId: this.currentTenantId,
      generation: this.scopeGeneration,
    };
  }

  /**
   * 获取资源版本号（用于通知插槽消费者重新提取资源）
   */
  public getResourceVersion(): number {
    return this.resourceVersion;
  }

  /**
   * 获取当前作用域代数
   */
  public getScopeGeneration(): number {
    return this.scopeGeneration;
  }

  /**
   * 建立认证会话与企业租户作用域
   */
  public setScope(sessionId: string | null, tenantId: string | null): void {
    if (this.currentSessionId === sessionId && this.currentTenantId === tenantId) {
      return;
    }
    this.disposeCapabilities('scope-changed');
    this.currentSessionId = sessionId;
    this.currentTenantId = tenantId;
    this.scopeGeneration += 1;
    this.resourceVersion += 1;
    // 切换作用域时主动注销并清退上一作用域的所有动态扩展
    this.dynamicExtensions = [];
    this.notify();
  }

  /**
   * 立即失效动态作用域（切租户/登出在途中调用，阻断在途脏写、清退动态资源并同步回收全部能力实例）
   */
  public invalidateDynamicScope(): void {
    this.disposeCapabilities('scope-invalidated');
    this.currentTenantId = null;
    this.scopeGeneration += 1;
    this.resourceVersion += 1;
    this.dynamicExtensions = [];
    this.notify();
  }

  /**
   * 创建绑定当前有效作用域的注册闭包（在发起异步扩展加载前捕获）
   */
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

  /**
   * 注册租户级动态扩展（带代数令牌屏障校验）
   * @param ext 扩展配置
   * @param scopeToken 发起异步加载时捕获的作用域代数或完整凭据（必填，防止绕过屏障）
   */
  public registerDynamicExtension(
    ext: AdminDashboardExtensionConfig,
    scopeToken: number | ScopeCredential,
  ): boolean {
    const token = typeof scopeToken === 'number' ? scopeToken : scopeToken.generation;
    const reqSession = typeof scopeToken === 'object' ? scopeToken.sessionId : undefined;
    const reqTenant = typeof scopeToken === 'object' ? scopeToken.tenantId : undefined;

    // 1. 代数令牌校验：若外部传入代数与当前代数不符，表明已发生切租户/登出，拒绝在途脏写入
    if (token !== this.scopeGeneration) {
      console.warn(
        `[ExtensionRegistry] Rejected stale dynamic extension registration. Token: ${token}, CurrentGeneration: ${this.scopeGeneration}`,
      );
      return false;
    }

    // 2. 有效作用域校验：未建立有效会话与租户作用域时严禁写入
    if (!this.currentSessionId || !this.currentTenantId) {
      console.warn(
        `[ExtensionRegistry] Cannot register dynamic extension: active session and tenant scope are required.`,
      );
      return false;
    }

    // 3. 作用域身份校验：若携带了会话与租户凭据，必须与当前完全一致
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

  /**
   * 主动清退所有动态扩展（切租户、登出注销或会话失效时调用）
   */
  public purgeDynamicExtensions(): void {
    this.disposeCapabilities('purge-dynamic-extensions');
    this.scopeGeneration += 1;
    this.resourceVersion += 1;
    this.dynamicExtensions = [];
    this.notify();
  }

  /**
   * 订阅注册中心变更
   */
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

  /**
   * 获取当前全部已激活扩展（静态扩展 + 动态扩展）
   */
  public getAllExtensions(): AdminDashboardExtensionConfig[] {
    return [...this.staticExtensions, ...this.dynamicExtensions];
  }

  /**
   * 结构化提取：所有导航菜单项（navItems）
   */
  public getNavItems(): NonNullable<AdminDashboardExtensionConfig['navItems']> {
    return this.getAllExtensions().flatMap((ext) => ext.navItems || []);
  }

  /**
   * 结构化提取：所有独立路由项（routes，保留原始声明交由 mergeRoutes 裁决与冲突锁死）
   */
  public getRoutes(): NonNullable<AdminDashboardExtensionConfig['routes']> {
    return this.getAllExtensions().flatMap((ext) => ext.routes || []);
  }

  /**
   * 结构化提取：指定插槽的操作栏按钮项（actionBarItems）
   */
  public getActionBarItems(
    pageId: string,
  ): Array<any> {
    return this.getAllExtensions()
      .flatMap((ext: any) => ext.actionBarItems || ext.actionBars || [])
      .filter((bar: any) => bar.pageId === pageId || bar.slotId === pageId);
  }

  /**
   * 结构化提取：指定插槽的页面区块项（pageBlocks）
   */
  public getPageBlocks(
    pageId: string,
  ): Array<any> {
    return this.getAllExtensions()
      .flatMap((ext: any) => ext.pageBlocks || ext.blocks || [])
      .filter((block: any) => block.pageId === pageId || block.slotId === pageId);
  }

  /**
   * 结构化提取：指定页面的表格列扩展项
   */
  public getDataTableColumns(pageId: string): any[] {
    return this.getAllExtensions()
      .flatMap((ext) => ext.dataTables || [])
      .filter((dt) => dt.pageId === pageId)
      .flatMap((dt) => dt.columns || []);
  }

  /**
   * 结构化提取：指定层级的上下文提供者（providers）
   */
  public getProviders(location: 'app' | 'layout'): AdminCustomProvider[] {
    return this.getAllExtensions()
      .flatMap((ext: any) => ext.customProviders || ext.providers || [])
      .filter((p: AdminCustomProvider) => (p.location || 'app') === location);
  }

  /**
   * 结构化提取：全部上下文提供者
   */
  public getCustomProviders(): AdminCustomProvider[] {
    return this.getAllExtensions().flatMap((ext: any) => ext.customProviders || ext.providers || []);
  }

  /**
   * 结构化提取：顶栏 Header 自定义状态与按钮项
   */
  public getHeaderItems(): Array<any> {
    return this.getAllExtensions()
      .flatMap((ext: any) => ext.headerItems || [])
      .sort((a, b) => (a.order || 0) - (b.order || 0));
  }

  /**
   * 结构化提取：主工作区右侧/边缘停靠面板插槽（sidePanels）
   */
  public getSidePanels(side: 'right' = 'right'): Array<any> {
    return this.getAllExtensions()
      .flatMap((ext: any) => ext.sidePanels || [])
      .filter((panel: any) => (panel?.side || 'right') === side)
      .sort((a, b) => (a.order || 0) - (b.order || 0));
  }

  /**
   * 结构化提取：指定实体的表单动态扩展字段
   */
  public getFormFields(entityType: string): Array<any> {
    return this.getAllExtensions()
      .flatMap((ext: any) => ext.formFields || [])
      .filter((field: any) => field.entityType === entityType);
  }

  /**
   * 判定指定 ID 的前端跨插件能力工厂是否已注册
   */
  public hasCapability(id: string): boolean {
    return this.getAllExtensions().some((ext) =>
      (ext.capabilities || []).some((cap) => cap.id === id),
    );
  }

  /**
   * 按当前有效会话/租户/代数作用域解析并缓存前端能力实例。
   * - 未注册能力工厂或无有效租户作用域时返回 undefined；
   * - 切租户/登出/失效时由 disposeCapabilities 同步销毁并清理。
   */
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

/**
 * 默认全局单例注册中心
 */
export const defaultExtensionRegistry = new ExtensionRegistry();
