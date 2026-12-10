import { describe, it, expect } from 'vitest';
import {
  createMockModelMetadata,
  createMockProviderConfig,
  createMockUsage,
  createMockErrorPayload,
} from '../../src/mock/model-mock-factory';
import { ErrorCode } from '../../src/enums/error-code';

describe('Model Mock Factory', () => {
  it('生成默认 Mock 对象并支持自定义覆盖', () => {
    const meta = createMockModelMetadata({ modelId: 'custom-model' });
    expect(meta.modelId).toBe('custom-model');
    expect(meta.maxContextTokens).toBe(64_000);

    const config = createMockProviderConfig({ providerId: 'custom-prov' });
    expect(config.providerId).toBe('custom-prov');
    expect(config.apiKey).toBe('mock-api-key');

    const usage = createMockUsage({ promptTokens: 300 });
    expect(usage.promptTokens).toBe(300);
    expect(usage.totalTokens).toBe(150);

    const err = createMockErrorPayload({ code: ErrorCode.MODEL_AUTH_FAILED });
    expect(err.code).toBe(10401);
  });
});
