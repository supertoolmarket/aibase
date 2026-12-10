-- ============================================================================
-- @rtm/admin-plugin-ai-agent AI 智能助手插件私有表结构与 RLS 策略 (v0.1.0)
-- ============================================================================

-- 1. AI 对话会话主表
CREATE TABLE IF NOT EXISTS admin_ai_sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  title VARCHAR(200) NOT NULL DEFAULT '新对话',
  model VARCHAR(100),
  system_prompt TEXT,
  pinned BOOLEAN NOT NULL DEFAULT false,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  is_archived BOOLEAN NOT NULL DEFAULT false,
  forked_from_id TEXT,
  forked_from_message_id TEXT,
  last_seq INTEGER NOT NULL DEFAULT 0,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  skill_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  creator TEXT,
  updater TEXT,
  CONSTRAINT fk_ai_sessions_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT fk_ai_sessions_account FOREIGN KEY (account_id)
    REFERENCES admin_accounts(id) ON DELETE CASCADE,
  CONSTRAINT uq_ai_sessions_tenant_id UNIQUE (tenant_id, id),
  CONSTRAINT uq_ai_sessions_tenant_user_id UNIQUE (tenant_id, user_id, id)
);

-- 兼容已建库升级：在执行 COMMENT ON COLUMN 之前幂等补齐 skill_overrides 与 is_archived 列
ALTER TABLE admin_ai_sessions
  ADD COLUMN IF NOT EXISTS skill_overrides JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE admin_ai_sessions
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE admin_ai_sessions
  ADD COLUMN IF NOT EXISTS forked_from_id TEXT;
ALTER TABLE admin_ai_sessions
  ADD COLUMN IF NOT EXISTS forked_from_message_id TEXT;

COMMENT ON TABLE admin_ai_sessions IS 'AI 对话会话主表';
COMMENT ON COLUMN admin_ai_sessions.id IS '会话唯一主键 (aisess_ 前缀)';
COMMENT ON COLUMN admin_ai_sessions.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_sessions.user_id IS '所属租户成员 ID (membershipId)';
COMMENT ON COLUMN admin_ai_sessions.account_id IS '所属自然人账号 ID，用于对接内核 RLS 安全上下文';
COMMENT ON COLUMN admin_ai_sessions.title IS '会话标题';
COMMENT ON COLUMN admin_ai_sessions.model IS '会话绑定偏好模型 ID';
COMMENT ON COLUMN admin_ai_sessions.system_prompt IS '会话级自定义系统提示词';
COMMENT ON COLUMN admin_ai_sessions.pinned IS '是否置顶会话';
COMMENT ON COLUMN admin_ai_sessions.status IS '会话状态 (active 活跃 / deleted 已删除)';
COMMENT ON COLUMN admin_ai_sessions.is_archived IS '是否已归档会话';
COMMENT ON COLUMN admin_ai_sessions.forked_from_id IS '分叉来源父会话 ID (M25)';
COMMENT ON COLUMN admin_ai_sessions.forked_from_message_id IS '分叉来源消息节点 ID (M25)';
COMMENT ON COLUMN admin_ai_sessions.last_seq IS '当前会话递增分配的最新消息序号';
COMMENT ON COLUMN admin_ai_sessions.metadata IS '扩展元数据 JSONB';
COMMENT ON COLUMN admin_ai_sessions.skill_overrides IS '会话级技能即时开关覆写映射 (skillId -> enabled)';
COMMENT ON COLUMN admin_ai_sessions.created_at IS '创建时间';
COMMENT ON COLUMN admin_ai_sessions.updated_at IS '最后活跃时间';
COMMENT ON COLUMN admin_ai_sessions.creator IS '创建人成员 ID';
COMMENT ON COLUMN admin_ai_sessions.updater IS '修改人成员 ID';

