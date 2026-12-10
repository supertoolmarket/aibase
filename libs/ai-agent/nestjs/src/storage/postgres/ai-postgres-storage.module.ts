import {
  DynamicModule,
  Global,
  Inject,
  Module,
  OnApplicationShutdown,
  Optional,
  Provider,
} from '@nestjs/common';
import {
  AI_AUDIT_PROVIDER_TOKEN,
  AI_CUSTOM_SKILL_PROVIDER_TOKEN,
  AI_EMBEDDING_PROVIDER_TOKEN,
  AI_FALLBACK_PROVIDER_TOKEN,
  AI_FEEDBACK_PROVIDER_TOKEN,
  AI_KNOWLEDGE_PROVIDER_TOKEN,
  AI_LEDGER_STORAGE_PROVIDER_TOKEN,
  AI_MCP_CONFIG_PROVIDER_TOKEN,
  AI_MEMORY_PROVIDER_TOKEN,
  AI_MEMORY_GOVERNANCE_PROVIDER_TOKEN,
  AI_OPS_TRACE_PROVIDER_TOKEN,
  AI_PROVIDER_CONFIG_RESOLVER_TOKEN,
  AI_QUOTA_PROVIDER_TOKEN,
  AI_SESSION_FORK_PROVIDER_TOKEN,
  AI_SESSION_RETENTION_PROVIDER_TOKEN,
  AI_SESSION_SHARE_PROVIDER_TOKEN,
  AI_SKILL_POLICY_PROVIDER_TOKEN,
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  AI_TOOL_MARKETPLACE_PROVIDER_TOKEN,
  STORAGE_PROVIDER_TOKEN,
} from '@supertoolmarket/ai-agent-core';
import pg from 'pg';
import { OpenAiCompatibleEmbeddingService } from '../../knowledge/openai-embedding.service';
import {
  AI_PG_POOL_TOKEN,
  AI_TENANT_DB_EXECUTOR_TOKEN,
  PostgresTenantDbExecutor,
  type AiTenantDatabaseExecutor,
} from './tenant-db-executor';
import { PostgresAiStorageService } from './postgres-ai-storage.service';
import {
  PostgresLedgerStorageAdapter,
  PostgresTaskStorageAdapter,
} from './postgres-task-ledger-storage.service';
import {
  AI_AGENT_SCHEDULER_DATABASE_POOL,
  PostgresAiAuditAdapter,
} from './postgres-ai-audit.service';
import { PostgresAiFallbackAdapter } from './postgres-ai-fallback.service';
import { PostgresAiProviderConfigService } from './postgres-ai-provider-config.service';
import { PostgresAiMemoryAdapter } from './postgres-ai-memory.service';
import { PostgresAiMemoryGovernanceAdapter } from './postgres-ai-memory-governance.service';
import { PostgresAiKnowledgeAdapter } from './postgres-ai-knowledge.service';
import { PostgresAiSkillPolicyAdapter } from './postgres-ai-skill-policy.service';
import { PostgresAiCustomSkillAdapter } from './postgres-ai-custom-skill.service';
import { PostgresAiToolMarketplaceAdapter } from './postgres-ai-tool-marketplace.service';
import {
  PostgresAiFeedbackAdapter,
  PostgresAiOpsTraceAdapter,
} from './postgres-ai-ops.service';
import { PostgresAiMcpConfigAdapter } from './postgres-ai-mcp.service';
import { PostgresAiQuotaAdapter } from './postgres-ai-quota.service';
import { PostgresAiSessionGovernanceAdapter } from './postgres-ai-session-governance.service';

export async function verifySchedulerPoolIsolation(
  pool: pg.Pool,
  appUser: string,
  schedulerUser: string,
): Promise<void> {
  if (appUser === schedulerUser) {
    throw new Error(
      `AI_AUDIT_SECURITY_VIOLATION: 业务连接角色 (${appUser}) 与调度连接角色 (${schedulerUser}) 禁止相同`,
    );
  }
  const client = await pool.connect();
  try {
    const res = await client.query(`
      SELECT r.rolname, r.rolsuper, r.rolbypassrls,
             EXISTS (
               SELECT 1 FROM pg_roles m
               WHERE (m.rolsuper = true OR m.rolbypassrls = true)
                 AND pg_has_role(r.oid, m.oid, 'MEMBER')
                 AND m.oid <> r.oid
             ) AS has_privileged_membership
      FROM pg_roles r
      WHERE r.rolname = current_user
    `);
    const row = res.rows[0];
    if (!row || row.rolsuper || row.rolbypassrls || row.has_privileged_membership) {
      throw new Error(
        `AI_AUDIT_SECURITY_VIOLATION: 调度角色 (${row?.rolname || 'unknown'}) 不得具备特权属性`,
      );
    }
    const inheritCheck = await client.query(
      `SELECT EXISTS (
         SELECT 1 FROM pg_roles a
         WHERE a.rolname = $1 AND pg_has_role(current_user, a.oid, 'MEMBER')
       ) AS has_app_membership`,
      [appUser],
    );
    if (inheritCheck.rows[0]?.has_app_membership) {
      throw new Error(
        `AI_AUDIT_SECURITY_VIOLATION: 调度角色 (${row.rolname}) 不得继承业务角色 (${appUser})`,
      );
    }
  } finally {
    client.release();
  }
}

