import { describe, it, expect, vi } from 'vitest';
import type { AiEmbeddingProvider } from '@supertoolmarket/ai-agent-core';
import { KnowledgeChunkerService } from '../../src/knowledge/knowledge-chunker';
import {
  HybridSearchService,
  InMemoryAiKnowledgeProvider,
} from '../../src/knowledge/hybrid-search.service';
import { OpenAiCompatibleEmbeddingService } from '../../src/knowledge/openai-embedding.service';
import {
  ContextCompressorService,
  calculateCompressionWatermark,
} from '../../src/runtime/context-compressor';
import { ModelCapabilityRegistryService } from '../../src/services/model-capability-registry.service';
import { PromptGuardService } from '../../src/security/prompt-guard';

describe('M19 知识库父子切分、双路混合检索与上下文自适应压缩', () => {
  const ctxA = { tenantId: 'tnt_acme', memberId: 'mem_alice' };
  const ctxB = { tenantId: 'tnt_other', memberId: 'mem_bob' };

  describe('1. [REQ-02-04] 父子切分与原子版本更新/级联硬删除', () => {
    it('应按章节与页码生成父/子层级切片，更新版本原子替换旧切片，删除文档后彻底消失', async () => {
      const chunker = new KnowledgeChunkerService();
      const provider = new InMemoryAiKnowledgeProvider();
      const service = new HybridSearchService(provider, undefined, chunker);

      const v1Text = [
        '第 1 页',
        '# 第一章 差旅报销标准',
        '普通员工出差乘坐高铁仅允许报销二等座，凭电子客票报销。',
        '住宿标准：一线城市每晚不超过 500 元，二线城市每晚不超过 350 元。',
        '第 2 页',
        '# 第二章 特殊单据说明',
        '单据编号 #BX-2026-088 属于年度专项采购报销，需财务总监审批。',
      ].join('\n\n');

      const docV1 = await service.ingestDocument(ctxA, {
        title: '2026 差旅报销制度',
        categoryId: 'finance',
        text: v1Text,
        parentTargetTokens: 160,
        childTargetTokens: 60,
        childOverlapTokens: 15,
      });

      expect(docV1.version).toBe(1);
      expect(docV1.parentChunkCount).toBeGreaterThanOrEqual(2);
      expect(docV1.childChunkCount).toBeGreaterThanOrEqual(docV1.parentChunkCount);

      const hitV1 = await service.search(ctxA, { query: '一线城市住宿标准每晚多少钱' });
      expect(hitV1.grounded).toBe(true);
      expect(hitV1.citations[0].parentContent).toContain('500 元');

      // 同文档更新为 V2（住宿标准调整为 650 元）：旧切片应原子清除
      const docV2 = await service.ingestDocument(ctxA, {
        documentId: docV1.id,
        title: '2026 差旅报销制度 (修订版)',
        categoryId: 'finance',
        text: '# 第一章 差旅报销标准\n\n最新规定：一线城市住宿标准每晚不超过 650 元。',
      });
      expect(docV2.version).toBe(2);

      const hitV2 = await service.search(ctxA, { query: '一线城市住宿标准' });
      expect(hitV2.grounded).toBe(true);
      expect(hitV2.citations[0].parentContent).toContain('650 元');
      expect(hitV2.citations[0].parentContent).not.toContain('500 元');

      // 删除文档后所有父/子切片彻底消失
      await service.deleteDocument(ctxA, docV1.id);
      const afterDelete = await service.search(ctxA, { query: '一线城市住宿标准' });
      expect(afterDelete.grounded).toBe(false);
      expect(afterDelete.citations.length).toBe(0);
    });
  });

  describe('2. [REQ-02-05] 双路混合检索、RRF 融合、权限隔离与库外拒答', () => {
    it('应同时支持精确单据号召回与语义向量召回，按租户/分类隔离并在库外问题触发拒答', async () => {
      // 确定性轻量 Embedding：将“交通/高铁/出行”映射到维度 0，“住宿/酒店”映射到维度 1，“考勤/打卡”映射到维度 3
      const mockEmbedding: AiEmbeddingProvider = {
        embedTexts: async (texts: string[]) =>
          texts.map((t) => {
            const v0 = /高铁|火车|交通|出行|车票/.test(t) ? 1 : 0;
            const v1 = /酒店|住宿|房费/.test(t) ? 1 : 0;
            const v2 = /采购|合同/.test(t) ? 1 : 0;
            const v3 = /考勤|打卡/.test(t) ? 1 : 0;
            return [v0, v1, v2, v3];
          }),
      };

      const provider = new InMemoryAiKnowledgeProvider();
      const service = new HybridSearchService(provider, mockEmbedding);

      await service.ingestDocument(ctxA, {
        title: '差旅交通制度',
        categoryId: 'finance',
        text: '# 交通规定\n\n员工出差乘坐高铁默认二等座，单据 #BX-2026-088 为特批一等座案例。',
      });
      await service.ingestDocument(ctxA, {
        title: 'HR 考勤手册',
        categoryId: 'hr',
        text: '# 考勤制度\n\n弹性打卡时间为 09:00 至 10:00。',
      });

      // 1) 精确编号检索 #BX-2026-088
      const exactRes = await service.search(ctxA, { query: '帮我查一下 #BX-2026-088 是什么情况' });
      expect(exactRes.grounded).toBe(true);
      expect(exactRes.citations[0].parentContent).toContain('#BX-2026-088');

      // 2) 语义意图检索（查询词“火车出行车票”与正文“高铁”无重叠词，靠 Dense 向量召回）
      const semanticRes = await service.search(ctxA, { query: '火车出行车票标准' });
      expect(semanticRes.grounded).toBe(true);
      expect(semanticRes.citations[0].documentTitle).toBe('差旅交通制度');

      // 3) 分类白名单硬隔离（仅允许 hr 分类时不可召回 finance 文档）
      const hrOnly = await service.search(ctxA, {
        query: '#BX-2026-088',
        categoryIds: ['hr'],
      });
      expect(hrOnly.grounded).toBe(false);

      // 4) 跨租户硬隔离（租户 B 不可召回租户 A 文档）
      const otherTenant = await service.search(ctxB, { query: '#BX-2026-088' });
      expect(otherTenant.grounded).toBe(false);

      // 5) 库外无关问题返回 grounded=false 与标准拒答兜底
      const ood = await service.search(ctxA, { query: '火星移民船票怎么预订' });
      expect(ood.grounded).toBe(false);
      expect(ood.fallbackMessage).toContain('未在公司规章中查到');
    });
  });

  describe('3. [REQ-02-10] 模型自适应超长上下文压缩与原子滑动窗口', () => {
    it('应根据 16K 与 64K 模型规格动态计算水位线，修剪大工具出参并保证原子轮次完整性', () => {
      const capRegistry = new ModelCapabilityRegistryService();
      const compressor = new ContextCompressorService(capRegistry);

      // 1) 动态水位线：16K vs 64K
      const wm16k = calculateCompressionWatermark({
        modelId: 'small-16k',
        maxContextTokens: 16_384,
        maxOutputTokens: 2_048,
        ratio: 0.7,
      });
      const wm64k = calculateCompressionWatermark({
        modelId: 'deepseek-chat',
        maxContextTokens: 64_000,
        maxOutputTokens: 4_096,
        ratio: 0.7,
      });
      expect(wm16k.triggerTokens).toBeLessThan(10_000);
      expect(wm64k.triggerTokens).toBeGreaterThan(40_000);

      // 2) 构造 30 轮含大体积工具出参的超长历史对话
      const hugePayload = JSON.stringify({
        id: 'EXP-2026-001',
        status: 'pending',
        items: Array.from({ length: 40 }, (_, i) => ({
          row: i + 1,
          desc: '差旅交通及住宿明细长文本内容描述'.repeat(5),
        })),
      });

      const longMessages: any[] = [];
      for (let i = 1; i <= 30; i++) {
        longMessages.push({
          role: 'user',
          content: `第 ${i} 轮查询单据 #BX-2026-${String(i).padStart(3, '0')} 的审批状态`,
        });
        longMessages.push({
          role: 'assistant',
          content: [
            {
              type: 'tool-call',
              toolCallId: `call_${i}`,
              toolName: 'query_approval_detail',
              args: { id: `BX-${i}` },
            },
          ],
        });
        longMessages.push({
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: `call_${i}`,
              toolName: 'query_approval_detail',
              result: hugePayload,
            },
          ],
        });
        longMessages.push({
          role: 'assistant',
          content: `单据 #BX-2026-${String(i).padStart(3, '0')} 当前待财务审核。${'详细合规核查说明与预算执行明细分析记录。'.repeat(18)}`,
        });
      }

      const systemPrompt = '你是企业审批助手，请严格遵守规则。';
      const compressed = compressor.compressMessages({
        messages: longMessages,
        modelId: 'small-16k',
        modelSpec: { maxContextTokens: 8_192, maxOutputTokens: 1_024 },
        systemPrompt,
      });

      // 压缩后 Token 显著下降且受控在安全水位
      expect(compressed.stats.compressedTokens).toBeLessThan(compressed.stats.originalTokens);
      expect(compressed.stats.prunedToolOutputs).toBeGreaterThan(0);
      expect(compressed.stats.evictedTurnCount).toBeGreaterThan(0);
      expect(compressed.stats.summaryInjected).toBe(true);

      // 强断言：首条消息必为 user（滚动纪要），紧跟 assistant 确认消息以保持严格交替，绝不出现连续两条 user 或孤立 tool 消息
      expect(compressed.messages[0].role).toBe('user');
      expect(String(compressed.messages[0].content)).toContain('#BX-2026-001');
      expect(compressed.messages[1].role).toBe('assistant');
      for (let idx = 1; idx < compressed.messages.length; idx++) {
        if (compressed.messages[idx].role === 'user') {
          expect(compressed.messages[idx - 1].role).not.toBe('user');
        }
      }

      // 校验压缩后序列中每个 tool 消息前均有对应 assistant tool-call
      for (let idx = 0; idx < compressed.messages.length; idx++) {
        if (compressed.messages[idx].role === 'tool') {
          expect(idx).toBeGreaterThan(0);
          expect(compressed.messages[idx - 1].role).toBe('assistant');
        }
      }
    });
  });

  describe('4. OpenAiCompatibleEmbeddingService 向量适配器可用性', () => {
    it('应支持配置校验、分批向量化、按 index 排序及与 HybridSearchService 联动输出 TIER_1_VECTOR', async () => {
      const origKey = process.env.AI_EMBEDDING_API_KEY;
      delete process.env.AI_EMBEDDING_API_KEY;

      const noKeyService = new OpenAiCompatibleEmbeddingService();
      expect(noKeyService.isConfigured()).toBe(false);
      expect(noKeyService.isConfigured({ baseUrl: 'http://127.0.0.1:11434/v1' })).toBe(true);
      await expect(noKeyService.embedTexts(['测试'])).rejects.toThrow(
        /AI_EMBEDDING_API_KEY is not configured/,
      );

      const mockSafeFetch = {
        fetch: vi.fn(async (_url: string, opts: any) => {
          const body = JSON.parse(opts.body);
          const inputs: string[] = body.input;
          // 故意倒序返回 index，验证客户端按 index 严格排序
          const data = inputs
            .map((text, idx) => ({
              index: idx,
              embedding: /欧铂丽|经销商/.test(text) ? [1, 0, 0] : [0, 1, 0],
            }))
            .reverse();
          return {
            status: 200,
            text: () => JSON.stringify({ data }),
          };
        }),
      };

      const embService = new OpenAiCompatibleEmbeddingService(mockSafeFetch as any);
      const vectors = await embService.embedTexts(
        ['欧铂丽经销商制度', '普通文本', '经销商点将支持'],
        {
          baseUrl: 'https://api.siliconflow.cn/v1',
          apiKey: 'sk-test-key',
          model: 'BAAI/bge-m3',
          batchSize: 2,
        },
      );

      // 3 条文本按 batchSize=2 分为 2 批请求，且结果按原始顺序返回
      expect(mockSafeFetch.fetch).toHaveBeenCalledTimes(2);
      expect(vectors).toEqual([
        [1, 0, 0],
        [0, 1, 0],
        [1, 0, 0],
      ]);

      // 与 HybridSearchService 联动：应升级为 TIER_1_VECTOR 且命中 hybrid
      const boundEmbedding: AiEmbeddingProvider = {
        embedTexts: (texts) =>
          embService.embedTexts(texts, {
            baseUrl: 'https://api.siliconflow.cn/v1',
            apiKey: 'sk-test-key',
          }),
      };
      const hybrid = new HybridSearchService(new InMemoryAiKnowledgeProvider(), boundEmbedding);
      await hybrid.ingestDocument(ctxA, {
        title: '欧铂丽点将支持办法',
        categoryId: 'finance',
        text: '# 适用范围\n\n欧铂丽经销商点将支持管理办法适用于所有点将岗。',
      });
      const res = await hybrid.search(ctxA, { query: '欧铂丽经销商怎么支持' });
      expect(res.grounded).toBe(true);
      expect(res.tier).toBe('TIER_1_VECTOR');
      expect(res.citations[0].matchType).toBe('hybrid');

      if (origKey !== undefined) {
        process.env.AI_EMBEDDING_API_KEY = origKey;
      }
    });

    it('buildKnowledgePromptBlock 应直接以 <tool_output> 起止且不被 PromptGuardService 二次转义', async () => {
      const promptGuard = new PromptGuardService();
      const hybrid = new HybridSearchService(new InMemoryAiKnowledgeProvider(), undefined, undefined, promptGuard);
      await hybrid.ingestDocument(ctxA, {
        title: '点将制度',
        categoryId: 'hr',
        text: '# 点将核算\n\n商场服务时间超过4小时按一天计算。',
      });
      const res = await hybrid.search(ctxA, { query: '点将核算超过4小时怎么算' });
      const block = hybrid.buildKnowledgePromptBlock(res);
      expect(block.startsWith('<tool_output source="kb:enterprise_rag">')).toBe(true);
      expect(block.endsWith('</tool_output>')).toBe(true);

      const wrapped = promptGuard.wrapMessagesForModel([
        {
          role: 'user',
          content: [
            { type: 'text', text: '超过4小时怎么算' },
            { type: 'text', text: block },
          ],
        },
      ]);
      const kbPartText = wrapped[0].content[1].text;
      expect(kbPartText.startsWith('<tool_output source="kb:enterprise_rag">')).toBe(true);
      expect(kbPartText).not.toContain('&lt;tool_output');
      expect(kbPartText).not.toContain('<untrusted_user_input>');
    });
  });
});