CREATE INDEX IF NOT EXISTS idx_ai_sessions_lookup
  ON admin_ai_sessions (tenant_id, user_id, pinned DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_sessions_archived
  ON admin_ai_sessions (tenant_id, user_id, is_archived, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_sessions_account_lookup
  ON admin_ai_sessions (tenant_id, account_id, updated_at DESC);

-- 2. AI 对话消息历史表
CREATE TABLE IF NOT EXISTS admin_ai_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  role VARCHAR(20) NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  parts JSONB NOT NULL DEFAULT '[]'::jsonb,
  step_index INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  model_usage JSONB DEFAULT NULL,
  finish_reason VARCHAR(50),
  exit_reason VARCHAR(50),
  is_error BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  completed_at TIMESTAMPTZ,
  CONSTRAINT fk_ai_messages_session FOREIGN KEY (tenant_id, session_id)
    REFERENCES admin_ai_sessions(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT uq_ai_messages_session_seq UNIQUE (tenant_id, session_id, seq)
);

COMMENT ON TABLE admin_ai_messages IS 'AI 对话消息历史表（支持结构化 Parts 与 CAS 乐观锁保护）';
COMMENT ON COLUMN admin_ai_messages.id IS '消息唯一主键 (aimsg_ 前缀)';
COMMENT ON COLUMN admin_ai_messages.session_id IS '关联会话 ID';
COMMENT ON COLUMN admin_ai_messages.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_messages.role IS '消息角色 (user / assistant / system / data)';
COMMENT ON COLUMN admin_ai_messages.content IS '消息纯文本汇总内容';
COMMENT ON COLUMN admin_ai_messages.parts IS 'AI SDK 4 结构化消息分段 JSONB';
COMMENT ON COLUMN admin_ai_messages.step_index IS '所属多步推理步骤索引';
COMMENT ON COLUMN admin_ai_messages.seq IS '会话内严格递增序号';
COMMENT ON COLUMN admin_ai_messages.version IS '乐观锁递增版本号';
COMMENT ON COLUMN admin_ai_messages.model_usage IS '模型 Token 消耗明细 JSONB';
COMMENT ON COLUMN admin_ai_messages.finish_reason IS '模型底层 finishReason';
COMMENT ON COLUMN admin_ai_messages.exit_reason IS '智能体循环终结退出原因';
COMMENT ON COLUMN admin_ai_messages.is_error IS '是否为错误终止消息';
COMMENT ON COLUMN admin_ai_messages.created_at IS '创建时间';
COMMENT ON COLUMN admin_ai_messages.completed_at IS '消息终态落盘时间';

CREATE INDEX IF NOT EXISTS idx_ai_messages_session_seq
  ON admin_ai_messages (tenant_id, session_id, seq ASC);

-- 3. AI 任务运行状态机实例表
CREATE TABLE IF NOT EXISTS admin_ai_task_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'running',
  stream_epoch INTEGER NOT NULL DEFAULT 1,
  current_step INTEGER NOT NULL DEFAULT 0,
  max_steps INTEGER NOT NULL DEFAULT 5,
  checkpoints JSONB NOT NULL DEFAULT '[]'::jsonb,
  recovery_context JSONB DEFAULT '{}'::jsonb,
  cancel_requested BOOLEAN NOT NULL DEFAULT false,
  cancel_reason TEXT,
  cancel_stage VARCHAR(30),
  error_code INTEGER,
  error_message TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  completed_at TIMESTAMPTZ,
  CONSTRAINT fk_ai_task_runs_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT fk_ai_task_runs_account FOREIGN KEY (account_id)
    REFERENCES admin_accounts(id) ON DELETE CASCADE,
  CONSTRAINT fk_ai_task_runs_session FOREIGN KEY (tenant_id, user_id, session_id)
    REFERENCES admin_ai_sessions(tenant_id, user_id, id) ON DELETE RESTRICT,
  CONSTRAINT uq_ai_task_runs_tenant_id UNIQUE (tenant_id, id)
);

COMMENT ON TABLE admin_ai_task_runs IS 'AI 任务运行状态机实例表（支持断点恢复与断网重连对齐）';
COMMENT ON COLUMN admin_ai_task_runs.id IS '任务唯一主键 (aitask_ 前缀)';
COMMENT ON COLUMN admin_ai_task_runs.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_task_runs.user_id IS '所属租户成员 ID';
COMMENT ON COLUMN admin_ai_task_runs.account_id IS '所属自然人账号 ID，用于对接内核 RLS 安全上下文';
COMMENT ON COLUMN admin_ai_task_runs.session_id IS '所属会话 ID';
COMMENT ON COLUMN admin_ai_task_runs.prompt IS '触发该任务的用户原始指令';
COMMENT ON COLUMN admin_ai_task_runs.status IS '任务状态机枚举 (running / waiting_input / waiting_approval / completed / cancelled / failed)';
COMMENT ON COLUMN admin_ai_task_runs.stream_epoch IS '流式订阅代际版本号';
COMMENT ON COLUMN admin_ai_task_runs.current_step IS '当前已完成步骤索引';
COMMENT ON COLUMN admin_ai_task_runs.max_steps IS '最大允许推理步数预算';
COMMENT ON COLUMN admin_ai_task_runs.checkpoints IS '已固化的步骤检查点列表 JSONB';
COMMENT ON COLUMN admin_ai_task_runs.recovery_context IS '断点恢复状态机上下文快照 JSONB';
COMMENT ON COLUMN admin_ai_task_runs.cancel_requested IS '是否收到取消请求标记';
COMMENT ON COLUMN admin_ai_task_runs.cancel_reason IS '取消原因备注';
COMMENT ON COLUMN admin_ai_task_runs.cancel_stage IS '两态取消生效阶段 (before_side_effect / after_side_effect)';
COMMENT ON COLUMN admin_ai_task_runs.error_code IS '失败错误码';
COMMENT ON COLUMN admin_ai_task_runs.error_message IS '失败错误信息';
COMMENT ON COLUMN admin_ai_task_runs.metadata IS '扩展元数据 JSONB';
COMMENT ON COLUMN admin_ai_task_runs.created_at IS '创建时间';
COMMENT ON COLUMN admin_ai_task_runs.updated_at IS '最后状态更新时间';
COMMENT ON COLUMN admin_ai_task_runs.completed_at IS '任务到达终态时间';

CREATE INDEX IF NOT EXISTS idx_ai_task_runs_lookup
  ON admin_ai_task_runs (tenant_id, user_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_task_runs_session
  ON admin_ai_task_runs (tenant_id, session_id);

-- 4. AI 步骤写操作幂等账本表
CREATE TABLE IF NOT EXISTS admin_ai_step_ledgers (
  id TEXT PRIMARY KEY,
  task_run_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  call_index INTEGER NOT NULL DEFAULT 0,
  tool_name VARCHAR(100) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  write_protocol VARCHAR(40) NOT NULL DEFAULT 'intra_db_transaction',
  is_write_operation BOOLEAN NOT NULL DEFAULT false,
  call_status VARCHAR(30) NOT NULL DEFAULT 'pending_call',
  owner_node_id VARCHAR(64),
  fencing_token INTEGER NOT NULL DEFAULT 1,
  lease_expires_at TIMESTAMPTZ,
  input_args JSONB NOT NULL DEFAULT '{}'::jsonb,
  output_result JSONB DEFAULT NULL,
  error_info JSONB DEFAULT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  completed_at TIMESTAMPTZ,
  CONSTRAINT fk_ai_step_ledgers_task FOREIGN KEY (tenant_id, task_run_id)
    REFERENCES admin_ai_task_runs(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT uq_ai_step_ledgers_task_idemp UNIQUE (tenant_id, task_run_id, idempotency_key)
);

COMMENT ON TABLE admin_ai_step_ledgers IS 'AI 工具调用与高危写操作幂等防护账本表';
COMMENT ON COLUMN admin_ai_step_ledgers.id IS '账本唯一主键 (ailed_ 前缀)';
COMMENT ON COLUMN admin_ai_step_ledgers.task_run_id IS '关联任务实例 ID';
COMMENT ON COLUMN admin_ai_step_ledgers.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_step_ledgers.step_index IS '关联步骤索引';
COMMENT ON COLUMN admin_ai_step_ledgers.call_index IS '同步骤内工具调用次序索引';
COMMENT ON COLUMN admin_ai_step_ledgers.tool_name IS '工具唯一标识名';
COMMENT ON COLUMN admin_ai_step_ledgers.idempotency_key IS '写操作幂等栅栏防重键';
COMMENT ON COLUMN admin_ai_step_ledgers.write_protocol IS '写保护协议 (intra_db_transaction / external_idempotent_fencing)';
COMMENT ON COLUMN admin_ai_step_ledgers.is_write_operation IS '是否涉及业务副作用写入';
COMMENT ON COLUMN admin_ai_step_ledgers.call_status IS '执行态 (pending_call / call_completed / call_failed / cancelled / reconcile_required / compensated / compensation_failed)';
COMMENT ON COLUMN admin_ai_step_ledgers.owner_node_id IS '当前持有执行租约的节点 ID';
COMMENT ON COLUMN admin_ai_step_ledgers.fencing_token IS '单调递增防脑裂围栏令牌';
COMMENT ON COLUMN admin_ai_step_ledgers.lease_expires_at IS '执行租约过期时间';
COMMENT ON COLUMN admin_ai_step_ledgers.input_args IS '工具入参快照 JSONB';
COMMENT ON COLUMN admin_ai_step_ledgers.output_result IS '工具成功出参快照 JSONB';
COMMENT ON COLUMN admin_ai_step_ledgers.error_info IS '失败或对账异常详情 JSONB';
COMMENT ON COLUMN admin_ai_step_ledgers.started_at IS '预绑定开始时间';
COMMENT ON COLUMN admin_ai_step_ledgers.completed_at IS '账本终态结算时间';

CREATE INDEX IF NOT EXISTS idx_ai_step_ledgers_task_step
  ON admin_ai_step_ledgers (tenant_id, task_run_id, step_index ASC);
CREATE INDEX IF NOT EXISTS idx_ai_step_ledgers_idemp
  ON admin_ai_step_ledgers (idempotency_key);

-- 5. 启用行级安全策略 (RLS) 与自然人账号归属策略（与内核 AS RESTRICTIVE 租户隔离联动）
ALTER TABLE admin_ai_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_task_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_step_ledgers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS policy_ai_sessions_account ON admin_ai_sessions;
CREATE POLICY policy_ai_sessions_account ON admin_ai_sessions
  FOR ALL TO PUBLIC
  USING (
    tenant_id = current_setting('app.current_tenant_id', true)
    AND account_id = current_setting('app.current_account_id', true)
  )
  WITH CHECK (
    tenant_id = current_setting('app.current_tenant_id', true)
    AND account_id = current_setting('app.current_account_id', true)
  );

DROP POLICY IF EXISTS policy_ai_messages_account ON admin_ai_messages;
CREATE POLICY policy_ai_messages_account ON admin_ai_messages
  FOR ALL TO PUBLIC
  USING (
    tenant_id = current_setting('app.current_tenant_id', true)
    AND EXISTS (
      SELECT 1 FROM admin_ai_sessions s
      WHERE s.id = admin_ai_messages.session_id
        AND s.tenant_id = admin_ai_messages.tenant_id
        AND s.account_id = current_setting('app.current_account_id', true)
    )
  )
  WITH CHECK (
    tenant_id = current_setting('app.current_tenant_id', true)
    AND EXISTS (
      SELECT 1 FROM admin_ai_sessions s
      WHERE s.id = admin_ai_messages.session_id
        AND s.tenant_id = admin_ai_messages.tenant_id
        AND s.account_id = current_setting('app.current_account_id', true)
    )
  );

DROP POLICY IF EXISTS policy_ai_task_runs_account ON admin_ai_task_runs;
CREATE POLICY policy_ai_task_runs_account ON admin_ai_task_runs
  FOR ALL TO PUBLIC
  USING (
    tenant_id = current_setting('app.current_tenant_id', true)
    AND account_id = current_setting('app.current_account_id', true)
  )
  WITH CHECK (
    tenant_id = current_setting('app.current_tenant_id', true)
    AND account_id = current_setting('app.current_account_id', true)
  );

DROP POLICY IF EXISTS policy_ai_step_ledgers_account ON admin_ai_step_ledgers;
CREATE POLICY policy_ai_step_ledgers_account ON admin_ai_step_ledgers
  FOR ALL TO PUBLIC
  USING (
    tenant_id = current_setting('app.current_tenant_id', true)
    AND EXISTS (
      SELECT 1 FROM admin_ai_task_runs r
      WHERE r.id = admin_ai_step_ledgers.task_run_id
        AND r.tenant_id = admin_ai_step_ledgers.tenant_id
        AND r.account_id = current_setting('app.current_account_id', true)
    )
  )
  WITH CHECK (
    tenant_id = current_setting('app.current_tenant_id', true)
    AND EXISTS (
      SELECT 1 FROM admin_ai_task_runs r
      WHERE r.id = admin_ai_step_ledgers.task_run_id
        AND r.tenant_id = admin_ai_step_ledgers.tenant_id
        AND r.account_id = current_setting('app.current_account_id', true)
    )
  );

-- ============================================================================
-- M14: 多步失败人工接管工单 (REQ-03-10) & SOC2 防篡改 AI 审计账本 (REQ-09-01)
-- ============================================================================

-- 6. AI 任务人工接管工单表
CREATE TABLE IF NOT EXISTS admin_ai_intervention_tickets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  task_run_id TEXT NOT NULL,
  session_id TEXT,
  member_id TEXT NOT NULL,
  failed_step_index INTEGER NOT NULL,
  failed_tool_name VARCHAR(100),
  error_code VARCHAR(50),
  error_message TEXT NOT NULL,
  completed_steps_summary JSONB NOT NULL DEFAULT '[]'::jsonb,
  completed_steps_count INTEGER NOT NULL DEFAULT 0,
  recovery_context JSONB,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  handler_member_id TEXT,
  resolution_note TEXT,
  handled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT uq_ai_intervention_tenant_task UNIQUE (tenant_id, task_run_id)
);

COMMENT ON TABLE admin_ai_intervention_tickets IS 'AI 多步任务阻断人工接管工单表';
COMMENT ON COLUMN admin_ai_intervention_tickets.id IS '工单唯一主键 (aiint_ 前缀)';
COMMENT ON COLUMN admin_ai_intervention_tickets.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_intervention_tickets.task_run_id IS '关联失败阻断的任务运行 ID (aitask_ 前缀)';
COMMENT ON COLUMN admin_ai_intervention_tickets.session_id IS '关联会话 ID';
COMMENT ON COLUMN admin_ai_intervention_tickets.member_id IS '发起任务的租户成员 ID';
COMMENT ON COLUMN admin_ai_intervention_tickets.failed_step_index IS '发生阻断失败的步骤索引';
COMMENT ON COLUMN admin_ai_intervention_tickets.failed_tool_name IS '失败工具名称';
COMMENT ON COLUMN admin_ai_intervention_tickets.error_code IS '归因错误码';
COMMENT ON COLUMN admin_ai_intervention_tickets.error_message IS '失败错误详情说明';
COMMENT ON COLUMN admin_ai_intervention_tickets.completed_steps_summary IS '前序已提交生效写步骤完整证据快照 JSONB';
COMMENT ON COLUMN admin_ai_intervention_tickets.completed_steps_count IS '前序已生效步骤数量';
COMMENT ON COLUMN admin_ai_intervention_tickets.recovery_context IS '失败瞬间的任务恢复上下文现场 JSONB';
COMMENT ON COLUMN admin_ai_intervention_tickets.status IS '工单处置状态 (PENDING 待接管 / IN_PROGRESS 处理中 / RESOLVED 已手工完成 / DISMISSED 已忽略)';
COMMENT ON COLUMN admin_ai_intervention_tickets.handler_member_id IS '人工接管处置人成员 ID';
COMMENT ON COLUMN admin_ai_intervention_tickets.resolution_note IS '人工接管处置备注说明';
COMMENT ON COLUMN admin_ai_intervention_tickets.handled_at IS '人工结单或忽略处置时间';
COMMENT ON COLUMN admin_ai_intervention_tickets.created_at IS '工单创建时间';
COMMENT ON COLUMN admin_ai_intervention_tickets.updated_at IS '工单最后更新时间';

CREATE INDEX IF NOT EXISTS idx_ai_intervention_status
  ON admin_ai_intervention_tickets (tenant_id, status, created_at DESC);

-- 7. AI 审计链纪元锚点表
CREATE TABLE IF NOT EXISTS admin_ai_audit_epochs (
  id VARCHAR(64) PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  epoch_start TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  genesis_hash VARCHAR(64) NOT NULL,
  latest_hash VARCHAR(64) NOT NULL,
  terminal_hash VARCHAR(64),
  prev_epoch_id VARCHAR(64),
  record_count INTEGER NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

COMMENT ON TABLE admin_ai_audit_epochs IS 'AI 合规审计日志防篡改哈希链纪元锚点表';
COMMENT ON COLUMN admin_ai_audit_epochs.id IS '审计纪元唯一主键';
COMMENT ON COLUMN admin_ai_audit_epochs.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_audit_epochs.epoch_start IS '纪元开启时间';
COMMENT ON COLUMN admin_ai_audit_epochs.genesis_hash IS '本纪元创世前置哈希基准';
COMMENT ON COLUMN admin_ai_audit_epochs.latest_hash IS '本纪元最新链尾哈希值';
COMMENT ON COLUMN admin_ai_audit_epochs.terminal_hash IS '归档结转时锁定的终态哈希值';
COMMENT ON COLUMN admin_ai_audit_epochs.prev_epoch_id IS '上一个已归档纪元 ID';
COMMENT ON COLUMN admin_ai_audit_epochs.record_count IS '纪元内累计日志条目数量';
COMMENT ON COLUMN admin_ai_audit_epochs.status IS '纪元状态 (active 活跃 / archived 已归档锁定)';
COMMENT ON COLUMN admin_ai_audit_epochs.archived_at IS '纪元归档结转时间';
COMMENT ON COLUMN admin_ai_audit_epochs.created_at IS '创建时间';
COMMENT ON COLUMN admin_ai_audit_epochs.updated_at IS '更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_audit_active_epoch
  ON admin_ai_audit_epochs (tenant_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_ai_audit_epochs_tenant
  ON admin_ai_audit_epochs (tenant_id, created_at DESC);

-- 8. AI 合规审计日志只追加不可篡改账本表
CREATE TABLE IF NOT EXISTS admin_ai_audit_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  epoch_id VARCHAR(64) NOT NULL,
  seq_in_epoch INTEGER NOT NULL,
  trace_id TEXT NOT NULL,
  session_id TEXT,
  task_run_id TEXT,
  actor_member_id TEXT,
  actor_account_id TEXT,
  event_type VARCHAR(64) NOT NULL,
  tool_name VARCHAR(100),
  execution_mode VARCHAR(30),
  idempotency_key VARCHAR(128),
  action_ticket_nonce VARCHAR(128),
  input_snapshot JSONB,
  output_snapshot JSONB,
  outcome VARCHAR(30) NOT NULL,
  error_code VARCHAR(50),
  error_message TEXT,
  duration_ms INTEGER,
  client_ip VARCHAR(64),
  user_agent TEXT,
  prev_hash VARCHAR(64) NOT NULL,
  entry_hash VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_audit_logs_epoch FOREIGN KEY (epoch_id)
    REFERENCES admin_ai_audit_epochs(id) ON DELETE CASCADE,
  CONSTRAINT uq_ai_audit_epoch_seq UNIQUE (epoch_id, seq_in_epoch)
);

COMMENT ON TABLE admin_ai_audit_logs IS 'AI 全链路合规审计只追加账本表（SOC2 防篡改哈希链，运行时角色仅允许 SELECT）';
COMMENT ON COLUMN admin_ai_audit_logs.id IS '审计日志唯一主键 (aiaud_ 前缀)';
COMMENT ON COLUMN admin_ai_audit_logs.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_audit_logs.epoch_id IS '所属审计纪元 ID';
COMMENT ON COLUMN admin_ai_audit_logs.seq_in_epoch IS '纪元内连续递增序列号';
COMMENT ON COLUMN admin_ai_audit_logs.trace_id IS '关联请求或任务全链路追踪 ID';
COMMENT ON COLUMN admin_ai_audit_logs.session_id IS '关联 AI 会话 ID';
COMMENT ON COLUMN admin_ai_audit_logs.task_run_id IS '关联 AI 任务运行 ID';
COMMENT ON COLUMN admin_ai_audit_logs.actor_member_id IS '触发主体租户成员 ID';
COMMENT ON COLUMN admin_ai_audit_logs.actor_account_id IS '触发主体自然人账号 ID';
COMMENT ON COLUMN admin_ai_audit_logs.event_type IS 'AI 审计事件类型';
COMMENT ON COLUMN admin_ai_audit_logs.tool_name IS '涉及调用的工具名称';
COMMENT ON COLUMN admin_ai_audit_logs.execution_mode IS '工具执行模式 (autonomous/hitl_confirm/human_only)';
COMMENT ON COLUMN admin_ai_audit_logs.idempotency_key IS '写操作幂等账本键';
COMMENT ON COLUMN admin_ai_audit_logs.action_ticket_nonce IS 'HITL 审批一次性票据 Nonce';
COMMENT ON COLUMN admin_ai_audit_logs.input_snapshot IS '脱敏并截断 (<=32KB) 的入参快照 JSONB';
COMMENT ON COLUMN admin_ai_audit_logs.output_snapshot IS '脱敏并截断 (<=32KB) 的出参快照 JSONB';
COMMENT ON COLUMN admin_ai_audit_logs.outcome IS '事件结果状态 (SUCCESS/FAILED/BLOCKED/CANCELLED/PENDING)';
COMMENT ON COLUMN admin_ai_audit_logs.error_code IS '异常错误码';
COMMENT ON COLUMN admin_ai_audit_logs.error_message IS '异常错误描述';
COMMENT ON COLUMN admin_ai_audit_logs.duration_ms IS '操作执行耗时（毫秒）';
COMMENT ON COLUMN admin_ai_audit_logs.client_ip IS '请求来源客户端 IP';
COMMENT ON COLUMN admin_ai_audit_logs.user_agent IS '请求客户端 User-Agent';
COMMENT ON COLUMN admin_ai_audit_logs.prev_hash IS '上一条审计日志 SHA-256 哈希';
COMMENT ON COLUMN admin_ai_audit_logs.entry_hash IS '本条记录全字段长度前缀 SHA-256 链式哈希';
COMMENT ON COLUMN admin_ai_audit_logs.created_at IS '审计事件记录时间戳';

CREATE INDEX IF NOT EXISTS idx_ai_audit_tenant_created
  ON admin_ai_audit_logs (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_audit_task
  ON admin_ai_audit_logs (tenant_id, task_run_id);
CREATE INDEX IF NOT EXISTS idx_ai_audit_event
  ON admin_ai_audit_logs (tenant_id, event_type, outcome);
CREATE INDEX IF NOT EXISTS idx_ai_audit_epoch_seq
  ON admin_ai_audit_logs (epoch_id, seq_in_epoch ASC);

-- 9. AI 审计合规保留策略表
CREATE TABLE IF NOT EXISTS admin_ai_audit_retention_rules (
  id VARCHAR(64) PRIMARY KEY,
  tenant_id TEXT,
  retention_days INTEGER NOT NULL DEFAULT 180,
  archive_before_drop BOOLEAN NOT NULL DEFAULT true,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

COMMENT ON TABLE admin_ai_audit_retention_rules IS 'AI 审计日志租户保留周期策略配置表';
COMMENT ON COLUMN admin_ai_audit_retention_rules.id IS '规则唯一主键';
COMMENT ON COLUMN admin_ai_audit_retention_rules.tenant_id IS '所属租户 ID (NULL 表示平台默认全局规则)';
COMMENT ON COLUMN admin_ai_audit_retention_rules.retention_days IS '审计保留天数（合规底线最低不少于 7 天，默认 180 天）';
COMMENT ON COLUMN admin_ai_audit_retention_rules.archive_before_drop IS '清理前是否自动归档结转';
COMMENT ON COLUMN admin_ai_audit_retention_rules.updated_by IS '最后更新人成员 ID';
COMMENT ON COLUMN admin_ai_audit_retention_rules.updated_at IS '策略最后更新时间';

CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_audit_retention_tenant
  ON admin_ai_audit_retention_rules (COALESCE(tenant_id, '__GLOBAL__'));

INSERT INTO admin_ai_audit_retention_rules (id, tenant_id, retention_days, archive_before_drop, updated_at)
VALUES ('rule_ai_audit_default', NULL, 180, true, CURRENT_TIMESTAMP)
ON CONFLICT (COALESCE(tenant_id, '__GLOBAL__')) DO NOTHING;

-- 10. 启用 M14 新增表 RLS 策略
ALTER TABLE admin_ai_intervention_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_audit_epochs ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_audit_retention_rules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS policy_ai_intervention_tickets_tenant ON admin_ai_intervention_tickets;
CREATE POLICY policy_ai_intervention_tickets_tenant ON admin_ai_intervention_tickets
  FOR ALL TO PUBLIC
  USING (tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant_id', true));

DROP POLICY IF EXISTS policy_ai_audit_epochs_tenant ON admin_ai_audit_epochs;
CREATE POLICY policy_ai_audit_epochs_tenant ON admin_ai_audit_epochs
  FOR ALL TO PUBLIC
  USING (tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant_id', true));

DROP POLICY IF EXISTS policy_ai_audit_logs_tenant ON admin_ai_audit_logs;
CREATE POLICY policy_ai_audit_logs_tenant ON admin_ai_audit_logs
  FOR ALL TO PUBLIC
  USING (tenant_id = current_setting('app.current_tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.current_tenant_id', true));

DROP POLICY IF EXISTS policy_ai_audit_retention_rules_tenant ON admin_ai_audit_retention_rules;
CREATE POLICY policy_ai_audit_retention_rules_tenant ON admin_ai_audit_retention_rules
  FOR ALL TO PUBLIC
  USING (
    tenant_id = current_setting('app.current_tenant_id', true)
    OR tenant_id IS NULL
  )
  WITH CHECK (tenant_id = current_setting('app.current_tenant_id', true));

-- 11. SECURITY DEFINER 受控存储过程与只追加哈希链函数
CREATE OR REPLACE FUNCTION fn_admin_ai_audit_append(
  p_tenant_id VARCHAR,
  p_id VARCHAR,
  p_trace_id VARCHAR,
  p_session_id VARCHAR DEFAULT NULL,
  p_task_run_id VARCHAR DEFAULT NULL,
  p_actor_member_id VARCHAR DEFAULT NULL,
  p_actor_account_id VARCHAR DEFAULT NULL,
  p_event_type VARCHAR DEFAULT 'tool_call_executed',
  p_tool_name VARCHAR DEFAULT NULL,
  p_execution_mode VARCHAR DEFAULT NULL,
  p_idempotency_key VARCHAR DEFAULT NULL,
  p_action_ticket_nonce VARCHAR DEFAULT NULL,
  p_input_snapshot JSONB DEFAULT NULL,
  p_output_snapshot JSONB DEFAULT NULL,
  p_outcome VARCHAR DEFAULT 'SUCCESS',
  p_error_code VARCHAR DEFAULT NULL,
  p_error_message TEXT DEFAULT NULL,
  p_duration_ms INTEGER DEFAULT NULL,
  p_client_ip VARCHAR DEFAULT NULL,
  p_user_agent TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_ctx_tenant VARCHAR;
  v_epoch_id VARCHAR(64);
  v_prev_hash VARCHAR(64);
  v_record_count INTEGER;
  v_seq INTEGER;
  v_entry_hash VARCHAR(64);
  v_payload TEXT;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_created_utc TEXT;
  v_log_id TEXT;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id = '' THEN
    RAISE EXCEPTION 'INVALID_TENANT: tenant_id 不能为空';
  END IF;

  IF NOT fn_admin2_is_context_authorized() THEN
    RAISE EXCEPTION 'UNAUTHORIZED_CONTEXT: 必须持有经认证签名的有效租户会话';
  END IF;

  v_ctx_tenant := current_setting('app.current_tenant_id', true);
  IF v_ctx_tenant IS NULL OR v_ctx_tenant = '' THEN
    RAISE EXCEPTION 'INVALID_TENANT: 当前上下文未绑定有效租户';
  END IF;
  IF v_ctx_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_MISMATCH: 上下文租户 (%) 与传入租户 (%) 不一致', v_ctx_tenant, p_tenant_id;
  END IF;

  v_log_id := COALESCE(NULLIF(p_id, ''), 'aiaud_' || replace(gen_random_uuid()::text, '-', ''));

  SELECT id, latest_hash, record_count
  INTO v_epoch_id, v_prev_hash, v_record_count
  FROM admin_ai_audit_epochs
  WHERE tenant_id = p_tenant_id AND status = 'active'
  FOR UPDATE;

  IF NOT FOUND THEN
    v_epoch_id := 'aiepoch_' || md5(p_tenant_id || '::' || extract(epoch from v_now)::text || '::' || gen_random_uuid()::text);
    v_prev_hash := repeat('0', 64);
    INSERT INTO admin_ai_audit_epochs (
      id, tenant_id, epoch_start, genesis_hash, latest_hash, record_count, status, created_at, updated_at
    ) VALUES (
      v_epoch_id, p_tenant_id, v_now, v_prev_hash, v_prev_hash, 0, 'active', v_now, v_now
    ) ON CONFLICT DO NOTHING;

    SELECT id, latest_hash, record_count
    INTO v_epoch_id, v_prev_hash, v_record_count
    FROM admin_ai_audit_epochs
    WHERE tenant_id = p_tenant_id AND status = 'active'
    FOR UPDATE;
  END IF;

  v_seq := COALESCE(v_record_count, 0) + 1;
  v_created_utc := to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');

  v_payload :=
    octet_length(v_epoch_id)::text || ':' || v_epoch_id || '|' ||
    octet_length(v_seq::text)::text || ':' || v_seq::text || '|' ||
    octet_length(v_prev_hash)::text || ':' || v_prev_hash || '|' ||
    octet_length(p_tenant_id)::text || ':' || p_tenant_id || '|' ||
    octet_length(v_log_id)::text || ':' || v_log_id || '|' ||
    octet_length(COALESCE(p_trace_id, ''))::text || ':' || COALESCE(p_trace_id, '') || '|' ||
    octet_length(COALESCE(p_session_id, ''))::text || ':' || COALESCE(p_session_id, '') || '|' ||
    octet_length(COALESCE(p_task_run_id, ''))::text || ':' || COALESCE(p_task_run_id, '') || '|' ||
    octet_length(COALESCE(p_actor_member_id, ''))::text || ':' || COALESCE(p_actor_member_id, '') || '|' ||
    octet_length(COALESCE(p_actor_account_id, ''))::text || ':' || COALESCE(p_actor_account_id, '') || '|' ||
    octet_length(COALESCE(p_event_type, ''))::text || ':' || COALESCE(p_event_type, '') || '|' ||
    octet_length(COALESCE(p_tool_name, ''))::text || ':' || COALESCE(p_tool_name, '') || '|' ||
    octet_length(COALESCE(p_execution_mode, ''))::text || ':' || COALESCE(p_execution_mode, '') || '|' ||
    octet_length(COALESCE(p_idempotency_key, ''))::text || ':' || COALESCE(p_idempotency_key, '') || '|' ||
    octet_length(COALESCE(p_action_ticket_nonce, ''))::text || ':' || COALESCE(p_action_ticket_nonce, '') || '|' ||
    octet_length(COALESCE(p_outcome, 'SUCCESS'))::text || ':' || COALESCE(p_outcome, 'SUCCESS') || '|' ||
    octet_length(COALESCE(p_error_code, ''))::text || ':' || COALESCE(p_error_code, '') || '|' ||
    octet_length(COALESCE(p_error_message, ''))::text || ':' || COALESCE(p_error_message, '') || '|' ||
    octet_length(COALESCE(p_duration_ms::text, ''))::text || ':' || COALESCE(p_duration_ms::text, '') || '|' ||
    octet_length(COALESCE(p_client_ip, ''))::text || ':' || COALESCE(p_client_ip, '') || '|' ||
    octet_length(COALESCE(p_user_agent, ''))::text || ':' || COALESCE(p_user_agent, '') || '|' ||
    octet_length(COALESCE(p_input_snapshot::text, ''))::text || ':' || COALESCE(p_input_snapshot::text, '') || '|' ||
    octet_length(COALESCE(p_output_snapshot::text, ''))::text || ':' || COALESCE(p_output_snapshot::text, '') || '|' ||
    octet_length(v_created_utc)::text || ':' || v_created_utc;

  v_entry_hash := encode(sha256(convert_to(v_payload, 'UTF8')), 'hex');

  INSERT INTO admin_ai_audit_logs (
    id, tenant_id, epoch_id, seq_in_epoch, trace_id, session_id, task_run_id,
    actor_member_id, actor_account_id, event_type, tool_name, execution_mode,
    idempotency_key, action_ticket_nonce, input_snapshot, output_snapshot,
    outcome, error_code, error_message, duration_ms, client_ip, user_agent,
    prev_hash, entry_hash, created_at
  ) VALUES (
    v_log_id, p_tenant_id, v_epoch_id, v_seq, p_trace_id, p_session_id, p_task_run_id,
    p_actor_member_id, p_actor_account_id, p_event_type, p_tool_name, p_execution_mode,
    p_idempotency_key, p_action_ticket_nonce, p_input_snapshot, p_output_snapshot,
    COALESCE(p_outcome, 'SUCCESS'), p_error_code, p_error_message, p_duration_ms, p_client_ip, p_user_agent,
    v_prev_hash, v_entry_hash, v_now
  );

  UPDATE admin_ai_audit_epochs
  SET latest_hash = v_entry_hash,
      record_count = v_seq,
      updated_at = v_now
  WHERE id = v_epoch_id;

  RETURN jsonb_build_object(
    'id', v_log_id,
    'tenantId', p_tenant_id,
    'epochId', v_epoch_id,
    'seqInEpoch', v_seq,
    'prevHash', v_prev_hash,
    'entryHash', v_entry_hash,
    'createdAt', v_created_utc
  );
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_ai_audit_rollover_epoch(
  p_tenant_id VARCHAR,
  p_reason VARCHAR DEFAULT 'scheduled_rollover'
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_ctx_tenant VARCHAR;
  v_active_epoch RECORD;
  v_new_epoch_id VARCHAR(64);
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id = '' THEN
    RAISE EXCEPTION 'INVALID_TENANT: tenant_id 不能为空';
  END IF;

  IF NOT has_function_privilege(SESSION_USER, 'fn_admin_ai_audit_cleanup_epoch(varchar)', 'EXECUTE') THEN
    IF NOT fn_admin2_is_context_authorized() THEN
      RAISE EXCEPTION 'UNAUTHORIZED_CONTEXT: 必须持有经认证签名的有效租户会话';
    END IF;

    v_ctx_tenant := current_setting('app.current_tenant_id', true);
    IF v_ctx_tenant IS NULL OR v_ctx_tenant = '' THEN
      RAISE EXCEPTION 'INVALID_TENANT: 当前上下文未绑定有效租户';
    END IF;
    IF v_ctx_tenant <> p_tenant_id THEN
      RAISE EXCEPTION 'TENANT_MISMATCH: 上下文租户 (%) 与传入租户 (%) 不一致', v_ctx_tenant, p_tenant_id;
    END IF;
  END IF;

  SELECT * INTO v_active_epoch
  FROM admin_ai_audit_epochs
  WHERE tenant_id = p_tenant_id AND status = 'active'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NO_ACTIVE_EPOCH: 租户当前无活跃 AI 审计纪元可结转';
  END IF;

  UPDATE admin_ai_audit_epochs
  SET status = 'archived',
      terminal_hash = v_active_epoch.latest_hash,
      archived_at = v_now,
      updated_at = v_now
  WHERE id = v_active_epoch.id;

  v_new_epoch_id := 'aiepoch_' || md5(p_tenant_id || '::' || extract(epoch from v_now)::text || '::' || gen_random_uuid()::text);

  INSERT INTO admin_ai_audit_epochs (
    id, tenant_id, epoch_start, genesis_hash, latest_hash, prev_epoch_id, record_count, status, created_at, updated_at
  ) VALUES (
    v_new_epoch_id, p_tenant_id, v_now, v_active_epoch.latest_hash, v_active_epoch.latest_hash, v_active_epoch.id, 0, 'active', v_now, v_now
  );

  RETURN jsonb_build_object(
    'tenantId', p_tenant_id,
    'archivedEpochId', v_active_epoch.id,
    'terminalHash', v_active_epoch.latest_hash,
    'newEpochId', v_new_epoch_id,
    'reason', p_reason
  );
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_ai_audit_get_my_rule()
RETURNS TABLE (
  id VARCHAR,
  tenant_id TEXT,
  retention_days INTEGER,
  archive_before_drop BOOLEAN,
  updated_by TEXT,
  updated_at TIMESTAMPTZ,
  is_default BOOLEAN
)
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_tenant VARCHAR;
BEGIN
  IF NOT fn_admin2_is_context_authorized() THEN
    RAISE EXCEPTION 'UNAUTHORIZED_CONTEXT: 必须持有经认证签名的有效租户会话';
  END IF;

  v_tenant := current_setting('app.current_tenant_id', true);
  IF v_tenant IS NULL OR v_tenant = '' THEN
    RAISE EXCEPTION 'INVALID_TENANT: 当前上下文未绑定有效租户';
  END IF;

  RETURN QUERY
  SELECT r.id, r.tenant_id, r.retention_days, r.archive_before_drop, r.updated_by, r.updated_at, false AS is_default
  FROM admin_ai_audit_retention_rules r
  WHERE r.tenant_id = v_tenant
  LIMIT 1;

  IF FOUND THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT r.id, r.tenant_id, r.retention_days, r.archive_before_drop, r.updated_by, r.updated_at, true AS is_default
  FROM admin_ai_audit_retention_rules r
  WHERE r.tenant_id IS NULL
  LIMIT 1;
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_ai_audit_cleanup_epoch(p_tenant_id VARCHAR)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_retention_days INTEGER;
  v_archive_before_drop BOOLEAN;
  v_cutoff TIMESTAMPTZ;
  v_purged_count INTEGER := 0;
  v_epoch RECORD;
  v_retained_count INTEGER;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id = '' THEN
    RAISE EXCEPTION 'INVALID_TENANT: 必须指定目标租户';
  END IF;

  SELECT retention_days, archive_before_drop INTO v_retention_days, v_archive_before_drop
  FROM admin_ai_audit_retention_rules
  WHERE tenant_id = p_tenant_id
  LIMIT 1;

  IF v_retention_days IS NULL THEN
    SELECT retention_days, archive_before_drop INTO v_retention_days, v_archive_before_drop
    FROM admin_ai_audit_retention_rules
    WHERE tenant_id IS NULL
    LIMIT 1;
  END IF;

  IF v_retention_days IS NULL THEN
    v_retention_days := 180;
    v_archive_before_drop := true;
  END IF;

  IF v_retention_days < 7 THEN
    v_retention_days := 7;
  END IF;

  v_cutoff := clock_timestamp() - (v_retention_days || ' days')::interval;

  FOR v_epoch IN
    SELECT id FROM admin_ai_audit_epochs
    WHERE tenant_id = p_tenant_id AND status = 'archived'
  LOOP
    SELECT COUNT(*) INTO v_retained_count
    FROM admin_ai_audit_logs
    WHERE epoch_id = v_epoch.id
      AND created_at >= v_cutoff;

    IF v_retained_count = 0 THEN
      DELETE FROM admin_ai_audit_epochs WHERE id = v_epoch.id;
      v_purged_count := v_purged_count + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'tenantId', p_tenant_id,
    'retentionDays', v_retention_days,
    'archiveBeforeDrop', v_archive_before_drop,
    'purgedEpochCount', v_purged_count
  );
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_ai_audit_get_active_tenants()
RETURNS TABLE (tenant_id TEXT)
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
BEGIN
  RETURN QUERY
  SELECT DISTINCT e.tenant_id
  FROM admin_ai_audit_epochs e
  WHERE e.tenant_id IS NOT NULL;
END;
$$;

-- 12. M16 模型供应商配置与 AES-256-GCM 凭据金库表
CREATE TABLE IF NOT EXISTS admin_ai_model_providers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  provider_id VARCHAR(64) NOT NULL,
  display_name VARCHAR(120) NOT NULL,
  vendor_preset VARCHAR(40) NOT NULL DEFAULT 'deepseek',
  driver_type VARCHAR(20) NOT NULL DEFAULT 'deepseek',
  base_url VARCHAR(500),
  api_key_ciphertext TEXT NOT NULL,
  api_key_masked VARCHAR(64) NOT NULL,
  key_version VARCHAR(16) NOT NULL DEFAULT 'v1',
  default_model_id VARCHAR(120) NOT NULL,
  models JSONB NOT NULL DEFAULT '[]'::jsonb,
  headers JSONB NOT NULL DEFAULT '{}'::jsonb,
  organization VARCHAR(120),
  timeout_ms INTEGER NOT NULL DEFAULT 60000,
  is_default BOOLEAN NOT NULL DEFAULT false,
  enabled BOOLEAN NOT NULL DEFAULT true,
  last_test_status VARCHAR(20),
  last_test_message TEXT,
  last_tested_at TIMESTAMPTZ,
  created_by TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_model_providers_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT uq_ai_model_providers_tenant_provider UNIQUE (tenant_id, provider_id),
  CONSTRAINT chk_ai_model_providers_driver CHECK (driver_type IN ('deepseek', 'openai')),
  CONSTRAINT chk_ai_model_providers_timeout CHECK (timeout_ms >= 1000 AND timeout_ms <= 600000)
);

CREATE INDEX IF NOT EXISTS idx_ai_model_providers_tenant
  ON admin_ai_model_providers (tenant_id, enabled, updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_model_providers_tenant_default
  ON admin_ai_model_providers (tenant_id)
  WHERE is_default = true;

COMMENT ON TABLE admin_ai_model_providers IS 'AI 模型供应商配置与 AES-256-GCM 凭据金库表';
COMMENT ON COLUMN admin_ai_model_providers.id IS '供应商配置主键 (aiprv_ 前缀)';
COMMENT ON COLUMN admin_ai_model_providers.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_model_providers.provider_id IS '供应商编码标识（租户内唯一，如 deepseek-official / siliconflow）';
COMMENT ON COLUMN admin_ai_model_providers.display_name IS '供应商展示名称';
COMMENT ON COLUMN admin_ai_model_providers.vendor_preset IS '厂商预设模板标识（deepseek/siliconflow/volcengine/dashscope/moonshot/openai/ollama/custom）';
COMMENT ON COLUMN admin_ai_model_providers.driver_type IS '底层 AI SDK 驱动类型（deepseek | openai）';
COMMENT ON COLUMN admin_ai_model_providers.base_url IS 'API 基础端点 URL';
COMMENT ON COLUMN admin_ai_model_providers.api_key_ciphertext IS 'AES-256-GCM 加密后的 API Key 密文信封';
COMMENT ON COLUMN admin_ai_model_providers.api_key_masked IS '脱敏展示的 API Key 掩码预览串';
COMMENT ON COLUMN admin_ai_model_providers.key_version IS '凭据加密主密钥版本号';
COMMENT ON COLUMN admin_ai_model_providers.default_model_id IS '该供应商下默认模型 ID';
COMMENT ON COLUMN admin_ai_model_providers.models IS '可用模型列表及能力元数据 JSONB';
COMMENT ON COLUMN admin_ai_model_providers.headers IS '附加 HTTP 请求头 JSONB';
COMMENT ON COLUMN admin_ai_model_providers.organization IS '可选 OpenAI 组织 ID';
COMMENT ON COLUMN admin_ai_model_providers.timeout_ms IS '单次模型请求超时毫秒数（1000~600000）';
COMMENT ON COLUMN admin_ai_model_providers.is_default IS '是否为当前租户默认供应商';
COMMENT ON COLUMN admin_ai_model_providers.enabled IS '是否启用该供应商';
COMMENT ON COLUMN admin_ai_model_providers.last_test_status IS '最近一次连通性探测状态（SUCCESS | FAILED）';
COMMENT ON COLUMN admin_ai_model_providers.last_test_message IS '最近一次连通性探测结果说明';
COMMENT ON COLUMN admin_ai_model_providers.last_tested_at IS '最近一次连通性探测时间';
COMMENT ON COLUMN admin_ai_model_providers.created_by IS '创建成员 ID';
COMMENT ON COLUMN admin_ai_model_providers.updated_by IS '最后更新成员 ID';
COMMENT ON COLUMN admin_ai_model_providers.created_at IS '创建时间';
COMMENT ON COLUMN admin_ai_model_providers.updated_at IS '最后更新时间';

ALTER TABLE admin_ai_model_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_model_providers FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_model_providers_tenant_isolation ON admin_ai_model_providers;
CREATE POLICY p_ai_model_providers_tenant_isolation ON admin_ai_model_providers
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );




-- 13. M18 用户跨会话长期记忆主表
CREATE TABLE IF NOT EXISTS admin_ai_user_memories (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  category VARCHAR(32) NOT NULL DEFAULT 'preference',
  fact_key VARCHAR(128) NOT NULL,
  content TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0.85,
  source VARCHAR(16) NOT NULL DEFAULT 'auto',
  source_session_id TEXT,
  hit_count INTEGER NOT NULL DEFAULT 0,
  is_pinned BOOLEAN NOT NULL DEFAULT false,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_user_memories_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT uq_ai_user_memories_owner_key UNIQUE (tenant_id, member_id, fact_key),
  CONSTRAINT chk_ai_user_memories_category CHECK (
    category IN ('preference', 'profile', 'workflow_habit', 'domain_fact')
  ),
  CONSTRAINT chk_ai_user_memories_source CHECK (source IN ('auto', 'manual')),
  CONSTRAINT chk_ai_user_memories_confidence CHECK (confidence >= 0 AND confidence <= 1)
);

CREATE INDEX IF NOT EXISTS idx_ai_user_memories_owner_rank
  ON admin_ai_user_memories (tenant_id, member_id, is_pinned DESC, updated_at DESC);

COMMENT ON TABLE admin_ai_user_memories IS 'AI 用户跨会话长期记忆表';
COMMENT ON COLUMN admin_ai_user_memories.id IS '长期记忆主键 (aimem_ 前缀)';
COMMENT ON COLUMN admin_ai_user_memories.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_user_memories.member_id IS '所属成员 ID（成员级物理隔离归属）';
COMMENT ON COLUMN admin_ai_user_memories.category IS '记忆分类（preference 偏好习惯 / profile 个人画像 / workflow_habit 工作习惯 / domain_fact 业务事实）';
COMMENT ON COLUMN admin_ai_user_memories.fact_key IS '事实幂等覆盖键（同成员同键自动覆盖更新）';
COMMENT ON COLUMN admin_ai_user_memories.content IS '经防注入与 PII 脱敏后的记忆事实文本';
COMMENT ON COLUMN admin_ai_user_memories.confidence IS '提取置信度（0~1）';
COMMENT ON COLUMN admin_ai_user_memories.source IS '记忆来源（auto 自动沉淀 / manual 手动添加）';
COMMENT ON COLUMN admin_ai_user_memories.source_session_id IS '自动提取时的来源会话 ID';
COMMENT ON COLUMN admin_ai_user_memories.hit_count IS '历史跨会话注入命中次数';
COMMENT ON COLUMN admin_ai_user_memories.is_pinned IS '是否置顶优先注入';
COMMENT ON COLUMN admin_ai_user_memories.last_used_at IS '最近一次被召回注入对话的时间';
COMMENT ON COLUMN admin_ai_user_memories.created_at IS '创建时间';
COMMENT ON COLUMN admin_ai_user_memories.updated_at IS '最后更新时间';

ALTER TABLE admin_ai_user_memories ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_user_memories FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_user_memories_tenant_isolation ON admin_ai_user_memories;
CREATE POLICY p_ai_user_memories_tenant_isolation ON admin_ai_user_memories
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );



-- 14. M18 用户长期记忆偏好开关表
CREATE TABLE IF NOT EXISTS admin_ai_user_memory_settings (
  tenant_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  memory_enabled BOOLEAN NOT NULL DEFAULT true,
  auto_extract_enabled BOOLEAN NOT NULL DEFAULT true,
  max_inject_items INTEGER NOT NULL DEFAULT 20,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, member_id),
  CONSTRAINT fk_ai_user_memory_settings_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT chk_ai_user_memory_settings_max CHECK (max_inject_items >= 1 AND max_inject_items <= 50)
);

COMMENT ON TABLE admin_ai_user_memory_settings IS 'AI 用户长期记忆治理开关配置表';
COMMENT ON COLUMN admin_ai_user_memory_settings.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_user_memory_settings.member_id IS '所属成员 ID';
COMMENT ON COLUMN admin_ai_user_memory_settings.memory_enabled IS '是否开启长期记忆功能总开关';
COMMENT ON COLUMN admin_ai_user_memory_settings.auto_extract_enabled IS '是否在对话中自动沉淀新偏好';
COMMENT ON COLUMN admin_ai_user_memory_settings.max_inject_items IS '单轮对话最多注入的记忆条数（1~50）';
COMMENT ON COLUMN admin_ai_user_memory_settings.updated_at IS '最后更新时间';

ALTER TABLE admin_ai_user_memory_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_user_memory_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_user_memory_settings_tenant_isolation ON admin_ai_user_memory_settings;
CREATE POLICY p_ai_user_memory_settings_tenant_isolation ON admin_ai_user_memory_settings
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );




-- 15. M19 企业知识库文档主表
CREATE TABLE IF NOT EXISTS admin_ai_knowledge_documents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  category_id VARCHAR(64) NOT NULL DEFAULT 'general',
  title VARCHAR(200) NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(120),
  version INTEGER NOT NULL DEFAULT 1,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  content_hash VARCHAR(64) NOT NULL,
  parent_chunk_count INTEGER NOT NULL DEFAULT 0,
  child_chunk_count INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_kb_docs_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT chk_ai_kb_docs_status CHECK (status IN ('active', 'archived')),
  CONSTRAINT chk_ai_kb_docs_version CHECK (version >= 1)
);

CREATE INDEX IF NOT EXISTS idx_ai_kb_docs_tenant_cat
  ON admin_ai_knowledge_documents (tenant_id, category_id, updated_at DESC);

COMMENT ON TABLE admin_ai_knowledge_documents IS 'AI 企业知识库文档主表';
COMMENT ON COLUMN admin_ai_knowledge_documents.id IS '知识库文档主键 (aikbd_ 前缀)';
COMMENT ON COLUMN admin_ai_knowledge_documents.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_knowledge_documents.category_id IS '知识分类标识（用于权限白名单过滤）';
COMMENT ON COLUMN admin_ai_knowledge_documents.title IS '文档标题';
COMMENT ON COLUMN admin_ai_knowledge_documents.file_name IS '原始上传文件名';
COMMENT ON COLUMN admin_ai_knowledge_documents.mime_type IS '原始 MIME 类型';
COMMENT ON COLUMN admin_ai_knowledge_documents.version IS '文档递增版本号（覆盖更新递增）';
COMMENT ON COLUMN admin_ai_knowledge_documents.status IS '文档状态（active 生效中 / archived 已归档）';
COMMENT ON COLUMN admin_ai_knowledge_documents.content_hash IS '正文 SHA-256 哈希摘要';
COMMENT ON COLUMN admin_ai_knowledge_documents.parent_chunk_count IS '关联父段落总数';
COMMENT ON COLUMN admin_ai_knowledge_documents.child_chunk_count IS '关联子切片总数';
COMMENT ON COLUMN admin_ai_knowledge_documents.created_by IS '创建成员 ID';
COMMENT ON COLUMN admin_ai_knowledge_documents.updated_by IS '最后更新成员 ID';
COMMENT ON COLUMN admin_ai_knowledge_documents.created_at IS '创建时间';
COMMENT ON COLUMN admin_ai_knowledge_documents.updated_at IS '最后更新时间';

ALTER TABLE admin_ai_knowledge_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_knowledge_documents FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_kb_docs_tenant_isolation ON admin_ai_knowledge_documents;
CREATE POLICY p_ai_kb_docs_tenant_isolation ON admin_ai_knowledge_documents
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );



-- 16. M19 企业知识库父段落表
CREATE TABLE IF NOT EXISTS admin_ai_knowledge_parent_chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  category_id VARCHAR(64) NOT NULL DEFAULT 'general',
  chunk_index INTEGER NOT NULL,
  section_title VARCHAR(200),
  page_number INTEGER,
  content TEXT NOT NULL,
  token_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_kb_parent_doc FOREIGN KEY (document_id)
    REFERENCES admin_ai_knowledge_documents(id) ON DELETE CASCADE,
  CONSTRAINT fk_ai_kb_parent_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT uq_ai_kb_parent_doc_idx UNIQUE (document_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_ai_kb_parent_tenant_doc
  ON admin_ai_knowledge_parent_chunks (tenant_id, document_id, chunk_index ASC);

COMMENT ON TABLE admin_ai_knowledge_parent_chunks IS 'AI 企业知识库父级上下文段落表（用于检索回溯完整条款原文）';
COMMENT ON COLUMN admin_ai_knowledge_parent_chunks.id IS '父段落主键 (aikbp_ 前缀)';
COMMENT ON COLUMN admin_ai_knowledge_parent_chunks.document_id IS '所属文档 ID（删除文档级联硬删除）';
COMMENT ON COLUMN admin_ai_knowledge_parent_chunks.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_knowledge_parent_chunks.category_id IS '冗余分类标识（加速分类隔离）';
COMMENT ON COLUMN admin_ai_knowledge_parent_chunks.chunk_index IS '文档内父段落序号';
COMMENT ON COLUMN admin_ai_knowledge_parent_chunks.section_title IS '所属章节或标题';
COMMENT ON COLUMN admin_ai_knowledge_parent_chunks.page_number IS '所在页码';
COMMENT ON COLUMN admin_ai_knowledge_parent_chunks.content IS '父段落完整文本内容';
COMMENT ON COLUMN admin_ai_knowledge_parent_chunks.token_count IS '估算 Token 数';
COMMENT ON COLUMN admin_ai_knowledge_parent_chunks.created_at IS '创建时间';

ALTER TABLE admin_ai_knowledge_parent_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_knowledge_parent_chunks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_kb_parent_tenant_isolation ON admin_ai_knowledge_parent_chunks;
CREATE POLICY p_ai_kb_parent_tenant_isolation ON admin_ai_knowledge_parent_chunks
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );



-- 17. M19 企业知识库子切片检索表
CREATE TABLE IF NOT EXISTS admin_ai_knowledge_child_chunks (
  id TEXT PRIMARY KEY,
  parent_chunk_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  category_id VARCHAR(64) NOT NULL DEFAULT 'general',
  chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL,
  token_count INTEGER NOT NULL DEFAULT 0,
  embedding_json JSONB,
  search_tsv TSVECTOR,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_kb_child_parent FOREIGN KEY (parent_chunk_id)
    REFERENCES admin_ai_knowledge_parent_chunks(id) ON DELETE CASCADE,
  CONSTRAINT fk_ai_kb_child_doc FOREIGN KEY (document_id)
    REFERENCES admin_ai_knowledge_documents(id) ON DELETE CASCADE,
  CONSTRAINT fk_ai_kb_child_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ai_kb_child_tenant_cat_doc
  ON admin_ai_knowledge_child_chunks (tenant_id, category_id, document_id);
CREATE INDEX IF NOT EXISTS idx_ai_kb_child_search_tsv
  ON admin_ai_knowledge_child_chunks USING GIN (search_tsv);

COMMENT ON TABLE admin_ai_knowledge_child_chunks IS 'AI 企业知识库子级检索切片表（双路向量与全文索引载体）';
COMMENT ON COLUMN admin_ai_knowledge_child_chunks.id IS '子切片主键 (aikbc_ 前缀)';
COMMENT ON COLUMN admin_ai_knowledge_child_chunks.parent_chunk_id IS '所属父段落 ID（级联硬删除）';
COMMENT ON COLUMN admin_ai_knowledge_child_chunks.document_id IS '所属文档 ID（级联硬删除）';
COMMENT ON COLUMN admin_ai_knowledge_child_chunks.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_knowledge_child_chunks.category_id IS '冗余分类标识（加速权限过滤）';
COMMENT ON COLUMN admin_ai_knowledge_child_chunks.chunk_index IS '文档内子切片序号';
COMMENT ON COLUMN admin_ai_knowledge_child_chunks.content IS '子切片检索文本（~200 Tokens）';
COMMENT ON COLUMN admin_ai_knowledge_child_chunks.token_count IS '估算 Token 数';
COMMENT ON COLUMN admin_ai_knowledge_child_chunks.embedding_json IS '稠密向量 JSONB 存储（兼容无 pgvector 环境）';
COMMENT ON COLUMN admin_ai_knowledge_child_chunks.search_tsv IS 'PostgreSQL 全文检索向量（GIN 索引）';
COMMENT ON COLUMN admin_ai_knowledge_child_chunks.created_at IS '创建时间';

ALTER TABLE admin_ai_knowledge_child_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_knowledge_child_chunks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_kb_child_tenant_isolation ON admin_ai_knowledge_child_chunks;
CREATE POLICY p_ai_kb_child_tenant_isolation ON admin_ai_knowledge_child_chunks
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );



-- 18. M20 租户级 AI 技能红线策略表
CREATE TABLE IF NOT EXISTS admin_ai_skill_policies (
  tenant_id TEXT NOT NULL,
  skill_id VARCHAR(64) NOT NULL,
  policy VARCHAR(20) NOT NULL DEFAULT 'optional',
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, skill_id),
  CONSTRAINT fk_ai_skill_policy_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT chk_ai_skill_policy_mode CHECK (policy IN ('mandatory', 'optional', 'disabled'))
);

COMMENT ON TABLE admin_ai_skill_policies IS 'AI 技能包租户级管理员红线策略表（mandatory/optional/disabled）';
COMMENT ON COLUMN admin_ai_skill_policies.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_skill_policies.skill_id IS '技能唯一标识 (SkillManifest.id)';
COMMENT ON COLUMN admin_ai_skill_policies.policy IS '治理策略 (mandatory 强制开启 / optional 允许自主开关 / disabled 全局禁用)';
COMMENT ON COLUMN admin_ai_skill_policies.updated_by IS '最后修改人成员 ID';
COMMENT ON COLUMN admin_ai_skill_policies.updated_at IS '最后更新时间';

ALTER TABLE admin_ai_skill_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_skill_policies FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_skill_policy_tenant_isolation ON admin_ai_skill_policies;
CREATE POLICY p_ai_skill_policy_tenant_isolation ON admin_ai_skill_policies
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );



