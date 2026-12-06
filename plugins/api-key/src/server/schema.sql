-- ============================================================================
-- @stm/admin-plugin-api-key 开放应用与 API 密钥私有表结构及特权认证函数
-- ============================================================================

-- 1. 开放应用表
CREATE TABLE IF NOT EXISTS admin_api_apps (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  app_id VARCHAR(64) NOT NULL,
  name VARCHAR(128) NOT NULL,
  description TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  scopes JSONB NOT NULL DEFAULT '[]'::jsonb,
  allow_ips JSONB NOT NULL DEFAULT '[]'::jsonb,
  rate_limit_per_min INTEGER NOT NULL DEFAULT 60,
  category VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  creator TEXT,
  updater TEXT,
  CONSTRAINT uq_api_app_tenant_id UNIQUE (tenant_id, id),
  CONSTRAINT uq_api_app_tenant_appid UNIQUE (tenant_id, app_id)
);

COMMENT ON TABLE admin_api_apps IS '开放应用登记表（管理第三方客户端凭证与权限策略）';
COMMENT ON COLUMN admin_api_apps.id IS '应用内部全局唯一主键 (app_ 前缀)';
COMMENT ON COLUMN admin_api_apps.tenant_id IS '租户唯一标识，用于物理行级安全隔离';
COMMENT ON COLUMN admin_api_apps.app_id IS '对外公开的客户端标识 ClientId';
COMMENT ON COLUMN admin_api_apps.name IS '应用显示名称';
COMMENT ON COLUMN admin_api_apps.description IS '应用功能与用途描述';
COMMENT ON COLUMN admin_api_apps.status IS '应用状态 (active 启用, disabled 停用)';
COMMENT ON COLUMN admin_api_apps.scopes IS '授权权限范围列表 (JSONB 数组)';
COMMENT ON COLUMN admin_api_apps.allow_ips IS 'IP 访问控制白名单 (JSONB 数组，支持单个 IP 与 CIDR 网段)';
COMMENT ON COLUMN admin_api_apps.rate_limit_per_min IS '分钟级请求频次限流阈值';
COMMENT ON COLUMN admin_api_apps.category IS '应用业务分类 (可选消费数据字典)';
COMMENT ON COLUMN admin_api_apps.created_at IS '记录创建时间戳';
COMMENT ON COLUMN admin_api_apps.updated_at IS '记录最后更新时间戳';
COMMENT ON COLUMN admin_api_apps.creator IS '创建人账号/成员标识';
COMMENT ON COLUMN admin_api_apps.updater IS '修改人账号/成员标识';

