import { describe, it, expectTypeOf } from 'vitest';
import { ModelCapabilityMetadata, ModelProviderType } from '../../src/types/model-capabilities';

describe('TC-CORE-CAP-01 (Typecheck): ModelCapabilityMetadata 静态类型', () => {
  it('验证 ModelCapabilityMetadata 属性只读约束', () => {
    expectTypeOf<ModelCapabilityMetadata>().toMatchTypeOf<{
      readonly modelId: string;
      readonly providerId: string;
      readonly provider: ModelProviderType;
      readonly upstreamModelId?: string;
      readonly displayName: string;
      readonly supportsVision: boolean;
      readonly supportsToolCalling: boolean;
      readonly supportsStructuredOutput: boolean;
      readonly isReasoningModel: boolean;
      readonly maxContextTokens: number;
      readonly maxOutputTokens: number;
      readonly defaultTemperature?: number;
    }>();
  });
});
