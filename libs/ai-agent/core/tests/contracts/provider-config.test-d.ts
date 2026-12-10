import { describe, it, expectTypeOf } from 'vitest';
import { ModelProviderConfig } from '../../src/types/provider-config';
import { ModelProviderType } from '../../src/types/model-capabilities';

describe('TC-CORE-PROV-01 (Typecheck): ModelProviderConfig 静态类型', () => {
  it('验证 ModelProviderConfig 必须包含 providerId 与 apiKey 等必填字段', () => {
    expectTypeOf<ModelProviderConfig>().toMatchTypeOf<{
      readonly providerId: string;
      readonly provider: ModelProviderType;
      readonly apiKey: string;
      readonly baseURL?: string;
      readonly defaultModelId?: string;
      readonly organization?: string;
      readonly headers?: Record<string, string>;
      readonly timeoutMs?: number;
    }>();

    // 必填项断言
    expectTypeOf<ModelProviderConfig['providerId']>().toEqualTypeOf<string>();
    expectTypeOf<ModelProviderConfig['apiKey']>().toEqualTypeOf<string>();
  });
});