export interface AiPostgresStorageModuleOptions {
  pgPool?: pg.Pool;
  tenantDbExecutor?: AiTenantDatabaseExecutor;
  schedulerPool?: pg.Pool;
}

const ADAPTER_CLASSES = [
  PostgresAiStorageService,
  PostgresTaskStorageAdapter,
  PostgresLedgerStorageAdapter,
  PostgresAiAuditAdapter,
  PostgresAiFallbackAdapter,
  PostgresAiProviderConfigService,
  PostgresAiMemoryAdapter,
  PostgresAiMemoryGovernanceAdapter,
  PostgresAiKnowledgeAdapter,
  PostgresAiSkillPolicyAdapter,
  PostgresAiCustomSkillAdapter,
  PostgresAiToolMarketplaceAdapter,
  PostgresAiOpsTraceAdapter,
  PostgresAiFeedbackAdapter,
  PostgresAiMcpConfigAdapter,
  PostgresAiQuotaAdapter,
  PostgresAiSessionGovernanceAdapter,
  OpenAiCompatibleEmbeddingService,
];

const TOKEN_MAPPINGS: Provider[] = [
  { provide: STORAGE_PROVIDER_TOKEN, useExisting: PostgresAiStorageService },
  { provide: AI_TASK_STORAGE_PROVIDER_TOKEN, useExisting: PostgresTaskStorageAdapter },
  { provide: AI_LEDGER_STORAGE_PROVIDER_TOKEN, useExisting: PostgresLedgerStorageAdapter },
  { provide: AI_AUDIT_PROVIDER_TOKEN, useExisting: PostgresAiAuditAdapter },
  { provide: AI_FALLBACK_PROVIDER_TOKEN, useExisting: PostgresAiFallbackAdapter },
  { provide: AI_PROVIDER_CONFIG_RESOLVER_TOKEN, useExisting: PostgresAiProviderConfigService },
  { provide: AI_MEMORY_PROVIDER_TOKEN, useExisting: PostgresAiMemoryAdapter },
  { provide: AI_MEMORY_GOVERNANCE_PROVIDER_TOKEN, useExisting: PostgresAiMemoryGovernanceAdapter },
  { provide: AI_KNOWLEDGE_PROVIDER_TOKEN, useExisting: PostgresAiKnowledgeAdapter },
  { provide: AI_EMBEDDING_PROVIDER_TOKEN, useExisting: OpenAiCompatibleEmbeddingService },
  { provide: AI_SKILL_POLICY_PROVIDER_TOKEN, useExisting: PostgresAiSkillPolicyAdapter },
  { provide: AI_CUSTOM_SKILL_PROVIDER_TOKEN, useExisting: PostgresAiCustomSkillAdapter },
  { provide: AI_TOOL_MARKETPLACE_PROVIDER_TOKEN, useExisting: PostgresAiToolMarketplaceAdapter },
  { provide: AI_OPS_TRACE_PROVIDER_TOKEN, useExisting: PostgresAiOpsTraceAdapter },
  { provide: AI_FEEDBACK_PROVIDER_TOKEN, useExisting: PostgresAiFeedbackAdapter },
  { provide: AI_MCP_CONFIG_PROVIDER_TOKEN, useExisting: PostgresAiMcpConfigAdapter },
  { provide: AI_QUOTA_PROVIDER_TOKEN, useExisting: PostgresAiQuotaAdapter },
  { provide: AI_SESSION_FORK_PROVIDER_TOKEN, useExisting: PostgresAiSessionGovernanceAdapter },
  { provide: AI_SESSION_SHARE_PROVIDER_TOKEN, useExisting: PostgresAiSessionGovernanceAdapter },
  { provide: AI_SESSION_RETENTION_PROVIDER_TOKEN, useExisting: PostgresAiSessionGovernanceAdapter },
];

