import { Injectable, Logger } from '@nestjs/common';

export interface PermissionItem {
  code: string;
  name: string;
  description?: string;
  parentCode?: string;
  type?: 'menu' | 'operation' | 'field';
}

export interface PermissionModuleGroup {
  module: string;
  name: string;
  permissions: PermissionItem[];
}

export const BUILT_IN_PERMISSION_MODULES: PermissionModuleGroup[] = [
  {
    module: 'system:members',
    name: '成员管理',
    permissions: [
      { code: 'sys:member:list', name: '查看成员列表' },
      { code: 'sys:user:list', name: '查看用户' },
      { code: 'sys:member:create', name: '新建/邀请成员' },
      { code: 'sys:member:update', name: '更新成员状态' },
      { code: 'sys:member:delete', name: '移除成员' },
      { code: 'sys:role:assign', name: '分配角色' },
      { code: 'field:member:identifier', name: '成员手机号/邮箱字段', type: 'field' },
      { code: 'field:member:name', name: '成员姓名字段', type: 'field' },
      { code: 'field:member:username', name: '登录用户名字段', type: 'field' },
      { code: 'field:member:status', name: '成员状态字段', type: 'field' },
    ],
  },
  {
    module: 'system:menu-layout',
    name: '菜单管理',
    permissions: [
      { code: 'menu:menu-layout', name: '查看菜单布局', type: 'menu' },
      { code: 'op:menu-layout:edit', name: '编辑租户菜单布局', type: 'operation' },
    ],
  },
  {
    module: 'system:roles',
    name: '角色与权限',
    permissions: [
      { code: 'sys:role:list', name: '查看角色列表' },
      { code: 'sys:role:create', name: '新建角色' },
      { code: 'sys:role:update', name: '修改角色' },
      { code: 'sys:role:delete', name: '删除角色' },
      { code: 'sys:role:permission:update', name: '分配角色权限' },
    ],
  },
  {
    module: 'system:settings',
    name: '租户设置',
    permissions: [
      { code: 'sys:config:manage', name: '查看租户配置(只读)' },
      { code: 'sys:tenant:manage', name: '维护租户配置与安全策略(读写)' },
    ],
  },
  {
    module: 'system:sessions',
    name: '会话管理',
    permissions: [
      { code: 'op:session:view', name: '查看在线会话' },
      { code: 'op:session:kick', name: '强制踢出会话' },
    ],
  },
  {
    module: 'workbench',
    name: '工作台',
    permissions: [
      { code: 'workbench:view', name: '访问工作台' },
    ],
  },
  {
    module: 'platform:tenants',
    name: '平台租户管理',
    permissions: [
      { code: 'menu:tenant-mgmt', name: '查看租户列表' },
      { code: 'op:tenant-mgmt:create', name: '新建租户' },
      { code: 'op:tenant-mgmt:edit', name: '编辑租户与合规配置' },
    ],
  },
  {
    module: 'platform:accounts',
    name: '平台账号管理',
    permissions: [
      { code: 'menu:platform-accounts', name: '管理全局账号' },
    ],
  },
  {
    module: 'platform:settings',
    name: '平台设置',
    permissions: [
      { code: 'menu:platform-settings', name: '管理平台全局配置' },
    ],
  },
];

@Injectable()
export class PermissionRegistry {
  private readonly logger = new Logger(PermissionRegistry.name);
  private readonly modules = new Map<string, { name: string; permissions: Map<string, PermissionItem> }>();
  private readonly allCodes = new Set<string>();

  constructor() {
    this.resetToBuiltins();
  }

  /**
   * 重置回内置权限点
   */
  public resetToBuiltins(): void {
    this.modules.clear();
    this.allCodes.clear();

    for (const group of BUILT_IN_PERMISSION_MODULES) {
      const permMap = new Map<string, PermissionItem>();
      for (const p of group.permissions) {
        permMap.set(p.code, { ...p });
        this.allCodes.add(p.code);
      }
      this.modules.set(group.module, {
        name: group.name,
        permissions: permMap,
      });
    }
  }

  /**
   * 注册单个或批量权限点
   */
  public register(
    module: string,
    moduleName: string,
    permissions: PermissionItem[],
  ): void {
    let group = this.modules.get(module);
    if (!group) {
      group = {
        name: moduleName,
        permissions: new Map(),
      };
      this.modules.set(module, group);
    }

    for (const item of permissions) {
      if (this.allCodes.has(item.code)) {
        this.logger.warn(`[PermissionRegistry] Duplicate permission code skipped: "${item.code}" in module "${module}"`);
        continue;
      }
      this.allCodes.add(item.code);
      group.permissions.set(item.code, { ...item });
    }
  }

  /**
   * 注册权限模块声明对象
   */
  public registerModule(decl: { module: string; moduleName: string; permissions: PermissionItem[] }): void {
    this.register(decl.module, decl.moduleName, decl.permissions);
  }

  /**
   * 注销指定模块（插件卸载或测试时调用）
   */
  public unregisterModule(module: string): void {
    const group = this.modules.get(module);
    if (!group) return;
    for (const code of group.permissions.keys()) {
      this.allCodes.delete(code);
    }
    this.modules.delete(module);
  }

  /**
   * 获取完整的权限点树形结构
   * 若 parentCode 找不到父级，具备容错机制平铺挂载在所属 module 下
   */
  public getTree(): PermissionModuleGroup[] {
    const result: PermissionModuleGroup[] = [];

    for (const [moduleKey, group] of this.modules.entries()) {
      const perms = Array.from(group.permissions.values());
      result.push({
        module: moduleKey,
        name: group.name,
        permissions: perms,
      });
    }

    return result;
  }

  /**
   * 检查权限编码是否存在
   */
  public has(code: string): boolean {
    return this.allCodes.has(code);
  }
}

export const defaultPermissionRegistry = new PermissionRegistry();
