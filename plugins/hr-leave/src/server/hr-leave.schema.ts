/**
 * Idempotent DDL for the standalone HR Leave Ledger plugin.
 * Every table and column carries English COMMENT ON metadata and enforces
 * PostgreSQL Row-Level Security (RLS) scoped by app.current_tenant_id.
 */
export const HR_LEAVE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS hr_leave_records (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  record_no text NOT NULL,
  proc_inst_id text UNIQUE,
  proc_def_key text NOT NULL DEFAULT 'leave_multi_form_demo',
  applicant_id text NOT NULL,
  applicant_name text NOT NULL DEFAULT '',
  applicant_i18n_name jsonb,
  dept_id text,
  dept_name text NOT NULL DEFAULT '',
  dept_i18n_name jsonb,
  leave_type text NOT NULL DEFAULT 'annual',
  start_date text,
  end_date text,
  days numeric(6,2) NOT NULL DEFAULT 0,
  reason text NOT NULL DEFAULT '',
  approval_status text NOT NULL DEFAULT 'RUNNING',
  current_node text,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hr_leave_records_tenant_submitted
  ON hr_leave_records (tenant_id, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_hr_leave_records_tenant_applicant
  ON hr_leave_records (tenant_id, applicant_id);

CREATE INDEX IF NOT EXISTS idx_hr_leave_records_tenant_status
  ON hr_leave_records (tenant_id, approval_status);

ALTER TABLE hr_leave_records ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = current_schema()
      AND tablename = 'hr_leave_records'
      AND policyname = 'hr_leave_records_tenant_isolation'
  ) THEN
    CREATE POLICY hr_leave_records_tenant_isolation ON hr_leave_records
      USING (tenant_id = current_setting('app.current_tenant_id', true))
      WITH CHECK (tenant_id = current_setting('app.current_tenant_id', true));
  END IF;
END $$;

COMMENT ON TABLE hr_leave_records IS 'HR leave application ledger projected from BPMN leave workflows for reporting, filtering, and original document replay.';
COMMENT ON COLUMN hr_leave_records.id IS 'Primary key identifier for the leave ledger record.';
COMMENT ON COLUMN hr_leave_records.tenant_id IS 'Tenant identifier enforcing strict row-level isolation.';
COMMENT ON COLUMN hr_leave_records.record_no IS 'Human-readable leave ledger number (for example, LV-202612-0001).';
COMMENT ON COLUMN hr_leave_records.proc_inst_id IS 'Unique BPMN process instance identifier linked to the original form and approval history.';
COMMENT ON COLUMN hr_leave_records.proc_def_key IS 'BPMN process definition key that produced this leave record.';
COMMENT ON COLUMN hr_leave_records.applicant_id IS 'Membership ID of the employee who submitted the leave request.';
COMMENT ON COLUMN hr_leave_records.applicant_name IS 'Default display name of the applicant.';
COMMENT ON COLUMN hr_leave_records.applicant_i18n_name IS 'Localized display names of the applicant (zh_cn, en_us, ja_jp).';
COMMENT ON COLUMN hr_leave_records.dept_id IS 'Primary department ID of the applicant at submission time.';
COMMENT ON COLUMN hr_leave_records.dept_name IS 'Default display name of the applicant department.';
COMMENT ON COLUMN hr_leave_records.dept_i18n_name IS 'Localized display names of the applicant department (zh_cn, en_us, ja_jp).';
COMMENT ON COLUMN hr_leave_records.leave_type IS 'Leave category code (annual, comp, personal, sick, other).';
COMMENT ON COLUMN hr_leave_records.start_date IS 'Leave start date in ISO YYYY-MM-DD format.';
COMMENT ON COLUMN hr_leave_records.end_date IS 'Leave end date in ISO YYYY-MM-DD format.';
COMMENT ON COLUMN hr_leave_records.days IS 'Total requested leave duration in days.';
COMMENT ON COLUMN hr_leave_records.reason IS 'Applicant reason or note for requesting leave.';
COMMENT ON COLUMN hr_leave_records.approval_status IS 'Projected workflow approval status (RUNNING, APPROVED, REJECTED, WITHDRAWN, TERMINATED).';
COMMENT ON COLUMN hr_leave_records.current_node IS 'Name of the currently active approval task node while running.';
COMMENT ON COLUMN hr_leave_records.submitted_at IS 'Timestamp when the leave request was submitted.';
COMMENT ON COLUMN hr_leave_records.completed_at IS 'Timestamp when the approval workflow reached a terminal state.';
COMMENT ON COLUMN hr_leave_records.created_at IS 'Row creation timestamp.';
COMMENT ON COLUMN hr_leave_records.updated_at IS 'Row last update timestamp.';
`;