-- 2. 密钥凭证表
CREATE TABLE IF NOT EXISTS admin_api_keys (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  secret_prefix VARCHAR(16) NOT NULL,
  secret_hash VARCHAR(64) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  revoked_at TIMESTAMPTZ,
  creator TEXT,
  CONSTRAINT uq_api_key_tenant_id UNIQUE (tenant_id, id),
  CONSTRAINT fk_api_key_app FOREIGN KEY (tenant_id, app_id)
    REFERENCES admin_api_apps(tenant_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE admin_api_keys IS '开放应用密钥表（多密钥独立生命周期与哈希存储）';
COMMENT ON COLUMN admin_api_keys.id IS '密钥凭据唯一主键 (key_ 前缀)';
COMMENT ON COLUMN admin_api_keys.tenant_id IS '租户唯一标识';
COMMENT ON COLUMN admin_api_keys.app_id IS '关联的内部应用主键';
COMMENT ON COLUMN admin_api_keys.secret_prefix IS '密钥前缀脱敏展示 (如 sec_a1b2c3d4...)';
COMMENT ON COLUMN admin_api_keys.secret_hash IS 'SHA256 十六进制摘要哈希 (严禁存明文)';
COMMENT ON COLUMN admin_api_keys.status IS '密钥状态 (active 正常, revoked 已吊销)';
COMMENT ON COLUMN admin_api_keys.expires_at IS '密钥到期时间戳 (NULL 表示永久有效)';
COMMENT ON COLUMN admin_api_keys.created_at IS '密钥创建时间戳';
COMMENT ON COLUMN admin_api_keys.revoked_at IS '密钥主动吊销时间戳';
COMMENT ON COLUMN admin_api_keys.creator IS '创建人标识';

-- 3. 访问令牌表 (UNLOGGED 高性能短生命周期表)
CREATE UNLOGGED TABLE IF NOT EXISTS admin_api_tokens (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  token_hash VARCHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT uq_api_token_tenant_id UNIQUE (tenant_id, id),
  CONSTRAINT fk_api_token_app FOREIGN KEY (tenant_id, app_id)
    REFERENCES admin_api_apps(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_api_token_key FOREIGN KEY (tenant_id, key_id)
    REFERENCES admin_api_keys(tenant_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE admin_api_tokens IS '开放 API 短期访问令牌与主动撤销黑名单表';
COMMENT ON COLUMN admin_api_tokens.id IS '令牌唯一标识 TokenId (tok_ 前缀，作为应用会话 sessionId)';
COMMENT ON COLUMN admin_api_tokens.tenant_id IS '租户唯一标识';
COMMENT ON COLUMN admin_api_tokens.app_id IS '签发目标内部应用主键';
COMMENT ON COLUMN admin_api_tokens.key_id IS '签发凭据密钥主键 (多密钥独立归属)';
COMMENT ON COLUMN admin_api_tokens.token_hash IS 'Bearer Token 内容 SHA256 摘要';
COMMENT ON COLUMN admin_api_tokens.expires_at IS '令牌到期时间戳';
COMMENT ON COLUMN admin_api_tokens.revoked_at IS '令牌主动撤销时间戳';
COMMENT ON COLUMN admin_api_tokens.created_at IS '令牌签发时间戳';

-- 4. 持久化分钟限流表 (UNLOGGED 高并发计数表)
CREATE UNLOGGED TABLE IF NOT EXISTS admin_api_rate_limits (
  tenant_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  window_minute VARCHAR(20) NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, app_id, window_minute),
  CONSTRAINT fk_api_rate_limit_app FOREIGN KEY (tenant_id, app_id)
    REFERENCES admin_api_apps(tenant_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE admin_api_rate_limits IS '开放 API 分钟级持久化滑动窗口计数表';
COMMENT ON COLUMN admin_api_rate_limits.tenant_id IS '租户唯一标识';
COMMENT ON COLUMN admin_api_rate_limits.app_id IS '关联的应用内部主键';
COMMENT ON COLUMN admin_api_rate_limits.window_minute IS '窗口时间标识 (格式 YYYY-MM-DDTHH:mm)';
COMMENT ON COLUMN admin_api_rate_limits.request_count IS '当前窗口内累计请求计数值';

-- 索引
CREATE INDEX IF NOT EXISTS idx_api_keys_lookup ON admin_api_keys(tenant_id, app_id, status);
CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON admin_api_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_api_tokens_cleanup ON admin_api_tokens(expires_at);

-- ============================================================================
-- 特权受控函数 (SECURITY DEFINER, 撤销 PUBLIC 权限并授予 admin2_app_user)
-- ============================================================================

-- 凭证交换受控函数
CREATE OR REPLACE FUNCTION admin_fn_exchange_api_token(
  p_app_id VARCHAR,
  p_secret VARCHAR,
  p_token_id VARCHAR,
  p_token_hash VARCHAR,
  p_expires_in_sec INTEGER DEFAULT 7200
)
RETURNS TABLE (
  out_success BOOLEAN,
  out_error_code VARCHAR,
  out_tenant_id TEXT,
  out_app_internal_id TEXT,
  out_key_id TEXT,
  out_scopes JSONB,
  out_expires_at TIMESTAMPTZ
)
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
#variable_conflict use_column
DECLARE
  v_app RECORD;
  v_key RECORD;
  v_secret_hex TEXT;
  v_exp TIMESTAMPTZ;
BEGIN
  SELECT a.id, a.tenant_id, a.status, a.scopes, a.rate_limit_per_min INTO v_app
  FROM admin_api_apps a WHERE a.app_id = p_app_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'APP_NOT_FOUND'::VARCHAR, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::JSONB, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;
  IF v_app.status <> 'active' THEN
    RETURN QUERY SELECT false, 'APP_DISABLED'::VARCHAR, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::JSONB, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_secret_hex := encode(sha256(convert_to(p_secret, 'UTF8')), 'hex');
  SELECT k.id, k.status, k.expires_at INTO v_key
  FROM admin_api_keys k WHERE k.tenant_id = v_app.tenant_id AND k.app_id = v_app.id AND k.secret_hash = v_secret_hex;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'INVALID_CREDENTIAL'::VARCHAR, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::JSONB, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;
  IF v_key.status <> 'active' THEN
    RETURN QUERY SELECT false, 'KEY_REVOKED'::VARCHAR, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::JSONB, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;
  IF v_key.expires_at IS NOT NULL AND v_key.expires_at <= clock_timestamp() THEN
    RETURN QUERY SELECT false, 'KEY_EXPIRED'::VARCHAR, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::JSONB, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_exp := clock_timestamp() + (p_expires_in_sec || ' seconds')::INTERVAL;
  INSERT INTO admin_api_tokens (id, tenant_id, app_id, key_id, token_hash, expires_at, created_at)
  VALUES (p_token_id, v_app.tenant_id, v_app.id, v_key.id, p_token_hash, v_exp, clock_timestamp());

  RETURN QUERY SELECT true, 'SUCCESS'::VARCHAR, v_app.tenant_id, v_app.id, v_key.id, v_app.scopes, v_exp;
END;
$$;

REVOKE ALL ON FUNCTION admin_fn_exchange_api_token(VARCHAR, VARCHAR, VARCHAR, VARCHAR, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_fn_exchange_api_token(VARCHAR, VARCHAR, VARCHAR, VARCHAR, INTEGER) TO admin2_app_user;

-- Token 校验与主体解析受控函数
CREATE OR REPLACE FUNCTION admin_fn_authenticate_api_token(
  p_token_hash VARCHAR
)
RETURNS TABLE (
  out_valid BOOLEAN,
  out_error_code VARCHAR,
  out_token_id TEXT,
  out_tenant_id TEXT,
  out_app_internal_id TEXT,
  out_key_id TEXT,
  out_scopes JSONB,
  out_allow_ips JSONB,
  out_rate_limit_per_min INTEGER
)
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
#variable_conflict use_column
DECLARE
  v_tok RECORD;
BEGIN
  SELECT t.id, t.tenant_id, t.app_id, t.key_id, t.expires_at, t.revoked_at,
         a.status AS app_status, a.scopes, a.allow_ips, a.rate_limit_per_min,
         k.status AS key_status, k.expires_at AS key_expires_at
  INTO v_tok
  FROM admin_api_tokens t
  JOIN admin_api_apps a ON t.tenant_id = a.tenant_id AND t.app_id = a.id
  JOIN admin_api_keys k ON t.tenant_id = k.tenant_id AND t.key_id = k.id
  WHERE t.token_hash = p_token_hash;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'TOKEN_NOT_FOUND'::VARCHAR, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::JSONB, NULL::JSONB, NULL::INTEGER;
    RETURN;
  END IF;
  IF v_tok.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT false, 'TOKEN_REVOKED'::VARCHAR, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::JSONB, NULL::JSONB, NULL::INTEGER;
    RETURN;
  END IF;
  IF v_tok.expires_at <= clock_timestamp() THEN
    RETURN QUERY SELECT false, 'TOKEN_EXPIRED'::VARCHAR, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::JSONB, NULL::JSONB, NULL::INTEGER;
    RETURN;
  END IF;
  IF v_tok.key_status <> 'active' THEN
    RETURN QUERY SELECT false, 'KEY_REVOKED'::VARCHAR, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::JSONB, NULL::JSONB, NULL::INTEGER;
    RETURN;
  END IF;
  IF v_tok.key_expires_at IS NOT NULL AND v_tok.key_expires_at <= clock_timestamp() THEN
    RETURN QUERY SELECT false, 'KEY_EXPIRED'::VARCHAR, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::JSONB, NULL::JSONB, NULL::INTEGER;
    RETURN;
  END IF;
  IF v_tok.app_status <> 'active' THEN
    RETURN QUERY SELECT false, 'APP_DISABLED'::VARCHAR, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::JSONB, NULL::JSONB, NULL::INTEGER;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, 'SUCCESS'::VARCHAR, v_tok.id, v_tok.tenant_id, v_tok.app_id, v_tok.key_id, v_tok.scopes, v_tok.allow_ips, v_tok.rate_limit_per_min;
END;
$$;

REVOKE ALL ON FUNCTION admin_fn_authenticate_api_token(VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_fn_authenticate_api_token(VARCHAR) TO admin2_app_user;

-- 会话探活软挂钩函数 (由核心 fn_admin2_is_session_active 动态调用)
CREATE OR REPLACE FUNCTION fn_admin_plugin_is_app_session_active(p_session_id VARCHAR)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM admin_api_tokens t
    JOIN admin_api_keys k ON t.tenant_id = k.tenant_id AND t.key_id = k.id
    JOIN admin_api_apps a ON t.tenant_id = a.tenant_id AND t.app_id = a.id
    WHERE t.id = p_session_id 
      AND t.revoked_at IS NULL AND t.expires_at > clock_timestamp()
      AND k.status = 'active' AND (k.expires_at IS NULL OR k.expires_at > clock_timestamp())
      AND a.status = 'active'
  );
$$;

REVOKE ALL ON FUNCTION fn_admin_plugin_is_app_session_active(VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_admin_plugin_is_app_session_active(VARCHAR) TO admin2_app_user;

-- 注册应用会话探活验证器至内核注册表 (解除硬依赖，支持动态装卸)
INSERT INTO public.admin_internal_session_validators (plugin_name, validator_func)
VALUES ('@stm/admin-plugin-api-key', 'public.fn_admin_plugin_is_app_session_active')
ON CONFLICT (plugin_name) DO UPDATE SET validator_func = EXCLUDED.validator_func;

-- 原子滑动窗口限流受控函数 (SECURITY DEFINER, 内部权威解析 Token 凭证与策略，杜绝跨租户篡改限额与时间窗口)
CREATE OR REPLACE FUNCTION admin_fn_check_api_rate_limit(
  p_token_hash VARCHAR
)
RETURNS TABLE (
  out_allowed BOOLEAN,
  out_current_count INTEGER,
  out_limit INTEGER,
  out_tenant_id TEXT,
  out_app_id TEXT
)
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
DECLARE
  v_tok RECORD;
  v_app RECORD;
  v_window VARCHAR(20);
  v_count INTEGER;
BEGIN
  -- 1. 权威解析 Token 凭证归属
  SELECT t.id, t.tenant_id, t.app_id, t.expires_at, t.revoked_at, k.status AS key_status, k.expires_at AS key_expires_at
  INTO v_tok
  FROM admin_api_tokens t
  JOIN admin_api_keys k ON k.tenant_id = t.tenant_id AND k.id = t.key_id
  WHERE t.token_hash = p_token_hash;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 0, NULL::TEXT, NULL::TEXT;
    RETURN;
  END IF;

  IF v_tok.expires_at <= clock_timestamp() OR v_tok.revoked_at IS NOT NULL OR v_tok.key_status != 'active' THEN
    RETURN QUERY SELECT false, 0, 0, v_tok.tenant_id, v_tok.app_id;
    RETURN;
  END IF;

  -- 2. 权威获取应用限流配额与状态
  SELECT id, status, rate_limit_per_min
  INTO v_app
  FROM admin_api_apps
  WHERE tenant_id = v_tok.tenant_id AND id = v_tok.app_id;

  IF NOT FOUND OR v_app.status != 'active' THEN
    RETURN QUERY SELECT false, 0, 0, v_tok.tenant_id, v_tok.app_id;
    RETURN;
  END IF;

  -- 3. 严格由数据库当前 UTC 时间计算滑动分钟窗口，禁止信任客户端传入的时间
  v_window := to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI');

  -- 4. 原子递增滑动窗口请求计数
  INSERT INTO admin_api_rate_limits (tenant_id, app_id, window_minute, request_count)
  VALUES (v_tok.tenant_id, v_tok.app_id, v_window, 1)
  ON CONFLICT (tenant_id, app_id, window_minute)
  DO UPDATE SET request_count = admin_api_rate_limits.request_count + 1
  RETURNING request_count INTO v_count;

  IF v_count > v_app.rate_limit_per_min THEN
    RETURN QUERY SELECT false, v_count, v_app.rate_limit_per_min, v_tok.tenant_id, v_tok.app_id;
  ELSE
    RETURN QUERY SELECT true, v_count, v_app.rate_limit_per_min, v_tok.tenant_id, v_tok.app_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION admin_fn_check_api_rate_limit(VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_fn_check_api_rate_limit(VARCHAR) TO admin2_app_user;

-- 跨租户超期清理函数 (供 ApiKeyCleanupJobHandler 调度执行)
CREATE OR REPLACE FUNCTION admin_fn_cleanup_expired_api_tokens(
  p_retention_hours INTEGER DEFAULT 2
)
RETURNS TABLE (
  deleted_tokens_count BIGINT,
  deleted_rate_limits_count BIGINT
)
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
DECLARE
  v_del_tokens BIGINT := 0;
  v_del_limits BIGINT := 0;
  v_cutoff_time TIMESTAMPTZ;
  v_cutoff_minute_str VARCHAR(20);
BEGIN
  v_cutoff_time := clock_timestamp() - (p_retention_hours || ' hours')::INTERVAL;
  v_cutoff_minute_str := to_char(v_cutoff_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI');

  -- 1. 清理过期/吊销超过保留时长的 Tokens
  WITH del_t AS (
    DELETE FROM admin_api_tokens
    WHERE (expires_at < v_cutoff_time)
       OR (revoked_at IS NOT NULL AND revoked_at < v_cutoff_time)
    RETURNING 1
  )
  SELECT count(*) INTO v_del_tokens FROM del_t;

  -- 2. 清理早于截断时间的滑动窗口限流数据 (严格早于 < 2小时)
  WITH del_l AS (
    DELETE FROM admin_api_rate_limits
    WHERE window_minute < v_cutoff_minute_str
    RETURNING 1
  )
  SELECT count(*) INTO v_del_limits FROM del_l;

  RETURN QUERY SELECT v_del_tokens, v_del_limits;
END;
$$;

REVOKE ALL ON FUNCTION admin_fn_cleanup_expired_api_tokens(INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_fn_cleanup_expired_api_tokens(INTEGER) TO admin2_scheduler_worker;

-- 授予受限业务运行角色函数执行权
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'admin2_app_user') THEN
    GRANT EXECUTE ON FUNCTION admin_fn_exchange_api_token(VARCHAR, VARCHAR, VARCHAR, VARCHAR, INTEGER) TO admin2_app_user;
    GRANT EXECUTE ON FUNCTION admin_fn_authenticate_api_token(VARCHAR) TO admin2_app_user;
    GRANT EXECUTE ON FUNCTION fn_admin_plugin_is_app_session_active(VARCHAR) TO admin2_app_user;
    GRANT EXECUTE ON FUNCTION admin_fn_check_api_rate_limit(TEXT, TEXT, VARCHAR, INTEGER) TO admin2_app_user;
  END IF;
END $$;
