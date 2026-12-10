import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  pgTable,
  varchar,
  text,
  timestamp,
  boolean,
  jsonb,
  integer,
  bigint,
  numeric,
  real,
  doublePrecision,
  primaryKey,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const customTimestamptz = (name: string) =>
  timestamp(name, { mode: 'string', withTimezone: true });

function loadAiAgentSchemaSql(): string {
  const currentDir =
    typeof __dirname !== 'undefined'
      ? __dirname
      : path.dirname(fileURLToPath(import.meta.url));
  return fs.readFileSync(path.join(currentDir, 'schema.sql'), 'utf8');
}

export const AI_AGENT_SCHEMA_SQL: string = loadAiAgentSchemaSql();

export function getStandaloneAiAgentSchemaSql(): string {
  const bootstrapFn = `CREATE OR REPLACE FUNCTION fn_admin2_is_context_authorized()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(NULLIF(current_setting('app.current_tenant_id', true), ''), '') <> '';
$$;
`;

  const stripped = AI_AGENT_SCHEMA_SQL
    .replace(
      /[ \t]*\bCONSTRAINT\s+\w+\s+FOREIGN\s+KEY\s*\([^)]+\)\s+REFERENCES\s+admin_(?:tenants|accounts)\s*\([^)]+\)(?:\s+ON\s+(?:DELETE|UPDATE)\s+(?:CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION))*\s*,?/gi,
      '',
    )
    .replace(
      /\s+REFERENCES\s+admin_(?:tenants|accounts)\s*\([^)]+\)(?:\s+ON\s+(?:DELETE|UPDATE)\s+(?:CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION))*/gi,
      '',
    )
    .replace(/,(\s*\r?\n\s*\);)/g, '$1');

  return `${bootstrapFn}\n${stripped}`;
}

export const AI_AGENT_TABLE_PRIVILEGES: Record<
  string,
  ('SELECT' | 'INSERT' | 'UPDATE' | 'DELETE')[]
> = {
  admin_ai_sessions: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_messages: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_task_runs: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_step_ledgers: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_intervention_tickets: ['SELECT', 'INSERT', 'UPDATE'],
  admin_ai_audit_logs: ['SELECT'],
  admin_ai_audit_epochs: ['SELECT'],
  admin_ai_audit_retention_rules: ['SELECT', 'INSERT', 'UPDATE'],
  admin_ai_model_providers: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_user_memories: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_memory_governance_policies: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_user_memory_settings: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_knowledge_documents: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_knowledge_parent_chunks: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_knowledge_child_chunks: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_skill_policies: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_user_skill_preferences: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_mcp_servers: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_tenant_quotas: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_usage_ledger: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_session_closure: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_session_shares: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_session_retention_policies: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_skills: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_skill_versions: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_tool_plugins: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_traces: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  admin_ai_message_feedback: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
};

export const AI_AGENT_FUNCTION_GRANTS: Record<
  string,
  ('runtime' | 'scheduler' | 'internal')[]
> = {
  fn_admin_ai_audit_append: ['runtime'],
  fn_admin_ai_audit_rollover_epoch: ['runtime', 'scheduler'],
  fn_admin_ai_audit_get_my_rule: ['runtime'],
  fn_admin_ai_audit_cleanup_epoch: ['scheduler'],
  fn_admin_ai_audit_get_active_tenants: ['scheduler'],
  fn_admin_ai_session_governance_search: ['runtime'],
  fn_admin_ai_session_governance_transfer: ['runtime'],
  fn_admin_ai_session_retention_get_active_tenants: ['scheduler'],
  fn_admin_ai_session_retention_sweep: ['runtime', 'scheduler'],
  fn_admin_ai_memory_gov_get_active_tenants: ['scheduler'],
  fn_admin_ai_memory_gov_get_policy: ['runtime', 'scheduler'],
  fn_admin_ai_memory_gov_list_candidates: ['runtime', 'scheduler'],
  fn_admin_ai_memory_gov_archive_batch: ['runtime', 'scheduler'],
  fn_admin_ai_memory_gov_consolidate: ['runtime', 'scheduler'],
};

