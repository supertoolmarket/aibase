/**
 * dict.schema.ts — 系统数据字典插件私有 DDL 与受控函数定义
 * 包含双表物理结构、复合外键、部分唯一默认索引、全字段中文注释与受控 SECURITY DEFINER 存储函数
 */

export const DICT_SCHEMA_SQL = `
-- ============================================================================
-- 1. 字典类型表 (admin_dict_types)
-- ============================================================================
CREATE TABLE IF NOT EXISTS admin_dict_types (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  code VARCHAR(100) NOT NULL,
  name VARCHAR(200) NOT NULL,
  i18n_name JSONB DEFAULT NULL,
  description TEXT,
  is_builtin BOOLEAN NOT NULL DEFAULT false,
  is_shared BOOLEAN NOT NULL DEFAULT false,
  source_type_id TEXT,
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  creator TEXT,
  updater TEXT,
  CONSTRAINT uq_admin_dict_types_tenant_code UNIQUE (tenant_id, code),
  CONSTRAINT uq_admin_dict_types_id_tenant UNIQUE (id, tenant_id)
);

COMMENT ON TABLE admin_dict_types IS '字典类型定义表：支持多租户私有与平台全局公共模板';
COMMENT ON COLUMN admin_dict_types.id IS '字典类型主键标识 (dict_type_ 前缀)';
COMMENT ON COLUMN admin_dict_types.tenant_id IS '租户唯一标识，平台公共字典统一使用 __PLATFORM__';
COMMENT ON COLUMN admin_dict_types.code IS '字典类型编码 (英数字下划线，租户内唯一)';
COMMENT ON COLUMN admin_dict_types.name IS '字典类型名称 (默认语言)';
COMMENT ON COLUMN admin_dict_types.i18n_name IS '多语言名称映射 JSONB';
COMMENT ON COLUMN admin_dict_types.description IS '字典用途与业务说明';
COMMENT ON COLUMN admin_dict_types.is_builtin IS '是否系统内置类型 (内置项防删除且不可变)';
COMMENT ON COLUMN admin_dict_types.is_shared IS '是否平台共享类型 (仅 __PLATFORM__ 作用域可为 true)';
COMMENT ON COLUMN admin_dict_types.source_type_id IS '来源平台共享模板 ID (用于租户克隆派生追溯)';
COMMENT ON COLUMN admin_dict_types.is_enabled IS '启用状态 (停用则消费端点不返回)';
COMMENT ON COLUMN admin_dict_types.sort_order IS '排序序号 (升序)';
COMMENT ON COLUMN admin_dict_types.created_at IS '创建时间戳';
COMMENT ON COLUMN admin_dict_types.updated_at IS '最后更新时间戳';
COMMENT ON COLUMN admin_dict_types.creator IS '创建人账号 ID';
COMMENT ON COLUMN admin_dict_types.updater IS '更新人账号 ID';

CREATE INDEX IF NOT EXISTS idx_dict_types_lookup ON admin_dict_types (tenant_id, sort_order ASC);

-- ============================================================================
-- 2. 字典数据项表 (admin_dict_items)
-- ============================================================================
CREATE TABLE IF NOT EXISTS admin_dict_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  dict_type_id TEXT NOT NULL,
  label VARCHAR(200) NOT NULL,
  i18n_label JSONB DEFAULT NULL,
  value VARCHAR(200) NOT NULL,
  color VARCHAR(50),
  icon VARCHAR(100),
  extra JSONB DEFAULT NULL,
  is_default BOOLEAN NOT NULL DEFAULT false,
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  creator TEXT,
  updater TEXT,
  CONSTRAINT fk_dict_items_type_tenant FOREIGN KEY (dict_type_id, tenant_id) REFERENCES admin_dict_types (id, tenant_id) ON DELETE CASCADE,
  CONSTRAINT uq_dict_items_type_value UNIQUE (dict_type_id, value)
);

COMMENT ON TABLE admin_dict_items IS '字典数据项明细表：隶属于字典类型，维护枚举项、多语言显示、键值及样式';
COMMENT ON COLUMN admin_dict_items.id IS '字典数据项主键标识 (dict_item_ 前缀)';
COMMENT ON COLUMN admin_dict_items.tenant_id IS '租户唯一标识 (与所属类型严格物理一致)';
COMMENT ON COLUMN admin_dict_items.dict_type_id IS '所属字典类型主键标识';
COMMENT ON COLUMN admin_dict_items.label IS '字典项显示标签 (默认语言)';
COMMENT ON COLUMN admin_dict_items.i18n_label IS '字典项多语言标签映射 JSONB';
COMMENT ON COLUMN admin_dict_items.value IS '字典键值 (类型内严格唯一)';
COMMENT ON COLUMN admin_dict_items.color IS '徽标色彩/风格类名 (如 green, red, default)';
COMMENT ON COLUMN admin_dict_items.icon IS '可选图标标识';
COMMENT ON COLUMN admin_dict_items.extra IS '自定义扩展元数据 JSONB';
COMMENT ON COLUMN admin_dict_items.is_default IS '是否作为单选默认选项 (每类型至多仅能一项为 true)';
COMMENT ON COLUMN admin_dict_items.is_enabled IS '启用状态';
COMMENT ON COLUMN admin_dict_items.sort_order IS '项排序序号 (升序)';
COMMENT ON COLUMN admin_dict_items.created_at IS '创建时间戳';
COMMENT ON COLUMN admin_dict_items.updated_at IS '最后更新时间戳';
COMMENT ON COLUMN admin_dict_items.creator IS '创建人账号 ID';
COMMENT ON COLUMN admin_dict_items.updater IS '更新人账号 ID';

-- 部分唯一索引：物理保障同一字典类型下至多仅有 1 个生效默认项
CREATE UNIQUE INDEX IF NOT EXISTS uq_admin_dict_items_default ON admin_dict_items (dict_type_id, tenant_id) WHERE is_default = true;
CREATE INDEX IF NOT EXISTS idx_dict_items_lookup ON admin_dict_items (tenant_id, dict_type_id, sort_order ASC);

-- ============================================================================
-- 3. 受控只读存储函数 (面向所有已认证普通租户)
-- ============================================================================

-- (1) 读取平台已启用共享字典项
CREATE OR REPLACE FUNCTION fn_admin_dict_get_shared_items(p_type_code TEXT)
RETURNS TABLE (
  id TEXT,
  dict_type_id TEXT,
  label VARCHAR(200),
  i18n_label JSONB,
  value VARCHAR(200),
  color VARCHAR(50),
  icon VARCHAR(100),
  extra JSONB,
  is_default BOOLEAN,
  sort_order INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT fn_admin2_is_context_authorized() THEN
    RAISE EXCEPTION 'UNAUTHORIZED: 无效或未认证的安全会话';
  END IF;

  RETURN QUERY
  SELECT 
    i.id,
    i.dict_type_id,
    i.label,
    i.i18n_label,
    i.value,
    i.color,
    i.icon,
    i.extra,
    i.is_default,
    i.sort_order
  FROM admin_dict_items i
  JOIN admin_dict_types t ON t.id = i.dict_type_id AND t.tenant_id = i.tenant_id
  WHERE t.tenant_id = '__PLATFORM__'
    AND t.code = p_type_code
    AND t.is_shared = true
    AND t.is_enabled = true
    AND i.is_enabled = true
  ORDER BY i.sort_order ASC;
END;
$$;

-- (2) 获取平台可供派生的共享模板目录
CREATE OR REPLACE FUNCTION fn_admin_dict_get_shared_templates()
RETURNS TABLE (
  id TEXT,
  code VARCHAR(100),
  name VARCHAR(200),
  i18n_name JSONB,
  description TEXT,
  item_count BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT fn_admin2_is_context_authorized() THEN
    RAISE EXCEPTION 'UNAUTHORIZED: 无效或未认证的安全会话';
  END IF;

  RETURN QUERY
  SELECT 
    t.id,
    t.code,
    t.name,
    t.i18n_name,
    t.description,
    COUNT(i.id)::BIGINT AS item_count
  FROM admin_dict_types t
  LEFT JOIN admin_dict_items i ON i.dict_type_id = t.id AND i.tenant_id = t.tenant_id AND i.is_enabled = true
  WHERE t.tenant_id = '__PLATFORM__'
    AND t.is_shared = true
    AND t.is_enabled = true
  GROUP BY t.id, t.code, t.name, t.i18n_name, t.description, t.sort_order
  ORDER BY t.sort_order ASC;
END;
$$;

-- (2.5) 探活平台共享模板状态（即使已停用也能感知存在性，精准区分缺失与停用态）
CREATE OR REPLACE FUNCTION fn_admin_dict_probe_shared_template(p_code TEXT)
RETURNS TABLE (
  id TEXT,
  code VARCHAR(100),
  name VARCHAR(200),
  is_enabled BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT fn_admin2_is_context_authorized() THEN
    RAISE EXCEPTION 'UNAUTHORIZED: 无效或未认证的安全会话';
  END IF;

  RETURN QUERY
  SELECT t.id, t.code, t.name, t.is_enabled
  FROM admin_dict_types t
  WHERE t.tenant_id = '__PLATFORM__'
    AND t.is_shared = true
    AND t.code = p_code
  LIMIT 1;
END;
$$;

-- (3) 预览指定平台共享模板条目明细
CREATE OR REPLACE FUNCTION fn_admin_dict_preview_template(p_template_id TEXT)
RETURNS TABLE (
  id TEXT,
  label VARCHAR(200),
  i18n_label JSONB,
  value VARCHAR(200),
  color VARCHAR(50),
  icon VARCHAR(100),
  extra JSONB,
  is_default BOOLEAN,
  sort_order INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT fn_admin2_is_context_authorized() THEN
    RAISE EXCEPTION 'UNAUTHORIZED: 无效或未认证的安全会话';
  END IF;

  RETURN QUERY
  SELECT 
    i.id,
    i.label,
    i.i18n_label,
    i.value,
    i.color,
    i.icon,
    i.extra,
    i.is_default,
    i.sort_order
  FROM admin_dict_items i
  JOIN admin_dict_types t ON t.id = i.dict_type_id AND t.tenant_id = i.tenant_id
  WHERE t.id = p_template_id
    AND t.tenant_id = '__PLATFORM__'
    AND t.is_shared = true
    AND t.is_enabled = true
    AND i.is_enabled = true
  ORDER BY i.sort_order ASC;
END;
$$;

-- ============================================================================
-- 4. 平台管理专用受控读写函数 (平台超管专用)
-- ============================================================================

-- (1) 内部权限辅助函数：检查当前调用者是否为平台超管
CREATE OR REPLACE FUNCTION fn_admin_dict_assert_platform_operator()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_id TEXT;
  v_is_op BOOLEAN;
BEGIN
  IF NOT fn_admin2_is_context_authorized() THEN
    RAISE EXCEPTION 'UNAUTHORIZED: 无效或未认证的安全会话';
  END IF;

  v_account_id := current_setting('app.current_account_id', true);
  IF v_account_id IS NULL OR v_account_id = '' THEN
    RAISE EXCEPTION 'UNAUTHORIZED: 安全上下文中缺少主体账号标识';
  END IF;

  SELECT is_platform_operator 
  INTO v_is_op
  FROM admin_accounts
  WHERE id = v_account_id;

  IF NOT COALESCE(v_is_op, false) THEN
    RAISE EXCEPTION 'FORBIDDEN: 仅限平台超管执行全局平台字典维护';
  END IF;

  RETURN v_account_id;
END;
$$;

-- (2) 平台只读受控函数：查询全量平台类型 (支持未共享与停用项)
CREATE OR REPLACE FUNCTION fn_admin_dict_list_platform_types(p_keyword TEXT, p_is_enabled BOOLEAN)
RETURNS TABLE (
  id TEXT,
  tenant_id TEXT,
  code VARCHAR(100),
  name VARCHAR(200),
  i18n_name JSONB,
  description TEXT,
  is_builtin BOOLEAN,
  is_shared BOOLEAN,
  source_type_id TEXT,
  is_enabled BOOLEAN,
  sort_order INTEGER,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  creator TEXT,
  updater TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM fn_admin_dict_assert_platform_operator();

  RETURN QUERY
  SELECT 
    t.id, t.tenant_id, t.code, t.name, t.i18n_name, t.description,
    t.is_builtin, t.is_shared, t.source_type_id, t.is_enabled, t.sort_order,
    t.created_at, t.updated_at, t.creator, t.updater
  FROM admin_dict_types t
  WHERE t.tenant_id = '__PLATFORM__'
    AND (p_keyword IS NULL OR t.code ILIKE '%' || p_keyword || '%' OR t.name ILIKE '%' || p_keyword || '%')
    AND (p_is_enabled IS NULL OR t.is_enabled = p_is_enabled)
  ORDER BY t.sort_order ASC, t.created_at DESC;
END;
$$;

-- (3) 平台只读受控函数：查询平台条目明细 (支持包含停用项)
CREATE OR REPLACE FUNCTION fn_admin_dict_list_platform_items(p_dict_type_id TEXT, p_include_disabled BOOLEAN)
RETURNS TABLE (
  id TEXT,
  tenant_id TEXT,
  dict_type_id TEXT,
  label VARCHAR(200),
  i18n_label JSONB,
  value VARCHAR(200),
  color VARCHAR(50),
  icon VARCHAR(100),
  extra JSONB,
  is_default BOOLEAN,
  is_enabled BOOLEAN,
  sort_order INTEGER,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  creator TEXT,
  updater TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM fn_admin_dict_assert_platform_operator();

  RETURN QUERY
  SELECT 
    i.id, i.tenant_id, i.dict_type_id, i.label, i.i18n_label, i.value,
    i.color, i.icon, i.extra, i.is_default, i.is_enabled, i.sort_order,
    i.created_at, i.updated_at, i.creator, i.updater
  FROM admin_dict_items i
  WHERE i.dict_type_id = p_dict_type_id
    AND i.tenant_id = '__PLATFORM__'
    AND (p_include_disabled = true OR i.is_enabled = true)
  ORDER BY i.sort_order ASC;
END;
$$;

-- (4) 平台写入受控函数：创建或更新平台类型
CREATE OR REPLACE FUNCTION fn_admin_dict_upsert_platform_type(
  p_id TEXT,
  p_code VARCHAR(100),
  p_name VARCHAR(200),
  p_i18n_name JSONB,
  p_description TEXT,
  p_is_builtin BOOLEAN,
  p_is_shared BOOLEAN,
  p_is_enabled BOOLEAN,
  p_sort_order INTEGER
)
RETURNS TABLE (
  id TEXT,
  tenant_id TEXT,
  code VARCHAR(100),
  name VARCHAR(200),
  i18n_name JSONB,
  description TEXT,
  is_builtin BOOLEAN,
  is_shared BOOLEAN,
  source_type_id TEXT,
  is_enabled BOOLEAN,
  sort_order INTEGER,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  creator TEXT,
  updater TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_operator_id TEXT;
  v_existing RECORD;
BEGIN
  v_operator_id := fn_admin_dict_assert_platform_operator();

  SELECT * INTO v_existing FROM admin_dict_types WHERE admin_dict_types.id = p_id AND admin_dict_types.tenant_id = '__PLATFORM__';

  IF v_existing.id IS NOT NULL THEN
    -- 更新已存在记录 (code 保持不可变)
    UPDATE admin_dict_types
    SET 
      name = COALESCE(p_name, v_existing.name),
      i18n_name = COALESCE(p_i18n_name, v_existing.i18n_name),
      description = COALESCE(p_description, v_existing.description),
      is_shared = COALESCE(p_is_shared, v_existing.is_shared),
      is_enabled = COALESCE(p_is_enabled, v_existing.is_enabled),
      sort_order = COALESCE(p_sort_order, v_existing.sort_order),
      updater = v_operator_id,
      updated_at = now()
    WHERE admin_dict_types.id = p_id AND admin_dict_types.tenant_id = '__PLATFORM__';
  ELSE
    -- 插入全新平台类型
    INSERT INTO admin_dict_types (
      id, tenant_id, code, name, i18n_name, description,
      is_builtin, is_shared, source_type_id, is_enabled, sort_order,
      created_at, updated_at, creator, updater
    ) VALUES (
      p_id, '__PLATFORM__', p_code, p_name, p_i18n_name, p_description,
      COALESCE(p_is_builtin, false), COALESCE(p_is_shared, false), NULL,
      COALESCE(p_is_enabled, true), COALESCE(p_sort_order, 0),
      now(), now(), v_operator_id, v_operator_id
    );
  END IF;

  RETURN QUERY
  SELECT 
    t.id, t.tenant_id, t.code, t.name, t.i18n_name, t.description,
    t.is_builtin, t.is_shared, t.source_type_id, t.is_enabled, t.sort_order,
    t.created_at, t.updated_at, t.creator, t.updater
  FROM admin_dict_types t
  WHERE t.id = p_id AND t.tenant_id = '__PLATFORM__';
END;
$$;

-- (5) 平台写入受控函数：删除平台类型 (内置项防删，返回被删类型 code)
DROP FUNCTION IF EXISTS fn_admin_dict_delete_platform_type(TEXT);
CREATE OR REPLACE FUNCTION fn_admin_dict_delete_platform_type(p_id TEXT)
RETURNS VARCHAR
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_builtin BOOLEAN;
  v_code VARCHAR(100);
BEGIN
  PERFORM fn_admin_dict_assert_platform_operator();

  SELECT is_builtin, code INTO v_is_builtin, v_code 
  FROM admin_dict_types 
  WHERE id = p_id AND tenant_id = '__PLATFORM__';

  IF v_code IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_is_builtin = true THEN
    RAISE EXCEPTION 'FORBIDDEN: 系统内置字典类型禁止删除';
  END IF;

  DELETE FROM admin_dict_types WHERE id = p_id AND tenant_id = '__PLATFORM__';
  RETURN v_code;
END;
$$;

-- (6) 平台写入受控函数：创建或更新平台条目 (维护原子单默认项)
CREATE OR REPLACE FUNCTION fn_admin_dict_upsert_platform_item(
  p_id TEXT,
  p_dict_type_id TEXT,
  p_label VARCHAR(200),
  p_i18n_label JSONB,
  p_value VARCHAR(200),
  p_color VARCHAR(50),
  p_icon VARCHAR(100),
  p_extra JSONB,
  p_is_default BOOLEAN,
  p_is_enabled BOOLEAN,
  p_sort_order INTEGER
)
RETURNS TABLE (
  id TEXT,
  tenant_id TEXT,
  dict_type_id TEXT,
  label VARCHAR(200),
  i18n_label JSONB,
  value VARCHAR(200),
  color VARCHAR(50),
  icon VARCHAR(100),
  extra JSONB,
  is_default BOOLEAN,
  is_enabled BOOLEAN,
  sort_order INTEGER,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  creator TEXT,
  updater TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_operator_id TEXT;
  v_existing RECORD;
  v_target_type_id TEXT;
BEGIN
  v_operator_id := fn_admin_dict_assert_platform_operator();

  -- 先锁定读取目标条目 (防并发篡改与虚假类型默认项误清)
  SELECT * INTO v_existing FROM admin_dict_items 
  WHERE admin_dict_items.id = p_id AND admin_dict_items.tenant_id = '__PLATFORM__' 
  FOR UPDATE;

  IF v_existing.id IS NOT NULL THEN
    -- 已存在条目：校验所属父类型不可跨类型变更
    IF p_dict_type_id IS NOT NULL AND p_dict_type_id <> '' AND p_dict_type_id <> v_existing.dict_type_id THEN
      RAISE EXCEPTION 'FORBIDDEN: 条目所属字典类型不可跨类型变更';
    END IF;
    v_target_type_id := v_existing.dict_type_id;
  ELSE
    -- 新建条目：锁定指定父类型
    IF p_dict_type_id IS NULL OR p_dict_type_id = '' THEN
      RAISE EXCEPTION 'BAD_REQUEST: dict_type_id 不能为空';
    END IF;
    v_target_type_id := p_dict_type_id;
  END IF;

  -- 若设为默认项，在同一事务内仅清除真实目标类型下的既有默认项
  IF p_is_default = true THEN
    UPDATE admin_dict_items
    SET is_default = false
    WHERE admin_dict_items.dict_type_id = v_target_type_id 
      AND admin_dict_items.tenant_id = '__PLATFORM__' 
      AND admin_dict_items.is_default = true
      AND admin_dict_items.id <> p_id;
  END IF;

  IF v_existing.id IS NOT NULL THEN
    UPDATE admin_dict_items
    SET
      label = COALESCE(p_label, v_existing.label),
      i18n_label = COALESCE(p_i18n_label, v_existing.i18n_label),
      value = COALESCE(p_value, v_existing.value),
      color = COALESCE(p_color, v_existing.color),
      icon = COALESCE(p_icon, v_existing.icon),
      extra = COALESCE(p_extra, v_existing.extra),
      is_default = COALESCE(p_is_default, v_existing.is_default),
      is_enabled = COALESCE(p_is_enabled, v_existing.is_enabled),
      sort_order = COALESCE(p_sort_order, v_existing.sort_order),
      updater = v_operator_id,
      updated_at = now()
    WHERE admin_dict_items.id = p_id AND admin_dict_items.tenant_id = '__PLATFORM__';
  ELSE
    INSERT INTO admin_dict_items (
      id, tenant_id, dict_type_id, label, i18n_label, value,
      color, icon, extra, is_default, is_enabled, sort_order,
      created_at, updated_at, creator, updater
    ) VALUES (
      p_id, '__PLATFORM__', v_target_type_id, p_label, p_i18n_label, p_value,
      p_color, p_icon, p_extra, COALESCE(p_is_default, false), COALESCE(p_is_enabled, true), COALESCE(p_sort_order, 0),
      now(), now(), v_operator_id, v_operator_id
    );
  END IF;

  RETURN QUERY
  SELECT 
    i.id, i.tenant_id, i.dict_type_id, i.label, i.i18n_label, i.value,
    i.color, i.icon, i.extra, i.is_default, i.is_enabled, i.sort_order,
    i.created_at, i.updated_at, i.creator, i.updater
  FROM admin_dict_items i
  WHERE i.id = p_id AND i.tenant_id = '__PLATFORM__';
END;
$$;

-- (7) 平台写入受控函数：删除平台条目 (所属类型内置防删，返回被删条目所属 code)
DROP FUNCTION IF EXISTS fn_admin_dict_delete_platform_item(TEXT);
CREATE OR REPLACE FUNCTION fn_admin_dict_delete_platform_item(p_id TEXT)
RETURNS VARCHAR
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_type_is_builtin BOOLEAN;
  v_code VARCHAR(100);
BEGIN
  PERFORM fn_admin_dict_assert_platform_operator();

  SELECT t.is_builtin, t.code INTO v_type_is_builtin, v_code
  FROM admin_dict_items i
  JOIN admin_dict_types t ON t.id = i.dict_type_id AND t.tenant_id = i.tenant_id
  WHERE i.id = p_id AND i.tenant_id = '__PLATFORM__';

  IF v_code IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_type_is_builtin = true THEN
    RAISE EXCEPTION 'FORBIDDEN: 系统内置字典条目禁止删除';
  END IF;

  DELETE FROM admin_dict_items WHERE id = p_id AND tenant_id = '__PLATFORM__';
  RETURN v_code;
END;
$$;
`;