-- 19. M20 用户默认 AI 技能偏好表
CREATE TABLE IF NOT EXISTS admin_ai_user_skill_preferences (
  tenant_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  skill_id VARCHAR(64) NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, member_id, skill_id),
  CONSTRAINT fk_ai_user_skill_pref_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE
);

COMMENT ON TABLE admin_ai_user_skill_preferences IS 'AI 技能包用户个人默认启停偏好表';
COMMENT ON COLUMN admin_ai_user_skill_preferences.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_user_skill_preferences.member_id IS '所属租户成员 ID (membershipId)';
COMMENT ON COLUMN admin_ai_user_skill_preferences.skill_id IS '技能唯一标识 (SkillManifest.id)';
COMMENT ON COLUMN admin_ai_user_skill_preferences.enabled IS '个人默认是否启用';
COMMENT ON COLUMN admin_ai_user_skill_preferences.updated_at IS '最后更新时间';

ALTER TABLE admin_ai_user_skill_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_user_skill_preferences FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_user_skill_pref_tenant_isolation ON admin_ai_user_skill_preferences;
CREATE POLICY p_ai_user_skill_pref_tenant_isolation ON admin_ai_user_skill_preferences
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );
-- 20. M22 外部 MCP Server 连接配置与加密凭据表
CREATE TABLE IF NOT EXISTS admin_ai_mcp_servers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  server_key VARCHAR(64) NOT NULL,
  display_name VARCHAR(120) NOT NULL,
  transport_type VARCHAR(32) NOT NULL DEFAULT 'streamable_http',
  endpoint_url TEXT,
  command TEXT,
  args_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  headers_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  auth_type VARCHAR(24) NOT NULL DEFAULT 'none',
  auth_ciphertext TEXT,
  auth_masked VARCHAR(64),
  trusted_domains JSONB NOT NULL DEFAULT '[]'::jsonb,
  timeout_ms INTEGER NOT NULL DEFAULT 15000,
  enabled BOOLEAN NOT NULL DEFAULT true,
  last_status VARCHAR(32),
  last_error TEXT,
  created_by TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_mcp_servers_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT uq_ai_mcp_servers_tenant_key UNIQUE (tenant_id, server_key)
);

