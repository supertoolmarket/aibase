import { describe, it, expectTypeOf } from 'vitest';
import { AiErrorPayload } from '../../src/exceptions/error-payload';
import { ErrorCode } from '../../src/enums/error-code';

describe('TC-CORE-ERR-01 (Typecheck): AiErrorPayload 静态类型与只读约束', () => {
  it('验证 AiErrorPayload 结构约束与泛型推断', () => {
    type TestData = { isRetryable: boolean; retryAfterMs: number };
    type Payload = AiErrorPayload<TestData>;

    expectTypeOf<Payload>().toMatchTypeOf<{
      readonly code: number | ErrorCode;
      readonly message: string;
      readonly data?: TestData;
    }>();

    // code 与 message 必须存在
    expectTypeOf<Payload['code']>().toEqualTypeOf<number | ErrorCode>();
    expectTypeOf<Payload['message']>().toEqualTypeOf<string>();
  });
});
