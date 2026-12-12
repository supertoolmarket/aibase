export const BACKUP_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS "admin_sys_backup_configs" (
  "id" varchar(64) PRIMARY KEY,
  "instance_key" varchar(128) NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "schedule_cron" varchar(128) DEFAULT 'TZ=Asia/Shanghai 0 3 * * *' NOT NULL,
  "remote_sync_enabled" boolean DEFAULT false NOT NULL,
  "reconciled_v050" boolean DEFAULT false NOT NULL,
  "webdav_url" text,
  "remote_dir" text DEFAULT '/aibase-backups',
  "username" varchar(256),
  "password_enc" text,
  "retention_days" integer DEFAULT 14 NOT NULL,
  "updated_by" varchar(128),
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

ALTER TABLE "admin_sys_backup_configs" ALTER COLUMN "webdav_url" DROP NOT NULL;
ALTER TABLE "admin_sys_backup_configs" ALTER COLUMN "remote_dir" DROP NOT NULL;
ALTER TABLE "admin_sys_backup_configs" ALTER COLUMN "username" DROP NOT NULL;
ALTER TABLE "admin_sys_backup_configs" ALTER COLUMN "password_enc" DROP NOT NULL;
ALTER TABLE "admin_sys_backup_configs" ADD COLUMN IF NOT EXISTS "schedule_cron" varchar(128) DEFAULT 'TZ=Asia/Shanghai 0 3 * * *' NOT NULL;
ALTER TABLE "admin_sys_backup_configs" ADD COLUMN IF NOT EXISTS "remote_sync_enabled" boolean DEFAULT false NOT NULL;
ALTER TABLE "admin_sys_backup_configs" ADD COLUMN IF NOT EXISTS "reconciled_v050" boolean DEFAULT false NOT NULL;

COMMENT ON TABLE "admin_sys_backup_configs" IS 'Instance-level local and optional WebDAV database backup configuration';
COMMENT ON COLUMN "admin_sys_backup_configs"."id" IS 'Singleton configuration identifier (default)';
COMMENT ON COLUMN "admin_sys_backup_configs"."instance_key" IS 'Isolated subdirectory key for this instance';
COMMENT ON COLUMN "admin_sys_backup_configs"."enabled" IS 'Whether automatic scheduled backups are enabled';
COMMENT ON COLUMN "admin_sys_backup_configs"."schedule_cron" IS 'Cron expression with timezone for automatic backups';
COMMENT ON COLUMN "admin_sys_backup_configs"."remote_sync_enabled" IS 'Whether optional WebDAV remote copy sync is enabled';
COMMENT ON COLUMN "admin_sys_backup_configs"."webdav_url" IS 'Authorized HTTPS WebDAV base endpoint URL (optional)';
COMMENT ON COLUMN "admin_sys_backup_configs"."remote_dir" IS 'Base remote directory path on WebDAV (optional)';
COMMENT ON COLUMN "admin_sys_backup_configs"."username" IS 'WebDAV basic auth username (optional)';
COMMENT ON COLUMN "admin_sys_backup_configs"."password_enc" IS 'AES-256-GCM encrypted WebDAV password (bkp1 format, optional)';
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
  "local_path" text,
  "local_status" varchar(32) DEFAULT 'pending' NOT NULL,
  "local_verified_at" timestamptz,
  "local_pruned_at" timestamptz,
  "local_error" text,
  "remote_path" text,
  "target_origin" text,
  "target_base_url" text DEFAULT '',
  "remote_dir" text DEFAULT '/aibase-backups',
  "remote_status" varchar(32) DEFAULT 'disabled' NOT NULL,
  "remote_verified_at" timestamptz,
  "remote_pruned_at" timestamptz,
  "remote_error" text,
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

ALTER TABLE "admin_sys_backup_records" ALTER COLUMN "remote_path" DROP NOT NULL;
ALTER TABLE "admin_sys_backup_records" ALTER COLUMN "target_origin" DROP NOT NULL;
ALTER TABLE "admin_sys_backup_records" ALTER COLUMN "target_base_url" DROP NOT NULL;
ALTER TABLE "admin_sys_backup_records" ALTER COLUMN "remote_dir" DROP NOT NULL;
ALTER TABLE "admin_sys_backup_records" ADD COLUMN IF NOT EXISTS "local_path" text;
ALTER TABLE "admin_sys_backup_records" ADD COLUMN IF NOT EXISTS "local_status" varchar(32) DEFAULT 'pending' NOT NULL;
ALTER TABLE "admin_sys_backup_records" ADD COLUMN IF NOT EXISTS "local_verified_at" timestamptz;
ALTER TABLE "admin_sys_backup_records" ADD COLUMN IF NOT EXISTS "local_pruned_at" timestamptz;
ALTER TABLE "admin_sys_backup_records" ADD COLUMN IF NOT EXISTS "local_error" text;
ALTER TABLE "admin_sys_backup_records" ADD COLUMN IF NOT EXISTS "remote_status" varchar(32) DEFAULT 'disabled' NOT NULL;
ALTER TABLE "admin_sys_backup_records" ADD COLUMN IF NOT EXISTS "remote_verified_at" timestamptz;
ALTER TABLE "admin_sys_backup_records" ADD COLUMN IF NOT EXISTS "remote_pruned_at" timestamptz;
ALTER TABLE "admin_sys_backup_records" ADD COLUMN IF NOT EXISTS "remote_error" text;

-- Backfill legacy v0.4.0 remote-only records without fabricating local files
UPDATE "admin_sys_backup_records"
   SET "local_status" = 'not_stored',
       "remote_status" = CASE
         WHEN "status" = 'verified' THEN 'verified'
         WHEN "status" = 'pruned' THEN 'pruned'
         WHEN "status" = 'failed' THEN 'failed'
         ELSE 'pending'
       END,
       "remote_verified_at" = COALESCE("remote_verified_at", "verified_at"),
       "remote_pruned_at" = COALESCE("remote_pruned_at", "pruned_at")
 WHERE "local_path" IS NULL
   AND "remote_path" IS NOT NULL
   AND "local_status" = 'pending'
   AND "remote_status" = 'disabled';

COMMENT ON TABLE "admin_sys_backup_records" IS 'Instance-level database backup execution, local archive, and optional remote sync records';
COMMENT ON COLUMN "admin_sys_backup_records"."id" IS 'Unique backup record identifier';
COMMENT ON COLUMN "admin_sys_backup_records"."instance_key" IS 'Instance isolation key';
COMMENT ON COLUMN "admin_sys_backup_records"."job_id" IS 'Associated pg-scheduler job ID if triggered via Task Center';
COMMENT ON COLUMN "admin_sys_backup_records"."trigger_source" IS 'Trigger source: manual or scheduled';
COMMENT ON COLUMN "admin_sys_backup_records"."file_name" IS 'Archive file name';
COMMENT ON COLUMN "admin_sys_backup_records"."local_path" IS 'Full local persistent archive path (null for legacy remote-only records)';
COMMENT ON COLUMN "admin_sys_backup_records"."local_status" IS 'Local archive status: running, verified, failed, pruned, or not_stored';
COMMENT ON COLUMN "admin_sys_backup_records"."local_verified_at" IS 'Timestamp when local archive integrity and SHA-256 succeeded';
COMMENT ON COLUMN "admin_sys_backup_records"."local_pruned_at" IS 'Timestamp when expired local archive was pruned by retention policy';
COMMENT ON COLUMN "admin_sys_backup_records"."local_error" IS 'Sanitized local backup error diagnostic';
COMMENT ON COLUMN "admin_sys_backup_records"."remote_path" IS 'Full remote path of the backup archive on WebDAV (optional)';
COMMENT ON COLUMN "admin_sys_backup_records"."target_origin" IS 'Sanitized WebDAV origin (scheme + host + port, optional)';
COMMENT ON COLUMN "admin_sys_backup_records"."target_base_url" IS 'Full WebDAV base URL (optional)';
COMMENT ON COLUMN "admin_sys_backup_records"."remote_dir" IS 'WebDAV remote base directory (optional)';
COMMENT ON COLUMN "admin_sys_backup_records"."remote_status" IS 'Remote sync status: disabled, pending, verified, failed, pruned, or skipped';
COMMENT ON COLUMN "admin_sys_backup_records"."remote_verified_at" IS 'Timestamp when remote read-back SHA-256 verification succeeded';
COMMENT ON COLUMN "admin_sys_backup_records"."remote_pruned_at" IS 'Timestamp when expired remote archive was pruned by retention policy';
COMMENT ON COLUMN "admin_sys_backup_records"."remote_error" IS 'Sanitized remote sync error diagnostic';
COMMENT ON COLUMN "admin_sys_backup_records"."database_name" IS 'Target PostgreSQL database name';
COMMENT ON COLUMN "admin_sys_backup_records"."pg_version" IS 'PostgreSQL server version string';
COMMENT ON COLUMN "admin_sys_backup_records"."pg_dump_version" IS 'pg_dump client version string';
COMMENT ON COLUMN "admin_sys_backup_records"."size_bytes" IS 'Archive size in bytes';
COMMENT ON COLUMN "admin_sys_backup_records"."sha256" IS 'Verified SHA-256 hex digest of the archive';
COMMENT ON COLUMN "admin_sys_backup_records"."status" IS 'Overall status: running, verified, partial, failed, or pruned';
COMMENT ON COLUMN "admin_sys_backup_records"."error_message" IS 'Sanitized failure diagnostic message';
COMMENT ON COLUMN "admin_sys_backup_records"."started_at" IS 'Backup start timestamp';
COMMENT ON COLUMN "admin_sys_backup_records"."finished_at" IS 'Backup completion or failure timestamp';
COMMENT ON COLUMN "admin_sys_backup_records"."verified_at" IS 'Timestamp when primary archive verification succeeded';
COMMENT ON COLUMN "admin_sys_backup_records"."pruned_at" IS 'Timestamp when archive was pruned';

CREATE INDEX IF NOT EXISTS "idx_backup_records_inst_status"
  ON "admin_sys_backup_records" ("instance_key", "status", "started_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_backup_records_local_status"
  ON "admin_sys_backup_records" ("instance_key", "local_status", "local_verified_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_backup_records_remote_status"
  ON "admin_sys_backup_records" ("instance_key", "remote_status", "remote_verified_at" DESC);
`;