export function getAiAgentPostInstallSql(roles?: {
  runtimeRole?: string;
  schedulerRole?: string;
}): string {
  const runtimeRole = roles?.runtimeRole || process.env.DB_APP_USER || 'admin2_app_user';
  const schedulerRole = roles?.schedulerRole || process.env.DB_SCHEDULER_USER || 'admin2_scheduler_worker';

  return `
DO $$
DECLARE
  r RECORD;
BEGIN
  IF '${runtimeRole}' = '${schedulerRole}' THEN
    RAISE EXCEPTION 'ROLES_MUST_BE_DISTINCT: 业务运行角色 (%) 与调度角色 (%) 必须分离，禁止使用相同角色', '${runtimeRole}', '${schedulerRole}';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${runtimeRole}') THEN
    RAISE EXCEPTION 'REQUIRED_ROLE_MISSING: 运行角色 % 不存在', '${runtimeRole}';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${schedulerRole}') THEN
    RAISE EXCEPTION 'REQUIRED_ROLE_MISSING: 调度角色 % 不存在', '${schedulerRole}';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('${runtimeRole}', '${schedulerRole}')
      AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'PRIVILEGED_ROLE_FORBIDDEN: 运行角色与调度角色不得具备 rolsuper 或 rolbypassrls 特权';
  END IF;

  IF pg_has_role('${runtimeRole}', '${schedulerRole}', 'MEMBER') THEN
    RAISE EXCEPTION 'ROLE_INHERITANCE_FORBIDDEN: 业务运行角色 (%) 不得继承调度角色 (%)', '${runtimeRole}', '${schedulerRole}';
  END IF;
  IF pg_has_role('${schedulerRole}', '${runtimeRole}', 'MEMBER') THEN
    RAISE EXCEPTION 'ROLE_INHERITANCE_FORBIDDEN: 调度角色 (%) 不得继承业务运行角色 (%)', '${schedulerRole}', '${runtimeRole}';
  END IF;

  -- 确保运行角色对 pgvector 扩展函数具备执行权限（若已安装 vector 扩展）
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND (
        p.probin LIKE '%vector%'
        OR p.proname IN ('cosine_distance', 'l2_distance', 'inner_product', 'l1_distance', 'hamming_distance', 'jaccard_distance')
      )
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', r.sig, '${runtimeRole}');
  END LOOP;

  -- 确保调度角色能读取审计纪元、日志和保留规则表，并通过 SECURITY DEFINER 函数执行超期清理
  EXECUTE format('GRANT SELECT ON admin_ai_audit_logs, admin_ai_audit_epochs, admin_ai_audit_retention_rules TO %I', '${schedulerRole}');

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'admin2_app_user') AND '${runtimeRole}' <> 'admin2_app_user' THEN
    EXECUTE 'GRANT SELECT ON TABLE admin_ai_audit_logs, admin_ai_audit_epochs TO admin2_app_user';
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON TABLE admin_ai_audit_logs, admin_ai_audit_epochs FROM admin2_app_user';
  END IF;

  IF has_function_privilege('${runtimeRole}', 'fn_admin_ai_audit_cleanup_epoch(varchar)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ROLE_PRIVILEGE_LEAK: 业务运行角色 (%) 严禁具备 fn_admin_ai_audit_cleanup_epoch 执行权', '${runtimeRole}';
  END IF;
  IF has_function_privilege('${runtimeRole}', 'fn_admin_ai_audit_get_active_tenants()', 'EXECUTE') THEN
    RAISE EXCEPTION 'ROLE_PRIVILEGE_LEAK: 业务运行角色 (%) 严禁具备 fn_admin_ai_audit_get_active_tenants 执行权', '${runtimeRole}';
  END IF;
END $$;
`;
}

