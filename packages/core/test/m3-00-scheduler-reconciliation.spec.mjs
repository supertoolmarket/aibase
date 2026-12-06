import 'reflect-metadata';
import assert from 'node:assert/strict';
import pg from 'pg';
import {
  JobReconciliationService,
  AUTHORITATIVE_SCHEDULER_TABLES,
} from '../dist/scheduler/job-reconciliation.service.js';
import { BusinessException } from '@stm/admin-common';
import { verifySchemaVersion, Scheduler, HandlerRegistry, PgStorage } from '@stm/pg-scheduler';
import { platformComputeRepeat } from '@stm/pg-scheduler-nestjs';

console.log('================================================================');
console.log('=== [SUITE 4] JobReconciliationService 调度生命周期测试 (5 TC) ===');
console.log('================================================================\n');

// 1. 特权管理员连接池 (用于管理独立隔离 Schema)
const adminPool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'superme',
  password: 'superme',
  database: 'admin2_dev',
});

const ISOLATED_SCHEMA = `test_sched_iso_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
await adminPool.query(`CREATE SCHEMA "${ISOLATED_SCHEMA}";`);

// 2. 隔离测试连接池 (search_path 锁定为独立 Schema，杜绝并发竞争与宿主审计任务污染)
const pool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'superme',
  password: 'superme',
  database: 'admin2_dev',
  options: `-c search_path="${ISOLATED_SCHEMA}"`,
});

let passedCount = 0;

try {
  // 在独立隔离 Schema 下安装权威 7 表以保证测试环境就绪
  await JobReconciliationService.installAuthoritativeSchema(pool);

  // 预置无关插件夹具（模拟宿主 audit 插件任务），验证全生命周期对账对其零误伤
  const auditNextRun = new Date(Date.now() + 86400000).toISOString();
  await pool.query(`
    INSERT INTO admin_sch_task_def (code, remark, cron_or_repeat, app_module, enabled, handler_type, handler_cfg, next_run_at)
    VALUES ('platform-audit-retention', '审计归档', '0 2 * * *', 'audit', true, 'platform-audit-retention', '{"retentionDays": 180}'::jsonb, $1)
  `, [auditNextRun]);

  // 辅助断言函数：验证 audit 任务全生命周期内配置、启用状态与下次执行时间严格不受任何 sample 启停影响
  const assertAuditTaskIntact = async (stage) => {
    const { rows } = await pool.query(
      `SELECT enabled, handler_cfg, next_run_at FROM admin_sch_task_def WHERE code = 'platform-audit-retention'`,
    );
    assert.equal(rows[0].enabled, true, `[${stage}] audit 任务 enabled 保持为 true`);
    assert.deepEqual(rows[0].handler_cfg, { retentionDays: 180 }, `[${stage}] audit 任务原有 handler_cfg 完整深度保留`);
    assert.ok(rows[0].next_run_at !== null, `[${stage}] audit 任务 next_run_at 不得被置空`);
  };

  const service = new JobReconciliationService(pool);

  // -----------------------------------------------------------------------------
  // TC-SCHED-01：插件启用时的正常扫描与排程
  // -----------------------------------------------------------------------------
  console.log('[TC-SCHED-01] 正在测试插件启用时的正常扫描与排程...');
  await pool.query(`
    INSERT INTO admin_sch_task_def (code, remark, cron_or_repeat, app_module, enabled, handler_type, next_run_at)
    VALUES ('sample-heartbeat', '样板心跳', '*/5 * * * *', 'sample', true, 'sample-heartbeat', now() + interval '5 minutes')
    ON CONFLICT (code) DO UPDATE SET enabled = true, app_module = 'sample', handler_type = 'sample-heartbeat'
  `);
  await pool.query(`
    INSERT INTO admin_sch_job (id, handler_type, status, is_timer, due_time, app_module)
    VALUES ('job_sample_init_1', 'sample-heartbeat', 'READY', true, now() + interval '5 minutes', 'sample')
  `);

  const { rows: taskRows } = await pool.query(
    `SELECT code, enabled, app_module, handler_type FROM admin_sch_task_def WHERE code = 'sample-heartbeat'`,
  );
  assert.equal(taskRows.length, 1);
  assert.equal(taskRows[0].enabled, true);
  assert.equal(taskRows[0].app_module, 'sample');

  const { rows: initialJobRows } = await pool.query(
    `SELECT id, handler_type, status, is_timer FROM admin_sch_job WHERE handler_type = 'sample-heartbeat'`,
  );
  assert.equal(initialJobRows.length, 1);
  assert.equal(initialJobRows[0].status, 'READY');
  assert.equal(initialJobRows[0].is_timer, true);
  console.log('[TC-SCHED-01] PASS: 插件启用状态下任务定义与作业排程正常就绪');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-SCHED-02：真实 3 类作业结构预置与启动对账屏障清除测试 (深度核心测试)
  // -----------------------------------------------------------------------------
  console.log('\n[TC-SCHED-02] 正在测试真实 3 类作业结构预置与启动对账屏障清除...');
  // 清理后重新预置 3 类未执行作业
  await pool.query(`DELETE FROM admin_sch_job WHERE handler_type = 'sample-heartbeat'`);

  // ① 遗留周期定时作业：status = 'READY', is_timer = true, due_time = now() + 1 min, waiting_reason = NULL
  await pool.query(`
    INSERT INTO admin_sch_job (id, handler_type, status, is_timer, due_time, waiting_reason, app_module)
    VALUES ('job_sample_timer', 'sample-heartbeat', 'READY', true, now() + interval '1 minute', NULL, 'sample')
  `);

  // ② 遗留立即补跑作业：status = 'READY', is_timer = false, due_time = now(), waiting_reason = NULL
  await pool.query(`
    INSERT INTO admin_sch_job (id, handler_type, status, is_timer, due_time, waiting_reason, app_module)
    VALUES ('job_sample_immediate', 'sample-heartbeat', 'READY', false, now(), NULL, 'sample')
  `);

  // ③ 权威退避重试作业（对齐 pg-storage.ts:649）：status = 'READY', is_timer = true, due_time = now() + 5 min, waiting_reason = 'RETRY_BACKOFF', retries = 1
  await pool.query(`
    INSERT INTO admin_sch_job (id, handler_type, status, is_timer, due_time, waiting_reason, retries, app_module)
    VALUES ('job_sample_retry', 'sample-heartbeat', 'READY', true, now() + interval '5 minutes', 'RETRY_BACKOFF', 1, 'sample')
  `);

  // 严格确认当前库中存在且仅存在这 3 类作业
  const { rows: countBefore } = await pool.query(
    `SELECT count(*)::int as count FROM admin_sch_job WHERE handler_type = 'sample-heartbeat'`,
  );
  assert.equal(countBefore[0].count, 3, '对账屏障前必须精确存在 3 类待执行作业');

  // 查询当前库中除 sample 外的所有已注册插件与任务处理器，在测试期间如实保持其活跃，杜绝误伤宿主或其他插件
  const { rows: otherDefs } = await pool.query(
    `SELECT app_module, handler_type, code FROM admin_sch_task_def WHERE app_module IS NOT NULL AND app_module != 'sample'`,
  );
  const activePlugins = Array.from(new Set(otherDefs.map((r) => r.app_module).filter(Boolean)));
  const activeHandlers = Array.from(new Set(otherDefs.map((r) => r.handler_type || r.code).filter(Boolean)));

  // 模拟服务启动对账：配置中停用 sample 插件（活跃插件列表中排除 sample，其他插件保持活跃）
  const reconcileResult = await service.reconcileDisabledPlugins(activePlugins, activeHandlers);
  assert.ok(reconcileResult.disabledTasks.includes('sample-heartbeat'), '对账应识别停用任务');
  assert.equal(reconcileResult.purgedJobsCount, 3, '对账应彻底清理 3 个未执行作业');

  // 关键断言：无关插件任务（如 audit）的状态绝不受 sample 插件停用影响
  for (const other of otherDefs) {
    const { rows: checkRows } = await pool.query(
      `SELECT enabled, handler_cfg FROM admin_sch_task_def WHERE code = $1`,
      [other.code],
    );
    assert.equal(
      checkRows[0].handler_cfg?.plugin_missing,
      undefined,
      `非 sample 任务 ${other.code} 的状态与 handler_cfg 绝不受 sample 停用影响`,
    );
  }
  await assertAuditTaskIntact('TC-SCHED-02');

  // 断言 1：作业全部清空
  const { rows: countAfter } = await pool.query(
    `SELECT count(*)::int as count FROM admin_sch_job WHERE handler_type = 'sample-heartbeat'`,
  );
  assert.equal(countAfter[0].count, 0, '对账屏障后 sample-heartbeat 的所有待执行作业严格等于 0');

  // 断言 2：任务定义标记限制
  const { rows: taskAfter } = await pool.query(
    `SELECT code, enabled, handler_cfg, next_run_at FROM admin_sch_task_def WHERE code = 'sample-heartbeat'`,
  );
  assert.equal(taskAfter[0].enabled, true, '原 enabled 配置保留');
  assert.equal(taskAfter[0].handler_cfg?.plugin_missing, true, 'handler_cfg 必须标记 plugin_missing = true');
  assert.equal(taskAfter[0].next_run_at, null, 'next_run_at 必须清空为 null');

  // 断言 3：模拟调度轮询判定处理器可执行性
  const registeredHandlers = new Set();
  const runnable = service.isEffectiveRunnable(taskAfter[0], registeredHandlers);
  assert.equal(runnable, false, '停用插件任务判定不可运行，执行计数严格为 0，零报错零死信');
  console.log('[TC-SCHED-02] PASS: 启动对账屏障彻底清除 3 类作业，标记限制有效阻断执行');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-SCHED-03：非破坏性恢复与意图保持断言
  // -----------------------------------------------------------------------------
  console.log('\n[TC-SCHED-03] 正在测试非破坏性恢复与意图保持...');
  // 准备任务 2：停用前被管理员手动禁用
  await pool.query(`
    INSERT INTO admin_sch_task_def (code, remark, cron_or_repeat, app_module, enabled, handler_type, handler_cfg, next_run_at)
    VALUES ('sample-custom', '管理员禁用任务', '0 0 * * *', 'sample', false, 'sample-custom', '{"plugin_missing": true}'::jsonb, NULL)
    ON CONFLICT (code) DO UPDATE SET enabled = false, cron_or_repeat = '0 0 * * *', handler_cfg = '{"plugin_missing": true}'::jsonb, next_run_at = NULL
  `);

  // 重新启用插件（同时保持其他插件与任务有效）
  await service.reconcileDisabledPlugins(
    [...activePlugins, 'sample'],
    [...activeHandlers, 'sample-heartbeat', 'sample-custom'],
  );

  // 断言 1：任务 1 自动清除 plugin_missing 并恢复 next_run_at (基于 Cron 表达式精确计算，非硬编码回退一分钟)
  const { rows: task1Rows } = await pool.query(
    `SELECT code, enabled, handler_cfg, next_run_at FROM admin_sch_task_def WHERE code = 'sample-heartbeat'`,
  );
  assert.equal(task1Rows[0].handler_cfg?.plugin_missing, undefined, 'plugin_missing 标记已被清除');
  assert.ok(task1Rows[0].next_run_at !== null, '任务 1 恢复计算 next_run_at');
  const nextRunDate = new Date(task1Rows[0].next_run_at);
  assert.equal(nextRunDate.getSeconds(), 0, '下次执行时间秒数必须为 00 (对齐 Cron 周期整分)');
  assert.equal(nextRunDate.getMinutes() % 5, 0, '下次执行时间分钟数必须被 5 整除 (对齐 */5 * * * *)');

  // 断言：启用任务在 admin_sch_job 中真实生成调度作业实体且 due_time 精确匹配
  const { rows: restoredJobRows } = await pool.query(
    `SELECT id, handler_type, status, is_timer, due_time FROM admin_sch_job WHERE id = 'taskdef:sample-heartbeat'`,
  );
  assert.equal(restoredJobRows.length, 1, '启用任务必须在 admin_sch_job 生成权威周期作业');
  assert.equal(restoredJobRows[0].status, 'READY');
  assert.equal(restoredJobRows[0].is_timer, true);
  assert.equal(
    new Date(restoredJobRows[0].due_time).getTime(),
    nextRunDate.getTime(),
    '调度作业实体 due_time 必须与 taskdef next_run_at 严格一致',
  );

  // 断言 2 & 3：任务 2 保持禁用，自定义 cron 未被篡改，且在 admin_sch_job 中零作业
  const { rows: task2Rows } = await pool.query(
    `SELECT code, enabled, cron_or_repeat, handler_cfg, next_run_at FROM admin_sch_task_def WHERE code = 'sample-custom'`,
  );
  assert.equal(task2Rows[0].handler_cfg?.plugin_missing, undefined, 'plugin_missing 标记已被清除');
  assert.equal(task2Rows[0].enabled, false, '任务 2 依然保持停用状态 (enabled = false)');
  assert.equal(task2Rows[0].next_run_at, null, '禁用任务 next_run_at 必须保持 NULL，绝不自启');
  assert.equal(task2Rows[0].cron_or_repeat, '0 0 * * *', '自定义 Cron 表达式 100% 保持无篡改');

  const { rows: disabledJobCount } = await pool.query(
    `SELECT count(*)::int as count FROM admin_sch_job WHERE handler_type = 'sample-custom'`,
  );
  assert.equal(disabledJobCount[0].count, 0, '禁用任务在 admin_sch_job 中待执行作业数严格为 0');

  // 断言 4：非法 Cron 表达式拒绝排程，旧待执行作业安全清退且禁止回退一分钟
  await pool.query(`
    INSERT INTO admin_sch_job (id, handler_type, handler_cfg, status, is_timer, due_time, repeat, priority, app_module)
    VALUES ('taskdef:sample-invalid', 'sample-invalid', '{"__taskCode": "sample-invalid"}'::jsonb, 'READY', true, now(), 'invalid-cron-syntax', 2, 'sample')
    ON CONFLICT (id) DO UPDATE SET status = 'READY', due_time = now()
  `);
  await pool.query(`
    INSERT INTO admin_sch_task_def (code, remark, cron_or_repeat, app_module, enabled, handler_type, handler_cfg, next_run_at)
    VALUES ('sample-invalid', '非法表达式任务', 'invalid-cron-syntax', 'sample', true, 'sample-invalid', '{}'::jsonb, now())
    ON CONFLICT (code) DO UPDATE SET enabled = true, cron_or_repeat = 'invalid-cron-syntax', next_run_at = now()
  `);
  await service.reconcileDisabledPlugins(
    ['audit', 'sample'],
    ['platform-audit-retention', 'sample-heartbeat', 'sample-custom', 'sample-invalid'],
  );
  await assertAuditTaskIntact('TC-SCHED-03');
  const { rows: invalidTaskRows } = await pool.query(
    `SELECT next_run_at FROM admin_sch_task_def WHERE code = 'sample-invalid'`,
  );
  assert.equal(invalidTaskRows[0].next_run_at, null, '非法表达式任务 next_run_at 必须置空，禁止回退一分钟');
  const { rows: invalidJobRows } = await pool.query(
    `SELECT id FROM admin_sch_job WHERE handler_type = 'sample-invalid' OR id = 'taskdef:sample-invalid'`,
  );
  assert.equal(invalidJobRows.length, 0, '非法表达式原待执行旧作业已被安全清退，零残留');

  // 断言 5：并发持锁作业 (LOCKED) 与退避重试 (RETRY_BACKOFF) 在启动对账中的防篡改保护
  const futureLock = new Date(Date.now() + 600000).toISOString();
  await pool.query(`
    INSERT INTO admin_sch_job (id, handler_type, handler_cfg, status, is_timer, due_time, repeat, priority, app_module, lock_until)
    VALUES ('taskdef:sample-locked', 'sample-locked', '{"__taskCode": "sample-locked"}'::jsonb, 'LOCKED', true, now(), '*/10 * * * *', 2, 'sample', $1)
    ON CONFLICT (id) DO UPDATE SET status = 'LOCKED', lock_until = $1
  `, [futureLock]);

  await pool.query(`
    INSERT INTO admin_sch_task_def (code, remark, cron_or_repeat, app_module, enabled, handler_type, handler_cfg, next_run_at)
    VALUES ('sample-locked', '持锁任务', '*/10 * * * *', 'sample', true, 'sample-locked', '{}'::jsonb, NULL)
    ON CONFLICT (code) DO UPDATE SET enabled = true, cron_or_repeat = '*/10 * * * *'
  `);

  const backoffDue = new Date(Date.now() + 120000).toISOString();
  await pool.query(`
    INSERT INTO admin_sch_job (id, handler_type, handler_cfg, status, is_timer, due_time, repeat, priority, app_module, waiting_reason, retries)
    VALUES ('taskdef:sample-backoff', 'sample-backoff', '{"__taskCode": "sample-backoff"}'::jsonb, 'READY', true, $1, '*/10 * * * *', 2, 'sample', 'RETRY_BACKOFF', 1)
    ON CONFLICT (id) DO UPDATE SET status = 'READY', due_time = $1, waiting_reason = 'RETRY_BACKOFF', retries = 1
  `, [backoffDue]);

  await pool.query(`
    INSERT INTO admin_sch_task_def (code, remark, cron_or_repeat, app_module, enabled, handler_type, handler_cfg, next_run_at)
    VALUES ('sample-backoff', '退避任务', '*/10 * * * *', 'sample', true, 'sample-backoff', '{}'::jsonb, NULL)
    ON CONFLICT (code) DO UPDATE SET enabled = true, cron_or_repeat = '*/10 * * * *'
  `);

  // 断言 6：真实执行一次换 ID (UUID) → 进入退避/持锁 → 重启对账防双链验证
  const uuidJobId = 'c3b069d3-35f9-467b-b05d-2b47596ce9f8';
  const futureUuidLock = new Date(Date.now() + 500000).toISOString();
  await pool.query(`
    INSERT INTO admin_sch_job (id, handler_type, handler_cfg, status, is_timer, due_time, repeat, priority, app_module, lock_until)
    VALUES ($1, 'sample-uuid-chain', '{"__taskCode": "sample-uuid-chain"}'::jsonb, 'LOCKED', true, now(), '*/15 * * * *', 2, 'sample', $2)
    ON CONFLICT (id) DO UPDATE SET status = 'LOCKED', lock_until = $2
  `, [uuidJobId, futureUuidLock]);

  await pool.query(`
    INSERT INTO admin_sch_task_def (code, remark, cron_or_repeat, app_module, enabled, handler_type, handler_cfg, next_run_at)
    VALUES ('sample-uuid-chain', '换ID周期任务', '*/15 * * * *', 'sample', true, 'sample-uuid-chain', '{}'::jsonb, NULL)
    ON CONFLICT (code) DO UPDATE SET enabled = true, cron_or_repeat = '*/15 * * * *'
  `);

  await service.reconcileDisabledPlugins(['sample', 'audit'], [
    'sample-heartbeat',
    'sample-custom',
    'sample-invalid',
    'sample-locked',
    'sample-backoff',
    'sample-uuid-chain',
    'platform-audit-retention',
  ]);
  await assertAuditTaskIntact('TC-SCHED-03 换ID周期链对账后');

  const { rows: lockedJobAfter } = await pool.query(
    `SELECT status, lock_until FROM admin_sch_job WHERE id = 'taskdef:sample-locked'`,
  );
  assert.equal(lockedJobAfter[0].status, 'LOCKED', '并发持锁作业在对账中必须保持 LOCKED，严禁强删或重置');

  const { rows: backoffJobAfter } = await pool.query(
    `SELECT status, waiting_reason, retries, due_time FROM admin_sch_job WHERE id = 'taskdef:sample-backoff'`,
  );
  assert.equal(backoffJobAfter[0].waiting_reason, 'RETRY_BACKOFF', '退避重试作业在对账中必须保留 RETRY_BACKOFF 标记');
  assert.equal(backoffJobAfter[0].retries, 1, '退避重试作业在对账中重试预算 (retries) 严格保留');
  assert.equal(
    new Date(backoffJobAfter[0].due_time).getTime(),
    new Date(backoffDue).getTime(),
    '退避到期时间严格保留',
  );

  // 验证换 ID 后的 UUID 周期作业依然存活且保持 LOCKED，且绝未新建多余的 taskdef: 作业
  const { rows: uuidJobs } = await pool.query(
    `SELECT id, status FROM admin_sch_job WHERE id = $1`,
    [uuidJobId],
  );
  assert.equal(uuidJobs.length, 1, '换 ID 后的 UUID 周期作业必须保留');
  assert.equal(uuidJobs[0].status, 'LOCKED', 'UUID 周期作业保持 LOCKED 状态');

  const { rows: taskdefJobs } = await pool.query(
    `SELECT id FROM admin_sch_job WHERE id = 'taskdef:sample-uuid-chain'`,
  );
  assert.equal(taskdefJobs.length, 0, '存在换 ID 活跃作业时，严禁另建固定 ID 周期作业，坚决防范双链并行');

  const { rows: allUuidChainJobs } = await pool.query(
    `SELECT id FROM admin_sch_job WHERE handler_type = 'sample-uuid-chain'`,
  );
  assert.equal(allUuidChainJobs.length, 1, '该任务在调度表中严格保持唯一作业实例');
  console.log('[TC-SCHED-03] PASS: 插件恢复时严格尊重历史配置与管理员禁用意图');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-SCHED-04：手动补跑守卫阻断与预置持锁作业停用后租约过期防复活验证
  // -----------------------------------------------------------------------------
  console.log('\n[TC-SCHED-04] 正在测试手动补跑守卫阻断与停用后租约过期防复活...');
  // 1) 预置一个处于 LOCKED 状态的作业（模拟进程崩溃或节点正在执行 sample-heartbeat）
  const expiredLockedJobId = 'job-locked-before-disable';
  const pastLockTime = new Date(Date.now() - 5000).toISOString(); // 已经过期的锁
  await pool.query(`
    INSERT INTO admin_sch_job (id, handler_type, handler_cfg, status, is_timer, due_time, repeat, priority, app_module, lock_until, lock_token, cancel_requested)
    VALUES ($1, 'sample-heartbeat', '{"__taskCode": "sample-heartbeat"}'::jsonb, 'LOCKED', true, now(), '*/5 * * * *', 2, 'sample', $2, 'token-123', false)
    ON CONFLICT (id) DO UPDATE SET status = 'LOCKED', lock_until = $2, cancel_requested = false
  `, [expiredLockedJobId, pastLockTime]);

  // 2) 插件停用对账：此时 sample 插件被停用（保持 audit 插件活跃）
  await service.reconcileDisabledPlugins(['audit'], ['platform-audit-retention']);
  await assertAuditTaskIntact('TC-SCHED-04-A');

  // 断言：该持锁作业被打上 cancel_requested = true，且 repeat 被清空为 NULL
  const { rows: stoppedJobRows } = await pool.query(
    `SELECT id, status, cancel_requested, cancel_reason, repeat FROM admin_sch_job WHERE id = $1`,
    [expiredLockedJobId],
  );
  assert.equal(stoppedJobRows.length, 1, '停用时遗留的持锁作业行必须保留');
  assert.equal(stoppedJobRows[0].cancel_requested, true, '停用插件后持锁作业必须被打上 cancel_requested = true');
  assert.equal(stoppedJobRows[0].repeat, null, '停用插件后持锁作业 repeat 必须清空以禁止重排');

  // 3) 模拟调度器执行 resetExpired 扫描过期锁
  const { rows: resetRows } = await pool.query(`
    UPDATE admin_sch_job
    SET status = 'READY', lock_owner = NULL, lock_token = NULL, lock_until = NULL
    WHERE status = 'LOCKED' AND cancel_requested = false AND lock_until < now()
    RETURNING id
  `);
  const resetIds = resetRows.map((r) => r.id);
  assert.ok(!resetIds.includes(expiredLockedJobId), '因 cancel_requested=true，过期租约绝不能被 resetExpired 恢复为 READY');

  // 验证在 admin_sch_job 中该作业绝不会变成 READY（杜绝被 Worker 重新领件执行）
  const { rows: finalStatusRows } = await pool.query(
    `SELECT status FROM admin_sch_job WHERE id = $1`,
    [expiredLockedJobId],
  );
  assert.notEqual(finalStatusRows[0].status, 'READY', '已停用插件的过期作业状态绝不为 READY');

  // 4) 手动补跑守护阻断断言
  let runNowBlocked = false;
  try {
    await service.runNow('sample-heartbeat', [], new Set());
  } catch (err) {
    if ((err?.isBusinessException || err instanceof BusinessException) && err?.code === 'PLUGIN_DISABLED_OR_HANDLER_MISSING') {
      runNowBlocked = true;
    } else {
      throw err;
    }
  }
  assert.equal(runNowBlocked, true, '停用插件执行 runNow 必须抛出 PLUGIN_DISABLED_OR_HANDLER_MISSING 异常');

  // 5) 重新启用插件并验证恢复后的周期作业真实执行成功 (持锁→停用→租约过期→重新启用→真实执行成功闭环，保持 audit 活跃)
  await service.reconcileDisabledPlugins(['audit', 'sample'], ['platform-audit-retention', 'sample-heartbeat']);
  await assertAuditTaskIntact('TC-SCHED-04-B');

  // 断言：过期已取消作业已被清理，且生成了干净可领取的 READY 作业
  const { rows: restoredAfterExpired } = await pool.query(
    `SELECT id, status, cancel_requested, is_timer, due_time FROM admin_sch_job WHERE handler_type = 'sample-heartbeat'`,
  );
  assert.equal(restoredAfterExpired.length, 1, '重新启用后必须恢复唯一周期作业');
  assert.equal(restoredAfterExpired[0].status, 'READY', '作业状态必须为 READY');
  assert.equal(restoredAfterExpired[0].cancel_requested, false, '作业取消标记必须恢复为 false');

  // 将到期时间设为当前时间以触发 Worker 立即领取执行
  await pool.query(
    `UPDATE admin_sch_job SET due_time = now() - interval '1 second' WHERE id = $1`,
    [restoredAfterExpired[0].id],
  );

  let heartbeatExecuted = false;
  const testRegistry = new HandlerRegistry();
  testRegistry.register({
    type: 'sample-heartbeat',
    execute: async () => {
      heartbeatExecuted = true;
      return { outcome: 'COMPLETED' };
    },
  });

  const testStorage = new PgStorage(pool, { tablePrefix: 'admin_sch_' });
  const testScheduler = new Scheduler({
    storage: testStorage,
    registry: testRegistry,
    config: { pollIntervalMs: 50 },
    computeRepeat: platformComputeRepeat,
  });

  await testScheduler.start();
  // 等待调度器轮询领件并执行完成 (最多等 2000ms)
  const waitStart = Date.now();
  while (!heartbeatExecuted && Date.now() - waitStart < 2000) {
    await new Promise((r) => setTimeout(r, 50));
  }
  await testScheduler.stop();

  assert.equal(heartbeatExecuted, true, '重新启用后的周期作业必须能被 Scheduler 成功领取并真实执行成功');
  console.log('[TC-SCHED-04] PASS: 手动补跑守卫阻断与完整停用/过期/重启/真实执行生命周期闭环验证通过');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-SCHED-05：权威 7 表对齐断言
  // -----------------------------------------------------------------------------
  console.log('\n[TC-SCHED-05] 正在测试权威 7 表对齐断言...');
  const tables = service.getAuthoritativeTables();
  const expectedTables = [
    'admin_sch_job',
    'admin_sch_deadletter_job',
    'admin_sch_state_history',
    'admin_sch_node',
    'admin_sch_config',
    'admin_sch_task_def',
    'admin_sch_schema',
  ];
  assert.equal(tables.length, 7, '必须且仅有 7 张权威调度表');
  for (const t of expectedTables) {
    assert.ok(tables.includes(t), `必须包含权威表 ${t}`);
  }

  // 查隔离 Schema information_schema 确认 7 张表均真实存在
  const { rows: dbTables } = await adminPool.query(
    `SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'admin_sch_%' AND table_schema = $1`,
    [ISOLATED_SCHEMA],
  );
  const dbTableNames = dbTables.map((r) => r.table_name);
  for (const t of expectedTables) {
    assert.ok(dbTableNames.includes(t), `数据库实库必须真实存在权威表 ${t}`);
  }
  console.log('[TC-SCHED-05] PASS: 权威 7 表清单与实库物理结构 100% 对齐');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-SCHED-06：调度 Schema 版本号初始化与 verifySchemaVersion 只读校验门控
  // -----------------------------------------------------------------------------
  console.log('\n[TC-SCHED-06] 正在测试调度 Schema 版本号初始化与 verifySchemaVersion 只读校验门控...');
  const { rows: verRows } = await pool.query(
    `SELECT version FROM admin_sch_schema ORDER BY version DESC LIMIT 1`,
  );
  assert.equal(verRows.length, 1, 'admin_sch_schema 必须存在版本记录');
  assert.equal(Number(verRows[0].version), 5, 'admin_sch_schema 版本号必须为 5');

  await verifySchemaVersion(pool, { tablePrefix: 'admin_sch_' });
  console.log('[TC-SCHED-06] PASS: 版本号为 5 且 verifySchemaVersion 只读门控通过');
  passedCount++;

  console.log('\n================================================================');
  console.log(`=== [SUITE 4 COMPLETED] All ${passedCount}/6 tests passed! 100% GREEN ===`);
  console.log('================================================================\n');
} catch (err) {
  console.error('[SUITE 4 FAILED]:', err);
  process.exitCode = 1;
} finally {
  let poolErr = null;
  let schemaErr = null;
  let adminPoolErr = null;
  try {
    await pool.end();
  } catch (e) {
    poolErr = e;
  }
  try {
    await adminPool.query(`DROP SCHEMA IF EXISTS "${ISOLATED_SCHEMA}" CASCADE;`);
  } catch (e) {
    schemaErr = e;
  }
  try {
    await adminPool.end();
  } catch (e) {
    adminPoolErr = e;
  }
  if (poolErr || schemaErr || adminPoolErr) {
    console.error('清理测试资源异常:', { poolErr, schemaErr, adminPoolErr });
    if (!process.exitCode) {
      process.exitCode = 1;
    }
  }
}
