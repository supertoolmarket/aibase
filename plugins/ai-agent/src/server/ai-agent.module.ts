import { Module, Optional, Inject } from '@nestjs/common';
import { JwtAuthGuard, PermissionService } from '@supertoolmarket/admin-core';
import { AiAgentModule, AiPostgresStorageModule } from '@supertoolmarket/ai-agent-nestjs';
import {
  Admin2AiHostBridgeModule,
  Admin2AiTenantContextGuard,
  createAdmin2AiSecurityResolver,
} from './bridge/admin2-ai-host.bridge.js';
import { AiAuditRetentionJobHandler } from './jobs/ai-audit-retention.job.js';
import { AiSessionRetentionJobHandler } from './jobs/ai-session-retention.job.js';
import { AiMemoryGovernanceJobHandler } from './jobs/ai-memory-governance.job.js';
import { PluginAiContributorBridgeService } from './bridge/plugin-ai-contributor.bridge.js';
import { M28BuiltinToolsRegistrarService } from './tools/m28-builtin-tools.registrar.js';

const SUPERADMIN_EXPANDED_OP_CODES = [
  'ai:assistant:use',
  'ai:session:manage',
  'ai:intervention:view',
  'ai:intervention:manage',
  'ai:audit:view',
  'ai:audit:export',
  'ai:audit:manage',
  'ai:provider:view',
  'ai:provider:manage',
  'ai:knowledge:view',
  'ai:knowledge:manage',
  'ai:skill:manage',
  'ai:mcp:view',
  'ai:mcp:manage',
  'ai:ops:view',
  'ai:quota:manage',
] as const;

@Module({
  imports: [
    Admin2AiHostBridgeModule,
    AiPostgresStorageModule,
    AiAgentModule.forRootAsync({
      endpoint: 'ai-agent/chat',
      enableAdminApi: true,
      guards: [JwtAuthGuard, Admin2AiTenantContextGuard],
      inject: [{ token: PermissionService, optional: true }],
      useFactory: (permissionService?: PermissionService) => ({
        securityResolver: createAdmin2AiSecurityResolver(permissionService),
        persistence: {
          enabled: true,
          required: true,
        },
        contextResolver: async (req: any) => {
          const user = req?.user;
          let permissions: string[] = Array.isArray(user?.permissions) ? [...user.permissions] : [];
          let resolvedRoles: any[] = Array.isArray(user?.roles) ? [...user.roles] : [];
          let isSuperAdmin = !user?.platformMaintenance && Boolean(user?.isPlatformOperator || user?.isSuperAdmin);

          if (
            permissions.length === 0 &&
            permissionService &&
            user?.membershipId &&
            user?.tenantId
          ) {
            try {
              const resolved = await permissionService.getMemberPermissions(
                user.membershipId,
                user.tenantId,
              );
              permissions = Array.isArray(resolved?.permissions) ? [...resolved.permissions] : [];
              if (Array.isArray(resolved?.roles)) {
                resolvedRoles = [...resolved.roles];
              }
              if (resolved?.isSuperAdmin) {
                isSuperAdmin = true;
                if (!permissions.includes('*')) {
                  permissions.push('*');
                }
              }
            } catch {
              permissions = [];
            }
          }

          if (user && (isSuperAdmin || permissions.includes('*'))) {
            isSuperAdmin = true;
            const expanded = new Set(permissions);
            for (const code of SUPERADMIN_EXPANDED_OP_CODES) {
              expanded.add(code);
            }
            permissions = Array.from(expanded);
          }

          const roleCodes = resolvedRoles
            .map((r: any) => (typeof r === 'string' ? r : r?.code || r?.name || ''))
            .filter(Boolean);

          return {
            user: user
              ? {
                  ...user,
                  isPlatformOperator: !user.platformMaintenance && Boolean(user.isPlatformOperator),
                  userId: user.membershipId || user.accountId,
                  permissions,
                  roleCodes,
                  isSuperAdmin,
                }
              : undefined,
            tenantId: user?.tenantId,
            permissions,
            roleCodes,
            isSuperAdmin,
          };
        },
      }),
    }),
  ],
  providers: [
    JwtAuthGuard,
    AiAuditRetentionJobHandler,
    AiSessionRetentionJobHandler,
    AiMemoryGovernanceJobHandler,
    PluginAiContributorBridgeService,
    M28BuiltinToolsRegistrarService,
  ],
  exports: [
    AiPostgresStorageModule,
    PluginAiContributorBridgeService,
    M28BuiltinToolsRegistrarService,
  ],
})
export class AiAgentPluginModule {
  constructor(
    @Optional()
    @Inject(PluginAiContributorBridgeService)
    _contributorBridge?: PluginAiContributorBridgeService,
    @Optional()
    @Inject(M28BuiltinToolsRegistrarService)
    _m28Registrar?: M28BuiltinToolsRegistrarService,
  ) {}
}
