export const BACKUP_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS "admin_sys_backup_configs" (
  "id" varchar(64) PRIMARY KEY,
  "instance_key" varchar(128) NOT NULL,
  "enabled" boolean DEFAULT false NOT NULL,
  "webdav_url" text NOT NULL,
  "remote_dir" text DEFAULT '/aibase-backups' NOT NULL,
  "username" varchar(256) NOT NULL,
  "password_enc" text NOT NULL,
  "retention_days" integer DEFAULT 14 NOT NULL,
  "updated_by" varchar(128),
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

COMMENT ON TABLE "admin_sys_backup_configs" IS 'Instance-level WebDAV database backup configuration';
COMMENT ON COLUMN "admin_sys_backup_configs"."id" IS 'Singleton configuration identifier (default)';
COMMENT ON COLUMN "admin_sys_backup_configs"."instance_key" IS 'Isolated subdirectory key for this instance on WebDAV';
COMMENT ON COLUMN "admin_sys_backup_configs"."enabled" IS 'Whether automated/scheduled backups are enabled';
COMMENT ON COLUMN "admin_sys_backup_configs"."webdav_url" IS 'Authorized HTTPS WebDAV base endpoint URL';
COMMENT ON COLUMN "admin_sys_backup_configs"."remote_dir" IS 'Base remote directory path on WebDAV';
COMMENT ON COLUMN "admin_sys_backup_configs"."username" IS 'WebDAV basic auth username';
COMMENT ON COLUMN "admin_sys_backup_configs"."password_enc" IS 'AES-256-GCM encrypted WebDAV password (bkp1 format)';
COMMENT ON COLUMN "admin_sys_backup_configs"."retention_days" IS 'Number of days to retain verified backups (minimum 1 point kept)';
COMMENT ON COLUMN "admin_sys_backup_configs"."updated_by" IS 'Account ID of the last instance operator who updated config';
COMMENT ON COLUMN "admin_sys_backup_configs"."created_at" IS 'Creation timestamp';
COMMENT ON COLUMN "admin_sys_backup_configs"."updated_at" IS 'Last update timestamp';

CREATE TABLE IF NOT EXISTS "admin_sys_backup_records" (
  "id" varchar(64) PRIMARY KEY,
  "instance_key" varchar(128) NOT NULL,
  "job_id" varchar(128),
  "trigger_source" varchar(32) DEFAULT 'manual' NOT NULL,
  "file_name" varchar(256) NOT NULL,
  "remote_path" text NOT NULL,
  "target_origin" text NOT NULL,
  "target_base_url" text DEFAULT '' NOT NULL,
  "remote_dir" text DEFAULT '/aibase-backups' NOT NULL,
  "database_name" varchar(128) NOT NULL,
  "pg_version" text,
  "pg_dump_version" text,
  "size_bytes" bigint,
  "sha256" varchar(64),
  "status" varchar(32) NOT NULL,
  "error_message" text,
  "started_at" timestamptz DEFAULT now() NOT NULL,
  "finished_at" timestamptz,
  "verified_at" timestamptz,
  "pruned_at" timestamptz
);

COMMENT ON TABLE "admin_sys_backup_records" IS 'Instance-level database backup execution and verification records';
COMMENT ON COLUMN "admin_sys_backup_records"."id" IS 'Unique backup record identifier';
COMMENT ON COLUMN "admin_sys_backup_records"."instance_key" IS 'Instance isolation key';
COMMENT ON COLUMN "admin_sys_backup_records"."job_id" IS 'Associated pg-scheduler job ID if triggered via Task Center';
COMMENT ON COLUMN "admin_sys_backup_records"."trigger_source" IS 'Trigger source: manual or scheduled';
COMMENT ON COLUMN "admin_sys_backup_records"."file_name" IS 'Archive file name on WebDAV';
COMMENT ON COLUMN "admin_sys_backup_records"."remote_path" IS 'Full remote path of the backup archive on WebDAV';
COMMENT ON COLUMN "admin_sys_backup_records"."target_origin" IS 'Sanitized WebDAV origin (scheme + host + port)';
COMMENT ON COLUMN "admin_sys_backup_records"."database_name" IS 'Target PostgreSQL database name';
COMMENT ON COLUMN "admin_sys_backup_records"."pg_version" IS 'PostgreSQL server version string';
COMMENT ON COLUMN "admin_sys_backup_records"."pg_dump_version" IS 'pg_dump client version string';
COMMENT ON COLUMN "admin_sys_backup_records"."size_bytes" IS 'Archive size in bytes';
COMMENT ON COLUMN "admin_sys_backup_records"."sha256" IS 'Verified SHA-256 hex digest of the uploaded archive';
COMMENT ON COLUMN "admin_sys_backup_records"."status" IS 'Backup status: running, verified, failed, or pruned';
COMMENT ON COLUMN "admin_sys_backup_records"."error_message" IS 'Sanitized failure diagnostic message';
COMMENT ON COLUMN "admin_sys_backup_records"."started_at" IS 'Backup start timestamp';
COMMENT ON COLUMN "admin_sys_backup_records"."finished_at" IS 'Backup completion or failure timestamp';
COMMENT ON COLUMN "admin_sys_backup_records"."verified_at" IS 'Timestamp when remote read-back SHA-256 verification succeeded';
COMMENT ON COLUMN "admin_sys_backup_records"."pruned_at" IS 'Timestamp when expired archive was deleted by retention policy';

CREATE INDEX IF NOT EXISTS "idx_backup_records_inst_status"
  ON "admin_sys_backup_records" ("instance_key", "status", "started_at" DESC);

ALTER TABLE "admin_sys_backup_records" ADD COLUMN IF NOT EXISTS "target_base_url" text DEFAULT '' NOT NULL;
ALTER TABLE "admin_sys_backup_records" ADD COLUMN IF NOT EXISTS "remote_dir" text DEFAULT '/aibase-backups' NOT NULL;
`;
