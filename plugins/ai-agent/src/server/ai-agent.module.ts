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
import { ApprovalCancellableQueryFacade } from './tools/approval-cancellable-query-facade.js';
import { ApprovalDetailToolProvider } from './tools/approval-detail.tool.js';
import { ApprovalForceTerminateToolProvider } from './tools/approval-force-terminate.tool.js';
import { ApprovalTransferTaskToolProvider } from './tools/approval-transfer-task.tool.js';
import { ProcessListLaunchableToolProvider } from './tools/process-list-launchable.tool.js';
import { ProcessStartFormToolProvider } from './tools/process-start-form.tool.js';
import { ProcessStartToolProvider } from './tools/process-start.tool.js';
import { BpmnToolsRegistrarService } from './tools/bpmn-tools.registrar.js';
import { M28BuiltinToolsRegistrarService } from './tools/m28-builtin-tools.registrar.js';
import { BuiltinSkillsRegistrarService } from './skills/approval-audit.skill.js';
import { TodoOverviewToolProvider } from './tools/todo-overview.tool.js';
import { TodoQueryToolProvider } from './tools/todo-query.tool.js';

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
    ApprovalCancellableQueryFacade,
    TodoOverviewToolProvider,
    TodoQueryToolProvider,
    ApprovalDetailToolProvider,
    ApprovalTransferTaskToolProvider,
    ApprovalForceTerminateToolProvider,
    ProcessListLaunchableToolProvider,
    ProcessStartFormToolProvider,
    ProcessStartToolProvider,
    BpmnToolsRegistrarService,
    M28BuiltinToolsRegistrarService,
    BuiltinSkillsRegistrarService,
  ],
  exports: [
    AiPostgresStorageModule,
    ApprovalCancellableQueryFacade,
    BpmnToolsRegistrarService,
    M28BuiltinToolsRegistrarService,
    BuiltinSkillsRegistrarService,
  ],
})
export class AiAgentPluginModule {
  constructor(
    @Optional() @Inject(BpmnToolsRegistrarService) _bpmnRegistrar?: BpmnToolsRegistrarService,
    @Optional() @Inject(M28BuiltinToolsRegistrarService) _m28Registrar?: M28BuiltinToolsRegistrarService,
    @Optional() @Inject(BuiltinSkillsRegistrarService) _skillsRegistrar?: BuiltinSkillsRegistrarService,
  ) {}
}
