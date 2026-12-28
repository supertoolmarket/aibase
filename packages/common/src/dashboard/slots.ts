
export type DashboardComponent<P = any> = ((props: P) => any) | (new (props: P) => any);

export type ProviderLocation = 'app' | 'layout';

export interface AdminCustomProvider {
  id: string;
  component: DashboardComponent<{ children?: any }>;
  location: ProviderLocation;
  order?: number;
}

export const ORG_IDENTITY_PICKER_CAPABILITY = 'org.identityPicker';

export interface CapabilityScopeContext {
  sessionId: string | null;
  tenantId: string | null;
  generation: number;
  signal: AbortSignal;
}

export interface ExtensionCapabilityDeclaration<T = any> {
  id: string;
  create: (ctx: CapabilityScopeContext) => T;
  dispose?: (instance: T) => void;
  priority?: number;
}

export interface AdminDashboardExtensionConfig {
  customProviders?: AdminCustomProvider[];

  capabilities?: ExtensionCapabilityDeclaration[];

  /** Optional full-page authentication overrides supplied by host or plugin extensions. */
  authPages?: {
    LoginComponent?: DashboardComponent<{ onSuccess?: () => void }>;
    RegisterComponent?: DashboardComponent<{ onSuccess?: () => void | Promise<void> }>;
  };

  navItems?: Array<{
    code: string;
    label: string;
    path: string;
    icon?: string;
    parentCode?: string;
    order?: number;
    requiresPermission?: string[];
    platformOnly?: boolean;
    instanceOperatorOnly?: boolean;
    i18nKey?: string;
    labelI18n?: Partial<Record<'zh' | 'en' | 'ja', string>>;
    defaultCollapsed?: boolean;
    badge?: string;
  }>;

  routes?: Array<{
    path: string;
    component: DashboardComponent<any>;
    exact?: boolean;
    requiresPermission?: string[];
    platformOnly?: boolean;
    instanceOperatorOnly?: boolean;
  }>;

  actionBarItems?: Array<{
    pageId: string;
    id: string;
    component: DashboardComponent<{ context: any }>;
    order?: 'before' | 'after' | 'replace';
    targetItemId?: string;
    requiresPermission?: string[];
  }>;

  pageBlocks?: Array<{
    pageId: string;
    blockId: string;
    component: DashboardComponent<{ context: any }>;
    order?: 'before' | 'after' | 'replace';
    targetBlockId?: string;
    requiresPermission?: string[];
  }>;

  dataTables?: Array<{
    pageId: string;
    columns: Array<{
      id: string;
      header: string;
      component: DashboardComponent<{ row: any }>;
      position?: { targetColumnId: string; order: 'before' | 'after' };
      width?: string | number;
    }>;
  }>;

  headerItems?: Array<{
    id: string;
    component: DashboardComponent<{
      tenantId: string | null;
      account: any;
      member: any;
      signal: AbortSignal;
      generationToken?: number;
    }>;
    order?: number;
    requiresPermission?: string[];
  }>;

  sidePanels?: Array<{
    id: string;
    side?: 'right';
    component: DashboardComponent<{
      tenantId: string | null;
      account: any;
      member: any;
    }>;
    order?: number;
    requiresPermission?: string[];
  }>;

  formFields?: Array<{
    entityType: 'member' | string;
    name: string;
    label: string;
    type?: 'text' | 'select' | 'number';
    required?: boolean;
    defaultValue?: any;
    placeholder?: string;
    options?: Array<{ label: string; value: any }>;
    validate?: (value: any) => string | undefined | Promise<string | undefined>;
    component?: DashboardComponent<{
      value: any;
      onChange: (val: any) => void;
      error?: string;
      disabled?: boolean;
    }>;
  }>;

  /** Optional custom HITL/tool card body renderers keyed by tool name. */
  aiToolCardRenderers?: Array<{
    toolName: string;
    component: DashboardComponent<any>;
    priority?: number;
  }>;
}

export function defineAdminExtension(
  config: AdminDashboardExtensionConfig | (() => AdminDashboardExtensionConfig),
): AdminDashboardExtensionConfig {
  return typeof config === 'function' ? config() : config;
}