export const aiSessions = pgTable(
  'admin_ai_sessions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id').notNull(),
    accountId: text('account_id').notNull(),
    title: varchar('title', { length: 200 }).default('新对话').notNull(),
    model: varchar('model', { length: 100 }),
    systemPrompt: text('system_prompt'),
    pinned: boolean('pinned').default(false).notNull(),
    status: varchar('status', { length: 20 }).default('active').notNull(),
    isArchived: boolean('is_archived').default(false).notNull(),
    forkedFromId: text('forked_from_id'),
    forkedFromMessageId: text('forked_from_message_id'),
    lastSeq: integer('last_seq').default(0).notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
    skillOverrides: jsonb('skill_overrides').$type<Record<string, boolean>>().default({}).notNull(),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
    creator: text('creator'),
    updater: text('updater'),
  },
  (t) => [
    uniqueIndex('uq_ai_sessions_tenant_id').on(t.tenantId, t.id),
    uniqueIndex('uq_ai_sessions_tenant_user_id').on(t.tenantId, t.userId, t.id),
    index('idx_ai_sessions_lookup').on(t.tenantId, t.userId, t.pinned, t.updatedAt),
    index('idx_ai_sessions_archived').on(t.tenantId, t.userId, t.isArchived, t.updatedAt),
    index('idx_ai_sessions_account_lookup').on(t.tenantId, t.accountId, t.updatedAt),
  ],
);

export const aiMessages = pgTable(
  'admin_ai_messages',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id').notNull(),
    tenantId: text('tenant_id').notNull(),
    role: varchar('role', { length: 20 }).notNull(),
    content: text('content').default('').notNull(),
    parts: jsonb('parts').$type<any[]>().default([]).notNull(),
    stepIndex: integer('step_index').default(0).notNull(),
    seq: integer('seq').default(0).notNull(),
    version: integer('version').default(1).notNull(),
    modelUsage: jsonb('model_usage').$type<Record<string, unknown> | null>().default(null),
    finishReason: varchar('finish_reason', { length: 50 }),
    exitReason: varchar('exit_reason', { length: 50 }),
    isError: boolean('is_error').default(false).notNull(),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
    completedAt: customTimestamptz('completed_at'),
  },
  (t) => [
    uniqueIndex('uq_ai_messages_session_seq').on(t.tenantId, t.sessionId, t.seq),
    index('idx_ai_messages_session_seq').on(t.tenantId, t.sessionId, t.seq),
  ],
);

export const aiTaskRuns = pgTable(
  'admin_ai_task_runs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id').notNull(),
    accountId: text('account_id').notNull(),
    sessionId: text('session_id').notNull(),
    prompt: text('prompt').notNull(),
    status: varchar('status', { length: 30 }).default('running').notNull(),
    streamEpoch: integer('stream_epoch').default(1).notNull(),
    currentStep: integer('current_step').default(0).notNull(),
    maxSteps: integer('max_steps').default(5).notNull(),
    checkpoints: jsonb('checkpoints').$type<any[]>().default([]).notNull(),
    recoveryContext: jsonb('recovery_context').$type<Record<string, unknown>>().default({}),
    cancelRequested: boolean('cancel_requested').default(false).notNull(),
    cancelReason: text('cancel_reason'),
    cancelStage: varchar('cancel_stage', { length: 30 }),
    errorCode: integer('error_code'),
    errorMessage: text('error_message'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
    completedAt: customTimestamptz('completed_at'),
  },
  (t) => [
    uniqueIndex('uq_ai_task_runs_tenant_id').on(t.tenantId, t.id),
    index('idx_ai_task_runs_lookup').on(t.tenantId, t.userId, t.status, t.updatedAt),
    index('idx_ai_task_runs_session').on(t.tenantId, t.sessionId),
  ],
);

export const aiStepLedgers = pgTable(
  'admin_ai_step_ledgers',
  {
    id: text('id').primaryKey(),
    taskRunId: text('task_run_id').notNull(),
    tenantId: text('tenant_id').notNull(),
    stepIndex: integer('step_index').notNull(),
    callIndex: integer('call_index').default(0).notNull(),
    toolName: varchar('tool_name', { length: 100 }).notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 128 }).notNull(),
    writeProtocol: varchar('write_protocol', { length: 40 })
      .default('intra_db_transaction')
      .notNull(),
    isWriteOperation: boolean('is_write_operation').default(false).notNull(),
    callStatus: varchar('call_status', { length: 30 }).default('pending_call').notNull(),
    ownerNodeId: varchar('owner_node_id', { length: 64 }),
    fencingToken: integer('fencing_token').default(1).notNull(),
    leaseExpiresAt: customTimestamptz('lease_expires_at'),
    inputArgs: jsonb('input_args').$type<Record<string, unknown>>().default({}).notNull(),
    outputResult: jsonb('output_result').$type<unknown>().default(null),
    errorInfo: jsonb('error_info').$type<unknown>().default(null),
    startedAt: customTimestamptz('started_at').default(sql`clock_timestamp()`).notNull(),
    completedAt: customTimestamptz('completed_at'),
  },
  (t) => [
    uniqueIndex('uq_ai_step_ledgers_task_idemp').on(t.tenantId, t.taskRunId, t.idempotencyKey),
    index('idx_ai_step_ledgers_task_step').on(t.tenantId, t.taskRunId, t.stepIndex),
    index('idx_ai_step_ledgers_idemp').on(t.idempotencyKey),
  ],
);

