import { apiGet, apiPost } from '../http/client.js';

export interface SessionListItem {
  id: string;
  accountId: string;
  accountName: string | null;
  accountI18nName?: Record<string, string> | null;
  currentTenantId: string | null;
  tenantName: string | null;
  tenantI18nName?: Record<string, string> | null;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
  revokedByAccountId: string | null;
  ip: string | null;
  userAgent: string | null;
  isMine: boolean;
}

export interface SessionListResult {
  items: SessionListItem[];
  total: number;
}

export interface ListSessionsParams {
  page?: number;
  pageSize?: number;
  keyword?: string;
  tenantId?: string;
  status?: 'all' | 'online' | 'active';
}

export type SessionStatus = 'online' | 'idle' | 'expired' | 'revoked';

/** 计算会话状态：吊销 > 过期 > 在线（≤5min）> 空闲 */
export function computeStatus(s: SessionListItem): SessionStatus {
  if (s.revokedAt) return 'revoked';
  if (new Date(s.expiresAt).getTime() < Date.now()) return 'expired';
  const idleMs = Date.now() - new Date(s.lastActiveAt).getTime();
  return idleMs <= 5 * 60_000 ? 'online' : 'idle';
}

export function listSessions(params: ListSessionsParams): Promise<SessionListResult> {
  return apiGet<SessionListResult>('/sessions', params as Record<string, unknown>);
}

export function listMySessions(): Promise<SessionListResult> {
  return apiGet<SessionListResult>('/sessions/mine');
}

export function revokeSession(id: string, reason?: string): Promise<{ ok: true }> {
  return apiPost<{ ok: true }>(`/sessions/${id}/revoke`, { reason });
}

export function revokeMySession(id: string, reason?: string): Promise<{ ok: true }> {
  return apiPost<{ ok: true }>(`/sessions/mine/${id}/revoke`, { reason });
}
