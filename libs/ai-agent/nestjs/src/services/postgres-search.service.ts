import { Injectable, Logger } from '@nestjs/common';

export type SearchTier = 'TIER_1_VECTOR' | 'TIER_2_ZH_CONFIG' | 'TIER_3_PURE_PG';

export interface PgClientLike {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[] }>;
}

@Injectable()
export class PostgresSearchService {
  private readonly logger = new Logger(PostgresSearchService.name);

  /**
   * 探测并自适应选定最佳检索分层 (TC-V03-01, TC-V03-06)
   */
  public async detectSearchTier(
    client: PgClientLike,
    options: { isSuperuser?: boolean } = {}
  ): Promise<SearchTier> {
    // 1. 检查 pg_extension 是否已激活 vector
    const extRes = await client.query(
      `SELECT extname FROM pg_extension WHERE extname = 'vector'`
    );
    if (extRes.rows && extRes.rows.length > 0) {
      return 'TIER_1_VECTOR';
    }

    // 2. 检查 pg_available_extensions 是否可用
    const availRes = await client.query(
      `SELECT name FROM pg_available_extensions WHERE name = 'vector'`
    );
    const hasVectorAvailable = availRes.rows && availRes.rows.length > 0;

    if (hasVectorAvailable) {
      if (options.isSuperuser) {
        // 使用 SAVEPOINT 隔离保护尝试激活扩展 (TC-V03-02)
        const created = await this.tryCreateExtensionWithSavepoint(client, 'vector');
        if (created) return 'TIER_1_VECTOR';
      }
      // 非超管或激活失败，顺移至 Tier 2
    }

    // 3. 扫描并冒烟筛选专有中文全文检索配置 (chinese, jiebacfg, zhcfg) (TC-V03-03)
    const validZhConfig = await this.detectValidZhConfig(client);
    if (validZhConfig) {
      return 'TIER_2_ZH_CONFIG';
    }

    // 4. 平滑降级至 Tier 3 纯净环境
    return 'TIER_3_PURE_PG';
  }

  /**
   * SAVEPOINT 隔离创建扩展，杜绝外部事务毒化 (TC-V03-02)
   */
  public async tryCreateExtensionWithSavepoint(
    client: PgClientLike,
    extName: string
  ): Promise<boolean> {
    const savepointName = `sp_ext_${extName}`;
    try {
      await client.query(`SAVEPOINT ${savepointName}`);
      await client.query(`CREATE EXTENSION IF NOT EXISTS "${extName}"`);
      await client.query(`RELEASE SAVEPOINT ${savepointName}`);
      return true;
    } catch (err) {
      try {
        await client.query(`ROLLBACK TO SAVEPOINT ${savepointName}`);
      } catch {
        // ignore rollback error
      }
      this.logger.warn(`Failed to create extension "${extName}", rolled back savepoint cleanly: ${err}`);
      return false;
    }
  }

  /**
   * 候选专有中文分词配置空壳冒烟筛选 (TC-V03-03)
   * 联合检查 pg_ts_config_map 映射并执行样本分词核验
   */
  public async detectValidZhConfig(client: PgClientLike): Promise<string | null> {
    const candidates = ['chinese', 'jiebacfg', 'chinese_zh', 'zhcfg'];
    for (const cfg of candidates) {
      try {
        // 1. 检查配置是否存在
        const cfgRes = await client.query(
          `SELECT cfgname FROM pg_ts_config WHERE cfgname = $1`,
          [cfg]
        );
        if (!cfgRes.rows || cfgRes.rows.length === 0) continue;

        // 2. 检查是否有词典映射 (防止空壳配置)
        const mapRes = await client.query(
          `SELECT mapdict FROM pg_ts_config_map m
           JOIN pg_ts_config c ON m.mapcfg = c.oid
           WHERE c.cfgname = $1`,
          [cfg]
        );
        if (!mapRes.rows || mapRes.rows.length === 0) {
          this.logger.warn(`Candidate ts_config "${cfg}" has no dictionary mapping (empty shell), skipping`);
          continue;
        }

        // 3. 样本切词冒烟核验
        const smokeRes = await client.query(
          `SELECT to_tsvector($1::regconfig, '流程引擎测试')::text as tokens`,
          [cfg]
        );
        const tokens = smokeRes.rows[0]?.tokens;
        if (!tokens || tokens.trim() === "''" || tokens.trim() === '') {
          this.logger.warn(`Candidate ts_config "${cfg}" produced empty smoke tokens, skipping`);
          continue;
        }

        return cfg;
      } catch {
        // 发生异常，判定为不可用
        continue;
      }
    }
    return null;
  }

  /**
   * 应用层中文分词工具 (Intl.Segmenter)
   */
  public segmentChinese(text: string): string[] {
    if (!text) return [];
    // @ts-ignore Intl.Segmenter is standard in Node.js 16+
    const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
    const segments = Array.from(segmenter.segment(text)) as Array<{ segment: string; isWordLike?: boolean }>;
    return segments
      .map((s) => s.segment.trim())
      .filter((w) => w.length > 0 && !/^[\s\p{P}]+$/u.test(w));
  }

  /**
   * 构造 Tier 3 纯净环境分词字符串 (单空格拼接)
   */
  public buildSpacedTokens(text: string): string {
    return this.segmentChinese(text).join(' ');
  }

  /**
   * 纯 JS 模拟 PostgreSQL phraseto_tsquery 短语紧邻判定 (<->) (TC-V03-05)
   * 必须词位相邻且顺序完全一致
   */
  public matchPhrase(targetContent: string, phraseQuery: string): boolean {
    const targetTokens = this.segmentChinese(targetContent);
    const queryTokens = this.segmentChinese(phraseQuery);

    if (queryTokens.length === 0) return false;
    if (targetTokens.length < queryTokens.length) return false;

    // 滑动窗口检查是否存在连续相等的词序列
    for (let i = 0; i <= targetTokens.length - queryTokens.length; i++) {
      let match = true;
      for (let j = 0; j < queryTokens.length; j++) {
        if (targetTokens[i + j] !== queryTokens[j]) {
          match = false;
          break;
        }
      }
      if (match) return true;
    }
    return false;
  }

  /**
   * 纯 JS 模拟 PostgreSQL plainto_tsquery 关键字与 (&) 判定 (TC-V03-04)
   * 覆盖所有分词同时出现即可
   */
  public matchKeywords(targetContent: string, keywordsQuery: string): boolean {
    const targetTokens = new Set(this.segmentChinese(targetContent));
    const queryTokens = this.segmentChinese(keywordsQuery);

    if (queryTokens.length === 0) return false;
    return queryTokens.every((token) => targetTokens.has(token));
  }
}
