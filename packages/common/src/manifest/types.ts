export interface MenuDef {
  code: string;
  name: string;
  i18n_name?: Record<string, string> | null;
  path?: string;
  icon?: string;
  parentCode?: string | null;
  sortOrder?: number;
  groupCode?: string;
  groupLabel?: string;
  visibility?: 'all' | 'platform' | 'singleTenant';
}

export interface PermissionPointDef {
  type: 'menu' | 'operation' | 'field';
  code: string;
  name: string;
  menuCode?: string;
  groupCode?: string;
  description?: string;
  defaultAdmin?: boolean;
}

export interface AdminPluginManifest {
  menus?: MenuDef[];
  points?: PermissionPointDef[];
  defaultRoles?: Record<string, string[]>; // roleCode -> pointCode[]
}

