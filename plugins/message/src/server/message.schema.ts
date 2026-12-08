export const MESSAGE_SCHEMA_SQL = `
-- ============================================================================
-- @supertoolmarket/admin-plugin-message 消息通知中心私有表结构及历史归档存储过程
-- ============================================================================

-- 1. 消息通知主表 (活跃在线)
CREATE TABLE IF NOT EXISTS admin_messages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  category VARCHAR(20) NOT NULL,
  type VARCHAR(60) NOT NULL,
  title VARCHAR(300) NOT NULL,
  title_i18n JSONB DEFAULT 'null'::jsonb,
  content TEXT,
  content_type VARCHAR(10) NOT NULL DEFAULT 'text',
  content_params JSONB DEFAULT 'null'::jsonb,
  link VARCHAR(500),
  priority VARCHAR(10) NOT NULL DEFAULT 'normal',
  pinned BOOLEAN NOT NULL DEFAULT false,
  status VARCHAR(12) NOT NULL DEFAULT 'published',
  publish_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  sender_member_id TEXT,
  sender_account_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  creator TEXT,
  updater TEXT,
  CONSTRAINT uq_msg_tenant_id UNIQUE (tenant_id, id)
);

COMMENT ON TABLE admin_messages IS '活跃消息通知主表（存储各类系统公告、审批待办与业务通知正文）';
COMMENT ON COLUMN admin_messages.id IS '消息唯一主键 (msg_ 前缀)';
COMMENT ON COLUMN admin_messages.tenant_id IS '租户唯一标识，用于物理行级安全隔离';
COMMENT ON COLUMN admin_messages.category IS '消息大类 (announcement 公告, notification 业务通知, todo 待办提醒)';
COMMENT ON COLUMN admin_messages.type IS '消息细分业务类型 (如 task_assigned, system_maintenance)';
COMMENT ON COLUMN admin_messages.title IS '消息标题';
COMMENT ON COLUMN admin_messages.title_i18n IS '多语言标题支持 JSONB';
COMMENT ON COLUMN admin_messages.content IS '消息正文内容';
COMMENT ON COLUMN admin_messages.content_type IS '内容格式 (text 纯文本, html 富文本, markdown Markdown)';
COMMENT ON COLUMN admin_messages.content_params IS '正文动态插值参数 JSONB';
COMMENT ON COLUMN admin_messages.link IS '点击跳转业务目标链接';
COMMENT ON COLUMN admin_messages.priority IS '优先级 (urgent 紧急, high 高, normal 普通, low 低)';
COMMENT ON COLUMN admin_messages.pinned IS '是否置顶';
COMMENT ON COLUMN admin_messages.status IS '状态 (published 已发布, draft 草稿, revoked 已撤回)';
COMMENT ON COLUMN admin_messages.publish_at IS '定时发布时间戳';
COMMENT ON COLUMN admin_messages.expires_at IS '消息过期时间戳 (超期自动归档)';
COMMENT ON COLUMN admin_messages.sender_member_id IS '发件人成员标识 (系统通知可为空)';
COMMENT ON COLUMN admin_messages.sender_account_id IS '发件人账号标识';
COMMENT ON COLUMN admin_messages.created_at IS '创建时间戳';
COMMENT ON COLUMN admin_messages.updated_at IS '最后更新时间戳';
COMMENT ON COLUMN admin_messages.creator IS '创建人标识';
COMMENT ON COLUMN admin_messages.updater IS '修改人标识';

-- 2. 消息收件人映射表 (活跃在线)
CREATE TABLE IF NOT EXISTS admin_message_recipients (
  message_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  recipient_account_id TEXT NOT NULL,
  recipient_member_id TEXT,
  read_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT message_recipients_pk PRIMARY KEY (message_id, tenant_id, recipient_account_id),
  CONSTRAINT fk_msg_recipient_message FOREIGN KEY (tenant_id, message_id)
    REFERENCES admin_messages(tenant_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE admin_message_recipients IS '消息收件人投递与已读追踪表';
COMMENT ON COLUMN admin_message_recipients.message_id IS '关联消息主键';
COMMENT ON COLUMN admin_message_recipients.tenant_id IS '租户唯一标识';
COMMENT ON COLUMN admin_message_recipients.recipient_account_id IS '收件人账号标识';
COMMENT ON COLUMN admin_message_recipients.recipient_member_id IS '收件人成员标识';
COMMENT ON COLUMN admin_message_recipients.read_at IS '用户已读时间戳 (NULL 表示未读)';
COMMENT ON COLUMN admin_message_recipients.delivered_at IS '消息成功投递时间戳';

-- 3. 历史消息归档主表 (冷数据)
CREATE TABLE IF NOT EXISTS admin_message_archives (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  category VARCHAR(20) NOT NULL,
  type VARCHAR(60) NOT NULL,
  title VARCHAR(300) NOT NULL,
  title_i18n JSONB DEFAULT 'null'::jsonb,
  content TEXT,
  content_params JSONB DEFAULT 'null'::jsonb,
  link VARCHAR(500),
  priority VARCHAR(10) NOT NULL DEFAULT 'normal',
  sender_member_id TEXT,
  sender_account_id TEXT,
  published_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT uq_msg_arch_tenant_id UNIQUE (tenant_id, id)
);

COMMENT ON TABLE admin_message_archives IS '历史消息归档主表（存储超期下线的冷历史消息）';
COMMENT ON COLUMN admin_message_archives.id IS '消息唯一主键';
COMMENT ON COLUMN admin_message_archives.tenant_id IS '租户唯一标识';
COMMENT ON COLUMN admin_message_archives.category IS '消息大类';
COMMENT ON COLUMN admin_message_archives.type IS '消息细分业务类型';
COMMENT ON COLUMN admin_message_archives.title IS '消息标题';
COMMENT ON COLUMN admin_message_archives.title_i18n IS '多语言标题支持';
COMMENT ON COLUMN admin_message_archives.content IS '消息正文';
COMMENT ON COLUMN admin_message_archives.content_params IS '正文插值参数';
COMMENT ON COLUMN admin_message_archives.link IS '业务跳转链接';
COMMENT ON COLUMN admin_message_archives.priority IS '优先级';
COMMENT ON COLUMN admin_message_archives.sender_member_id IS '发件人成员标识';
COMMENT ON COLUMN admin_message_archives.sender_account_id IS '发件人账号标识';
COMMENT ON COLUMN admin_message_archives.published_at IS '原发布时间';
COMMENT ON COLUMN admin_message_archives.archived_at IS '搬迁归档时间戳';
COMMENT ON COLUMN admin_message_archives.created_at IS '原记录创建时间戳';

-- 4. 历史消息归档收件人表 (冷数据)
CREATE TABLE IF NOT EXISTS admin_message_archive_recipients (
  message_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  recipient_account_id TEXT NOT NULL,
  recipient_member_id TEXT,
  read_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT message_archive_recipients_pk PRIMARY KEY (message_id, tenant_id, recipient_account_id),
  CONSTRAINT fk_msg_arch_recipient FOREIGN KEY (tenant_id, message_id)
    REFERENCES admin_message_archives(tenant_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE admin_message_archive_recipients IS '历史归档消息收件人映射与已读状态留存表';
COMMENT ON COLUMN admin_message_archive_recipients.message_id IS '关联归档消息主键';
COMMENT ON COLUMN admin_message_archive_recipients.tenant_id IS '租户唯一标识';
COMMENT ON COLUMN admin_message_archive_recipients.recipient_account_id IS '收件人账号标识';
COMMENT ON COLUMN admin_message_archive_recipients.recipient_member_id IS '收件人成员标识';
COMMENT ON COLUMN admin_message_archive_recipients.read_at IS '历史已读时间戳';
COMMENT ON COLUMN admin_message_archive_recipients.delivered_at IS '历史投递时间戳';

-- 5. 消息类型配置表
CREATE TABLE IF NOT EXISTS admin_message_type_configs (
  type VARCHAR(80) NOT NULL,
  tenant_id TEXT NOT NULL,
  category VARCHAR(30) NOT NULL,
  name VARCHAR(120) NOT NULL,
  name_i18n JSONB DEFAULT 'null'::jsonb,
  description VARCHAR(400),
  is_mandatory BOOLEAN NOT NULL DEFAULT false,
  default_enabled BOOLEAN NOT NULL DEFAULT true,
  allowed_channels JSONB NOT NULL DEFAULT '["in_app"]'::jsonb,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  creator TEXT,
  updater TEXT,
  CONSTRAINT message_type_configs_pk PRIMARY KEY (tenant_id, type)
);

COMMENT ON TABLE admin_message_type_configs IS '消息类型配置字典与发送策略定义表';
COMMENT ON COLUMN admin_message_type_configs.type IS '消息类型唯一标识 (如 task_assigned)';
COMMENT ON COLUMN admin_message_type_configs.tenant_id IS '租户唯一标识';
COMMENT ON COLUMN admin_message_type_configs.category IS '所属消息大类';
COMMENT ON COLUMN admin_message_type_configs.name IS '类型名称';
COMMENT ON COLUMN admin_message_type_configs.name_i18n IS '多语言类型名称';
COMMENT ON COLUMN admin_message_type_configs.description IS '类型说明';
COMMENT ON COLUMN admin_message_type_configs.is_mandatory IS '是否强制接收（为 true 时用户不可退订免打扰）';
COMMENT ON COLUMN admin_message_type_configs.default_enabled IS '默认是否开启投递';
COMMENT ON COLUMN admin_message_type_configs.allowed_channels IS '支持的通知通道列表 (JSONB 数组，如 ["in_app", "email", "sms"])';
COMMENT ON COLUMN admin_message_type_configs.sort_order IS '排序权重';
COMMENT ON COLUMN admin_message_type_configs.created_at IS '创建时间戳';
COMMENT ON COLUMN admin_message_type_configs.updated_at IS '更新时间戳';
COMMENT ON COLUMN admin_message_type_configs.creator IS '创建人标识';
COMMENT ON COLUMN admin_message_type_configs.updater IS '修改人标识';

-- 6. 用户消息订阅配置表
CREATE TABLE IF NOT EXISTS admin_message_user_subscriptions (
  account_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  type VARCHAR(80) NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  channels JSONB NOT NULL DEFAULT '["in_app"]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT message_user_subscriptions_pk PRIMARY KEY (account_id, tenant_id, type)
);

COMMENT ON TABLE admin_message_user_subscriptions IS '用户个人消息类型订阅与通知免打扰偏好设置表';
COMMENT ON COLUMN admin_message_user_subscriptions.account_id IS '用户账号标识';
COMMENT ON COLUMN admin_message_user_subscriptions.tenant_id IS '租户唯一标识';
COMMENT ON COLUMN admin_message_user_subscriptions.type IS '消息业务类型';
COMMENT ON COLUMN admin_message_user_subscriptions.enabled IS '是否接收该类型通知';
COMMENT ON COLUMN admin_message_user_subscriptions.channels IS '订阅的通道列表 (JSONB 数组)';
COMMENT ON COLUMN admin_message_user_subscriptions.created_at IS '创建时间戳';
COMMENT ON COLUMN admin_message_user_subscriptions.updated_at IS '更新时间戳';

-- 7. 索引定义
CREATE INDEX IF NOT EXISTS idx_msg_tenant_category ON admin_messages (tenant_id, category, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_msg_tenant_created ON admin_messages (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_msg_rcpt_acct_read ON admin_message_recipients (recipient_account_id, tenant_id, read_at);
CREATE INDEX IF NOT EXISTS idx_msg_rcpt_member ON admin_message_recipients (recipient_member_id, tenant_id);
CREATE INDEX IF NOT EXISTS idx_msg_arch_tenant_archived ON admin_message_archives (tenant_id, archived_at DESC);
CREATE INDEX IF NOT EXISTS idx_msg_arch_rcpt_acct ON admin_message_archive_recipients (recipient_account_id, tenant_id);
CREATE INDEX IF NOT EXISTS idx_msg_type_cfg_cat ON admin_message_type_configs (tenant_id, category, sort_order);

-- 8. 启用行级安全策略 (RLS)
ALTER TABLE admin_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_message_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_message_archives ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_message_archive_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_message_type_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_message_user_subscriptions ENABLE ROW LEVEL SECURITY;

-- 9. 超期历史消息原子平移归档函数 (SECURITY DEFINER, 供调度任务安全跨租户调用)
CREATE OR REPLACE FUNCTION admin_fn_archive_expired_messages(
  p_retention_days INTEGER DEFAULT 90,
  p_batch_size INTEGER DEFAULT 500
)
RETURNS TABLE (
  archived_messages_count BIGINT,
  archived_recipients_count BIGINT
)
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
#variable_conflict use_column
DECLARE
  v_cutoff_time TIMESTAMPTZ;
  v_archived_msg BIGINT := 0;
  v_archived_rcpt BIGINT := 0;
BEGIN
  v_cutoff_time := clock_timestamp() - (p_retention_days || ' days')::INTERVAL;

  CREATE TEMP TABLE tmp_expired_msgs ON COMMIT DROP AS
  SELECT id, tenant_id, category, type, title, title_i18n, content, content_params, link, priority, sender_member_id, sender_account_id, publish_at, created_at
  FROM admin_messages
  WHERE (expires_at IS NOT NULL AND expires_at < clock_timestamp())
     OR (created_at < v_cutoff_time)
  LIMIT p_batch_size;

  INSERT INTO admin_message_archives (id, tenant_id, category, type, title, title_i18n, content, content_params, link, priority, sender_member_id, sender_account_id, published_at, archived_at, created_at)
  SELECT id, tenant_id, category, type, title, title_i18n, content, content_params, link, priority, sender_member_id, sender_account_id, publish_at, clock_timestamp(), created_at
  FROM tmp_expired_msgs
  ON CONFLICT (id) DO NOTHING;

  GET DIAGNOSTICS v_archived_msg = ROW_COUNT;

  INSERT INTO admin_message_archive_recipients (message_id, tenant_id, recipient_account_id, recipient_member_id, read_at, delivered_at)
  SELECT r.message_id, r.tenant_id, r.recipient_account_id, r.recipient_member_id, r.read_at, r.delivered_at
  FROM admin_message_recipients r
  JOIN tmp_expired_msgs t ON r.message_id = t.id AND r.tenant_id = t.tenant_id
  ON CONFLICT (message_id, tenant_id, recipient_account_id) DO NOTHING;

  GET DIAGNOSTICS v_archived_rcpt = ROW_COUNT;

  DELETE FROM admin_messages
  WHERE id IN (SELECT id FROM tmp_expired_msgs);

  RETURN QUERY SELECT v_archived_msg, v_archived_rcpt;
END;
$$;
`;

export const MESSAGE_FUNCTION_GRANTS: Record<string, ('runtime' | 'scheduler' | 'internal')[]> = {
  'admin_fn_archive_expired_messages(INTEGER, INTEGER)': ['runtime', 'scheduler'],
};

export const MESSAGE_CATEGORIES = ['announcement', 'notification', 'todo'] as const;
export type MessageCategory = (typeof MESSAGE_CATEGORIES)[number];

export const MESSAGE_PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const;
export type MessagePriority = (typeof MESSAGE_PRIORITIES)[number];

export const MESSAGE_STATUSES = ['published', 'draft', 'revoked'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