export const aiInterventionTickets = pgTable(
  'admin_ai_intervention_tickets',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    taskRunId: text('task_run_id').notNull(),
    sessionId: text('session_id'),
    memberId: text('member_id').notNull(),
    failedStepIndex: integer('failed_step_index').notNull(),
    failedToolName: varchar('failed_tool_name', { length: 100 }),
    errorCode: varchar('error_code', { length: 50 }),
    errorMessage: text('error_message').notNull(),
    completedStepsSummary: jsonb('completed_steps_summary').$type<any[]>().default([]).notNull(),
    completedStepsCount: integer('completed_steps_count').default(0).notNull(),
    recoveryContext: jsonb('recovery_context').$type<Record<string, unknown> | null>(),
    status: varchar('status', { length: 20 }).default('PENDING').notNull(),
    handlerMemberId: text('handler_member_id'),
    resolutionNote: text('resolution_note'),
    handledAt: customTimestamptz('handled_at'),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [
    uniqueIndex('uq_ai_intervention_tenant_task').on(t.tenantId, t.taskRunId),
    index('idx_ai_intervention_status').on(t.tenantId, t.status, t.createdAt),
  ],
);

export const aiAuditEpochs = pgTable(
  'admin_ai_audit_epochs',
  {
    id: varchar('id', { length: 64 }).primaryKey(),
    tenantId: text('tenant_id').notNull(),
    epochStart: customTimestamptz('epoch_start').default(sql`clock_timestamp()`).notNull(),
    genesisHash: varchar('genesis_hash', { length: 64 }).notNull(),
    latestHash: varchar('latest_hash', { length: 64 }).notNull(),
    terminalHash: varchar('terminal_hash', { length: 64 }),
    prevEpochId: varchar('prev_epoch_id', { length: 64 }),
    recordCount: integer('record_count').default(0).notNull(),
    status: varchar('status', { length: 20 }).default('active').notNull(),
    archivedAt: customTimestamptz('archived_at'),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [
    index('idx_ai_audit_epochs_tenant').on(t.tenantId, t.createdAt),
  ],
);

export const aiAuditLogs = pgTable(
  'admin_ai_audit_logs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    epochId: varchar('epoch_id', { length: 64 }).notNull(),
    seqInEpoch: integer('seq_in_epoch').notNull(),
    traceId: text('trace_id').notNull(),
    sessionId: text('session_id'),
    taskRunId: text('task_run_id'),
    actorMemberId: text('actor_member_id'),
    actorAccountId: text('actor_account_id'),
    eventType: varchar('event_type', { length: 64 }).notNull(),
    toolName: varchar('tool_name', { length: 100 }),
    executionMode: varchar('execution_mode', { length: 30 }),
    idempotencyKey: varchar('idempotency_key', { length: 128 }),
    actionTicketNonce: varchar('action_ticket_nonce', { length: 128 }),
    inputSnapshot: jsonb('input_snapshot').$type<unknown>(),
    outputSnapshot: jsonb('output_snapshot').$type<unknown>(),
    outcome: varchar('outcome', { length: 30 }).notNull(),
    errorCode: varchar('error_code', { length: 50 }),
    errorMessage: text('error_message'),
    durationMs: integer('duration_ms'),
    clientIp: varchar('client_ip', { length: 64 }),
    userAgent: text('user_agent'),
    prevHash: varchar('prev_hash', { length: 64 }).notNull(),
    entryHash: varchar('entry_hash', { length: 64 }).notNull(),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [
    uniqueIndex('uq_ai_audit_epoch_seq').on(t.epochId, t.seqInEpoch),
    index('idx_ai_audit_tenant_created').on(t.tenantId, t.createdAt),
    index('idx_ai_audit_task').on(t.tenantId, t.taskRunId),
    index('idx_ai_audit_event').on(t.tenantId, t.eventType, t.outcome),
    index('idx_ai_audit_epoch_seq').on(t.epochId, t.seqInEpoch),
  ],
);

export const aiAuditRetentionRules = pgTable('admin_ai_audit_retention_rules', {
  id: varchar('id', { length: 64 }).primaryKey(),
  tenantId: text('tenant_id'),
  retentionDays: integer('retention_days').default(180).notNull(),
  archiveBeforeDrop: boolean('archive_before_drop').default(true).notNull(),
  updatedBy: text('updated_by'),
  updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
});

export const aiModelProviders = pgTable(
  'admin_ai_model_providers',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    providerId: varchar('provider_id', { length: 64 }).notNull(),
    displayName: varchar('display_name', { length: 120 }).notNull(),
    vendorPreset: varchar('vendor_preset', { length: 40 }).default('deepseek').notNull(),
    driverType: varchar('driver_type', { length: 20 }).default('deepseek').notNull(),
    baseUrl: varchar('base_url', { length: 500 }),
    apiKeyCiphertext: text('api_key_ciphertext').notNull(),
    apiKeyMasked: varchar('api_key_masked', { length: 64 }).notNull(),
    keyVersion: varchar('key_version', { length: 16 }).default('v1').notNull(),
    defaultModelId: varchar('default_model_id', { length: 120 }).notNull(),
    models: jsonb('models').$type<any[]>().default([]).notNull(),
    headers: jsonb('headers').$type<Record<string, string>>().default({}).notNull(),
    organization: varchar('organization', { length: 120 }),
    timeoutMs: integer('timeout_ms').default(60000).notNull(),
    isDefault: boolean('is_default').default(false).notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    lastTestStatus: varchar('last_test_status', { length: 20 }),
    lastTestMessage: text('last_test_message'),
    lastTestedAt: customTimestamptz('last_tested_at'),
    createdBy: text('created_by'),
    updatedBy: text('updated_by'),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [
    uniqueIndex('uq_ai_model_providers_tenant_provider').on(t.tenantId, t.providerId),
    index('idx_ai_model_providers_tenant').on(t.tenantId, t.enabled, t.updatedAt),
  ],
);

export const aiUserMemories = pgTable(
  'admin_ai_user_memories',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    memberId: text('member_id').notNull(),
    category: varchar('category', { length: 32 }).default('preference').notNull(),
    factKey: varchar('fact_key', { length: 128 }).notNull(),
    content: text('content').notNull(),
    confidence: real('confidence').default(0.85).notNull(),
    source: varchar('source', { length: 16 }).default('auto').notNull(),
    sourceSessionId: text('source_session_id'),
    hitCount: integer('hit_count').default(0).notNull(),
    isPinned: boolean('is_pinned').default(false).notNull(),
    lastUsedAt: customTimestamptz('last_used_at'),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [
    uniqueIndex('uq_ai_user_memories_owner_key').on(t.tenantId, t.memberId, t.factKey),
    index('idx_ai_user_memories_owner_rank').on(t.tenantId, t.memberId, t.isPinned, t.updatedAt),
  ],
);

export const aiUserMemorySettings = pgTable(
  'admin_ai_user_memory_settings',
  {
    tenantId: text('tenant_id').notNull(),
    memberId: text('member_id').notNull(),
    memoryEnabled: boolean('memory_enabled').default(true).notNull(),
    autoExtractEnabled: boolean('auto_extract_enabled').default(true).notNull(),
    maxInjectItems: integer('max_inject_items').default(20).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.memberId] })],
);

