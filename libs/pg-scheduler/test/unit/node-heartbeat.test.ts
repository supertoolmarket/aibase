// Node registration, heartbeat tracking, and stale-node cleanup (R17)
// 覆盖：heartbeat upsert 不重复、pruneStaleNodes 按 heartbeat_at 判龄（留新删旧）。
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStorage } from '../../src/storage/memory/memory-storage.ts';

describe('R17 节点心跳/对账', () => {
  it('同一 nodeId 多次心跳 = upsert 单行（不无限新增）', async () => {
    const storage = new MemoryStorage();
    for (let i = 0; i < 3; i++) await storage.heartbeatNode({ nodeId: 'n-1', pid: 111, host: 'h1' });
    await storage.heartbeatNode({ nodeId: 'n-2', pid: 222, host: 'h1' });
    const nodes = await storage.listNodes();
    assert.equal(nodes.length, 2);
    assert.ok(nodes.find((x) => x.nodeId === 'n-1'));
  });

  it('刚心跳的节点不删；心跳远老于 maxAge 的节点被清（按 heartbeat_at 判龄）', async () => {
    const storage = new MemoryStorage();
    const recent = new Date();
    await storage.heartbeatNode({ nodeId: 'alive', pid: 1, host: 'h' });
    // now = 心跳后 +1s，maxAge=60s → 1s 龄 < 60s → 保留
    await storage.pruneStaleNodes(new Date(recent.getTime() + 1000), 60_000);
    assert.equal((await storage.listNodes()).length, 1);

    // 时间前进远大于 maxAge（模拟"很久没人心跳"）→ 判失活删除
    const far = new Date(recent.getTime() + 3_600_000);
    const removed = await storage.pruneStaleNodes(far, 60_000);
    assert.equal(removed, 1);
    assert.equal((await storage.listNodes()).length, 0);
  });

  it('批量清理返回删除数（MemoryStorage 心跳固定系统 now，故无法制造龄差，留新语义由上一用例覆盖）', async () => {
    const storage = new MemoryStorage();
    const recent = new Date();
    for (const id of ['dead1', 'dead2', 'dead3']) await storage.heartbeatNode({ nodeId: id, pid: 1, host: 'h' });
    await storage.heartbeatNode({ nodeId: 'alive', pid: 2, host: 'h' });
    const far = new Date(recent.getTime() + 3_600_000);
    const removed = await storage.pruneStaleNodes(far, 10_000);
    assert.equal(removed, 4);
  });
});