COMMENT ON TABLE admin_ai_mcp_servers IS 'AI 外部 MCP Server 连接配置与 AES-GCM 加密凭据表';
COMMENT ON COLUMN admin_ai_mcp_servers.id IS 'MCP Server 配置记录唯一主键 (aimcp_ 前缀)';
COMMENT ON COLUMN admin_ai_mcp_servers.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_mcp_servers.server_key IS '租户内唯一 Server 标识，用于工具命名空间 mcp__<server_key>__<tool>';
COMMENT ON COLUMN admin_ai_mcp_servers.display_name IS '展示名称';
COMMENT ON COLUMN admin_ai_mcp_servers.transport_type IS '传输协议类型 (stdio / sse / streamable_http)';
COMMENT ON COLUMN admin_ai_mcp_servers.endpoint_url IS 'HTTP / SSE 端点 URL';
COMMENT ON COLUMN admin_ai_mcp_servers.command IS 'Stdio 子进程启动命令';
COMMENT ON COLUMN admin_ai_mcp_servers.args_json IS 'Stdio 启动参数数组 JSONB';
COMMENT ON COLUMN admin_ai_mcp_servers.headers_json IS '自定义 HTTP 请求头字典 JSONB';
COMMENT ON COLUMN admin_ai_mcp_servers.auth_type IS '鉴权方式 (none / bearer / oauth2)';
COMMENT ON COLUMN admin_ai_mcp_servers.auth_ciphertext IS 'AES-256-GCM 加密后的 Bearer / OAuth2 凭据密文';
COMMENT ON COLUMN admin_ai_mcp_servers.auth_masked IS '脱敏展示的凭据掩码（如 sk-****1234）';
COMMENT ON COLUMN admin_ai_mcp_servers.trusted_domains IS '允许出网访问的信任域名白名单 JSONB';
COMMENT ON COLUMN admin_ai_mcp_servers.timeout_ms IS '单次 RPC 请求超时时间（毫秒）';
COMMENT ON COLUMN admin_ai_mcp_servers.enabled IS '是否启用该外部 MCP Server';
COMMENT ON COLUMN admin_ai_mcp_servers.last_status IS '最近一次连接状态 (CONNECTED / RECONNECTING / OFFLINE / AUTH_REQUIRED)';
COMMENT ON COLUMN admin_ai_mcp_servers.last_error IS '最近一次连接或鉴权异常摘要';
COMMENT ON COLUMN admin_ai_mcp_servers.created_by IS '创建人成员 ID';
COMMENT ON COLUMN admin_ai_mcp_servers.updated_by IS '最后修改人成员 ID';
COMMENT ON COLUMN admin_ai_mcp_servers.created_at IS '创建时间';
COMMENT ON COLUMN admin_ai_mcp_servers.updated_at IS '最后更新时间';

