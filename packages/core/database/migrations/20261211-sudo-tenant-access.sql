-- Non-destructive upgrade; deploy using configured application role substitution.
BEGIN;
CREATE OR REPLACE FUNCTION fn_admin2_has_live_tenant_sudo(p_tenant_id VARCHAR, p_account_id VARCHAR, p_session_id VARCHAR)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.admin_sessions s
      JOIN public.admin_accounts a ON a.id = s.account_id
      JOIN public.admin_tenants t ON t.id = s.current_tenant_id
      JOIN public.admin_sudo_sessions g ON g.account_id = s.account_id AND g.tenant_id = s.current_tenant_id
     WHERE s.id = p_session_id AND s.account_id = p_account_id AND s.current_tenant_id = p_tenant_id
       AND s.current_member_id IS NULL AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
       AND a.is_platform_operator AND a.status = 'active' AND a.deleted_at IS NULL AND NOT a.password_reset_required
       AND t.status = 'active' AND NOT t.is_system AND t.slug <> 'platform'
       AND g.status = 'active' AND g.expires_at > clock_timestamp()
       AND EXISTS (SELECT 1 FROM public.admin_memberships m JOIN public.admin_tenants pt ON pt.id=m.tenant_id
                   WHERE m.account_id=a.id AND m.status='active' AND pt.status='active' AND pt.is_system AND pt.slug='platform')
  );
$$;
REVOKE ALL ON FUNCTION fn_admin2_has_live_tenant_sudo(VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_admin2_has_live_tenant_sudo(VARCHAR, VARCHAR, VARCHAR) TO admin2_app_user;

CREATE OR REPLACE FUNCTION fn_admin2_is_context_authorized()
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_tenant VARCHAR;
  v_account VARCHAR;
  v_session VARCHAR;
  v_auth VARCHAR;
  v_secret VARCHAR;
  v_expected VARCHAR;
BEGIN
  v_tenant := current_setting('app.current_tenant_id', true);
  v_account := current_setting('app.current_account_id', true);
  v_session := current_setting('app.current_session_id', true);
  v_auth := current_setting('app.tx_auth', true);

  IF v_account IS NULL OR v_account = '' OR v_session IS NULL OR v_session = '' OR v_auth IS NULL OR v_auth = '' THEN
    RETURN FALSE;
  END IF;

  IF NOT fn_admin2_is_session_active(v_session) THEN
    RETURN FALSE;
  END IF;

  -- Memberless authenticated user sessions are usable only while the
  -- exact account/tenant grant is active. Other validated system sessions retain
  -- their existing signed-context contract.
  IF EXISTS (SELECT 1 FROM admin_sessions WHERE id=v_session AND current_member_id IS NULL) THEN
    IF NOT fn_admin2_has_live_tenant_sudo(v_tenant,v_account,v_session) THEN RETURN FALSE; END IF;
  END IF;

  SELECT secret INTO v_secret FROM admin_internal_context_keys WHERE key_id = 'primary';
  IF v_secret IS NULL THEN
    RETURN FALSE;
  END IF;

  v_expected := md5(COALESCE(v_tenant, '') || '::' || v_account || '::' || v_session || '::' || txid_current()::text || '::' || v_secret);
  RETURN (v_auth = v_expected);
END;
$$;

REVOKE ALL ON FUNCTION fn_admin2_is_context_authorized() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_admin2_is_context_authorized() TO admin2_app_user;

CREATE OR REPLACE FUNCTION fn_admin2_can_access_tenant(p_tenant_id VARCHAR,p_account_id VARCHAR)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE sql
STABLE
AS $$
  SELECT fn_admin2_is_member_of_tenant(p_tenant_id,p_account_id)
     OR fn_admin2_has_live_tenant_sudo(p_tenant_id,p_account_id,current_setting('app.current_session_id',true)::varchar);
$$;
REVOKE ALL ON FUNCTION fn_admin2_can_access_tenant(VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_admin2_can_access_tenant(VARCHAR, VARCHAR) TO admin2_app_user;

DROP POLICY IF EXISTS "memberships_tenant_isolation" ON "admin_memberships";
CREATE POLICY "memberships_tenant_isolation" ON "admin_memberships"
  AS RESTRICTIVE
  FOR ALL
  USING (
    fn_admin2_is_context_authorized()
    AND
    (
      (
        current_setting('app.current_account_id', true) IS NOT NULL
        AND current_setting('app.current_account_id', true) <> ''
        AND account_id = current_setting('app.current_account_id', true)
      )
      OR
      (
        current_setting('app.current_tenant_id', true) IS NOT NULL
        AND current_setting('app.current_tenant_id', true) <> ''
        AND tenant_id = current_setting('app.current_tenant_id', true)
        AND fn_admin2_can_access_tenant(
          current_setting('app.current_tenant_id', true)::varchar,
          current_setting('app.current_account_id', true)::varchar
        )
      )
    )
  );

DROP POLICY IF EXISTS "roles_tenant_isolation" ON "admin_roles";
CREATE POLICY "roles_tenant_isolation" ON "admin_roles"
  AS RESTRICTIVE
  FOR ALL
  USING (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  );

DROP POLICY IF EXISTS "role_permissions_tenant_isolation" ON "admin_role_permissions";
CREATE POLICY "role_permissions_tenant_isolation" ON "admin_role_permissions"
  AS RESTRICTIVE
  FOR ALL
  USING (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  );

DROP POLICY IF EXISTS "role_assignments_tenant_isolation" ON "admin_role_assignments";
CREATE POLICY "role_assignments_tenant_isolation" ON "admin_role_assignments"
  AS RESTRICTIVE
  FOR ALL
  USING (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  );

DROP POLICY IF EXISTS "invitations_tenant_isolation" ON "admin_invitations";
CREATE POLICY "invitations_tenant_isolation" ON "admin_invitations"
  AS RESTRICTIVE
  FOR ALL
  USING (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  );

DROP POLICY IF EXISTS "tenant_menu_layouts_tenant_isolation" ON "admin_tenant_menu_layouts";
CREATE POLICY "tenant_menu_layouts_tenant_isolation" ON "admin_tenant_menu_layouts"
  AS RESTRICTIVE
  FOR ALL
  USING (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  );
COMMIT;
