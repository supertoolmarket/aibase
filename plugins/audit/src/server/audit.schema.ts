/**
 * audit.schema.ts — 合规审计日志插件私有 DDL 与受控函数定义
 * 包含 3 张私有表、租户唯一活跃纪元部分索引、中文字段注释与受控 SECURITY DEFINER 存储函数
 */

export const AUDIT_SCHEMA_SQL = `
-- ============================================================================
-- 1. 审计防篡改链纪元表 (admin_sys_chain_epoch)
-- ============================================================================
CREATE TABLE IF NOT EXISTS admin_sys_chain_epoch (
  id VARCHAR(64) PRIMARY KEY,
  tenant_id VARCHAR(64) NOT NULL,
  epoch_start TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  genesis_hash VARCHAR(128) NOT NULL,
  latest_hash VARCHAR(128) NOT NULL,
  terminal_hash VARCHAR(128),
  prev_epoch_id VARCHAR(64),
  record_count INTEGER NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  archived_digest JSONB,
  archived_at TIMESTAMPTZ,
  purged_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

COMMENT ON TABLE admin_sys_chain_epoch IS '审计防篡改链纪元表：维护租户审计日志的高阶元哈希链与结转截断存证摘要';
COMMENT ON COLUMN admin_sys_chain_epoch.id IS '纪元唯一主键标识';
COMMENT ON COLUMN admin_sys_chain_epoch.tenant_id IS '租户唯一标识';
COMMENT ON COLUMN admin_sys_chain_epoch.epoch_start IS '纪元开启时间戳';
COMMENT ON COLUMN admin_sys_chain_epoch.genesis_hash IS '纪元创世哈希值';
COMMENT ON COLUMN admin_sys_chain_epoch.latest_hash IS '当前纪元最新追加的链尾哈希值';
COMMENT ON COLUMN admin_sys_chain_epoch.terminal_hash IS '纪元结转归档锁定时的终态哈希值';
COMMENT ON COLUMN admin_sys_chain_epoch.prev_epoch_id IS '前序纪元主键标识';
COMMENT ON COLUMN admin_sys_chain_epoch.record_count IS '当前纪元内已追加的日志记录总数';
COMMENT ON COLUMN admin_sys_chain_epoch.status IS '纪元状态：active(活跃中), archived(已结转), purged(已超期清理)';
COMMENT ON COLUMN admin_sys_chain_epoch.archived_digest IS '超期清理后的永久存证摘要与合法截断证明';
COMMENT ON COLUMN admin_sys_chain_epoch.archived_at IS '结转归档时间戳';
COMMENT ON COLUMN admin_sys_chain_epoch.purged_at IS '超期物理清理时间戳';
COMMENT ON COLUMN admin_sys_chain_epoch.created_at IS '记录创建时间';
COMMENT ON COLUMN admin_sys_chain_epoch.updated_at IS '最后更新时间';

-- 部分唯一索引：物理保障每租户至多仅存在 1 个处于 active 状态的活跃纪元（防并发建链分叉）
CREATE UNIQUE INDEX IF NOT EXISTS uq_epoch_tenant_active ON admin_sys_chain_epoch (tenant_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_epoch_tenant_status ON admin_sys_chain_epoch (tenant_id, status);

-- ============================================================================
-- 2. 操作审计日志主表 (admin_audit_logs)
-- ============================================================================
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id VARCHAR(64) PRIMARY KEY,
  epoch_id VARCHAR(64) NOT NULL,
  tenant_id VARCHAR(64) NOT NULL,
  chain_seq BIGINT NOT NULL DEFAULT 1,
  actor_account_id VARCHAR(64),
  actor_member_id VARCHAR(64),
  action VARCHAR(100) NOT NULL,
  audit_type VARCHAR(50) NOT NULL DEFAULT 'business',
  target_table VARCHAR(100),
  target_id VARCHAR(64),
  actor_ip VARCHAR(64),
  actor_user_agent TEXT,
  session_id VARCHAR(64),
  request_id VARCHAR(128),
  event_id VARCHAR(64) NOT NULL,
  detail JSONB,
  result VARCHAR(20) NOT NULL DEFAULT 'success',
  error_message TEXT,
  chain_hash VARCHAR(128) NOT NULL,
  prev_hash VARCHAR(128) NOT NULL,
  is_break_glass BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE admin_audit_logs ADD COLUMN IF NOT EXISTS chain_seq BIGINT NOT NULL DEFAULT 1;

COMMENT ON TABLE admin_audit_logs IS '操作审计日志主表：记录全量管理写操作、不可篡改哈希链及安全上下文快照';
COMMENT ON COLUMN admin_audit_logs.id IS '审计日志唯一主键';
COMMENT ON COLUMN admin_audit_logs.epoch_id IS '关联所属审计纪元标识';
COMMENT ON COLUMN admin_audit_logs.tenant_id IS '租户唯一标识';
COMMENT ON COLUMN admin_audit_logs.chain_seq IS '纪元内严格单调递增序号 (时序防倾斜)';
COMMENT ON COLUMN admin_audit_logs.actor_account_id IS '操作人账号主键';
COMMENT ON COLUMN admin_audit_logs.actor_member_id IS '操作人租户成员主键';
COMMENT ON COLUMN admin_audit_logs.action IS '业务操作动作标识 (如 member:create, role:update)';
COMMENT ON COLUMN admin_audit_logs.audit_type IS '模块审计大类 (如 system, auth, member, role)';
COMMENT ON COLUMN admin_audit_logs.target_table IS '操作目标数据表名称';
COMMENT ON COLUMN admin_audit_logs.target_id IS '操作目标数据主键';
COMMENT ON COLUMN admin_audit_logs.actor_ip IS '操作人客户端 IP 地址';
COMMENT ON COLUMN admin_audit_logs.actor_user_agent IS '操作人客户端浏览器 User-Agent';
COMMENT ON COLUMN admin_audit_logs.session_id IS '操作人关联的会话凭据标识';
COMMENT ON COLUMN admin_audit_logs.request_id IS '外部链路追踪标识 (如 x-request-id)';
COMMENT ON COLUMN admin_audit_logs.event_id IS '服务端内生审计事件唯一标识 (防重去重核心)';
COMMENT ON COLUMN admin_audit_logs.detail IS '结构化操作变更明细快照 (含 old_values / new_values)';
COMMENT ON COLUMN admin_audit_logs.result IS '操作执行结果：success(成功), failure(业务失败), denied(安全拒绝)';
COMMENT ON COLUMN admin_audit_logs.error_message IS '操作失败或被拒绝时的异常描述信息';
COMMENT ON COLUMN admin_audit_logs.chain_hash IS '本条记录链式哈希签名 (防篡改核心)';
COMMENT ON COLUMN admin_audit_logs.prev_hash IS '上一条关联记录哈希值';
COMMENT ON COLUMN admin_audit_logs.is_break_glass IS '是否属于紧急模式日志 (享受永久保留豁免)';
COMMENT ON COLUMN admin_audit_logs.created_at IS '日志产生时间戳';

CREATE INDEX IF NOT EXISTS idx_audit_tenant_created ON admin_audit_logs (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_event_id ON admin_audit_logs (event_id);
CREATE INDEX IF NOT EXISTS idx_audit_epoch_seq ON admin_audit_logs (epoch_id, chain_seq ASC);

-- ============================================================================
-- 3. 审计日志保留策略规则表 (admin_audit_retention_rules)
-- ============================================================================
CREATE TABLE IF NOT EXISTS admin_audit_retention_rules (
  id VARCHAR(64) PRIMARY KEY,
  tenant_id VARCHAR(64),
  retention_days INTEGER NOT NULL DEFAULT 180,
  archive_action VARCHAR(20) NOT NULL DEFAULT 'delete',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

COMMENT ON TABLE admin_audit_retention_rules IS '审计日志保留策略规则表：配置平台默认与各租户私有日志归档保留期限';
COMMENT ON COLUMN admin_audit_retention_rules.id IS '规则唯一主键';
COMMENT ON COLUMN admin_audit_retention_rules.tenant_id IS '租户唯一标识 (NULL 表示平台全局默认规则)';
COMMENT ON COLUMN admin_audit_retention_rules.retention_days IS '日志保留天数 (合规底线硬阈值不少于 7 天)';
COMMENT ON COLUMN admin_audit_retention_rules.archive_action IS '过期处置动作：delete(物理清理)';
COMMENT ON COLUMN admin_audit_retention_rules.updated_at IS '规则最后更新时间戳';

CREATE UNIQUE INDEX IF NOT EXISTS uq_retention_tenant ON admin_audit_retention_rules (COALESCE(tenant_id, '__GLOBAL__'));

-- 预置平台全局默认保留规则 (180天)
INSERT INTO admin_audit_retention_rules (id, tenant_id, retention_days, archive_action, updated_at)
VALUES ('rule_default_platform', NULL, 180, 'delete', CURRENT_TIMESTAMP)
ON CONFLICT (COALESCE(tenant_id, '__GLOBAL__')) DO NOTHING;

-- ============================================================================
-- 4. 核心受控存储过程与函数 (SECURITY DEFINER)
-- ============================================================================

-- 4.1 受控追加函数：原子加锁活跃纪元行、权威内生计算全字段哈希并写入日志
DROP FUNCTION IF EXISTS fn_admin_audit_append(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, JSONB, VARCHAR, TEXT, BOOLEAN, VARCHAR);
DROP FUNCTION IF EXISTS fn_admin_audit_append(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, JSONB, VARCHAR, TEXT, BOOLEAN);

CREATE OR REPLACE FUNCTION fn_admin_audit_append(
  p_tenant_id VARCHAR,
  p_event_id VARCHAR,
  p_actor_account_id VARCHAR DEFAULT NULL,
  p_actor_member_id VARCHAR DEFAULT NULL,
  p_action VARCHAR DEFAULT 'action',
  p_audit_type VARCHAR DEFAULT 'business',
  p_target_table VARCHAR DEFAULT NULL,
  p_target_id VARCHAR DEFAULT NULL,
  p_actor_ip VARCHAR DEFAULT NULL,
  p_actor_user_agent TEXT DEFAULT NULL,
  p_session_id VARCHAR DEFAULT NULL,
  p_request_id VARCHAR DEFAULT NULL,
  p_detail JSONB DEFAULT NULL,
  p_result VARCHAR DEFAULT 'success',
  p_error_message TEXT DEFAULT NULL,
  p_is_break_glass BOOLEAN DEFAULT false
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_epoch_id VARCHAR;
  v_prev_hash VARCHAR;
  v_new_hash VARCHAR;
  v_log_id VARCHAR;
  v_record_count INTEGER;
  v_seq BIGINT;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_payload TEXT;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id = '' THEN
    RAISE EXCEPTION 'AUDIT_APPEND_INVALID_TENANT: tenant_id 不能为空';
  END IF;

  -- 1. 尝试以排他锁 (FOR UPDATE) 锁定租户当前活跃纪元
  SELECT id, latest_hash, record_count INTO v_epoch_id, v_prev_hash, v_record_count
  FROM admin_sys_chain_epoch
  WHERE tenant_id = p_tenant_id AND status = 'active'
  FOR UPDATE;

  -- 2. 若无活跃纪元，执行首建竞态处理 (ON CONFLICT 忽略后重锁)
  IF v_epoch_id IS NULL THEN
    v_epoch_id := 'epoch_' || md5(p_tenant_id || '::' || extract(epoch from v_now)::text || '::' || gen_random_uuid()::text);
    v_prev_hash := repeat('0', 64);
    
    INSERT INTO admin_sys_chain_epoch (id, tenant_id, epoch_start, genesis_hash, latest_hash, status, record_count, created_at, updated_at)
    VALUES (v_epoch_id, p_tenant_id, v_now, v_prev_hash, v_prev_hash, 'active', 0, v_now, v_now)
    ON CONFLICT (tenant_id) WHERE status = 'active' DO NOTHING;

    -- 重新查询加锁，确保获得唯一生效的活跃纪元
    SELECT id, latest_hash, record_count INTO v_epoch_id, v_prev_hash, v_record_count
    FROM admin_sys_chain_epoch
    WHERE tenant_id = p_tenant_id AND status = 'active'
    FOR UPDATE;
  END IF;

  v_seq := COALESCE(v_record_count, 0) + 1;

  -- 3. 权威内生计算哈希 (无歧义长度前缀全字段覆盖：epoch_id, seq, prev_hash, tenant_id, event_id, actor_account, actor_member, action, audit_type, target_table, target_id, result, actor_ip, actor_user_agent, session_id, request_id, is_break_glass, error_message, detail)
  v_payload := octet_length(v_epoch_id)::text || ':' || v_epoch_id || '|' ||
               octet_length(v_seq::text)::text || ':' || v_seq::text || '|' ||
               octet_length(v_prev_hash)::text || ':' || v_prev_hash || '|' ||
               octet_length(p_tenant_id)::text || ':' || p_tenant_id || '|' ||
               octet_length(p_event_id)::text || ':' || p_event_id || '|' ||
               octet_length(COALESCE(p_actor_account_id, ''))::text || ':' || COALESCE(p_actor_account_id, '') || '|' ||
               octet_length(COALESCE(p_actor_member_id, ''))::text || ':' || COALESCE(p_actor_member_id, '') || '|' ||
               octet_length(p_action)::text || ':' || p_action || '|' ||
               octet_length(COALESCE(p_audit_type, 'business'))::text || ':' || COALESCE(p_audit_type, 'business') || '|' ||
               octet_length(COALESCE(p_target_table, ''))::text || ':' || COALESCE(p_target_table, '') || '|' ||
               octet_length(COALESCE(p_target_id, ''))::text || ':' || COALESCE(p_target_id, '') || '|' ||
               octet_length(COALESCE(p_result, 'success'))::text || ':' || COALESCE(p_result, 'success') || '|' ||
               octet_length(COALESCE(p_actor_ip, ''))::text || ':' || COALESCE(p_actor_ip, '') || '|' ||
               octet_length(COALESCE(p_actor_user_agent, ''))::text || ':' || COALESCE(p_actor_user_agent, '') || '|' ||
               octet_length(COALESCE(p_session_id, ''))::text || ':' || COALESCE(p_session_id, '') || '|' ||
               octet_length(COALESCE(p_request_id, ''))::text || ':' || COALESCE(p_request_id, '') || '|' ||
               octet_length(CASE WHEN COALESCE(p_is_break_glass, false) THEN 'true' ELSE 'false' END)::text || ':' || (CASE WHEN COALESCE(p_is_break_glass, false) THEN 'true' ELSE 'false' END) || '|' ||
               octet_length(COALESCE(p_error_message, ''))::text || ':' || COALESCE(p_error_message, '') || '|' ||
               octet_length(COALESCE(p_detail::text, ''))::text || ':' || COALESCE(p_detail::text, '');
  v_new_hash := encode(sha256(convert_to(v_payload, 'UTF8')), 'hex');
  v_log_id := 'audit_' || md5(p_event_id || '::' || v_epoch_id || '::' || v_seq::text || '::' || gen_random_uuid()::text);

  -- 4. 写入审计日志记录
  INSERT INTO admin_audit_logs (
    id, epoch_id, tenant_id, chain_seq, actor_account_id, actor_member_id,
    action, audit_type, target_table, target_id, actor_ip,
    actor_user_agent, session_id, request_id, event_id, detail,
    result, error_message, chain_hash, prev_hash, is_break_glass, created_at
  ) VALUES (
    v_log_id, v_epoch_id, p_tenant_id, v_seq, p_actor_account_id, p_actor_member_id,
    p_action, COALESCE(p_audit_type, 'business'), p_target_table, p_target_id, p_actor_ip,
    p_actor_user_agent, p_session_id, p_request_id, p_event_id, p_detail,
    COALESCE(p_result, 'success'), p_error_message, v_new_hash, v_prev_hash, COALESCE(p_is_break_glass, false), v_now
  );

  -- 5. 更新纪元链尾哈希与计数
  UPDATE admin_sys_chain_epoch
  SET latest_hash = v_new_hash,
      record_count = v_seq,
      updated_at = v_now
  WHERE id = v_epoch_id;

  RETURN jsonb_build_object(
    'id', v_log_id,
    'epochId', v_epoch_id,
    'chainSeq', v_seq,
    'chainHash', v_new_hash,
    'prevHash', v_prev_hash
  );
END;
$$;

-- 4.2 受控纪元原子结转函数：生产环境用于定期或按容量截断锁定纪元，开启下一纪元
CREATE OR REPLACE FUNCTION fn_admin_audit_rollover_epoch(
  p_tenant_id VARCHAR,
  p_reason VARCHAR DEFAULT 'scheduled_rollover'
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_active_epoch RECORD;
  v_new_epoch_id VARCHAR;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_genesis_hash VARCHAR;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id = '' THEN
    RAISE EXCEPTION 'INVALID_TENANT: tenant_id 不能为空';
  END IF;

  -- 排他锁锁定当前 active 纪元
  SELECT * INTO v_active_epoch
  FROM admin_sys_chain_epoch
  WHERE tenant_id = p_tenant_id AND status = 'active'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NO_ACTIVE_EPOCH: 租户当前无活跃纪元可结转';
  END IF;

  -- 纪元结转终态哈希：以当前 latest_hash 为终态锚点并归档
  UPDATE admin_sys_chain_epoch
  SET status = 'archived',
      terminal_hash = v_active_epoch.latest_hash,
      archived_at = v_now,
      updated_at = v_now
  WHERE id = v_active_epoch.id;

  -- 创建新 active 纪元，将前一纪元的 terminal_hash 作为当前纪元的创世哈希与元哈希锚定
  v_new_epoch_id := 'epoch_' || md5(p_tenant_id || '::' || extract(epoch from v_now)::text || '::' || gen_random_uuid()::text);
  v_genesis_hash := v_active_epoch.latest_hash;

  INSERT INTO admin_sys_chain_epoch (
    id, tenant_id, epoch_start, genesis_hash, latest_hash, prev_epoch_id, record_count, status, created_at, updated_at
  ) VALUES (
    v_new_epoch_id, p_tenant_id, v_now, v_genesis_hash, v_genesis_hash, v_active_epoch.id, 0, 'active', v_now, v_now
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

-- 4.3 受控前台规则读取函数：强制验证会话签名，不接受外部租户传参
CREATE OR REPLACE FUNCTION fn_admin_audit_get_my_rule()
RETURNS TABLE (
  id VARCHAR,
  tenant_id VARCHAR,
  retention_days INTEGER,
  archive_action VARCHAR,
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
  -- 强制核验内核签名上下文有效性
  IF NOT fn_admin2_is_context_authorized() THEN
    RAISE EXCEPTION 'UNAUTHORIZED_CONTEXT: 必须持有经认证签名的有效租户会话';
  END IF;

  v_tenant := current_setting('app.current_tenant_id', true);
  IF v_tenant IS NULL OR v_tenant = '' THEN
    RAISE EXCEPTION 'INVALID_TENANT: 当前上下文未绑定有效租户';
  END IF;

  -- 优先返回当前租户私有规则
  RETURN QUERY
  SELECT r.id, r.tenant_id, r.retention_days, r.archive_action, r.updated_at, false AS is_default
  FROM admin_audit_retention_rules r
  WHERE r.tenant_id = v_tenant
  LIMIT 1;

  IF FOUND THEN
    RETURN;
  END IF;

  -- 回退返回平台默认规则
  RETURN QUERY
  SELECT r.id, r.tenant_id, r.retention_days, r.archive_action, r.updated_at, true AS is_default
  FROM admin_audit_retention_rules r
  WHERE r.tenant_id IS NULL
  LIMIT 1;
END;
$$;

-- 4.4 受控超期清理函数：仅限调度专用连接调用，硬编码校验保留天数下限，确保纪元内全部日志超期
CREATE OR REPLACE FUNCTION fn_admin_audit_cleanup_epoch(p_tenant_id VARCHAR)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_retention_days INTEGER;
  v_archive_action VARCHAR;
  v_cutoff TIMESTAMPTZ;
  v_purged_count INTEGER := 0;
  v_epoch RECORD;
  v_retained_count INTEGER;
  v_purged_logs INTEGER;
  v_break_glass_digest VARCHAR;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id = '' THEN
    RAISE EXCEPTION 'INVALID_TENANT: 必须指定目标租户';
  END IF;

  -- 从权威规则表读取保留天数 (租户私有优先，未配则读取平台默认)
  SELECT retention_days, archive_action INTO v_retention_days, v_archive_action
  FROM admin_audit_retention_rules
  WHERE tenant_id = p_tenant_id
  LIMIT 1;

  IF v_retention_days IS NULL THEN
    SELECT retention_days, archive_action INTO v_retention_days, v_archive_action
    FROM admin_audit_retention_rules
    WHERE tenant_id IS NULL
    LIMIT 1;
  END IF;

  IF v_retention_days IS NULL THEN
    v_retention_days := 180;
    v_archive_action := 'delete';
  END IF;

  -- 合规硬阈值下限防护
  IF v_retention_days < 7 THEN
    RAISE EXCEPTION 'AUDIT_RETENTION_RULE_INVALID: 审计保留天数不得小于 7 天 (当前配置: %)', v_retention_days;
  END IF;

  -- 冷存储归档动作安全防护：未受控支持前严禁执行破坏性清理
  IF v_archive_action = 'archive' THEN
    RAISE EXCEPTION 'AUDIT_ARCHIVE_NOT_SUPPORTED: 冷存储归档动作尚未受控支持，拒绝执行破坏性清理';
  END IF;

  -- 自动结转已达成生产权威条件的活跃纪元 (已产出日志且跨天或达 10 万条)
  FOR v_epoch IN
    SELECT id, epoch_start, record_count
    FROM admin_sys_chain_epoch
    WHERE tenant_id = p_tenant_id
      AND status = 'active'
    LIMIT 1
  LOOP
    IF v_epoch.record_count > 0 AND (
      v_epoch.epoch_start < now() - interval '24 hours' OR
      v_epoch.record_count >= 100000
    ) THEN
      PERFORM fn_admin_audit_rollover_epoch(p_tenant_id, 'scheduled_retention_rollover');
    END IF;
  END LOOP;

  v_cutoff := now() - (v_retention_days || ' days')::interval;

  -- 遍历清理已超期的已归档纪元：要求该纪元结转归档时间也必须早于 cutoff，确保纪元内所有普通日志均已超期
  FOR v_epoch IN
    SELECT id, epoch_start, terminal_hash, latest_hash, archived_at
    FROM admin_sys_chain_epoch
    WHERE tenant_id = p_tenant_id
      AND status = 'archived'
      AND COALESCE(archived_at, epoch_start) < v_cutoff
  LOOP
    -- 统计该纪元内豁免保留的永久记录 (is_break_glass = true)
    SELECT count(*) INTO v_retained_count
    FROM admin_audit_logs
    WHERE epoch_id = v_epoch.id AND is_break_glass = true;

    -- 计算永久记录内容存证根 (ordered by chain_seq ASC)
    SELECT COALESCE(encode(sha256(string_agg(chain_hash, ',' ORDER BY chain_seq ASC)::bytea), 'hex'), repeat('0', 64))
    INTO v_break_glass_digest
    FROM admin_audit_logs
    WHERE epoch_id = v_epoch.id AND is_break_glass = true;

    -- 统计待清理的普通记录
    SELECT count(*) INTO v_purged_logs
    FROM admin_audit_logs
    WHERE epoch_id = v_epoch.id AND is_break_glass = false;

    -- 物理删除超期普通日志
    DELETE FROM admin_audit_logs
    WHERE epoch_id = v_epoch.id AND is_break_glass = false;

    -- 更新纪元状态为 purged 并写入含终态哈希根与永久日志存证根的合法摘要
    UPDATE admin_sys_chain_epoch
    SET status = 'purged',
        purged_at = now(),
        archived_digest = jsonb_build_object(
          'retainedBreakGlassCount', v_retained_count,
          'breakGlassDigest', v_break_glass_digest,
          'purgedLogsCount', v_purged_logs,
          'purgedAt', now(),
          'retentionDays', v_retention_days,
          'archiveAction', v_archive_action,
          'terminalHash', COALESCE(v_epoch.terminal_hash, v_epoch.latest_hash)
        )
    WHERE id = v_epoch.id;

    v_purged_count := v_purged_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'tenantId', p_tenant_id,
    'retentionDays', v_retention_days,
    'archiveAction', v_archive_action,
    'purgedEpochCount', v_purged_count
  );
END;
$$;

-- 4.5 受控获取待清理租户清单函数：仅限调度专用连接调用
CREATE OR REPLACE FUNCTION fn_admin_audit_get_active_tenants()
RETURNS TABLE (tenant_id VARCHAR)
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
BEGIN
  RETURN QUERY
  SELECT DISTINCT e.tenant_id
  FROM admin_sys_chain_epoch e
  WHERE e.tenant_id IS NOT NULL;
END;
$$;
`;