export const aiKnowledgeDocuments = pgTable(
  'admin_ai_knowledge_documents',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    categoryId: varchar('category_id', { length: 64 }).default('general').notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    fileName: varchar('file_name', { length: 255 }).notNull(),
    mimeType: varchar('mime_type', { length: 120 }),
    version: integer('version').default(1).notNull(),
    status: varchar('status', { length: 20 }).default('active').notNull(),
    contentHash: varchar('content_hash', { length: 64 }).notNull(),
    parentChunkCount: integer('parent_chunk_count').default(0).notNull(),
    childChunkCount: integer('child_chunk_count').default(0).notNull(),
    createdBy: text('created_by'),
    updatedBy: text('updated_by'),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [index('idx_ai_kb_docs_tenant_cat').on(t.tenantId, t.categoryId, t.updatedAt)],
);

export const aiKnowledgeParentChunks = pgTable(
  'admin_ai_knowledge_parent_chunks',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id').notNull(),
    tenantId: text('tenant_id').notNull(),
    categoryId: varchar('category_id', { length: 64 }).default('general').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    sectionTitle: varchar('section_title', { length: 200 }),
    pageNumber: integer('page_number'),
    content: text('content').notNull(),
    tokenCount: integer('token_count').default(0).notNull(),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [uniqueIndex('uq_ai_kb_parent_doc_idx').on(t.documentId, t.chunkIndex)],
);

