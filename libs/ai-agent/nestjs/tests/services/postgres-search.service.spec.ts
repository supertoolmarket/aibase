import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PostgresSearchService, type PgClientLike } from '../../src/services/postgres-search.service';

describe('Spike V-03: PostgresSearchService 三层阶梯检索与纯净环境降级测试套件 (TC-SRV-04, TC-SRV-05, TC-V03-01 ~ TC-V03-06)', () => {
  let service: PostgresSearchService;

  beforeEach(() => {
    service = new PostgresSearchService();
  });

  it('TC-SRV-04 & TC-V03-01: pgvector 本地扩展三态精准识别断言', async () => {
    // 态 1: 已激活 (pg_extension 存在 vector) -> Tier 1
    const clientTier1: PgClientLike = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('pg_extension')) return { rows: [{ extname: 'vector' }] };
        return { rows: [] };
      }),
    };
    const tier1 = await service.detectSearchTier(clientTier1);
    expect(tier1).toBe('TIER_1_VECTOR');

    // 态 2: 可用但未激活 (pg_extension 无，pg_available_extensions 有，非超管) -> 降级检测 Tier 2/3
    const clientTier2Or3: PgClientLike = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('pg_extension')) return { rows: [] };
        if (sql.includes('pg_available_extensions')) return { rows: [{ name: 'vector' }] };
        return { rows: [] };
      }),
    };
    const tierFallback = await service.detectSearchTier(clientTier2Or3, { isSuperuser: false });
    expect(tierFallback).not.toBe('TIER_1_VECTOR');

    // 态 3: 完全未安装 -> Tier 3
    const clientTier3: PgClientLike = {
      query: vi.fn().mockResolvedValue({ rows: [] }),
    };
    const tier3 = await service.detectSearchTier(clientTier3);
    expect(tier3).toBe('TIER_3_PURE_PG');
  });

  it('TC-V03-02: 权限前置校验与 SAVEPOINT 防毒化双重断言', async () => {
    const executedSqls: string[] = [];
    const clientWithError: PgClientLike = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        executedSqls.push(sql);
        if (sql.includes('CREATE EXTENSION')) {
          throw new Error('permission denied to create extension "vector" (code: 42501)');
        }
        return { rows: [] };
      }),
    };

    const success = await service.tryCreateExtensionWithSavepoint(clientWithError, 'vector');

    expect(success).toBe(false);
    // 验证 SAVEPOINT 隔离与回滚动作
    expect(executedSqls).toContain('SAVEPOINT sp_ext_vector');
    expect(executedSqls.some((s) => s.includes('CREATE EXTENSION'))).toBe(true);
    expect(executedSqls).toContain('ROLLBACK TO SAVEPOINT sp_ext_vector');
  });

  it('TC-V03-03: 候选专有中文分词配置空壳冒烟筛选断言', async () => {
    // 场景 A: 系统表有 chinese 记录但 pg_ts_config_map 为空
    const clientEmptyMap: PgClientLike = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('FROM pg_ts_config WHERE')) return { rows: [{ cfgname: 'chinese' }] };
        if (sql.includes('FROM pg_ts_config_map')) return { rows: [] }; // 映射为空
        return { rows: [] };
      }),
    };
    const zhConfigEmptyMap = await service.detectValidZhConfig(clientEmptyMap);
    expect(zhConfigEmptyMap).toBeNull();

    // 场景 B: 映射存在但样本切词返回空
    const clientEmptyTokens: PgClientLike = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('FROM pg_ts_config WHERE')) return { rows: [{ cfgname: 'chinese' }] };
        if (sql.includes('FROM pg_ts_config_map')) return { rows: [{ mapdict: 12345 }] };
        if (sql.includes('to_tsvector')) return { rows: [{ tokens: "''" }] }; // 空切词
        return { rows: [] };
      }),
    };
    const zhConfigEmptyTokens = await service.detectValidZhConfig(clientEmptyTokens);
    expect(zhConfigEmptyTokens).toBeNull();

    // 场景 C: 冒烟成功
    const clientValid: PgClientLike = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('FROM pg_ts_config WHERE')) return { rows: [{ cfgname: 'chinese' }] };
        if (sql.includes('FROM pg_ts_config_map')) return { rows: [{ mapdict: 12345 }] };
        if (sql.includes('to_tsvector')) return { rows: [{ tokens: "'测试':3 '流程':1 '引擎':2" }] };
        return { rows: [] };
      }),
    };
    const zhConfigValid = await service.detectValidZhConfig(clientValid);
    expect(zhConfigValid).toBe('chinese');
  });

  it('TC-SRV-05 & TC-V03-04: Tier 3 纯净环境普通关键词检索功能断言', () => {
    const text = '流程引擎核心服务支持分布式调度';
    const spaced = service.buildSpacedTokens(text);
    expect(spaced).toContain('流程');
    expect(spaced).toContain('引擎');

    // 关键词组合同时命中
    expect(service.matchKeywords(text, '流程 调度')).toBe(true);
    expect(service.matchKeywords(text, '核心 服务 流程')).toBe(true);
    // 包含未出现词不命中
    expect(service.matchKeywords(text, '流程 人工智能')).toBe(false);
  });

  it('TC-V03-05: Tier 3 精确短语检索与词序反例排除断言', () => {
    const targetContent = '流程引擎核心服务';

    // 场景 A: 相同词序与紧邻短语能够 100% 精准召回
    expect(service.matchPhrase(targetContent, '流程引擎核心')).toBe(true);
    expect(service.matchPhrase(targetContent, '核心服务')).toBe(true);

    // 场景 B: 颠倒词序检索严格不予短语命中 (反例排除)
    expect(service.matchPhrase(targetContent, '核心引擎流程')).toBe(false);

    // 场景 C: 插入无关词打破相邻性严格不予命中 (反例排除)
    expect(service.matchPhrase(targetContent, '流程与引擎')).toBe(false);

    // 空字符串边界
    expect(service.matchPhrase('', 'abc')).toBe(false);
    expect(service.matchPhrase('abc', '')).toBe(false);
    expect(service.matchKeywords('', 'abc')).toBe(false);
    expect(service.matchKeywords('abc', '')).toBe(false);
    expect(service.segmentChinese('')).toEqual([]);
  });

  it('TC-V03-06: 检索服务阶梯自适应与平滑切换断言', async () => {
    // 纯净 PG 环境: 缺失 vector，缺失专有中文配置，透明平滑降级至 Tier 3
    const purePgClient: PgClientLike = {
      query: vi.fn().mockResolvedValue({ rows: [] }),
    };

    const tier = await service.detectSearchTier(purePgClient);
    expect(tier).toBe('TIER_3_PURE_PG');

    // tryCreateExtensionWithSavepoint 成功路径覆盖
    const clientSuccess: PgClientLike = {
      query: vi.fn().mockResolvedValue({ rows: [] }),
    };
    expect(await service.tryCreateExtensionWithSavepoint(clientSuccess, 'vector')).toBe(true);

    // tryCreateExtensionWithSavepoint 回滚异常静默捕获覆盖
    const clientRollbackError: PgClientLike = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('CREATE EXTENSION')) throw new Error('fail create');
        if (sql.includes('ROLLBACK')) throw new Error('fail rollback');
        return { rows: [] };
      }),
    };
    expect(await service.tryCreateExtensionWithSavepoint(clientRollbackError, 'vector')).toBe(false);

    // detectValidZhConfig 异常捕获覆盖
    const clientThrow: PgClientLike = {
      query: vi.fn().mockRejectedValue(new Error('query failed')),
    };
    expect(await service.detectValidZhConfig(clientThrow)).toBeNull();
  });
});
