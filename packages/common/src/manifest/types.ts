export interface MenuDef {
  /** 唯一菜单编码，如 'bpmn:todo', 'org:dept' */
  code: string;
  /** 默认显示名称 */
  name: string;
  /** 多语言名称映射，如 { zh_cn: '工作台', en_us: 'Workbench' } */
  i18n_name?: Record<string, string> | null;
  /** 前端路由路径，如 '/approval/todo' */
  path?: string;
  /** 图标名称 (Lucide 图标名) */
  icon?: string;
  /** 父级菜单编码（挂载到根时为 null 或空） */
  parentCode?: string | null;
  /** 菜单显示排序序号，数值越小越靠前 */
  sortOrder?: number;
  /** 侧边栏分组 key（仅根节点需要），如 workspace / system / platform / bpmn */
  groupCode?: string;
  /** 分组显示标题（仅根节点需要） */
  groupLabel?: string;
  /** 可见性: 'all' (默认) 对所有租户可见, 'platform' 仅平台运营可见, 'singleTenant' 单租户部署时可见 */
  visibility?: 'all' | 'platform' | 'singleTenant';
}

export interface PermissionPointDef {
  /** 权限点类型：'menu' 菜单访问权 | 'operation' 操作按钮权 | 'field' 敏感字段脱敏/读写权 */
  type: 'menu' | 'operation' | 'field';
  /** 唯一权限编码，采用 'domain:resource:action' 规范，如 'bpmn:instance:terminate' */
  code: string;
  /** 权限中文名称，如 '终止流程实例' */
  name: string;
  /** 所属菜单编码（强绑定对应页面，便于树形授权展示） */
  menuCode?: string;
  /** 所属功能分组（可选） */
  groupCode?: string;
  /** 权限描述 */
  description?: string;
  /** 是否默认授权给内置超管角色 (Admin) */
  defaultAdmin?: boolean;
}

export interface AdminPluginManifest {
  /** 插件自包含的前端菜单列表 */
  menus?: MenuDef[];
  /** 插件自包含的操作权限点列表 */
  points?: PermissionPointDef[];
  /** 默认初始化角色分配规则 */
  defaultRoles?: Record<string, string[]>; // roleCode -> pointCode[]
}

