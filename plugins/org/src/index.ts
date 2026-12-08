import type {
  AdminBackendPlugin,
  AdminFrontendPlugin,
  ExtensionSaveContext,
  ExtensionLoadContext,
} from '@supertoolmarket/admin-common';
import { OrgModule } from './server/org.module.js';
import { ORG_SCHEMA_SQL } from './server/org.schema.js';
import { orgDashboardExtension, orgFrontendPlugin } from './client/org.client.js';
import type { MemberOrgAffiliationPayload } from './server/member-extension.listener.js';
import { MemberExtensionListener } from './server/member-extension.listener.js';

export * from './server/index.js';
export * from './client/index.js';

export const orgBackendPlugin: AdminBackendPlugin = {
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
        const listener = new MemberExtensionListener(null as any);
        await listener.saveMemberAffiliations(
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
};

export { orgFrontendPlugin };
export const backendPlugin = orgBackendPlugin;
export const frontendPlugin = orgFrontendPlugin;
export default orgBackendPlugin;
