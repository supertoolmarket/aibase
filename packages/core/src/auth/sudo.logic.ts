
export function computeSudoExpiry(activatedAt: Date, minutes: number): Date {
  if (minutes <= 0) {
    return new Date(activatedAt.getTime() + 24 * 60 * 60 * 1000);
  }
  return new Date(activatedAt.getTime() + minutes * 60 * 1000);
}

export function isElevationActive(
  session: { status: string; expiresAt: string | Date } | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!session) return false;
  if (session.status !== 'active') return false;
  const exp = typeof session.expiresAt === 'string' ? new Date(session.expiresAt) : session.expiresAt;
  return exp.getTime() > now.getTime();
}