const EXPORTED_TOKENS = [
  STORAGE_PROVIDER_TOKEN,
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  AI_LEDGER_STORAGE_PROVIDER_TOKEN,
  AI_AUDIT_PROVIDER_TOKEN,
  AI_FALLBACK_PROVIDER_TOKEN,
  AI_PROVIDER_CONFIG_RESOLVER_TOKEN,
  AI_MEMORY_PROVIDER_TOKEN,
  AI_MEMORY_GOVERNANCE_PROVIDER_TOKEN,
  AI_KNOWLEDGE_PROVIDER_TOKEN,
  AI_EMBEDDING_PROVIDER_TOKEN,
  AI_SKILL_POLICY_PROVIDER_TOKEN,
  AI_CUSTOM_SKILL_PROVIDER_TOKEN,
  AI_TOOL_MARKETPLACE_PROVIDER_TOKEN,
  AI_OPS_TRACE_PROVIDER_TOKEN,
  AI_FEEDBACK_PROVIDER_TOKEN,
  AI_MCP_CONFIG_PROVIDER_TOKEN,
  AI_QUOTA_PROVIDER_TOKEN,
  AI_SESSION_FORK_PROVIDER_TOKEN,
  AI_SESSION_SHARE_PROVIDER_TOKEN,
  AI_SESSION_RETENTION_PROVIDER_TOKEN,
  AI_AGENT_SCHEDULER_DATABASE_POOL,
  ...ADAPTER_CLASSES,
];

function createDefaultSchedulerPoolProvider(): Provider {
  return {
    provide: AI_AGENT_SCHEDULER_DATABASE_POOL,
    useFactory: () => {
      const appUser = process.env.DB_APP_USER || 'admin2_app_user';
      const schedulerUser = process.env.DB_SCHEDULER_USER || 'admin2_scheduler_worker';
      if (appUser === schedulerUser) {
        throw new Error(
          `AI_AUDIT_SECURITY_VIOLATION: 业务连接角色 (${appUser}) 与调度连接角色 (${schedulerUser}) 禁止相同`,
        );
      }
      return new pg.Pool({
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '5432', 10),
        user: schedulerUser,
        password: process.env.DB_SCHEDULER_PASSWORD || 'admin2_scheduler_dev_pw',
        database: process.env.DB_NAME || 'admin2_dev',
        max: 3,
      });
    },
  };
}

@Global()
@Module({
  providers: [
    ...ADAPTER_CLASSES,
    createDefaultSchedulerPoolProvider(),
    ...TOKEN_MAPPINGS,
  ],
  exports: EXPORTED_TOKENS,
})
export class AiPostgresStorageModule implements OnApplicationShutdown {
  constructor(
    @Optional()
    @Inject(AI_AGENT_SCHEDULER_DATABASE_POOL)
    private readonly schedulerPool?: pg.Pool,
  ) {}

  static forRoot(options: AiPostgresStorageModuleOptions = {}): DynamicModule {
    const extraProviders: Provider[] = [];
    const extraExports: Array<string | symbol | Provider> = [];

    if (options.pgPool) {
      extraProviders.push({ provide: AI_PG_POOL_TOKEN, useValue: options.pgPool });
      extraExports.push(AI_PG_POOL_TOKEN);
    }

    if (options.tenantDbExecutor) {
      extraProviders.push({
        provide: AI_TENANT_DB_EXECUTOR_TOKEN,
        useValue: options.tenantDbExecutor,
      });
      extraExports.push(AI_TENANT_DB_EXECUTOR_TOKEN);
    } else if (options.pgPool) {
      extraProviders.push(PostgresTenantDbExecutor);
      extraProviders.push({
        provide: AI_TENANT_DB_EXECUTOR_TOKEN,
        useExisting: PostgresTenantDbExecutor,
      });
      extraExports.push(PostgresTenantDbExecutor, AI_TENANT_DB_EXECUTOR_TOKEN);
    }

    const schedulerProvider: Provider = options.schedulerPool
      ? { provide: AI_AGENT_SCHEDULER_DATABASE_POOL, useValue: options.schedulerPool }
      : createDefaultSchedulerPoolProvider();

    return {
      module: AiPostgresStorageModule,
      global: true,
      providers: [
        ...extraProviders,
        ...ADAPTER_CLASSES,
        schedulerProvider,
        ...TOKEN_MAPPINGS,
      ],
      exports: [...EXPORTED_TOKENS, ...extraExports],
    };
  }

  async onApplicationShutdown() {
    if (this.schedulerPool) {
      await this.schedulerPool.end().catch(() => {});
    }
  }
}

export const AiStorageModule = AiPostgresStorageModule;
