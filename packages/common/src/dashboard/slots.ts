/**
 * 前端插槽扩展声明（自包含通用组件类型定义，零 peer 编译期强阻断）
 */

export type DashboardComponent<P = any> = ((props: P) => any) | (new (props: P) => any);

export type ProviderLocation = 'app' | 'layout';

export interface AdminCustomProvider {
  /** Provider 唯一标识 */
  id: string;
  /** 上下文包裹组件 */
  component: DashboardComponent<{ children?: any }>;
  /** 挂载层级：app（全局基础设施）或 layout（主视口布局扩展） */
  location: ProviderLocation;
  /** 同层嵌套排序权重（升序，数值越小越在外层包裹） */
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
  /** 能力唯一标识（如 'org.identityPicker'） */
  id: string;
  /** 能力工厂：按当前 sessionId + tenantId + generation + signal 创建作用域受控实例 */
  create: (ctx: CapabilityScopeContext) => T;
  /** 可选同步回收钩子：在切租户开始、登出开始、会话失效或宿主卸载时立刻触发 */
  dispose?: (instance: T) => void;
  /** 同 ID 能力优先级权重（升序/越大越优先，默认 0） */
  priority?: number;
}

export interface AdminDashboardExtensionConfig {
  /** 0. 注册上下文提供者（Provider）插槽，支持应用根级 app 与主布局视口级 layout */
  customProviders?: AdminCustomProvider[];

  /** 0.5 跨插件前端能力工厂注册（按作用域按需实例化并在切换/登出时同步回收） */
  capabilities?: ExtensionCapabilityDeclaration[];

  /** 1. 向全局导航菜单追加自定义菜单项 */
  navItems?: Array<{
    code: string;
    label: string;
    path: string;
    icon?: string;
    parentCode?: string;
    order?: number;
    requiresPermission?: string[];
    platformOnly?: boolean;
    i18nKey?: string;
    /** 插件自治多语言菜单标题（优先于 i18nKey 与 label，实现零内核侵入的插件多语言） */
    labelI18n?: Partial<Record<'zh' | 'en' | 'ja', string>>;
    /** 分组默认是否折叠（如开发诊断示例分组可默认收起） */
    defaultCollapsed?: boolean;
    badge?: string;
  }>;

  /** 2. 注册插件独立路由页面 */
  routes?: Array<{
    path: string;
    component: DashboardComponent<any>;
    exact?: boolean;
    requiresPermission?: string[];
    platformOnly?: boolean;
  }>;

  /** 3. 向既有核心页面（如成员列表、用户详情）的操作栏注入按钮 */
  actionBarItems?: Array<{
    pageId: string; // 目标宿主页面标识，如 'member-list', 'role-list', 'approval-todo'
    id: string;
    component: DashboardComponent<{ context: any }>;
    order?: 'before' | 'after' | 'replace';
    targetItemId?: string;
    requiresPermission?: string[];
  }>;

  /** 4. 向详情页卡片流注入自定义内容区块 */
  pageBlocks?: Array<{
    pageId: string; // 目标详情页标识，如 'member-detail', 'role-detail'
    blockId: string;
    component: DashboardComponent<{ context: any }>;
    order?: 'before' | 'after' | 'replace';
    targetBlockId?: string;
    requiresPermission?: string[];
  }>;

  /** 5. 向通用 DataTable 数据表注入自定义渲染列 */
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

  /** 6. 向顶栏 Header 注入自定义状态/操作按钮项 */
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

  /** 6.5 向主工作区边缘停靠区注入通用停靠面板（如右侧 Flex 挤压式助手侧栏） */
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

  /** 7. 向核心业务表单（如成员创建弹窗）注入动态扩展字段 */
  formFields?: Array<{
    entityType: 'member' | string;
    name: string; // 扩展字段名称，对应 extensions[name]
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
}

export function defineAdminExtension(
  config: AdminDashboardExtensionConfig | (() => AdminDashboardExtensionConfig),
): AdminDashboardExtensionConfig {
  return typeof config === 'function' ? config() : config;
}
