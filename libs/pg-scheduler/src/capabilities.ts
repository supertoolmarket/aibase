// ─────────────────────────────────────────────────────────────────────────────
// capabilities.ts — 目标库能力探测（R19/C10）
//
// A 类「PG 兼容库」接入前探测：① FOR UPDATE SKIP LOCKED 可用 ② LISTEN/NOTIFY 可用。
// ② 不可用 → 唤醒降级为低频兜底轮询（功能不回退，仅时延变大）。
// ─────────────────────────────────────────────────────────────────────────────
import type { Pool } from 'pg';

export interface Capabilities {
  skipLocked: boolean;
  listenNotify: boolean;
}

export async function probeCapabilities(pool: Pool): Promise<Capabilities> {
  const caps: Capabilities = { skipLocked: false, listenNotify: false };

  // ① FOR UPDATE SKIP LOCKED（用临时表探测，避免依赖已建业务表）。
  const c1 = await pool.connect();
  try {
    await c1.query('BEGIN');
    await c1.query('CREATE TEMP TABLE _pgsch_probe(x int) ON COMMIT DROP');
    await c1.query('INSERT INTO _pgsch_probe VALUES (1)');
    await c1.query('SELECT x FROM _pgsch_probe FOR UPDATE SKIP LOCKED');
    caps.skipLocked = true;
    await c1.query('COMMIT');
  } catch {
    await c1.query('ROLLBACK').catch(() => undefined);
  } finally {
    c1.release();
  }

  // ② LISTEN/NOTIFY。
  const c2 = await pool.connect();
  try {
    await c2.query('LISTEN _pgsch_probe_chan');
    await c2.query("SELECT pg_notify('_pgsch_probe_chan', 'x')");
    await c2.query('UNLISTEN _pgsch_probe_chan');
    caps.listenNotify = true;
  } catch {
    caps.listenNotify = false;
  } finally {
    c2.release();
  }

  return caps;
}
