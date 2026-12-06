import { Injectable } from '@nestjs/common';
import pg from 'pg';
import type { AdminBackendPlugin } from '@stm/admin-common';
import { PluginExtensionStoreImpl } from './plugin-extension-store.js';

@Injectable()
export class PluginExtensionService {
  private readonly plugins: AdminBackendPlugin[] = [];

  public registerPlugin(plugin: AdminBackendPlugin): void {
    // 覆盖已有同名插件，防止重复注册
    const idx = this.plugins.findIndex((p) => p.name === plugin.name);
    if (idx !== -1) {
      this.plugins[idx] = plugin;
    } else {
      this.plugins.push(plugin);
    }
  }

  public unregisterPlugin(pluginName: string): void {
    const idx = this.plugins.findIndex((p) => p.name === pluginName);
    if (idx !== -1) {
      this.plugins.splice(idx, 1);
    }
  }

  public setPlugins(plugins: AdminBackendPlugin[]): void {
    this.plugins.length = 0;
    this.plugins.push(...plugins);
  }

  public getPlugins(): AdminBackendPlugin[] {
    return [...this.plugins];
  }

  public clear(): void {
    this.plugins.length = 0;
  }

  /**
   * 在核心事务内分发实体保存钩子
   * 若任一插件保存失败或抛出异常，整个外层数据库事务原子回滚
   */
  public async dispatchSaveEntityExtensions(
    entityType: string,
    tenantId: string,
    entityId: string,
    extensions: Record<string, any> | undefined,
    client: pg.PoolClient | pg.Pool,
    operatorContext?: { operatorPermissions?: string[]; isSuperAdmin?: boolean },
  ): Promise<void> {
    for (const plugin of this.plugins) {
      if (typeof plugin.onSaveEntityExtensions === 'function') {
        const store = new PluginExtensionStoreImpl({
          pluginName: plugin.name,
          tenantId,
          entityId,
          client,
          targetSchema: plugin.targetSchema,
        });

        // 统一传递扩展上下文
        await (plugin.onSaveEntityExtensions as any)(entityType, {
          tenantId,
          entityId,
          store,
          data: extensions || {},
          extensions: extensions || {},
          operatorPermissions: operatorContext?.operatorPermissions,
          isSuperAdmin: operatorContext?.isSuperAdmin,
        });
      }
    }
  }

  /**
   * 分发实体加载钩子并合并扩展字段
   */
  public async dispatchLoadEntityExtensions(
    entityType: string,
    tenantId: string,
    entityId: string,
    client: pg.PoolClient | pg.Pool,
  ): Promise<Record<string, any>> {
    const merged: Record<string, any> = {};
    for (const plugin of this.plugins) {
      if (typeof plugin.onLoadEntityExtensions === 'function') {
        const store = new PluginExtensionStoreImpl({
          pluginName: plugin.name,
          tenantId,
          entityId,
          client,
          targetSchema: plugin.targetSchema,
        });

        const res = await (plugin.onLoadEntityExtensions as any)(entityType, {
          tenantId,
          entityId,
          store,
        });

        if (res && typeof res === 'object') {
          // 若返回的是 { [entityId]: { ... } } 则提取，否则直接合并
          if (res[entityId] && typeof res[entityId] === 'object') {
            Object.assign(merged, res[entityId]);
          } else {
            Object.assign(merged, res);
          }
        }
      }
    }
    return merged;
  }
}

export const defaultPluginExtensionService = new PluginExtensionService();