CREATE INDEX IF NOT EXISTS idx_ai_mcp_servers_tenant_enabled
  ON admin_ai_mcp_servers (tenant_id, enabled, server_key);

ALTER TABLE admin_ai_mcp_servers ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_mcp_servers FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_mcp_servers_tenant_isolation ON admin_ai_mcp_servers;
CREATE POLICY p_ai_mcp_servers_tenant_isolation ON admin_ai_mcp_servers
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );

-- 21. M23 租户配额与速率限制配置表
CREATE TABLE IF NOT EXISTS admin_ai_tenant_quotas (
  tenant_id TEXT PRIMARY KEY,
  rpm_limit INTEGER NOT NULL DEFAULT 60,
  tpm_limit INTEGER NOT NULL DEFAULT 200000,
  daily_token_limit BIGINT NOT NULL DEFAULT 2000000,
  monthly_token_limit BIGINT NOT NULL DEFAULT 50000000,
  monthly_budget_cny NUMERIC(12, 4),
  budget_warn_ratio NUMERIC(4, 3) NOT NULL DEFAULT 0.800,
  budget_hard_cap_enabled BOOLEAN NOT NULL DEFAULT true,
  enabled BOOLEAN NOT NULL DEFAULT true,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_tenant_quotas_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE
);

ALTER TABLE admin_ai_tenant_quotas ADD COLUMN IF NOT EXISTS monthly_budget_cny NUMERIC(12, 4);
ALTER TABLE admin_ai_tenant_quotas ADD COLUMN IF NOT EXISTS budget_warn_ratio NUMERIC(4, 3) NOT NULL DEFAULT 0.800;
ALTER TABLE admin_ai_tenant_quotas ADD COLUMN IF NOT EXISTS budget_hard_cap_enabled BOOLEAN NOT NULL DEFAULT true;

COMMENT ON TABLE admin_ai_tenant_quotas IS 'AI 租户配额与 TPM/RPM 速率限制配置表';
COMMENT ON COLUMN admin_ai_tenant_quotas.tenant_id IS '所属租户 ID（主键）';
COMMENT ON COLUMN admin_ai_tenant_quotas.rpm_limit IS '每分钟最大请求数 (RPM)';
COMMENT ON COLUMN admin_ai_tenant_quotas.tpm_limit IS '每分钟最大 Token 吞吐量 (TPM)';
COMMENT ON COLUMN admin_ai_tenant_quotas.daily_token_limit IS '每日 Token 总配额上限';
COMMENT ON COLUMN admin_ai_tenant_quotas.monthly_token_limit IS '每月 Token 总配额上限';
COMMENT ON COLUMN admin_ai_tenant_quotas.monthly_budget_cny IS '月度费用预算上限（人民币元，空表示不限金额）';
COMMENT ON COLUMN admin_ai_tenant_quotas.budget_warn_ratio IS '月度预算软告警阈值比例（默认 0.800 即 80%）';
COMMENT ON COLUMN admin_ai_tenant_quotas.budget_hard_cap_enabled IS '是否启用月度预算 100% 物理硬熔断';
COMMENT ON COLUMN admin_ai_tenant_quotas.enabled IS '是否启用配额与速率限制';
COMMENT ON COLUMN admin_ai_tenant_quotas.updated_by IS '最后修改人成员 ID';
COMMENT ON COLUMN admin_ai_tenant_quotas.updated_at IS '最后更新时间';