export const aiKnowledgeChildChunks = pgTable(
  'admin_ai_knowledge_child_chunks',
  {
    id: text('id').primaryKey(),
    parentChunkId: text('parent_chunk_id').notNull(),
    documentId: text('document_id').notNull(),
    tenantId: text('tenant_id').notNull(),
    categoryId: varchar('category_id', { length: 64 }).default('general').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    tokenCount: integer('token_count').default(0).notNull(),
    embeddingJson: jsonb('embedding_json').$type<number[] | null>(),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [index('idx_ai_kb_child_tenant_cat_doc').on(t.tenantId, t.categoryId, t.documentId)],
);

export const aiSkillPolicies = pgTable(
  'admin_ai_skill_policies',
  {
    tenantId: text('tenant_id').notNull(),
    skillId: varchar('skill_id', { length: 64 }).notNull(),
    policy: varchar('policy', { length: 20 }).default('optional').notNull(),
    updatedBy: text('updated_by'),
    updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.skillId] })],
);

export const aiUserSkillPreferences = pgTable(
  'admin_ai_user_skill_preferences',
  {
    tenantId: text('tenant_id').notNull(),
    memberId: text('member_id').notNull(),
    skillId: varchar('skill_id', { length: 64 }).notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.memberId, t.skillId] })],
);

export const aiMcpServers = pgTable(
  'admin_ai_mcp_servers',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    serverKey: varchar('server_key', { length: 64 }).notNull(),
    displayName: varchar('display_name', { length: 120 }).notNull(),
    transportType: varchar('transport_type', { length: 32 }).default('streamable_http').notNull(),
    endpointUrl: text('endpoint_url'),
    command: text('command'),
    argsJson: jsonb('args_json').$type<string[]>().default([]).notNull(),
    headersJson: jsonb('headers_json').$type<Record<string, string>>().default({}).notNull(),
    authType: varchar('auth_type', { length: 24 }).default('none').notNull(),
    authCiphertext: text('auth_ciphertext'),
    authMasked: varchar('auth_masked', { length: 64 }),
    trustedDomains: jsonb('trusted_domains').$type<string[]>().default([]).notNull(),
    timeoutMs: integer('timeout_ms').default(15000).notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    lastStatus: varchar('last_status', { length: 32 }),
    lastError: text('last_error'),
    createdBy: text('created_by'),
    updatedBy: text('updated_by'),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [
    uniqueIndex('uq_ai_mcp_servers_tenant_key').on(t.tenantId, t.serverKey),
    index('idx_ai_mcp_servers_tenant_enabled').on(t.tenantId, t.enabled, t.serverKey),
  ],
);

export const aiTenantQuotas = pgTable('admin_ai_tenant_quotas', {
  tenantId: text('tenant_id').primaryKey(),
  rpmLimit: integer('rpm_limit').default(60).notNull(),
  tpmLimit: integer('tpm_limit').default(200000).notNull(),
  dailyTokenLimit: bigint('daily_token_limit', { mode: 'number' }).default(2000000).notNull(),
  monthlyTokenLimit: bigint('monthly_token_limit', { mode: 'number' }).default(50000000).notNull(),
  monthlyBudgetCny: doublePrecision('monthly_budget_cny'),
  budgetWarnRatio: doublePrecision('budget_warn_ratio').default(0.8).notNull(),
  budgetHardCapEnabled: boolean('budget_hard_cap_enabled').default(true).notNull(),
  enabled: boolean('enabled').default(true).notNull(),
  updatedBy: text('updated_by'),
  updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
});

