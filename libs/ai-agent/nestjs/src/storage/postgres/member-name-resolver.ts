/**
 * 批量解析当前租户成员 ID 与自然人账号 ID 的展示名称（经 RLS 视图/受限表安全查询，异常时优雅降级为空映射）
 */
export async function resolveActorDisplayNames(
  safeClient: any,
  tenantId: string,
  memberIds: Array<string | null | undefined>,
  accountIds: Array<string | null | undefined> = [],
): Promise<{
  memberNames: Map<string, string>;
  accountNames: Map<string, string>;
}> {
  const memberNames = new Map<string, string>();
  const accountNames = new Map<string, string>();

  const uniqueMemberIds = Array.from(
    new Set(memberIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)),
  );
  const uniqueAccountIds = Array.from(
    new Set(accountIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)),
  );

  if (uniqueMemberIds.length > 0) {
    try {
      const mRes = await safeClient.query(
        `SELECT m.id AS member_id,
                COALESCE(NULLIF(m.name, ''), a.display_name) AS member_name,
                a.display_name AS account_name,
                m.account_id
         FROM admin_memberships m
         LEFT JOIN v_admin_accounts_public a ON m.account_id = a.id
         WHERE m.tenant_id = $1 AND m.id = ANY($2::text[])`,
        [tenantId, uniqueMemberIds],
      );
      for (const row of mRes.rows || []) {
        if (row.member_id && row.member_name) {
          memberNames.set(String(row.member_id), String(row.member_name));
        }
        if (row.account_id && row.account_name) {
          accountNames.set(String(row.account_id), String(row.account_name));
        }
      }
    } catch {
      // ignore if core identity tables are unavailable in isolated unit tests
    }
  }

  const missingAccountIds = uniqueAccountIds.filter((id) => !accountNames.has(id));
  if (missingAccountIds.length > 0) {
    try {
      const aRes = await safeClient.query(
        `SELECT id, display_name FROM v_admin_accounts_public WHERE id = ANY($1::text[])`,
        [missingAccountIds],
      );
      for (const row of aRes.rows || []) {
        if (row.id && row.display_name) {
          accountNames.set(String(row.id), String(row.display_name));
        }
      }
    } catch {
      // ignore fallback
    }
  }

  return { memberNames, accountNames };
}
