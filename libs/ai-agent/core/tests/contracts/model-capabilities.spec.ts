import { describe, it, expect } from 'vitest';
import { ModelCapabilityMetadata } from '../../src/types/model-capabilities';
import { createMockModelMetadata } from '../../src/mock/model-mock-factory';

describe('TC-CORE-CAP-01: ModelCapabilityMetadata 运行时契约', () => {
  it('正确构造并断言模型能力全属性', () => {
    const meta: ModelCapabilityMetadata = createMockModelMetadata({
      modelId: 'deepseek-reasoner',
      providerId: 'deepseek-official',
      provider: 'deepseek',
      upstreamModelId: 'deepseek-reasoner',
      displayName: 'DeepSeek-R1 深度思考',
      supportsVision: false,
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      isReasoningModel: true,
      maxContextTokens: 64_000,
      maxOutputTokens: 8_192,
      defaultTemperature: 1.0,
    });

    expect(meta.modelId).toBe('deepseek-reasoner');
    expect(meta.providerId).toBe('deepseek-official');
    expect(meta.provider).toBe('deepseek');
    expect(meta.upstreamModelId).toBe('deepseek-reasoner');
    expect(meta.displayName).toBe('DeepSeek-R1 深度思考');
    expect(meta.supportsVision).toBe(false);
    expect(meta.supportsToolCalling).toBe(true);
    expect(meta.supportsStructuredOutput).toBe(true);
    expect(meta.isReasoningModel).toBe(true);
    expect(meta.maxContextTokens).toBe(64_000);
    expect(meta.maxOutputTokens).toBe(8_192);
    expect(meta.defaultTemperature).toBe(1.0);
  });
});
