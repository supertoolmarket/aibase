-- ============================================================================
-- @stm/admin-plugin-storage 存储管理私有表结构
-- ============================================================================

CREATE TABLE IF NOT EXISTS admin_storage_objects (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  bucket VARCHAR(64) NOT NULL,
  object_key VARCHAR(512) NOT NULL,
  content_type VARCHAR(128) NOT NULL,
  size BIGINT NOT NULL,
  sha256 VARCHAR(64) NOT NULL,
  meta JSONB DEFAULT '{}'::jsonb,
  data BYTEA,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  creator TEXT,
  updater TEXT,
  CONSTRAINT uq_storage_tenant_id UNIQUE (tenant_id, id),
  CONSTRAINT uq_storage_tenant_bucket_key UNIQUE (tenant_id, bucket, object_key)
);

COMMENT ON TABLE admin_storage_objects IS '存储管理对象表（多驱动元数据与二进制数据）';
COMMENT ON COLUMN admin_storage_objects.id IS '对象全局唯一内部主键 (obj_ 前缀)';
COMMENT ON COLUMN admin_storage_objects.tenant_id IS '租户唯一标识，用于物理行级安全隔离';
COMMENT ON COLUMN admin_storage_objects.bucket IS '存储桶/业务命名空间 (如 logo, avatar, attachment, export)';
COMMENT ON COLUMN admin_storage_objects.object_key IS '对象存储唯一键 (如 attachment/202611/file.png)';
COMMENT ON COLUMN admin_storage_objects.content_type IS 'MIME 类型 (如 image/png, application/pdf)';
COMMENT ON COLUMN admin_storage_objects.size IS '文件实际大小 (字节)';
COMMENT ON COLUMN admin_storage_objects.sha256 IS '文件内容 SHA256 摘要哈希';
COMMENT ON COLUMN admin_storage_objects.meta IS '扩展元数据 (JSONB 格式)';
COMMENT ON COLUMN admin_storage_objects.data IS 'BYTEA 二进制载荷 (仅 PG 存储驱动生效，S3 驱动下为 NULL)';
COMMENT ON COLUMN admin_storage_objects.expires_at IS '文件自动到期时间戳 (NULL 表示永久存储)';
COMMENT ON COLUMN admin_storage_objects.created_at IS '对象创建时间戳';
COMMENT ON COLUMN admin_storage_objects.updated_at IS '对象最后更新时间戳';
COMMENT ON COLUMN admin_storage_objects.creator IS '创建人账号/成员标识';
COMMENT ON COLUMN admin_storage_objects.updater IS '最后修改人账号/成员标识';

CREATE TABLE IF NOT EXISTS admin_storage_attachments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  object_id TEXT NOT NULL,
  target_type VARCHAR(64) NOT NULL,
  target_id VARCHAR(64) NOT NULL,
  purpose VARCHAR(64),
  meta JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  creator TEXT,
  CONSTRAINT uq_storage_att_tenant_id UNIQUE (tenant_id, id),
  CONSTRAINT uq_storage_att_object UNIQUE (tenant_id, object_id),
  CONSTRAINT fk_storage_att_object FOREIGN KEY (tenant_id, object_id)
    REFERENCES admin_storage_objects(tenant_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE admin_storage_attachments IS '业务附件持久化绑定关系表 (防孤儿文件)';
COMMENT ON COLUMN admin_storage_attachments.id IS '附件绑定记录唯一主键 (att_ 前缀)';
COMMENT ON COLUMN admin_storage_attachments.tenant_id IS '租户唯一标识';
COMMENT ON COLUMN admin_storage_attachments.object_id IS '关联的存储对象内部主键';
COMMENT ON COLUMN admin_storage_attachments.target_type IS '目标业务单据类型 (如 bpm_process, order, product)';
COMMENT ON COLUMN admin_storage_attachments.target_id IS '目标业务单据主键 ID';
COMMENT ON COLUMN admin_storage_attachments.purpose IS '附件业务用途标识 (如 contract, invoice, evidence)';
COMMENT ON COLUMN admin_storage_attachments.meta IS '附件绑定扩展信息 (JSONB 格式)';
COMMENT ON COLUMN admin_storage_attachments.created_at IS '绑定记录创建时间戳';
COMMENT ON COLUMN admin_storage_attachments.creator IS '操作人账号/成员标识';

CREATE INDEX IF NOT EXISTS idx_storage_objects_lookup 
  ON admin_storage_objects(tenant_id, bucket, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_storage_attachments_target 
  ON admin_storage_attachments(tenant_id, target_type, target_id);