ALTER TABLE admin_ai_tenant_quotas ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_tenant_quotas FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_tenant_quotas_isolation ON admin_ai_tenant_quotas;
CREATE POLICY p_ai_tenant_quotas_isolation ON admin_ai_tenant_quotas
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );

-- 22. M23 三维 Token 用量与成本核算流水表
CREATE TABLE IF NOT EXISTS admin_ai_usage_ledger (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  session_id TEXT,
  task_id TEXT,
  model_id VARCHAR(120) NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  cache_hit_tokens INTEGER NOT NULL DEFAULT 0,
  cache_miss_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_cny NUMERIC(14, 6) NOT NULL DEFAULT 0,
  cache_saved_cny NUMERIC(14, 6) NOT NULL DEFAULT 0,
  ttft_ms INTEGER,
  duration_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_usage_ledger_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE
);

COMMENT ON TABLE admin_ai_usage_ledger IS 'AI 三维 Token 用量、缓存命中与成本核算流水表';
COMMENT ON COLUMN admin_ai_usage_ledger.id IS '用量流水唯一主键 (aiuse_ 前缀)';
COMMENT ON COLUMN admin_ai_usage_ledger.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_usage_ledger.member_id IS '调用成员 ID';
COMMENT ON COLUMN admin_ai_usage_ledger.session_id IS '关联会话 ID';
COMMENT ON COLUMN admin_ai_usage_ledger.task_id IS '关联推演任务 ID';
COMMENT ON COLUMN admin_ai_usage_ledger.model_id IS '实际消费模型 ID';
COMMENT ON COLUMN admin_ai_usage_ledger.prompt_tokens IS '输入 Token 消耗量';
COMMENT ON COLUMN admin_ai_usage_ledger.completion_tokens IS '输出 Token 消耗量';
COMMENT ON COLUMN admin_ai_usage_ledger.total_tokens IS '总 Token 消耗量';
COMMENT ON COLUMN admin_ai_usage_ledger.cache_hit_tokens IS 'Prompt Cache 命中 Token 数';
COMMENT ON COLUMN admin_ai_usage_ledger.cache_miss_tokens IS 'Prompt Cache 未命中 Token 数';
COMMENT ON COLUMN admin_ai_usage_ledger.estimated_cost_cny IS '估算净费用（人民币元）';
COMMENT ON COLUMN admin_ai_usage_ledger.cache_saved_cny IS 'Prompt Cache 命中节省费用（人民币元）';
COMMENT ON COLUMN admin_ai_usage_ledger.ttft_ms IS '首字延迟 TTFT（毫秒）';
COMMENT ON COLUMN admin_ai_usage_ledger.duration_ms IS '端到端总耗时（毫秒）';
COMMENT ON COLUMN admin_ai_usage_ledger.created_at IS '记账创建时间';

CREATE INDEX IF NOT EXISTS idx_ai_usage_ledger_tenant_created
  ON admin_ai_usage_ledger (tenant_id, created_at DESC);

ALTER TABLE admin_ai_usage_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_usage_ledger FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_usage_ledger_isolation ON admin_ai_usage_ledger;
CREATE POLICY p_ai_usage_ledger_isolation ON admin_ai_usage_ledger
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );

-- 23. M25 会话分叉闭包表 (REQ-02-13)
CREATE TABLE IF NOT EXISTS admin_ai_session_closure (
  tenant_id TEXT NOT NULL,
  ancestor_id TEXT NOT NULL,
  descendant_id TEXT NOT NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, ancestor_id, descendant_id),
  CONSTRAINT fk_ai_session_closure_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT fk_ai_session_closure_ancestor FOREIGN KEY (tenant_id, ancestor_id)
    REFERENCES admin_ai_sessions(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_ai_session_closure_descendant FOREIGN KEY (tenant_id, descendant_id)
    REFERENCES admin_ai_sessions(tenant_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE admin_ai_session_closure IS 'AI 会话分叉树闭包表（支持 O(1) 祖先/分支查询，避免深层递归）';
COMMENT ON COLUMN admin_ai_session_closure.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_session_closure.ancestor_id IS '祖先会话 ID';
COMMENT ON COLUMN admin_ai_session_closure.descendant_id IS '后代会话 ID';
COMMENT ON COLUMN admin_ai_session_closure.depth IS '祖先到后代的层级深度（自身为 0）';
COMMENT ON COLUMN admin_ai_session_closure.created_at IS '关系创建时间';

CREATE INDEX IF NOT EXISTS idx_ai_session_closure_descendant
  ON admin_ai_session_closure (tenant_id, descendant_id, depth DESC);

ALTER TABLE admin_ai_session_closure ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_session_closure FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_session_closure_isolation ON admin_ai_session_closure;
CREATE POLICY p_ai_session_closure_isolation ON admin_ai_session_closure
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );

-- 24. M25 会话只读脱敏团队分享快照表 (REQ-02-14)
CREATE TABLE IF NOT EXISTS admin_ai_session_shares (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  share_token VARCHAR(120) NOT NULL UNIQUE,
  title VARCHAR(200) NOT NULL,
  watermark_text VARCHAR(255) NOT NULL,
  signature_hash VARCHAR(128) NOT NULL,
  sanitized_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by TEXT NOT NULL,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  view_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_session_shares_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT fk_ai_session_shares_session FOREIGN KEY (tenant_id, session_id)
    REFERENCES admin_ai_sessions(tenant_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE admin_ai_session_shares IS 'AI 会话团队只读脱敏分享快照表（带租户水印与防伪签名）';
COMMENT ON COLUMN admin_ai_session_shares.id IS '分享记录唯一主键 (aishr_ 前缀)';
COMMENT ON COLUMN admin_ai_session_shares.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_session_shares.session_id IS '关联源会话 ID';
COMMENT ON COLUMN admin_ai_session_shares.share_token IS '只读访问随机分享令牌';
COMMENT ON COLUMN admin_ai_session_shares.title IS '快照标题';
COMMENT ON COLUMN admin_ai_session_shares.watermark_text IS '合规防伪水印文案（租户/创建人/时间）';
COMMENT ON COLUMN admin_ai_session_shares.signature_hash IS '快照内容 SHA-256 防伪哈希签名';
COMMENT ON COLUMN admin_ai_session_shares.sanitized_snapshot IS '经 PII 脱敏处理的只读消息快照 JSONB';
COMMENT ON COLUMN admin_ai_session_shares.created_by IS '分享创建人成员 ID';
COMMENT ON COLUMN admin_ai_session_shares.expires_at IS '链接过期时间（空表示不过期）';
COMMENT ON COLUMN admin_ai_session_shares.revoked_at IS '撤销时间（非空表示已失效）';
COMMENT ON COLUMN admin_ai_session_shares.view_count IS '累计只读访问次数';
COMMENT ON COLUMN admin_ai_session_shares.created_at IS '分享创建时间';

CREATE INDEX IF NOT EXISTS idx_ai_session_shares_session
  ON admin_ai_session_shares (tenant_id, session_id, created_at DESC);

ALTER TABLE admin_ai_session_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_session_shares FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_session_shares_isolation ON admin_ai_session_shares;
CREATE POLICY p_ai_session_shares_isolation ON admin_ai_session_shares
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );

-- 25. M25 租户级会话合规留存策略表 (REQ-02-15)
CREATE TABLE IF NOT EXISTS admin_ai_session_retention_policies (
  tenant_id TEXT PRIMARY KEY,
  retention_days INTEGER NOT NULL DEFAULT 180,
  action VARCHAR(20) NOT NULL DEFAULT 'archive',
  enabled BOOLEAN NOT NULL DEFAULT true,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_session_retention_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE
);

COMMENT ON TABLE admin_ai_session_retention_policies IS 'AI 租户级会话合规留存与定时归档销毁策略表';
COMMENT ON COLUMN admin_ai_session_retention_policies.tenant_id IS '所属租户 ID（主键）';
COMMENT ON COLUMN admin_ai_session_retention_policies.retention_days IS '会话合规保留天数（1~3650）';
COMMENT ON COLUMN admin_ai_session_retention_policies.action IS '超期处置动作 (archive 自动归档 / purge 物理清理)';
COMMENT ON COLUMN admin_ai_session_retention_policies.enabled IS '是否启用定时留存治理';
COMMENT ON COLUMN admin_ai_session_retention_policies.updated_by IS '最后修改人成员 ID';
COMMENT ON COLUMN admin_ai_session_retention_policies.updated_at IS '最后更新时间';

ALTER TABLE admin_ai_session_retention_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_session_retention_policies FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_session_retention_isolation ON admin_ai_session_retention_policies;
CREATE POLICY p_ai_session_retention_isolation ON admin_ai_session_retention_policies
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );


-- 26. M25 会话治理与留存清理 SECURITY DEFINER 受控存储函数（安全绕过账号级 RLS，严格校验租户隔离）
CREATE OR REPLACE FUNCTION fn_admin_ai_session_governance_search(
  p_tenant_id TEXT,
  p_member_id TEXT DEFAULT NULL,
  p_keyword TEXT DEFAULT NULL,
  p_status TEXT DEFAULT NULL,
  p_is_archived BOOLEAN DEFAULT NULL,
  p_from_date TIMESTAMPTZ DEFAULT NULL,
  p_to_date TIMESTAMPTZ DEFAULT NULL,
  p_limit INTEGER DEFAULT 20,
  p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_ctx_tenant TEXT := current_setting('app.current_tenant_id', true);
  v_total INTEGER := 0;
  v_items JSONB := '[]'::jsonb;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id = '' THEN
    RAISE EXCEPTION 'INVALID_TENANT: 必须指定目标租户';
  END IF;
  IF v_ctx_tenant IS NOT NULL AND v_ctx_tenant <> '' AND v_ctx_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: 租户上下文不匹配';
  END IF;

  SELECT COUNT(*)::int INTO v_total
  FROM admin_ai_sessions s
  WHERE s.tenant_id = p_tenant_id
    AND (p_member_id IS NULL OR p_member_id = '' OR s.user_id = p_member_id)
    AND (p_status IS NULL OR p_status = '' OR s.status = p_status)
    AND (p_is_archived IS NULL OR s.is_archived = p_is_archived)
    AND (p_keyword IS NULL OR p_keyword = '' OR s.title ILIKE ('%' || p_keyword || '%'))
    AND (p_from_date IS NULL OR s.updated_at >= p_from_date)
    AND (p_to_date IS NULL OR s.updated_at <= p_to_date);

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_items
  FROM (
    SELECT
      s.id,
      s.tenant_id AS "tenantId",
      s.user_id AS "userId",
      s.title,
      s.model,
      s.system_prompt AS "systemPrompt",
      s.pinned,
      s.status,
      s.is_archived AS "isArchived",
      s.forked_from_id AS "forkedFromId",
      s.forked_from_message_id AS "forkedFromMessageId",
      s.last_seq AS "lastSeq",
      s.metadata,
      s.created_at AS "createdAt",
      s.updated_at AS "updatedAt",
      s.creator,
      s.updater
    FROM admin_ai_sessions s
    WHERE s.tenant_id = p_tenant_id
      AND (p_member_id IS NULL OR p_member_id = '' OR s.user_id = p_member_id)
      AND (p_status IS NULL OR p_status = '' OR s.status = p_status)
      AND (p_is_archived IS NULL OR s.is_archived = p_is_archived)
      AND (p_keyword IS NULL OR p_keyword = '' OR s.title ILIKE ('%' || p_keyword || '%'))
      AND (p_from_date IS NULL OR s.updated_at >= p_from_date)
      AND (p_to_date IS NULL OR s.updated_at <= p_to_date)
    ORDER BY s.updated_at DESC
    LIMIT GREATEST(1, LEAST(100, COALESCE(p_limit, 20)))
    OFFSET GREATEST(0, COALESCE(p_offset, 0))
  ) t;

  RETURN jsonb_build_object('items', v_items, 'total', v_total);
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_ai_session_governance_transfer(
  p_tenant_id TEXT,
  p_from_member_id TEXT,
  p_to_member_id TEXT DEFAULT NULL,
  p_to_account_id TEXT DEFAULT NULL,
  p_archive_only BOOLEAN DEFAULT FALSE,
  p_updater TEXT DEFAULT NULL
)
RETURNS INTEGER
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_ctx_tenant TEXT := current_setting('app.current_tenant_id', true);
  v_to_account_id TEXT := NULLIF(BTRIM(p_to_account_id), '');
  v_affected INTEGER := 0;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id = '' THEN
    RAISE EXCEPTION 'INVALID_TENANT: 必须指定目标租户';
  END IF;
  IF v_ctx_tenant IS NOT NULL AND v_ctx_tenant <> '' AND v_ctx_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: 租户上下文不匹配';
  END IF;

  IF COALESCE(p_archive_only, FALSE) THEN
    UPDATE admin_ai_sessions
    SET
      is_archived = true,
      status = 'archived',
      updater = COALESCE(p_updater, updater),
      updated_at = clock_timestamp()
    WHERE tenant_id = p_tenant_id
      AND user_id = p_from_member_id
      AND status <> 'deleted';
    GET DIAGNOSTICS v_affected = ROW_COUNT;
    RETURN v_affected;
  END IF;

  IF p_to_member_id IS NULL OR p_to_member_id = '' THEN
    RAISE EXCEPTION 'INVALID_TARGET_MEMBER: 非封存模式下必须指定交接人 ID';
  END IF;

  IF v_to_account_id IS NULL THEN
    SELECT m.account_id INTO v_to_account_id
    FROM admin_memberships m
    WHERE m.tenant_id = p_tenant_id AND m.id = p_to_member_id
    LIMIT 1;
  END IF;

  IF v_to_account_id IS NULL OR v_to_account_id = '' THEN
    RAISE EXCEPTION 'TARGET_ACCOUNT_NOT_FOUND: 无法解析交接成员 % 的自然人账号 ID，请显式传入 toAccountId', p_to_member_id;
  END IF;

  UPDATE admin_ai_sessions
  SET
    user_id = p_to_member_id,
    account_id = v_to_account_id,
    updater = COALESCE(p_updater, updater),
    updated_at = clock_timestamp()
  WHERE tenant_id = p_tenant_id
    AND user_id = p_from_member_id
    AND status <> 'deleted';
  GET DIAGNOSTICS v_affected = ROW_COUNT;
  RETURN v_affected;
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_ai_session_retention_get_active_tenants()
RETURNS TABLE (tenant_id TEXT)
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
BEGIN
  RETURN QUERY
  SELECT DISTINCT s.tenant_id FROM admin_ai_sessions s WHERE s.tenant_id IS NOT NULL
  UNION
  SELECT DISTINCT p.tenant_id FROM admin_ai_session_retention_policies p WHERE p.tenant_id IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_ai_session_retention_sweep(p_tenant_id TEXT)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_ctx_tenant TEXT := current_setting('app.current_tenant_id', true);
  v_retention_days INTEGER := 180;
  v_action VARCHAR(20) := 'archive';
  v_enabled BOOLEAN := true;
  v_cutoff TIMESTAMPTZ;
  v_archived INTEGER := 0;
  v_purged INTEGER := 0;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id = '' THEN
    RAISE EXCEPTION 'INVALID_TENANT: 必须指定目标租户';
  END IF;
  IF v_ctx_tenant IS NOT NULL AND v_ctx_tenant <> '' AND v_ctx_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: 租户上下文不匹配';
  END IF;

  SELECT retention_days, action, enabled
  INTO v_retention_days, v_action, v_enabled
  FROM admin_ai_session_retention_policies
  WHERE tenant_id = p_tenant_id
  LIMIT 1;

  IF NOT FOUND THEN
    v_retention_days := 180;
    v_action := 'archive';
    v_enabled := true;
  END IF;

  IF NOT COALESCE(v_enabled, true) THEN
    RETURN jsonb_build_object('tenantsScanned', 1, 'archivedCount', 0, 'purgedCount', 0);
  END IF;

  v_cutoff := clock_timestamp() - (GREATEST(1, COALESCE(v_retention_days, 180)) || ' days')::interval;

  IF v_action = 'purge' THEN
    DELETE FROM admin_ai_sessions
    WHERE tenant_id = p_tenant_id AND updated_at <= v_cutoff;
    GET DIAGNOSTICS v_purged = ROW_COUNT;
    RETURN jsonb_build_object('tenantsScanned', 1, 'archivedCount', 0, 'purgedCount', v_purged);
  END IF;

  UPDATE admin_ai_sessions
  SET is_archived = true, status = 'archived'
  WHERE tenant_id = p_tenant_id
    AND is_archived = false
    AND status <> 'deleted'
    AND updated_at <= v_cutoff;
  GET DIAGNOSTICS v_archived = ROW_COUNT;

  RETURN jsonb_build_object('tenantsScanned', 1, 'archivedCount', v_archived, 'purgedCount', 0);
END;
$$;


-- 27. M26 高级记忆治理、向量相似度聚类与半衰期软归档表结构扩展与受控函数 (REQ-02-09)
ALTER TABLE admin_ai_user_memories
  ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS merged_into_id TEXT,
  ADD COLUMN IF NOT EXISTS merged_from_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS decay_score REAL NOT NULL DEFAULT 1.0;

COMMENT ON COLUMN admin_ai_user_memories.status IS '记忆生命周期状态 (active 活跃 / archived 已软归档 / merged 已语义合并)';
COMMENT ON COLUMN admin_ai_user_memories.archived_at IS '软归档或合并时间';
COMMENT ON COLUMN admin_ai_user_memories.merged_into_id IS '语义合并后的规范目标记忆 ID';
COMMENT ON COLUMN admin_ai_user_memories.merged_from_ids IS '由碎片记忆聚类合并生成的来源 ID 列表';
COMMENT ON COLUMN admin_ai_user_memories.decay_score IS '最近一次治理计算的半衰期有效活跃分 (0~1)';

CREATE INDEX IF NOT EXISTS idx_ai_user_memories_governance
  ON admin_ai_user_memories (tenant_id, status, is_pinned, last_used_at, updated_at);

CREATE TABLE IF NOT EXISTS admin_ai_memory_governance_policies (
  tenant_id TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT true,
  half_life_days INTEGER NOT NULL DEFAULT 30,
  archive_score_threshold REAL NOT NULL DEFAULT 0.35,
  cold_archive_days INTEGER NOT NULL DEFAULT 180,
  cluster_min_inactive_days INTEGER NOT NULL DEFAULT 14,
  similarity_threshold REAL NOT NULL DEFAULT 0.85,
  min_confidence_floor REAL NOT NULL DEFAULT 0.4,
  enable_llm_consolidation BOOLEAN NOT NULL DEFAULT false,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_memory_gov_policy_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE
);

COMMENT ON TABLE admin_ai_memory_governance_policies IS 'AI 租户级长期记忆半衰期软归档与向量聚类治理策略表';
COMMENT ON COLUMN admin_ai_memory_governance_policies.tenant_id IS '所属租户 ID（主键）';
COMMENT ON COLUMN admin_ai_memory_governance_policies.enabled IS '是否启用定时记忆冷热治理';
COMMENT ON COLUMN admin_ai_memory_governance_policies.half_life_days IS '记忆半衰期天数 (7~365)';
COMMENT ON COLUMN admin_ai_memory_governance_policies.archive_score_threshold IS '半衰期软归档有效活跃分阈值 (0.05~0.9)';
COMMENT ON COLUMN admin_ai_memory_governance_policies.cold_archive_days IS '绝对冷归档未访问天数 (14~3650)';
COMMENT ON COLUMN admin_ai_memory_governance_policies.cluster_min_inactive_days IS '触发向量聚类合并的最小未访问天数 (0~365)';
COMMENT ON COLUMN admin_ai_memory_governance_policies.similarity_threshold IS '余弦相似度合并阈值 (0.6~0.99)';
COMMENT ON COLUMN admin_ai_memory_governance_policies.min_confidence_floor IS '对话注入最低置信度过滤线 (0~1)';
COMMENT ON COLUMN admin_ai_memory_governance_policies.enable_llm_consolidation IS '是否启用 LLM 语义提炼合并';
COMMENT ON COLUMN admin_ai_memory_governance_policies.updated_by IS '最后修改人成员 ID';
COMMENT ON COLUMN admin_ai_memory_governance_policies.updated_at IS '最后更新时间';

ALTER TABLE admin_ai_memory_governance_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_memory_governance_policies FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_memory_gov_policy_isolation ON admin_ai_memory_governance_policies;
CREATE POLICY p_ai_memory_gov_policy_isolation ON admin_ai_memory_governance_policies
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );

CREATE OR REPLACE FUNCTION fn_admin_ai_memory_gov_get_active_tenants()
RETURNS TABLE (tenant_id TEXT)
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
BEGIN
  RETURN QUERY
  SELECT DISTINCT m.tenant_id FROM admin_ai_user_memories m WHERE m.tenant_id IS NOT NULL
  UNION
  SELECT DISTINCT p.tenant_id FROM admin_ai_memory_governance_policies p WHERE p.tenant_id IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_ai_memory_gov_list_candidates(
  p_tenant_id TEXT,
  p_member_id TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_ctx_tenant TEXT := current_setting('app.current_tenant_id', true);
  v_items JSONB := '[]'::jsonb;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id = '' THEN
    RAISE EXCEPTION 'INVALID_TENANT: 必须指定目标租户';
  END IF;
  IF v_ctx_tenant IS NOT NULL AND v_ctx_tenant <> '' AND v_ctx_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: 租户上下文不匹配';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_items
  FROM (
    SELECT
      id,
      tenant_id AS "tenantId",
      member_id AS "memberId",
      category,
      fact_key AS "factKey",
      content,
      confidence,
      source,
      source_session_id AS "sourceSessionId",
      hit_count AS "hitCount",
      is_pinned AS "isPinned",
      status,
      archived_at AS "archivedAt",
      merged_into_id AS "mergedIntoId",
      merged_from_ids AS "mergedFromIds",
      decay_score AS "decayScore",
      last_used_at AS "lastUsedAt",
      created_at AS "createdAt",
      updated_at AS "updatedAt"
    FROM admin_ai_user_memories
    WHERE tenant_id = p_tenant_id
      AND status = 'active'
      AND (p_member_id IS NULL OR p_member_id = '' OR member_id = p_member_id)
    ORDER BY member_id ASC, category ASC, updated_at DESC
  ) t;

  RETURN v_items;
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_ai_memory_gov_archive_batch(
  p_tenant_id TEXT,
  p_ids TEXT[],
  p_decay_scores REAL[]
)
RETURNS INTEGER
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_ctx_tenant TEXT := current_setting('app.current_tenant_id', true);
  v_affected INTEGER := 0;
  v_len INTEGER;
  v_i INTEGER;
  v_row_count INTEGER := 0;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id = '' THEN
    RAISE EXCEPTION 'INVALID_TENANT: 必须指定目标租户';
  END IF;
  IF v_ctx_tenant IS NOT NULL AND v_ctx_tenant <> '' AND v_ctx_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: 租户上下文不匹配';
  END IF;

  v_len := COALESCE(array_length(p_ids, 1), 0);
  IF v_len = 0 THEN
    RETURN 0;
  END IF;

  FOR v_i IN 1..v_len LOOP
    UPDATE admin_ai_user_memories
    SET
      status = 'archived',
      archived_at = clock_timestamp(),
      decay_score = COALESCE(p_decay_scores[v_i], decay_score),
      updated_at = clock_timestamp()
    WHERE tenant_id = p_tenant_id
      AND id = p_ids[v_i]
      AND is_pinned = false
      AND status = 'active';
    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    v_affected := v_affected + v_row_count;
  END LOOP;

  RETURN v_affected;
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_ai_memory_gov_consolidate(
  p_tenant_id TEXT,
  p_member_id TEXT,
  p_category TEXT,
  p_fact_key TEXT,
  p_content TEXT,
  p_confidence REAL,
  p_hit_count INTEGER,
  p_source_ids TEXT[],
  p_new_id TEXT
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_ctx_tenant TEXT := current_setting('app.current_tenant_id', true);
  v_saved JSONB;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id = '' THEN
    RAISE EXCEPTION 'INVALID_TENANT: 必须指定目标租户';
  END IF;
  IF v_ctx_tenant IS NOT NULL AND v_ctx_tenant <> '' AND v_ctx_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: 租户上下文不匹配';
  END IF;

  INSERT INTO admin_ai_user_memories (
    id, tenant_id, member_id, category, fact_key, content, confidence, source,
    hit_count, is_pinned, status, merged_from_ids, decay_score, last_used_at, created_at, updated_at
  ) VALUES (
    p_new_id, p_tenant_id, p_member_id, p_category, p_fact_key, p_content, p_confidence, 'auto',
    COALESCE(p_hit_count, 0), false, 'active', to_jsonb(COALESCE(p_source_ids, ARRAY[]::TEXT[])), 1.0,
    clock_timestamp(), clock_timestamp(), clock_timestamp()
  )
  ON CONFLICT (tenant_id, member_id, fact_key)
  DO UPDATE SET
    content = EXCLUDED.content,
    confidence = GREATEST(admin_ai_user_memories.confidence, EXCLUDED.confidence),
    hit_count = admin_ai_user_memories.hit_count + EXCLUDED.hit_count,
    status = 'active',
    archived_at = NULL,
    merged_into_id = NULL,
    merged_from_ids = EXCLUDED.merged_from_ids,
    decay_score = 1.0,
    updated_at = clock_timestamp()
  RETURNING jsonb_build_object(
    'id', id,
    'tenantId', tenant_id,
    'memberId', member_id,
    'category', category,
    'factKey', fact_key,
    'content', content,
    'confidence', confidence,
    'source', source,
    'hitCount', hit_count,
    'isPinned', is_pinned,
    'status', status,
    'mergedFromIds', merged_from_ids,
    'decayScore', decay_score,
    'createdAt', created_at,
    'updatedAt', updated_at
  ) INTO v_saved;

  UPDATE admin_ai_user_memories
  SET
    status = 'merged',
    merged_into_id = (v_saved->>'id'),
    archived_at = clock_timestamp(),
    updated_at = clock_timestamp()
  WHERE tenant_id = p_tenant_id
    AND member_id = p_member_id
    AND id = ANY(p_source_ids)
    AND id <> (v_saved->>'id')
    AND is_pinned = false;

  RETURN v_saved;
END;
$$;

CREATE OR REPLACE FUNCTION fn_admin_ai_memory_gov_get_policy(p_tenant_id TEXT)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_ctx_tenant TEXT := current_setting('app.current_tenant_id', true);
  v_row JSONB;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id = '' THEN
    RAISE EXCEPTION 'INVALID_TENANT: 必须指定目标租户';
  END IF;
  IF v_ctx_tenant IS NOT NULL AND v_ctx_tenant <> '' AND v_ctx_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'TENANT_CONTEXT_MISMATCH: 租户上下文不匹配';
  END IF;

  SELECT jsonb_build_object(
    'tenant_id', tenant_id,
    'enabled', enabled,
    'half_life_days', half_life_days,
    'archive_score_threshold', archive_score_threshold,
    'cold_archive_days', cold_archive_days,
    'cluster_min_inactive_days', cluster_min_inactive_days,
    'similarity_threshold', similarity_threshold,
    'min_confidence_floor', min_confidence_floor,
    'enable_llm_consolidation', enable_llm_consolidation,
    'updated_by', updated_by,
    'updated_at', updated_at
  ) INTO v_row
  FROM admin_ai_memory_governance_policies
  WHERE tenant_id = p_tenant_id
  LIMIT 1;

  RETURN v_row;
END;
$$;

-- 29. M30 租户自定义技能主表 (REQ-04-03 / REQ-04-06)
CREATE TABLE IF NOT EXISTS admin_ai_skills (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  skill_id VARCHAR(80) NOT NULL,
  name VARCHAR(120) NOT NULL,
  description TEXT NOT NULL,
  icon VARCHAR(40),
  category VARCHAR(40),
  trigger_keywords JSONB NOT NULL DEFAULT '[]'::jsonb,
  trigger_examples JSONB NOT NULL DEFAULT '[]'::jsonb,
  instruction_prompt TEXT NOT NULL,
  required_tools JSONB NOT NULL DEFAULT '[]'::jsonb,
  optional_tools JSONB NOT NULL DEFAULT '[]'::jsonb,
  bound_kb_category_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  allowed_role_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
  default_enabled BOOLEAN NOT NULL DEFAULT true,
  default_policy VARCHAR(20) NOT NULL DEFAULT 'optional',
  status VARCHAR(20) NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'disabled')),
  version_number INTEGER NOT NULL DEFAULT 1,
  version VARCHAR(32) NOT NULL DEFAULT '1.0.1',
  created_by TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_skills_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT uq_ai_skills_tenant_key UNIQUE (tenant_id, skill_id)
);

COMMENT ON TABLE admin_ai_skills IS 'AI 租户级自定义技能主表（含角色白名单与发布状态）';
COMMENT ON COLUMN admin_ai_skills.id IS '自定义技能记录主键 ID（aiskl_ 前缀）';
COMMENT ON COLUMN admin_ai_skills.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_skills.skill_id IS '业务技能唯一编码（租户内唯一，仅允许小写字母/数字/连字符）';
COMMENT ON COLUMN admin_ai_skills.name IS '技能展示名称';
COMMENT ON COLUMN admin_ai_skills.description IS '技能能力与适用场景描述';
COMMENT ON COLUMN admin_ai_skills.icon IS 'Lucide 图标名称';
COMMENT ON COLUMN admin_ai_skills.category IS '业务分类标识';
COMMENT ON COLUMN admin_ai_skills.trigger_keywords IS '强匹配触发关键词列表 JSONB';
COMMENT ON COLUMN admin_ai_skills.trigger_examples IS '意图示例句列表 JSONB';
COMMENT ON COLUMN admin_ai_skills.instruction_prompt IS '激活后动态注入的系统人设与指导指令';
COMMENT ON COLUMN admin_ai_skills.required_tools IS '强依赖工具名称列表 JSONB';
COMMENT ON COLUMN admin_ai_skills.optional_tools IS '可选增强工具名称列表 JSONB';
COMMENT ON COLUMN admin_ai_skills.bound_kb_category_ids IS '绑定的知识库分类 ID 列表 JSONB';
COMMENT ON COLUMN admin_ai_skills.allowed_role_codes IS '允许访问的角色编码白名单 JSONB（空数组表示全员可用）';
COMMENT ON COLUMN admin_ai_skills.default_enabled IS '可选策略下是否默认开启';
COMMENT ON COLUMN admin_ai_skills.default_policy IS '缺省租户治理策略 (mandatory/optional/disabled)';
COMMENT ON COLUMN admin_ai_skills.status IS '技能生命周期状态 (draft/published/disabled)';
COMMENT ON COLUMN admin_ai_skills.version_number IS '递增整数版本号';
COMMENT ON COLUMN admin_ai_skills.version IS 'SemVer 版本号字符串';
COMMENT ON COLUMN admin_ai_skills.created_by IS '创建人成员 ID';
COMMENT ON COLUMN admin_ai_skills.updated_by IS '最后更新人成员 ID';
COMMENT ON COLUMN admin_ai_skills.created_at IS '创建时间';
COMMENT ON COLUMN admin_ai_skills.updated_at IS '最后更新时间';

CREATE INDEX IF NOT EXISTS idx_ai_skills_tenant_status
  ON admin_ai_skills (tenant_id, status, updated_at DESC);

ALTER TABLE admin_ai_skills ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_skills FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_skills_isolation ON admin_ai_skills;
CREATE POLICY p_ai_skills_isolation ON admin_ai_skills
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );

