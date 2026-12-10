import { describe, it, expect } from 'vitest';
import { ModelProviderConfig } from '../../src/types/provider-config';
import { createMockProviderConfig } from '../../src/mock/model-mock-factory';

describe('TC-CORE-PROV-01: ModelProviderConfig 运行时契约', () => {
  it('正确构造包含唯一 providerId 的多供应商配置', () => {
    const config: ModelProviderConfig = createMockProviderConfig({
      providerId: 'deepseek-official',
      provider: 'deepseek',
      apiKey: 'sk-deepseek-test-key-12345',
      baseURL: 'https://api.deepseek.com/v1',
      defaultModelId: 'deepseek-chat',
      organization: 'stm-org',
      headers: { 'x-custom-tenant': 'tenant-demo' },
      timeoutMs: 30_000,
    });

    expect(config.providerId).toBe('deepseek-official');
    expect(config.provider).toBe('deepseek');
    expect(config.apiKey).toBe('sk-deepseek-test-key-12345');
    expect(config.baseURL).toBe('https://api.deepseek.com/v1');
    expect(config.defaultModelId).toBe('deepseek-chat');
    expect(config.organization).toBe('stm-org');
    expect(config.headers?.['x-custom-tenant']).toBe('tenant-demo');
    expect(config.timeoutMs).toBe(30_000);
  });
});
