import { createHash } from 'crypto';

export const GENESIS_HASH = '0'.repeat(64);

export function computeChainHash(
  epochId: string,
  seq: number | string,
  prevHash: string,
  record: Record<string, unknown>,
): string {
  const detailStr =
    record.detail_text !== undefined
      ? String(record.detail_text ?? '')
      : record.detail !== undefined && record.detail !== null
        ? typeof record.detail === 'string'
          ? record.detail
          : JSON.stringify(record.detail)
        : '';

  const tenantId = String(record.tenant_id ?? record.tenantId ?? '');
  const eventId = String(record.event_id ?? record.eventId ?? '');
  const actorAccountId = String(record.actor_account_id ?? record.actorAccountId ?? '');
  const actorMemberId = String(record.actor_member_id ?? record.actorMemberId ?? '');
  const action = String(record.action ?? '');
  const auditType = String(record.audit_type ?? record.auditType ?? 'business');
  const targetTable = String(record.target_table ?? record.targetTable ?? '');
  const targetId = String(record.target_id ?? record.targetId ?? '');
  const result = String(record.result ?? 'success');
  const actorIp = String(record.actor_ip ?? record.actorIp ?? '');
  const actorUserAgent = String(record.actor_user_agent ?? record.actorUserAgent ?? '');
  const sessionId = String(record.session_id ?? record.sessionId ?? '');
  const requestId = String(record.request_id ?? record.requestId ?? '');
  const isBreakGlass = Boolean(record.is_break_glass ?? record.isBreakGlass) ? 'true' : 'false';
  const errorMessage = String(record.error_message ?? record.errorMessage ?? '');

  const encodeField = (val: string): string => {
    const len = Buffer.byteLength(val, 'utf8');
    return `${len}:${val}`;
  };

  const payload = [
    encodeField(epochId),
    encodeField(String(seq)),
    encodeField(prevHash),
    encodeField(tenantId),
    encodeField(eventId),
    encodeField(actorAccountId),
    encodeField(actorMemberId),
    encodeField(action),
    encodeField(auditType),
    encodeField(targetTable),
    encodeField(targetId),
    encodeField(result),
    encodeField(actorIp),
    encodeField(actorUserAgent),
    encodeField(sessionId),
    encodeField(requestId),
    encodeField(isBreakGlass),
    encodeField(errorMessage),
    encodeField(detailStr),
  ].join('|');

  return createHash('sha256').update(Buffer.from(payload, 'utf8')).digest('hex');
}

export interface ChainVerifyResult {
  total: number;
  intact: boolean;
  brokenAt: number | null;
  brokenLogId?: string;
  epochId?: string;
  errorMessage?: string;
}

export function verifyEpochChain(
  epochId: string,
  genesisHash: string,
  expectedLatestHash: string | null,
  expectedTotalCount: number,
  rows: Array<
    Record<string, unknown> & {
      id: string;
      chain_seq: number | string;
      chain_hash: string | null;
      prev_hash: string | null;
    }
  >,
): ChainVerifyResult {
  if (rows.length !== expectedTotalCount) {
    return {
      total: rows.length,
      intact: false,
      brokenAt: rows.length,
      epochId,
      errorMessage: `纪元日志总数不匹配: 数据库纪元记录为 ${expectedTotalCount} 条，实际读出 ${rows.length} 条`,
    };
  }

  if (rows.length === 0) {
    if (expectedLatestHash && expectedLatestHash !== genesisHash) {
      return {
        total: 0,
        intact: false,
        brokenAt: 0,
        epochId,
        errorMessage: '空纪元 latest_hash 未能与 genesis_hash 保持一致',
      };
    }
    return { total: 0, intact: true, brokenAt: null, epochId };
  }

  let prev = genesisHash;
  let lastCalculatedHash = '';

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const seq = Number(r.chain_seq);

    if (seq !== i + 1) {
      return {
        total: rows.length,
        intact: false,
        brokenAt: i,
        brokenLogId: r.id,
        epochId,
        errorMessage: `日志序列号断裂: 期望序号 ${i + 1}，实际为 ${seq}`,
      };
    }

    if (r.prev_hash !== prev) {
      return {
        total: rows.length,
        intact: false,
        brokenAt: i,
        brokenLogId: r.id,
        epochId,
        errorMessage: `前序哈希不匹配: 期望 ${prev}，实际 ${r.prev_hash}`,
      };
    }

    const expected = computeChainHash(epochId, seq, prev, r);
    if (r.chain_hash !== expected) {
      return {
        total: rows.length,
        intact: false,
        brokenAt: i,
        brokenLogId: r.id,
        epochId,
        errorMessage: `链式哈希签名被篡改: 期望 ${expected}，实际 ${r.chain_hash}`,
      };
    }

    prev = r.chain_hash;
    lastCalculatedHash = r.chain_hash;
  }

  if (expectedLatestHash && lastCalculatedHash !== expectedLatestHash) {
    return {
      total: rows.length,
      intact: false,
      brokenAt: rows.length - 1,
      epochId,
      errorMessage: `纪元链尾锚定失败: 链末计算为 ${lastCalculatedHash}，纪元记录为 ${expectedLatestHash}`,
    };
  }

  return { total: rows.length, intact: true, brokenAt: null, epochId };
}
