/**
 * Sudo 提权纯逻辑（便于单测）。
 * 设计依据：docs/v0.02/05-compliance-tiers.md §4.1。
 */

/** 计算提权过期时间；minutes<=0 视为不限（返回 24h 兜底，避免永久提权） */
export function computeSudoExpiry(activatedAt: Date, minutes: number): Date {
  if (minutes <= 0) {
    return new Date(activatedAt.getTime() + 24 * 60 * 60 * 1000);
  }
  return new Date(activatedAt.getTime() + minutes * 60 * 1000);
}

/** 判断某提权会话在给定时刻是否仍然有效 */
export function isElevationActive(
  session: { status: string; expiresAt: string | Date } | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!session) return false;
  if (session.status !== 'active') return false;
  const exp = typeof session.expiresAt === 'string' ? new Date(session.expiresAt) : session.expiresAt;
  return exp.getTime() > now.getTime();
}
