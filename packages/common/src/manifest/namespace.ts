import { BusinessException } from '../exceptions/business.exception.js';
import { AdminPluginManifest } from './types.js';

export class ManifestConflictException extends BusinessException {
  constructor(message: string) {
    super('MANIFEST_CONFLICT', message, 409);
    this.name = 'ManifestConflictException';
  }
}

export class ManifestReservedNamespaceException extends BusinessException {
  constructor(message: string) {
    super('MANIFEST_RESERVED_NAMESPACE', message, 403);
    this.name = 'ManifestReservedNamespaceException';
  }
}

export class ManifestInvalidPermissionCodeException extends BusinessException {
  constructor(message: string) {
    super('MANIFEST_INVALID_PERMISSION_CODE', message, 400);
    this.name = 'ManifestInvalidPermissionCodeException';
  }
}

const PERMISSION_CODE_REGEX = /^[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+$/;

/**
 * 校验权限编码是否符合 ${domain}:${resource}:${action} 规范
 */
export function validatePermissionCodeFormat(code: string): { valid: boolean; reason?: string } {
  if (!code || typeof code !== 'string') {
    return { valid: false, reason: '权限编码不能为空且必须为字符串' };
  }
  const parts = code.split(':');
  if (parts.length !== 3 || parts.some((p) => p.trim() === '')) {
    return { valid: false, reason: `权限编码 [${code}] 不符合 \${domain}:\${resource}:\${action} 命名空间规范` };
  }
  if (!PERMISSION_CODE_REGEX.test(code)) {
    return { valid: false, reason: `权限编码 [${code}] 包含非法字符，仅允许字母、数字、下划线及连字符` };
  }
  return { valid: true };
}

export interface PluginManifestEntry {
  name: string;
  manifest?: AdminPluginManifest;
  /** 显式声明是否为可信微内核内部模块（仅当显式为 true 时拥有 core:* 命名空间注册权，绝不依据插件名称模糊匹配） */
  isCore?: boolean;
}

/**
 * 校验各插件上报清单的编码冲突、内部重复、权限码格式规范与保留命名空间
 */
export function validateManifestConflicts(plugins: PluginManifestEntry[]): void {
  // 1. 预先校验插件名称唯一性与有效性
  const seenPluginNames = new Set<string>();
  for (const plugin of plugins) {
    if (!plugin.name || typeof plugin.name !== 'string' || plugin.name.trim() === '') {
      throw new ManifestConflictException('插件条目名称不能为空且必须为非空字符串');
    }
    if (seenPluginNames.has(plugin.name)) {
      throw new ManifestConflictException(`检测到重复声明的同名插件清单条目: [${plugin.name}]`);
    }
    seenPluginNames.add(plugin.name);
  }

  const globalMenuSources = new Map<string, string>();
  const globalPointSources = new Map<string, string>();

  for (const plugin of plugins) {
    const manifest = plugin.manifest;
    if (!manifest) continue;

    const isTrustedCore = plugin.isCore === true;
    const currentPluginMenus = new Set<string>();
    const currentPluginPoints = new Set<string>();

    // 1. 检查菜单
    if (manifest.menus) {
      for (const menu of manifest.menus) {
        if (!menu.code || typeof menu.code !== 'string') {
          throw new ManifestConflictException(`插件 [${plugin.name}] 包含无有效 code 的菜单项`);
        }

        // 保留命名空间检查：仅可信内核模块（isCore === true）允许注册 core:*
        if (menu.code.startsWith('core:') && !isTrustedCore) {
          throw new ManifestReservedNamespaceException(
            `插件 [${plugin.name}] 试图注册微内核保留命名空间菜单编码: [${menu.code}]`,
          );
        }

        // 单插件内重复检查
        if (currentPluginMenus.has(menu.code)) {
          throw new ManifestConflictException(
            `插件 [${plugin.name}] 内部存在重复声明的菜单编码: [${menu.code}]`,
          );
        }
        currentPluginMenus.add(menu.code);

        // 跨插件冲突检查
        const existingPlugin = globalMenuSources.get(menu.code);
        if (existingPlugin) {
          throw new ManifestConflictException(
            `菜单编码冲突: 插件 [${existingPlugin}] 与插件 [${plugin.name}] 均声明了相同的菜单编码 [${menu.code}]`,
          );
        }
        globalMenuSources.set(menu.code, plugin.name);
      }
    }

    // 2. 检查权限点
    if (manifest.points) {
      for (const point of manifest.points) {
        // 权限码格式强制校验（执行三段命名空间规则，非法或缺失直接抛出异常）
        const formatCheck = validatePermissionCodeFormat(point.code);
        if (!formatCheck.valid) {
          throw new ManifestInvalidPermissionCodeException(
            `插件 [${plugin.name}] 权限点 [${point.code ?? ''}] 格式非法: ${formatCheck.reason}`,
          );
        }

        // 保留命名空间检查：仅可信内核模块（isCore === true）允许注册 core:*
        if (point.code.startsWith('core:') && !isTrustedCore) {
          throw new ManifestReservedNamespaceException(
            `插件 [${plugin.name}] 试图注册微内核保留命名空间权限点编码: [${point.code}]`,
          );
        }

        // 单插件内重复检查
        if (currentPluginPoints.has(point.code)) {
          throw new ManifestConflictException(
            `插件 [${plugin.name}] 内部存在重复声明的权限编码: [${point.code}]`,
          );
        }
        currentPluginPoints.add(point.code);

        // 跨插件冲突检查
        const existingPlugin = globalPointSources.get(point.code);
        if (existingPlugin) {
          throw new ManifestConflictException(
            `权限点编码冲突: 插件 [${existingPlugin}] 与插件 [${plugin.name}] 均声明了相同的权限编码 [${point.code}]`,
          );
        }
        globalPointSources.set(point.code, plugin.name);
      }
    }
  }
}
