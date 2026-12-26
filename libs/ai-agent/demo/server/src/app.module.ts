import { Inject, Module, OnModuleInit } from '@nestjs/common';
import { createAiSecurityContext, type AiSecurityContextResolver } from '@supertoolmarket/ai-agent-core';
import {
  AiAgentModule,
  AiAgentToolsCoreModule,
  ServerToolRegistry,
  type AiTenantDatabaseExecutor,
} from '@supertoolmarket/ai-agent-nestjs';
import { CalculatorToolProvider } from './tools/calculator.tool';

export const createDemoSecurityResolver = (): AiSecurityContextResolver => (request: unknown) => {
  const req = request as { headers?: Record<string, string | string[] | undefined> } | undefined;
  const rawRole = req?.headers?.['x-demo-role'];
  const role = (Array.isArray(rawRole) ? rawRole[0] : rawRole) || 'superadmin';

  if (role === 'anonymous') {
    return null;
  }

  if (role === 'readonly_ops') {
    return createAiSecurityContext({
      tenantId: 'demo',
      userId: 'demo-ops-1',
      userName: 'Demo Readonly Ops',
      roles: ['readonly_ops'],
      permissions: [
        'ai:assistant:use',
        'ai:provider:view',
        'ai:knowledge:view',
        'ai:intervention:view',
        'ai:audit:view',
        'ai:mcp:view',
        'ai:ops:view',
      ],
      isSuperAdmin: false,
      isPlatformOperator: false,
      metadata: {
        accountId: 'demo-ops-1',
        membershipId: 'demo-ops-1',
      },
    });
  }

  if (role === 'employee') {
    return createAiSecurityContext({
      tenantId: 'demo',
      userId: 'demo-employee-1',
      userName: 'Demo Employee',
      roles: ['employee'],
      permissions: ['ai:assistant:use'],
      isSuperAdmin: false,
      isPlatformOperator: false,
      metadata: {
        accountId: 'demo-employee-1',
        membershipId: 'demo-employee-1',
      },
    });
  }

  return createAiSecurityContext({
    tenantId: 'demo',
    userId: 'demo-user-1',
    userName: 'Demo SuperAdmin',
    roles: ['superadmin'],
    permissions: ['*'],
    isSuperAdmin: true,
    isPlatformOperator: true,
    metadata: {
      accountId: 'demo-user-1',
      membershipId: 'demo-user-1',
    },
  });
};

const demoNoopTenantExecutor: AiTenantDatabaseExecutor = {
  async withTenantContext(_ctx, fn) {
    return fn({
      query: async () => ({ rows: [], rowCount: 0, command: 'SELECT', oid: 0, fields: [] }),
    });
  },
};

@Module({
  imports: [
    AiAgentToolsCoreModule,
    AiAgentModule.forRoot({
      endpoint: 'api/ai-agent/chat',
      enableAdminApi: true,
      persistence: { enabled: false },
      securityResolver: createDemoSecurityResolver(),
      tenantDbExecutor: demoNoopTenantExecutor,
      contextResolver: () => {
        return {
          user: {
            id: 'demo-user-1',
            accountId: 'demo-user-1',
            membershipId: 'demo-user-1',
            name: 'Demo Operator',
            tenantId: 'demo',
            permissions: ['*'],
          },
          tenantId: 'demo',
        };
      },
    }),
  ],
  providers: [CalculatorToolProvider],
  exports: [CalculatorToolProvider],
})
export class AppModule implements OnModuleInit {
  constructor(
    @Inject(ServerToolRegistry)
    private readonly toolRegistry: ServerToolRegistry,
    @Inject(CalculatorToolProvider)
    private readonly calculatorTool: CalculatorToolProvider,
  ) {}

  onModuleInit(): void {
    this.toolRegistry.registerTools([this.calculatorTool.getManifest()]);
  }
}
