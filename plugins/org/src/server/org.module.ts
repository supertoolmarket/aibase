import { Module, DynamicModule, Global, type OnModuleInit, type OnModuleDestroy, Optional, Inject } from '@nestjs/common';
import pg from 'pg';
import {
  TenantContextService,
  KernelSpiRegistry,
  PluginExtensionService,
  resolveRestrictedPoolConfig,
} from '@stm/admin-core';
import { type ExtensionSaveContext, type ExtensionLoadContext, ORG_CONTEXT_SPI } from '@stm/admin-common';
import { DepartmentService, UserGroupService } from './org.service.js';
import { OrgRoleService } from './org-role.service.js';
import { RoleMembershipResolver } from './role-membership-resolver.service.js';
import {
  MemberExtensionListener,
  type MemberOrgAffiliationPayload,
} from './member-extension.listener.js';
import { OrgController } from './org.controller.js';
import { ORG_DATABASE_POOL } from './org.constants.js';
import { ORG_SCHEMA_SQL } from './org.schema.js';

export { ORG_DATABASE_POOL } from './org.constants.js';

export interface OrgModuleOptions {
  pool?: pg.Pool;
}

export function createOrgDefaultPool(): pg.Pool {
  return new pg.Pool(resolveRestrictedPoolConfig('app', { max: 10 }));
}

@Global()
@Module({
  imports: [],
  controllers: [OrgController],
  providers: [
    {
      provide: ORG_DATABASE_POOL,
      useFactory: createOrgDefaultPool,
    },
    DepartmentService,
    UserGroupService,
    OrgRoleService,
    RoleMembershipResolver,
    {
      provide: ORG_CONTEXT_SPI,
      useExisting: RoleMembershipResolver,
    },
    MemberExtensionListener,
  ],
  exports: [
    ORG_DATABASE_POOL,
    DepartmentService,
    UserGroupService,
    OrgRoleService,
    RoleMembershipResolver,
    ORG_CONTEXT_SPI,
    MemberExtensionListener,
  ],
})
export class OrgModule implements OnModuleInit, OnModuleDestroy {
  constructor(
    private readonly orgRoleService: OrgRoleService,
    private readonly roleMembershipResolver: RoleMembershipResolver,
    private readonly memberExtensionListener: MemberExtensionListener,
    @Optional() private readonly spiRegistry?: KernelSpiRegistry,
    @Optional() private readonly extensionService?: PluginExtensionService,
  ) {}

  static register(options: OrgModuleOptions = {}): DynamicModule {
    const providers = [];

    if (options.pool) {
      providers.push({
        provide: ORG_DATABASE_POOL,
        useValue: options.pool,
      });
    } else {
      providers.push({
        provide: ORG_DATABASE_POOL,
        useFactory: createOrgDefaultPool,
      });
    }

    return {
      module: OrgModule,
      imports: [],
      providers: [
        ...providers,
        DepartmentService,
        UserGroupService,
        OrgRoleService,
        RoleMembershipResolver,
        {
          provide: ORG_CONTEXT_SPI,
          useExisting: RoleMembershipResolver,
        },
        MemberExtensionListener,
      ],
      exports: [
        ORG_DATABASE_POOL,
        DepartmentService,
        UserGroupService,
        OrgRoleService,
        RoleMembershipResolver,
        ORG_CONTEXT_SPI,
        MemberExtensionListener,
      ],
    };
  }

  onModuleInit() {
    // 将自身实现的 OrgRoleResolverSPI（RBAC 正向继承）与 OrgContextSPI（组织成员/主管展开）登记至容器级 SPI 注册中心
    this.spiRegistry?.registerOrgRoleResolver(this.orgRoleService);
    this.spiRegistry?.registerOrgContext(this.roleMembershipResolver);

    // 实例级绑定扩展监听器，杜绝跨应用进程级单例污染
    this.extensionService?.registerPlugin({
      name: 'org',
      displayName: '组织架构与部门人员',
      version: '0.1.0',
      kind: 'fullstack',
      modules: [OrgModule],
      schemaSql: ORG_SCHEMA_SQL,
      targetSchema: 'public',
      permissions: [
        {
          module: 'org',
          moduleName: '组织架构',
          permissions: [
            { code: 'org:department:view', name: '查看组织架构' },
            { code: 'org:department:manage', name: '管理组织架构' },
            { code: 'org:group:view', name: '查看用户组' },
            { code: 'org:group:manage', name: '管理用户组' },
          ],
        },
      ],
      onSaveEntityExtensions: async (entityType: string, ctx: ExtensionSaveContext) => {
        if (entityType === 'member') {
          const payload = (ctx.data?.org_affiliations ?? (ctx as any).extensions?.org_affiliations) as
            | MemberOrgAffiliationPayload
            | undefined;
          if (payload !== undefined && ctx.store) {
            await this.memberExtensionListener.saveMemberAffiliations(
              ctx.store as any,
              ctx.tenantId,
              ctx.entityId,
              payload,
              ctx.operatorPermissions || [],
              ctx.isSuperAdmin || false,
            );
          }
        }
      },
      onLoadEntityExtensions: async (entityType: string, ctx: ExtensionLoadContext) => {
        if (entityType === 'member' && ctx.store) {
          const rows = await ctx.store.findMany<{
            dept_id: string;
            is_primary: boolean;
            position?: string;
            sort_order?: number;
          }>('admin_member_departments', undefined, { orderBy: 'sort_order ASC' });
          let primaryDeptId: string | null = null;
          const affiliations: any[] = [];
          for (const row of rows) {
            if (row.is_primary) primaryDeptId = row.dept_id;
            affiliations.push({
              deptId: row.dept_id,
              isPrimary: Boolean(row.is_primary),
              position: row.position || undefined,
              sortOrder: row.sort_order ?? 0,
            });
          }
          return {
            org_affiliations: { primaryDeptId, affiliations },
          };
        }
        return {};
      },
    });
  }

  onModuleDestroy() {
    // 模块销毁时按提供者实例归属校验清理自身注册，杜绝跨容器误注销
    this.spiRegistry?.unregisterOrgRoleResolver(this.orgRoleService);
    this.spiRegistry?.unregisterOrgContext(this.roleMembershipResolver);
    this.extensionService?.unregisterPlugin('org');
  }
}
