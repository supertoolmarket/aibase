// R3 框架/存储解耦：core/ 零 @nestjs / 不 import pg / drizzle；内核用 MemoryStorage 跑通全链
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryStorage } from '../../src/storage/memory/memory-storage.ts';
import { HandlerRegistry } from '../../src/handlers/registry.ts';
import { AbortRegistry } from '../../src/core/abort-registry.ts';
import { Executor } from '../../src/core/executor.ts';
import { AcquireLoop } from '../../src/core/acquire-loop.ts';
import { ManualClock } from '../../src/core/clock.ts';
import { resolveConfig } from '../../src/config.ts';

const CORE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src/core');

const FORBIDDEN = [/from\s+['"]@nestjs/, /from\s+['"]pg['"]/, /require\(['"]pg['"]\)/, /drizzle/];

describe('R3 框架/存储解耦', () => {
  it('R3-U01：core/*.ts 不出现 @nestjs / pg / drizzle import', () => {
    const files = fs.readdirSync(CORE_DIR).filter((f) => f.endsWith('.ts'));
    assert.ok(files.length > 0, 'core 目录应有源文件');
    for (const f of files) {
      const content = fs.readFileSync(path.join(CORE_DIR, f), 'utf8');
      for (const pattern of FORBIDDEN) {
        assert.ok(!pattern.test(content), `core/${f} 命中禁词 ${pattern}`);
      }
    }
  });

  it('R3-U02：内核用 MemoryStorage 跑通 enqueue→acquire→execute 全链（无真 DB）', async () => {
    const storage = new MemoryStorage();
    const registry = new HandlerRegistry();
    const clock = new ManualClock(new Date('2026-01-01T00:00:00Z'));
    const cfg = resolveConfig({ heartbeatMs: 0 });
    let ran = 0;
    registry.register({ type: 'noop', async execute() { ran++; } });
    const executor = new Executor(registry, storage, new AbortRegistry(), clock, cfg);
    const loop = new AcquireLoop(storage, executor, clock, cfg, () => storage.getEnabledCategories());

    await storage.createJob({ handlerType: 'noop' });
    loop.trigger();
    await loop.whenIdle();

    assert.equal(ran, 1);
    assert.equal((await storage.countByStatus()).ready, 0);
  });
});