export const DICT_FUNCTION_GRANTS: Record<string, ('runtime' | 'scheduler' | 'internal')[]> = {
  'fn_admin_dict_get_shared_items(TEXT)': ['runtime'],
  'fn_admin_dict_get_shared_templates()': ['runtime'],
  'fn_admin_dict_probe_shared_template(TEXT)': ['runtime'],
  'fn_admin_dict_preview_template(TEXT)': ['runtime'],
  'fn_admin_dict_assert_platform_operator()': ['runtime'],
  'fn_admin_dict_list_platform_types(TEXT, BOOLEAN)': ['runtime'],
  'fn_admin_dict_list_platform_items(TEXT, BOOLEAN)': ['runtime'],
  'fn_admin_dict_upsert_platform_type(TEXT, VARCHAR, VARCHAR, JSONB, TEXT, BOOLEAN, BOOLEAN, BOOLEAN, INTEGER)': ['runtime'],
  'fn_admin_dict_delete_platform_type(TEXT)': ['runtime'],
  'fn_admin_dict_upsert_platform_item(TEXT, TEXT, VARCHAR, JSONB, VARCHAR, VARCHAR, VARCHAR, JSONB, BOOLEAN, BOOLEAN, INTEGER)': ['runtime'],
  'fn_admin_dict_delete_platform_item(TEXT)': ['runtime'],
};

export function getDictPostInstallSql(runtimeRole = 'app_runtime_user'): string {
  return `
DO $$
BEGIN
  -- 角色安全防御：受限运行角色不得具备 rolsuper 或 rolbypassrls
  IF EXISTS (
    SELECT 1 FROM pg_roles 
    WHERE rolname = '${runtimeRole}' 
      AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'PRIVILEGED_ROLE_FORBIDDEN: 运行角色不得具备 rolsuper 或 rolbypassrls 特权';
  END IF;
END $$;
`;
}
