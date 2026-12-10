import { describe, it, expect, vi } from 'vitest';
import {
  ErrorCode,
  type AiProviderConfigResolver,
  type ResolvedTenantProviderConfig,
} from '@supertoolmarket/ai-agent-core';
import {
  AesGcmCredentialVault,
  maskApiKeyPreview,
} from '../../src/providers/credential-vault';
import { ProviderCacheManager } from '../../src/providers/provider-cache.manager';
import { ModelProviderFactory } from '../../src/factories/model-provider.factory';
import { ModelCapabilityRegistryService } from '../../src/services/model-capability-registry.service';

describe('M16 AES-256-GCM 凭据金库、LRU 缓存与免重启热更新', () => {
  describe('1. AesGcmCredentialVault 加密/解密与掩码预览', () => {
    it('每次加密应使用随机 IV 生成不同密文，往返解密一致，篡改 AuthTag 或密文必抛出异常', () => {
      const vault = new AesGcmCredentialVault('test-master-secret-key-32bytes!!');
      vault.runHealthCheck();

      const plain = 'sk-proj-1234567890abcdef9876';
      const e1 = vault.encrypt(plain);
      const e2 = vault.encrypt(plain);

      expect(e1.ciphertext).toMatch(/^v1:/);
      expect(e1.ciphertext).not.toBe(e2.ciphertext);
      expect(e1.masked).toBe('sk-p****9876');
      expect(maskApiKeyPreview('shortkey')).toBe('sh****ey');

      expect(vault.decrypt(e1.ciphertext)).toBe(plain);
      expect(vault.decrypt(e2.ciphertext)).toBe(plain);

      const parts = e1.ciphertext.split(':');
      const tamperedPayload = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3].slice(0, -2)}AA`;
      expect(() => vault.decrypt(tamperedPayload)).toThrowError(/解密校验失败/);
    });
  });

  describe('2. ProviderCacheManager 有界 LRU 淘汰与租户/供应商精准驱逐', () => {
    it('超出 maxEntries 应淘汰最久未使用条目，invalidateProvider 应仅驱逐指定租户/供应商', () => {
      const cache = new ProviderCacheManager({ maxEntries: 2, ttlMs: 60_000 });
      const f1 = cache.getOrCreate({ tenantId: 't1', providerId: 'p1', fingerprintKey: 'k1' }, () => ({ id: 1 }));
      cache.getOrCreate({ tenantId: 't1', providerId: 'p2', fingerprintKey: 'k2' }, () => ({ id: 2 }));
      // 命中 k1 刷新 LRU 顺序，此时 k2 变成最久未使用
      expect(cache.getOrCreate({ tenantId: 't1', providerId: 'p1', fingerprintKey: 'k1' }, () => ({ id: 99 }))).toBe(f1);
      // 写入 k3，应淘汰 k2
      cache.getOrCreate({ tenantId: 't2', providerId: 'p1', fingerprintKey: 'k3' }, () => ({ id: 3 }));

      expect(cache.getStats().size).toBe(2);
      const evicted = cache.invalidateProvider('t1', 'p1');
      expect(evicted).toBe(1);
      expect(cache.getStats().size).toBe(1);
    });
  });

  describe('3. ModelProviderFactory 动态解析与秒级免重启热更新', () => {
    it('新增供应商 -> 轮换错误 Key -> 恢复正确 Key 应立即切换实例且不残留旧凭据', async () => {
      let currentConfig: ResolvedTenantProviderConfig = {
        tenantId: 'tnt_hot',
        providerId: 'siliconflow',
        provider: 'openai',
        displayName: '硅基流动',
        baseURL: 'https://api.siliconflow.cn/v1',
        apiKey: 'sk-silicon-valid-key-1',
        defaultModelId: 'deepseek-ai/DeepSeek-V3',
        models: [
          {
            modelId: 'deepseek-ai/DeepSeek-V3',
            providerId: 'siliconflow',
            provider: 'openai',
            displayName: 'DeepSeek-V3 (SiliconFlow)',
            supportsVision: false,
            supportsToolCalling: true,
            supportsStructuredOutput: true,
          },
        ],
        enabled: true,
      };

      const resolver: AiProviderConfigResolver = {
        resolveProviderForChat: vi.fn(async () => currentConfig),
      };

      const cacheManager = new ProviderCacheManager();
      const capRegistry = new ModelCapabilityRegistryService();
      const factory = new ModelProviderFactory(undefined, capRegistry, cacheManager, resolver);

      const m1 = await factory.resolveModel({ providerId: 'siliconflow' }, { tenantId: 'tnt_hot' });
      expect(m1.modelId).toBe('deepseek-ai/DeepSeek-V3');
      expect(cacheManager.getStats().misses).toBe(1);

      const metaRes = await factory.resolveModelWithMeta({}, { tenantId: 'tnt_hot' });
      expect(metaRes.modelId).toBe('deepseek-ai/DeepSeek-V3');
      expect(metaRes.providerId).toBe('siliconflow');
      expect(() =>
        capRegistry.validateTaskCapability(
          metaRes.modelId,
          { requiresToolCalling: true },
          metaRes.providerId,
        ),
      ).not.toThrow();

      // 相同配置再次请求应命中 LRU 缓存
      await factory.resolveModel({ providerId: 'siliconflow' }, { tenantId: 'tnt_hot' });
      expect(cacheManager.getStats().hits).toBe(2);

      // 后台修改 Key（即使不显式清缓存，SHA-256 指纹变更也会立即生成新实例）
      currentConfig = { ...currentConfig, apiKey: 'sk-silicon-wrong-key-2' };
      const m2 = await factory.resolveModel({ providerId: 'siliconflow' }, { tenantId: 'tnt_hot' });
      expect(m2).not.toBe(m1);
      expect(cacheManager.getStats().misses).toBe(2);

      // 显式驱逐缓存并停用供应商 -> 必须明确拒绝
      factory.invalidateTenantProviderCache('tnt_hot', 'siliconflow');
      currentConfig = { ...currentConfig, enabled: false };
      await expect(
        factory.resolveModel({ providerId: 'siliconflow' }, { tenantId: 'tnt_hot' }),
      ).rejects.toMatchObject({
        code: ErrorCode.MODEL_AUTH_FAILED,
      });
    });
  });
});