export const AUDIT_TABLE_PRIVILEGES: Record<string, ('SELECT' | 'INSERT' | 'UPDATE' | 'DELETE')[]> = {
  admin_audit_logs: ['SELECT'],
  admin_sys_chain_epoch: ['SELECT'],
  admin_audit_retention_rules: ['SELECT', 'INSERT', 'UPDATE'],
};

export function getAuditPostInstallSql(roles?: { runtimeRole?: string; schedulerRole?: string }): string {
  const runtimeRole = roles?.runtimeRole || process.env.DB_APP_USER || 'admin2_app_user';
  const schedulerRole = roles?.schedulerRole || process.env.DB_SCHEDULER_USER || 'admin2_scheduler_worker';

  return `
-- 1. 严格撤销所有受控函数对 PUBLIC 的默认执行权 (防伪造、防绕过)
REVOKE ALL ON FUNCTION fn_admin_audit_append(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, JSONB, VARCHAR, TEXT, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION fn_admin_audit_rollover_epoch(VARCHAR, VARCHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION fn_admin_audit_get_my_rule() FROM PUBLIC;
REVOKE ALL ON FUNCTION fn_admin_audit_cleanup_epoch(VARCHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION fn_admin_audit_get_active_tenants() FROM PUBLIC;

-- 2. 授权运行账号与调度账号 (强制校验两角色不同、角色必须存在且无 rolsuper/rolbypassrls 特权)
DO $$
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

  -- 严格阻断业务角色与调度角色之间的双向直接或间接继承关系 (防止越权继承清理等高危权限)
  IF pg_has_role('${runtimeRole}', '${schedulerRole}', 'MEMBER') THEN
    RAISE EXCEPTION 'ROLE_INHERITANCE_FORBIDDEN: 业务运行角色 (%) 不得直接或间接继承调度角色 (%)', '${runtimeRole}', '${schedulerRole}';
  END IF;
  IF pg_has_role('${schedulerRole}', '${runtimeRole}', 'MEMBER') THEN
    RAISE EXCEPTION 'ROLE_INHERITANCE_FORBIDDEN: 调度角色 (%) 不得直接或间接继承业务运行角色 (%)', '${schedulerRole}', '${runtimeRole}';
  END IF;

  EXECUTE format('GRANT EXECUTE ON FUNCTION fn_admin_audit_append(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, JSONB, VARCHAR, TEXT, BOOLEAN) TO %I', '${runtimeRole}');
  EXECUTE format('GRANT EXECUTE ON FUNCTION fn_admin_audit_rollover_epoch(VARCHAR, VARCHAR) TO %I', '${runtimeRole}');
  EXECUTE format('GRANT EXECUTE ON FUNCTION fn_admin_audit_get_my_rule() TO %I', '${runtimeRole}');
  EXECUTE format('REVOKE ALL ON FUNCTION fn_admin_audit_cleanup_epoch(VARCHAR) FROM %I', '${runtimeRole}');
  EXECUTE format('REVOKE ALL ON FUNCTION fn_admin_audit_get_active_tenants() FROM %I', '${runtimeRole}');

  -- 若环境中同时存在 admin2_app_user 开发服务角色，同步补充授权防止单测执行后覆盖开发服务连接权限
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'admin2_app_user') AND '${runtimeRole}' <> 'admin2_app_user' THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION fn_admin_audit_append(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, JSONB, VARCHAR, TEXT, BOOLEAN) TO admin2_app_user';
    EXECUTE 'GRANT EXECUTE ON FUNCTION fn_admin_audit_rollover_epoch(VARCHAR, VARCHAR) TO admin2_app_user';
    EXECUTE 'GRANT EXECUTE ON FUNCTION fn_admin_audit_get_my_rule() TO admin2_app_user';
    EXECUTE 'REVOKE ALL ON FUNCTION fn_admin_audit_cleanup_epoch(VARCHAR) FROM admin2_app_user';
    EXECUTE 'REVOKE ALL ON FUNCTION fn_admin_audit_get_active_tenants() FROM admin2_app_user';
  END IF;

  -- 授权调度账号
  EXECUTE format('GRANT SELECT ON admin_audit_logs, admin_sys_chain_epoch, admin_audit_retention_rules TO %I', '${schedulerRole}');
  EXECUTE format('GRANT EXECUTE ON FUNCTION fn_admin_audit_cleanup_epoch(VARCHAR) TO %I', '${schedulerRole}');
  EXECUTE format('GRANT EXECUTE ON FUNCTION fn_admin_audit_get_active_tenants() TO %I', '${schedulerRole}');
  EXECUTE format('GRANT EXECUTE ON FUNCTION fn_admin_audit_rollover_epoch(VARCHAR, VARCHAR) TO %I', '${schedulerRole}');

  -- 授权完成后二次核验有效执行权限：确保业务角色严禁具备清理函数执行权
  IF has_function_privilege('${runtimeRole}', 'fn_admin_audit_cleanup_epoch(VARCHAR)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ROLE_PRIVILEGE_LEAK: 业务运行角色 (%) 严禁通过继承或其他途径具备清理函数 fn_admin_audit_cleanup_epoch 的执行权', '${runtimeRole}';
  END IF;
END $$;
`;
}

export const AUDIT_FUNCTION_GRANTS: Record<string, ('runtime' | 'scheduler' | 'internal')[]> = {
  'fn_admin_audit_append(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, JSONB, VARCHAR, TEXT, BOOLEAN)': ['runtime'],
  'fn_admin_audit_rollover_epoch(VARCHAR, VARCHAR)': ['runtime', 'scheduler'],
  'fn_admin_audit_get_my_rule()': ['runtime'],
  'fn_admin_audit_cleanup_epoch(VARCHAR)': ['scheduler'],
  'fn_admin_audit_get_active_tenants()': ['scheduler'],
};

export const AUDIT_POST_INSTALL_SQL = getAuditPostInstallSql();
