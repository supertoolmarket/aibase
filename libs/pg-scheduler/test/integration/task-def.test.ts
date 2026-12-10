// 任务定义表（pgsch_task_def / 前缀化）数据访问 —— PgTaskDefStore
// 覆盖：seed 幂等（首次默认、不覆盖已改值）/ 在线可调（cron/enabled/remark/priority）/
//       恢复默认 / 记录执行结果 / next_run_at 写回 / 删除
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  pgAvailable,
  ensureDatabaseAndSchema,
  getPool,
  closePool,
} from '../../test-support/pg-test.ts';
import { PgTaskDefStore } from '../../src/task-def/task-def-store.ts';

const skip = (await pgAvailable()) ? false : 'PostgreSQL not available';

const CODE = 'test-task-def-' + Math.random().toString(36).slice(2, 8);

describe('PgTaskDefStore（任务定义表数据访问）', { skip }, () => {
  before(ensureDatabaseAndSchema);
  after(async () => {
    await getPool().query(`DELETE FROM pgsch_task_def WHERE code = $1`, [CODE]).catch(() => undefined);
    await closePool();
  });

  it('U01：ensureDefault 首次插入默认值', async () => {
    const store = new PgTaskDefStore(getPool());
    await store.ensureDefault({
      code: CODE,
      cronOrRepeat: '0 3 * * *',
      remark: '测试任务',
      category: 'platform-maintenance',
      priority: 2,
      handlerType: CODE,
    });
    const def = await store.get(CODE);
    assert.ok(def);
    assert.equal(def!.cronOrRepeat, '0 3 * * *');
    assert.equal(def!.enabled, true);
    assert.equal(def!.remark, '测试任务');
    assert.equal(def!.category, 'platform-maintenance');
    assert.equal(def!.priority, 2);
    assert.equal(def!.defaultCron, '0 3 * * *');
    assert.equal(def!.source, 'decorator');
  });

  it('U02：ensureDefault 幂等 —— 已存在时不覆盖用户已改的 cron/enabled', async () => {
    const store = new PgTaskDefStore(getPool());
    await store.updateSettings(CODE, { cronOrRepeat: '0 */6 * * *', enabled: false });
    // 第二次 seed（模拟重启/多实例）：默认值不得覆盖已改值
    await store.ensureDefault({ code: CODE, cronOrRepeat: '0 3 * * *', handlerType: CODE });
    const def = await store.get(CODE);
    assert.equal(def!.cronOrRepeat, '0 */6 * * *'); // 保留已改值
    assert.equal(def!.enabled, false);
    assert.equal(def!.defaultCron, '0 3 * * *'); // default_cron 仍回填
  });

  it('U03：resetToDefault 恢复默认频率', async () => {
    const store = new PgTaskDefStore(getPool());
    const def = await store.resetToDefault(CODE);
    assert.equal(def!.cronOrRepeat, '0 3 * * *');
  });

  it('U04：recordRun 记录执行结果 + next_run_at（覆盖更新时间、显式清空与保持旧值三种场景）', async () => {
    const store = new PgTaskDefStore(getPool());
    await store.updateSettings(CODE, { enabled: true });
    // 场景 1：传入具体时间，成功更新 next_run_at
    const next = new Date(Date.now() + 3600_000);
    await store.recordRun(CODE, { result: 'failed', error: 'boom', durationMs: 42, nextRunAt: next });
    let def = await store.get(CODE);
    assert.equal(def!.lastResult, 'failed');
    assert.equal(def!.lastError, 'boom');
    assert.equal(def!.lastDurationMs, 42);
    assert.ok(def!.lastRunAt);
    assert.equal(def!.nextRunAt!.getTime(), next.getTime());

    // 场景 2：未传入 nextRunAt (undefined)，保留原有 next_run_at
    await store.recordRun(CODE, { result: 'success', durationMs: 10 });
    def = await store.get(CODE);
    assert.equal(def!.lastResult, 'success');
    assert.equal(def!.nextRunAt!.getTime(), next.getTime());

    // 场景 3：显式传入 nextRunAt: null，原子清空 next_run_at
    await store.recordRun(CODE, { result: 'deferred', durationMs: 5, nextRunAt: null });
    def = await store.get(CODE);
    assert.equal(def!.lastResult, 'deferred');
    assert.equal(def!.nextRunAt, null);

    // 场景 4：任务被停用 (enabled = false) 时，即使传入下次时间也原子保证 next_run_at = NULL
    await store.updateSettings(CODE, { enabled: false });
    await store.recordRun(CODE, { result: 'success', nextRunAt: next });
    def = await store.get(CODE);
    assert.equal(def!.nextRunAt, null);
    await store.updateSettings(CODE, { enabled: true });

    // 场景 5：并发防护：执行中在线修改频率（expectedCronOrRepeat 不匹配）时，保留实库最新对账时间，不被旧执行结果覆盖
    const tAdminNew = new Date(Date.now() + 7200_000);
    await store.updateSettings(CODE, { cronOrRepeat: '0 4 * * *' });
    await store.setNextRunAt(CODE, tAdminNew);
    // 模拟旧任务执行完成写入（其读取时的期望频率为 '0 3 * * *'，传入旧周期计算时间 next）
    await store.recordRun(CODE, {
      result: 'success',
      durationMs: 20,
      nextRunAt: next,
      expectedCronOrRepeat: '0 3 * * *',
    });
    def = await store.get(CODE);
    assert.equal(def!.lastResult, 'success');
    // next_run_at 必须保持管理员在线对账的新时间 tAdminNew，严禁被旧时间 next 覆盖！
    assert.equal(def!.nextRunAt!.getTime(), tAdminNew.getTime());

    // 当 expectedCronOrRepeat 与当前实库频率匹配时，正常允许更新 next_run_at
    const tNewCycle = new Date(Date.now() + 14400_000);
    await store.recordRun(CODE, {
      result: 'success',
      durationMs: 15,
      nextRunAt: tNewCycle,
      expectedCronOrRepeat: '0 4 * * *',
    });
    def = await store.get(CODE);
    assert.equal(def!.nextRunAt!.getTime(), tNewCycle.getTime());
  });

  it('U05：list 返回定义、remove 删除', async () => {
    const store = new PgTaskDefStore(getPool());
    const all = await store.list();
    assert.ok(all.some((d) => d.code === CODE));
    await store.remove(CODE);
    assert.equal(await store.get(CODE), null);
  });
});
