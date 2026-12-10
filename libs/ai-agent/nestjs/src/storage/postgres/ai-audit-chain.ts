import { createHash } from 'node:crypto';
import type { AiAuditVerifyResult } from '@supertoolmarket/ai-agent-core';

export const AI_AUDIT_GENESIS_HASH = '0'.repeat(64);

function encodeLengthField(val: string): string {
  const bytes = Buffer.byteLength(val, 'utf8');
  return `${bytes}:${val}`;
}

export function formatUtcIsoMicros(val: Date | string): string {
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(val)) {
    return val;
  }
  const d = val instanceof Date ? val : new Date(val);
  const ms = d.getMilliseconds();
  const base = d.toISOString().slice(0, 19);
  return `${base}.${String(ms).padStart(3, '0')}000Z`;
}

/**
 * 与 PostgreSQL 函数 fn_admin_ai_audit_append 完全字节对齐的无歧义长度前缀 SHA-256 哈希算法
 */
export function computeAiAuditEntryHash(
  epochId: string,
  seqInEpoch: number | string,
  prevHash: string,
  record: Record<string, any>,
): string {
  const inputSnapshotText =
    record.input_snapshot_text !== undefined && record.input_snapshot_text !== null
      ? String(record.input_snapshot_text)
      : record.inputSnapshotText !== undefined && record.inputSnapshotText !== null
        ? String(record.inputSnapshotText)
        : record.input_snapshot !== undefined && record.input_snapshot !== null
          ? typeof record.input_snapshot === 'string'
            ? record.input_snapshot
            : JSON.stringify(record.input_snapshot)
          : record.inputSnapshot !== undefined && record.inputSnapshot !== null
            ? typeof record.inputSnapshot === 'string'
              ? record.inputSnapshot
              : JSON.stringify(record.inputSnapshot)
            : '';

  const outputSnapshotText =
    record.output_snapshot_text !== undefined && record.output_snapshot_text !== null
      ? String(record.output_snapshot_text)
      : record.outputSnapshotText !== undefined && record.outputSnapshotText !== null
        ? String(record.outputSnapshotText)
        : record.output_snapshot !== undefined && record.output_snapshot !== null
          ? typeof record.output_snapshot === 'string'
            ? record.output_snapshot
            : JSON.stringify(record.output_snapshot)
          : record.outputSnapshot !== undefined && record.outputSnapshot !== null
            ? typeof record.outputSnapshot === 'string'
              ? record.outputSnapshot
              : JSON.stringify(record.outputSnapshot)
            : '';

  const createdAtUtc =
    record.created_at_utc !== undefined && record.created_at_utc !== null
      ? String(record.created_at_utc)
      : record.createdAtUtc !== undefined && record.createdAtUtc !== null
        ? String(record.createdAtUtc)
        : formatUtcIsoMicros(record.created_at ?? record.createdAt ?? new Date());

  const fields = [
    epochId,
    String(seqInEpoch),
    prevHash,
    String(record.tenant_id ?? record.tenantId ?? ''),
    String(record.id ?? ''),
    String(record.trace_id ?? record.traceId ?? ''),
    String(record.session_id ?? record.sessionId ?? ''),
    String(record.task_run_id ?? record.taskRunId ?? ''),
    String(record.actor_member_id ?? record.actorMemberId ?? ''),
    String(record.actor_account_id ?? record.actorAccountId ?? ''),
    String(record.event_type ?? record.eventType ?? ''),
    String(record.tool_name ?? record.toolName ?? ''),
    String(record.execution_mode ?? record.executionMode ?? ''),
    String(record.idempotency_key ?? record.idempotencyKey ?? ''),
    String(record.action_ticket_nonce ?? record.actionTicketNonce ?? ''),
    String(record.outcome ?? 'SUCCESS'),
    String(record.error_code ?? record.errorCode ?? ''),
    String(record.error_message ?? record.errorMessage ?? ''),
    record.duration_ms !== undefined && record.duration_ms !== null
      ? String(record.duration_ms)
      : record.durationMs !== undefined && record.durationMs !== null
        ? String(record.durationMs)
        : '',
    String(record.client_ip ?? record.clientIp ?? ''),
    String(record.user_agent ?? record.userAgent ?? ''),
    inputSnapshotText,
    outputSnapshotText,
    createdAtUtc,
  ];

  const payload = fields.map(encodeLengthField).join('|');
  return createHash('sha256').update(Buffer.from(payload, 'utf8')).digest('hex');
}

/**
 * 逐行校验按 seq_in_epoch ASC 排序的审计日志纪元链完整性
 */
export function verifyAiAuditEpochChain(
  epochId: string,
  rows: Array<Record<string, any>>,
  expectedGenesisHash: string = AI_AUDIT_GENESIS_HASH,
): AiAuditVerifyResult {
  let expectedPrev = expectedGenesisHash || AI_AUDIT_GENESIS_HASH;
  let expectedSeq = 1;

  for (const row of rows) {
    const seq = Number(row.seq_in_epoch ?? row.seqInEpoch ?? 0);
    const prevHash = String(row.prev_hash ?? row.prevHash ?? '');
    const storedEntryHash = String(row.entry_hash ?? row.entryHash ?? '');

    if (seq !== expectedSeq || prevHash !== expectedPrev) {
      return {
        epochId,
        verifiedCount: expectedSeq - 1,
        intact: false,
        brokenAtSeq: seq || expectedSeq,
        brokenLogId: String(row.id || ''),
        expectedHash: expectedPrev,
        actualHash: prevHash,
      };
    }

    const recomputed = computeAiAuditEntryHash(epochId, seq, expectedPrev, row);
    if (recomputed !== storedEntryHash) {
      return {
        epochId,
        verifiedCount: expectedSeq - 1,
        intact: false,
        brokenAtSeq: seq,
        brokenLogId: String(row.id || ''),
        expectedHash: recomputed,
        actualHash: storedEntryHash,
      };
    }

    expectedPrev = storedEntryHash;
    expectedSeq += 1;
  }

  return {
    epochId,
    verifiedCount: rows.length,
    intact: true,
  };
}