export const aiUsageLedger = pgTable(
  'admin_ai_usage_ledger',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    memberId: text('member_id').notNull(),
    sessionId: text('session_id'),
    taskId: text('task_id'),
    modelId: varchar('model_id', { length: 120 }).notNull(),
    promptTokens: integer('prompt_tokens').default(0).notNull(),
    completionTokens: integer('completion_tokens').default(0).notNull(),
    totalTokens: integer('total_tokens').default(0).notNull(),
    cacheHitTokens: integer('cache_hit_tokens').default(0).notNull(),
    cacheMissTokens: integer('cache_miss_tokens').default(0).notNull(),
    estimatedCostCny: numeric('estimated_cost_cny', { precision: 14, scale: 6 }).default('0').notNull(),
    cacheSavedCny: numeric('cache_saved_cny', { precision: 14, scale: 6 }).default('0').notNull(),
    ttftMs: integer('ttft_ms'),
    durationMs: integer('duration_ms'),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [index('idx_ai_usage_ledger_tenant_created').on(t.tenantId, t.createdAt)],
);

export const aiSessionClosure = pgTable(
  'admin_ai_session_closure',
  {
    tenantId: text('tenant_id').notNull(),
    ancestorId: text('ancestor_id').notNull(),
    descendantId: text('descendant_id').notNull(),
    depth: integer('depth').default(0).notNull(),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.ancestorId, t.descendantId] }),
    index('idx_ai_session_closure_descendant').on(t.tenantId, t.descendantId, t.depth),
  ],
);

export const aiSessionShares = pgTable(
  'admin_ai_session_shares',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    sessionId: text('session_id').notNull(),
    shareToken: varchar('share_token', { length: 120 }).notNull().unique(),
    title: varchar('title', { length: 200 }).notNull(),
    watermarkText: varchar('watermark_text', { length: 255 }).notNull(),
    signatureHash: varchar('signature_hash', { length: 128 }).notNull(),
    sanitizedSnapshot: jsonb('sanitized_snapshot').$type<any[]>().default([]).notNull(),
    createdBy: text('created_by').notNull(),
    expiresAt: customTimestamptz('expires_at'),
    revokedAt: customTimestamptz('revoked_at'),
    viewCount: integer('view_count').default(0).notNull(),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [index('idx_ai_session_shares_session').on(t.tenantId, t.sessionId, t.createdAt)],
);

export const aiSessionRetentionPolicies = pgTable('admin_ai_session_retention_policies', {
  tenantId: text('tenant_id').primaryKey(),
  retentionDays: integer('retention_days').default(180).notNull(),
  action: varchar('action', { length: 20 }).default('archive').notNull(),
  enabled: boolean('enabled').default(true).notNull(),
  updatedBy: text('updated_by'),
  updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
});

