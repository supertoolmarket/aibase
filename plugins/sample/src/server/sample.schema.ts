export const SAMPLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS admin_sample_records (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin_sample_member_ext (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tenant_id text NOT NULL,
  member_id text NOT NULL,
  tag text,
  extra_info jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
`;