-- 30. M30 租户自定义技能版本快照表
CREATE TABLE IF NOT EXISTS admin_ai_skill_versions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  skill_record_id TEXT NOT NULL,
  skill_id VARCHAR(80) NOT NULL,
  version_number INTEGER NOT NULL,
  version VARCHAR(32) NOT NULL,
  snapshot JSONB NOT NULL,
  change_note VARCHAR(300),
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_skill_versions_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT fk_ai_skill_versions_skill FOREIGN KEY (skill_record_id)
    REFERENCES admin_ai_skills(id) ON DELETE CASCADE,
  CONSTRAINT uq_ai_skill_versions_num UNIQUE (skill_record_id, version_number)
);

COMMENT ON TABLE admin_ai_skill_versions IS 'AI 自定义技能历史版本不可变快照表（支持秒级回滚）';
COMMENT ON COLUMN admin_ai_skill_versions.id IS '版本快照主键 ID（aiskv_ 前缀）';
COMMENT ON COLUMN admin_ai_skill_versions.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_skill_versions.skill_record_id IS '关联的自定义技能主表 ID';
COMMENT ON COLUMN admin_ai_skill_versions.skill_id IS '业务技能编码';
COMMENT ON COLUMN admin_ai_skill_versions.version_number IS '递增整数版本号';
COMMENT ON COLUMN admin_ai_skill_versions.version IS 'SemVer 版本号字符串';
COMMENT ON COLUMN admin_ai_skill_versions.snapshot IS '完整技能定义快照 JSONB';
COMMENT ON COLUMN admin_ai_skill_versions.change_note IS '版本变更或回滚说明';
COMMENT ON COLUMN admin_ai_skill_versions.created_by IS '修订人成员 ID';
COMMENT ON COLUMN admin_ai_skill_versions.created_at IS '版本创建时间';

CREATE INDEX IF NOT EXISTS idx_ai_skill_versions_lookup
  ON admin_ai_skill_versions (tenant_id, skill_record_id, version_number DESC);

ALTER TABLE admin_ai_skill_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_skill_versions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_skill_versions_isolation ON admin_ai_skill_versions;
CREATE POLICY p_ai_skill_versions_isolation ON admin_ai_skill_versions
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );

-- 31. M32 租户级 AI 工具应用市场插件安装表 ([REQ-08-06])
CREATE TABLE IF NOT EXISTS admin_ai_tool_plugins (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  plugin_key VARCHAR(80) NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  config_ciphertext TEXT,
  config_masked JSONB NOT NULL DEFAULT '{}'::jsonb,
  has_secret_config BOOLEAN NOT NULL DEFAULT false,
  installed_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_tool_plugins_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT uq_ai_tool_plugins_tenant_key UNIQUE (tenant_id, plugin_key)
);

COMMENT ON TABLE admin_ai_tool_plugins IS 'AI 工具应用市场租户级插件安装与热生效配置表（密钥经 AES-256-GCM 加密存储）';
COMMENT ON COLUMN admin_ai_tool_plugins.id IS '插件安装记录主键 ID（aitpl_ 前缀）';
COMMENT ON COLUMN admin_ai_tool_plugins.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_tool_plugins.plugin_key IS '工具插件唯一编码（租户内唯一）';
COMMENT ON COLUMN admin_ai_tool_plugins.enabled IS '是否启用该工具插件（热生效控制网关工具集）';
COMMENT ON COLUMN admin_ai_tool_plugins.config_ciphertext IS 'AES-256-GCM 加密后的插件配置 JSON 密文';
COMMENT ON COLUMN admin_ai_tool_plugins.config_masked IS '脱敏展示的插件配置掩码预览 JSONB';
COMMENT ON COLUMN admin_ai_tool_plugins.has_secret_config IS '是否包含加密密钥配置';
COMMENT ON COLUMN admin_ai_tool_plugins.installed_by IS '安装或最后修改人成员 ID';
COMMENT ON COLUMN admin_ai_tool_plugins.created_at IS '首次安装时间';
COMMENT ON COLUMN admin_ai_tool_plugins.updated_at IS '最后更新时间';

CREATE INDEX IF NOT EXISTS idx_ai_tool_plugins_tenant_enabled
  ON admin_ai_tool_plugins (tenant_id, enabled, updated_at DESC);

ALTER TABLE admin_ai_tool_plugins ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_tool_plugins FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_tool_plugins_isolation ON admin_ai_tool_plugins;
CREATE POLICY p_ai_tool_plugins_isolation ON admin_ai_tool_plugins
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );

-- 32. M33 分布式链路追踪与 Span 瀑布流表 (REQ-09-04, REQ-09-05)
CREATE TABLE IF NOT EXISTS admin_ai_traces (
  id TEXT PRIMARY KEY,
  trace_id VARCHAR(64) NOT NULL,
  tenant_id TEXT NOT NULL,
  member_id TEXT,
  session_id TEXT,
  task_id TEXT,
  model_id VARCHAR(120),
  status VARCHAR(20) NOT NULL DEFAULT 'ok',
  ttft_ms INTEGER,
  total_duration_ms INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_cny NUMERIC(12, 6) NOT NULL DEFAULT 0,
  error_message TEXT,
  spans_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  sampled_reason VARCHAR(20) NOT NULL DEFAULT 'random',
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_traces_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT uq_ai_traces_tenant_trace UNIQUE (tenant_id, trace_id)
);

COMMENT ON TABLE admin_ai_traces IS 'AI 对话分布式链路追踪与 Span 瀑布流时序表';
COMMENT ON COLUMN admin_ai_traces.id IS '链路记录主键 ID（aitrc_ 前缀）';
COMMENT ON COLUMN admin_ai_traces.trace_id IS 'W3C 分布式链路 Trace ID';
COMMENT ON COLUMN admin_ai_traces.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_traces.member_id IS '发起成员 ID';
COMMENT ON COLUMN admin_ai_traces.session_id IS '关联会话 ID';
COMMENT ON COLUMN admin_ai_traces.task_id IS '关联任务 ID';
COMMENT ON COLUMN admin_ai_traces.model_id IS '本次调用的模型标识';
COMMENT ON COLUMN admin_ai_traces.status IS '链路状态 (ok/error/blocked)';
COMMENT ON COLUMN admin_ai_traces.ttft_ms IS '首字延迟 TTFT（毫秒）';
COMMENT ON COLUMN admin_ai_traces.total_duration_ms IS '端到端总耗时（毫秒）';
COMMENT ON COLUMN admin_ai_traces.prompt_tokens IS '输入 Token 消耗';
COMMENT ON COLUMN admin_ai_traces.completion_tokens IS '输出 Token 消耗';
COMMENT ON COLUMN admin_ai_traces.estimated_cost_cny IS '预估费用（人民币元）';
COMMENT ON COLUMN admin_ai_traces.error_message IS '失败或熔断错误详情';
COMMENT ON COLUMN admin_ai_traces.spans_json IS '父子层级 Span 瀑布流节点 JSONB';
COMMENT ON COLUMN admin_ai_traces.sampled_reason IS '采样落盘原因 (random/error/slow/forced)';
COMMENT ON COLUMN admin_ai_traces.created_at IS '链路记录创建时间';

CREATE INDEX IF NOT EXISTS idx_ai_traces_tenant_created
  ON admin_ai_traces (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_traces_tenant_status
  ON admin_ai_traces (tenant_id, status, created_at DESC);

ALTER TABLE admin_ai_traces ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_traces FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_traces_isolation ON admin_ai_traces;
CREATE POLICY p_ai_traces_isolation ON admin_ai_traces
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );

-- 33. M33 用户消息反馈回路表 (REQ-09-09)
CREATE TABLE IF NOT EXISTS admin_ai_message_feedback (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  session_id TEXT,
  message_id TEXT NOT NULL,
  trace_id VARCHAR(64),
  model_id VARCHAR(120),
  rating VARCHAR(10) NOT NULL CHECK (rating IN ('up', 'down')),
  reason_tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT fk_ai_feedback_tenant FOREIGN KEY (tenant_id)
    REFERENCES admin_tenants(id) ON DELETE CASCADE,
  CONSTRAINT uq_ai_feedback_msg_member UNIQUE (tenant_id, message_id, member_id)
);

COMMENT ON TABLE admin_ai_message_feedback IS 'AI 助手消息用户点赞/点踩反馈语料表';
COMMENT ON COLUMN admin_ai_message_feedback.id IS '反馈记录主键 ID（aifb_ 前缀）';
COMMENT ON COLUMN admin_ai_message_feedback.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_ai_message_feedback.member_id IS '评价人成员 ID';
COMMENT ON COLUMN admin_ai_message_feedback.session_id IS '关联会话 ID';
COMMENT ON COLUMN admin_ai_message_feedback.message_id IS '被评价的助手消息 ID';
COMMENT ON COLUMN admin_ai_message_feedback.trace_id IS '关联的 Trace ID';
COMMENT ON COLUMN admin_ai_message_feedback.model_id IS '生成该消息的模型标识';
COMMENT ON COLUMN admin_ai_message_feedback.rating IS '评价结果 (up 点赞 / down 点踩)';
COMMENT ON COLUMN admin_ai_message_feedback.reason_tags_json IS '点踩原因标签列表 JSONB';
COMMENT ON COLUMN admin_ai_message_feedback.comment IS '用户补充文字说明';
COMMENT ON COLUMN admin_ai_message_feedback.created_at IS '首次评价时间';
COMMENT ON COLUMN admin_ai_message_feedback.updated_at IS '最后修改评价时间';

CREATE INDEX IF NOT EXISTS idx_ai_feedback_tenant_rating
  ON admin_ai_message_feedback (tenant_id, rating, created_at DESC);

ALTER TABLE admin_ai_message_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_ai_message_feedback FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_ai_feedback_isolation ON admin_ai_message_feedback;
CREATE POLICY p_ai_feedback_isolation ON admin_ai_message_feedback
  FOR ALL TO PUBLIC
  USING (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND tenant_id = current_setting('app.current_tenant_id', true)
  );