export const aiSkills = pgTable(
  'admin_ai_skills',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    skillId: varchar('skill_id', { length: 80 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    description: text('description').notNull(),
    icon: varchar('icon', { length: 40 }),
    category: varchar('category', { length: 40 }),
    triggerKeywords: jsonb('trigger_keywords').$type<string[]>().default([]).notNull(),
    triggerExamples: jsonb('trigger_examples').$type<string[]>().default([]).notNull(),
    instructionPrompt: text('instruction_prompt').notNull(),
    requiredTools: jsonb('required_tools').$type<string[]>().default([]).notNull(),
    optionalTools: jsonb('optional_tools').$type<string[]>().default([]).notNull(),
    boundKbCategoryIds: jsonb('bound_kb_category_ids').$type<string[]>().default([]).notNull(),
    allowedRoleCodes: jsonb('allowed_role_codes').$type<string[]>().default([]).notNull(),
    defaultEnabled: boolean('default_enabled').default(true).notNull(),
    defaultPolicy: varchar('default_policy', { length: 20 }).default('optional').notNull(),
    status: varchar('status', { length: 20 }).default('published').notNull(),
    versionNumber: integer('version_number').default(1).notNull(),
    version: varchar('version', { length: 32 }).default('1.0.1').notNull(),
    createdBy: text('created_by'),
    updatedBy: text('updated_by'),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [index('idx_ai_skills_tenant_status').on(t.tenantId, t.status, t.updatedAt)],
);

export const aiSkillVersions = pgTable(
  'admin_ai_skill_versions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    skillRecordId: text('skill_record_id').notNull(),
    skillId: varchar('skill_id', { length: 80 }).notNull(),
    versionNumber: integer('version_number').notNull(),
    version: varchar('version', { length: 32 }).notNull(),
    snapshot: jsonb('snapshot').$type<Record<string, any>>().notNull(),
    changeNote: varchar('change_note', { length: 300 }),
    createdBy: text('created_by'),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [
    index('idx_ai_skill_versions_lookup').on(t.tenantId, t.skillRecordId, t.versionNumber),
  ],
);

export const aiToolPlugins = pgTable(
  'admin_ai_tool_plugins',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    pluginKey: varchar('plugin_key', { length: 80 }).notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    configCiphertext: text('config_ciphertext'),
    configMasked: jsonb('config_masked').$type<Record<string, string>>().default({}).notNull(),
    hasSecretConfig: boolean('has_secret_config').default(false).notNull(),
    installedBy: text('installed_by'),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [index('idx_ai_tool_plugins_tenant_enabled').on(t.tenantId, t.enabled, t.updatedAt)],
);

export const aiTraces = pgTable(
  'admin_ai_traces',
  {
    id: text('id').primaryKey(),
    traceId: varchar('trace_id', { length: 64 }).notNull(),
    tenantId: text('tenant_id').notNull(),
    memberId: text('member_id'),
    sessionId: text('session_id'),
    taskId: text('task_id'),
    modelId: varchar('model_id', { length: 120 }),
    status: varchar('status', { length: 20 }).default('ok').notNull(),
    ttftMs: integer('ttft_ms'),
    totalDurationMs: integer('total_duration_ms').default(0).notNull(),
    promptTokens: integer('prompt_tokens').default(0).notNull(),
    completionTokens: integer('completion_tokens').default(0).notNull(),
    estimatedCostCny: doublePrecision('estimated_cost_cny').default(0).notNull(),
    errorMessage: text('error_message'),
    spansJson: jsonb('spans_json').$type<any[]>().default([]).notNull(),
    sampledReason: varchar('sampled_reason', { length: 20 }).default('random').notNull(),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [
    index('idx_ai_traces_tenant_created').on(t.tenantId, t.createdAt),
    index('idx_ai_traces_tenant_status').on(t.tenantId, t.status, t.createdAt),
  ],
);

export const aiMessageFeedback = pgTable(
  'admin_ai_message_feedback',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    memberId: text('member_id').notNull(),
    sessionId: text('session_id'),
    messageId: text('message_id').notNull(),
    traceId: varchar('trace_id', { length: 64 }),
    modelId: varchar('model_id', { length: 120 }),
    rating: varchar('rating', { length: 10 }).notNull(),
    reasonTagsJson: jsonb('reason_tags_json').$type<string[]>().default([]).notNull(),
    comment: text('comment'),
    createdAt: customTimestamptz('created_at').default(sql`clock_timestamp()`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`clock_timestamp()`).notNull(),
  },
  (t) => [index('idx_ai_feedback_tenant_rating').on(t.tenantId, t.rating, t.createdAt)],
);

export const aiAgentDrizzleSchema = {
  aiSessions,
  aiMessages,
  aiTaskRuns,
  aiStepLedgers,
  aiInterventionTickets,
  aiAuditEpochs,
  aiAuditLogs,
  aiAuditRetentionRules,
  aiModelProviders,
  aiUserMemories,
  aiUserMemorySettings,
  aiKnowledgeDocuments,
  aiKnowledgeParentChunks,
  aiKnowledgeChildChunks,
  aiSkillPolicies,
  aiUserSkillPreferences,
  aiMcpServers,
  aiTenantQuotas,
  aiUsageLedger,
  aiSessionClosure,
  aiSessionShares,
  aiSessionRetentionPolicies,
  aiSkills,
  aiSkillVersions,
  aiToolPlugins,
  aiTraces,
  aiMessageFeedback,
};
export type AiAgentDrizzleDb = ReturnType<
  typeof import('drizzle-orm/node-postgres').drizzle<typeof aiAgentDrizzleSchema>
>;
