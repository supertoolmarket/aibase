import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { jsonSchema } from 'ai';
import { z } from 'zod';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';
import { normalizeToolsForAiSdk } from '../../src/controllers/ai-agent-gateway.controller';
import {
  analyzeAndBuildZodExecutionSpec,
  compileStrictJsonSchema,
  formatAjvErrors,
  getSinglePassAdapter,
  getStrictSchemaCacheStats,
  inspectZodSchemaFeatures,
  isDeepEqualJson,
  SinglePassZodAdapter,
  stableCanonicalJson,
  stripZodTransforms,
  upgradeAiSdkSchemaWithValidator,
  validateWithCompiledJsonSchema,
  wrapToolSchemaWithSinglePassAdapter,
} from '../../src/utils/json-schema-validator';

describe('Schema Validator & SinglePassZodAdapter (UT-M07-SCHEMA-01 ~ SCHEMA-03)', () => {
  it('UT-M07-SCHEMA-01: normalizeToolsForAiSdk 为无 .validate 客户端 Schema 注入 strict Ajv 并拒绝未知关键字', () => {
    const normalized = normalizeToolsForAiSdk({
      plain_tool: {
        description: 'plain client tool',
        parameters: {
          type: 'object',
          required: ['city', 'email'],
          properties: {
            city: { type: 'string', minLength: 2 },
            email: { type: 'string', format: 'email' },
          },
          additionalProperties: false,
        },
      },
      wrapped_no_validate: {
        description: 'wrapped without validate',
        parameters: jsonSchema({
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'integer' } },
        }),
      },
    });

    expect(normalized?.plain_tool?.parameters?.[Symbol.for('vercel.ai.schema')]).toBe(true);
    expect(typeof normalized?.plain_tool?.parameters?.validate).toBe('function');
    expect(typeof normalized?.wrapped_no_validate?.parameters?.validate).toBe('function');

    expect(
      normalized!.plain_tool.parameters.validate({ city: 'A', email: 'bad' }).success,
    ).toBe(false);
    expect(
      normalized!.plain_tool.parameters.validate({ city: 'Shanghai', email: 'a@b.com' }).success,
    ).toBe(true);
    expect(
      normalized!.wrapped_no_validate.parameters.validate({ id: '20' }).success,
    ).toBe(false);

    // 未知关键字与无效 $ref 必须拒绝放行
    expect(() =>
      normalizeToolsForAiSdk({
        bad_kw: {
          parameters: {
            type: 'object',
            properties: { a: { type: 'string', customMagicKeyword: 123 } },
          },
        },
      }),
    ).toThrow(BusinessException);

    try {
      normalizeToolsForAiSdk({
        bad_ref: {
          parameters: { $ref: '#/definitions/missing' },
        },
      });
      expect.unreachable('Should throw for missing $ref');
    } catch (err: any) {
      expect(err).toBeInstanceOf(BusinessException);
      expect(err.code).toBe(ErrorCode.AI_PROTOCOL_VIOLATION);
    }
  });

  it('UT-M07-SCHEMA-02: z.preprocess() 未配 wireSchema 拒绝放行，配显式 wireSchema 后严格单次预处理', async () => {
    const preprocessSpy = vi.fn();
    const preprocessSchema = z.preprocess((val) => {
      preprocessSpy();
      return typeof val === 'string' ? JSON.parse(val) : val;
    }, z.object({ id: z.number() }));

    expect(() => analyzeAndBuildZodExecutionSpec(preprocessSchema)).toThrow(BusinessException);
    try {
      analyzeAndBuildZodExecutionSpec(preprocessSchema);
    } catch (err: any) {
      expect(err.code).toBe(ErrorCode.AI_PROTOCOL_VIOLATION);
    }
    expect(preprocessSpy).toHaveBeenCalledTimes(0);

    const spec = analyzeAndBuildZodExecutionSpec(preprocessSchema, z.string());
    expect(spec.mode).toBe('explicit-wire-preprocess');
    const driverOk = await spec.driverSchema.safeParseAsync('{"id":42}');
    expect(driverOk.success).toBe(true);
    expect(preprocessSpy).toHaveBeenCalledTimes(0);

    const finalRes = await spec.userSchema.safeParseAsync('{"id":42}');
    expect(finalRes.success).toBe(true);
    if (finalRes.success) {
      expect(finalRes.data).toEqual({ id: 42 });
    }
    expect(preprocessSpy).toHaveBeenCalledTimes(1);
  });

  it('UT-M07-SCHEMA-03: stripZodTransforms 保留 .refine() 并 Zero-Transform；SinglePassZodAdapter 严守同步契约与跨 call 隔离', async () => {
    // 1. stripZodTransforms 保留前置 .refine() 且跳过外围 .transform()；同时包裹含转换子树的 post-refine 延后到 userSchema
    const fieldTransformSpy = vi.fn();
    const leaveSchema = z
      .object({
        start: z.number(),
        end: z.number(),
        tag: z.string(),
      })
      .refine((v) => v.end >= v.start, { message: 'end must be >= start' })
      .transform((v) => {
        fieldTransformSpy();
        return { ...v, tag: v.tag.trim() };
      });

    const stripped = stripZodTransforms(leaveSchema);
    const strippedCheck = await stripped.safeParseAsync({ start: 10, end: 5, tag: ' a ' });
    expect(strippedCheck.success).toBe(false);
    expect(fieldTransformSpy).toHaveBeenCalledTimes(0);

    // 2. SinglePassZodAdapter 同步 validate、One-Shot Handoff、跨 toolCallId 隔离与异步 safety
    const transformSpy = vi.fn();
    const postRefineSchema = z
      .object({
        raw: z.string().min(1),
      })
      .transform((v) => {
        transformSpy();
        return { raw: v.raw, uid: randomUUID() };
      })
      .refine((v) => v.raw !== 'forbidden', { message: 'cannot be forbidden' });

    const spec = analyzeAndBuildZodExecutionSpec(postRefineSchema);
    expect(spec.mode).toBe('post-transform-effect');
    const adapter = new SinglePassZodAdapter(spec);

    // 预检 call_A（post-refine 失败不写槽）
    const failPre = await adapter.preValidateForRepair('call_A', { raw: 'forbidden' });
    expect(failPre.ok).toBe(false);
    expect(transformSpy).toHaveBeenCalledTimes(1);

    // 预检 call_A 成功并提交一次性交接槽
    const okPre = await adapter.preValidateForRepair('call_A', { raw: 'x' });
    expect(okPre.ok).toBe(true);
    if (!okPre.ok) throw new Error('expected okPre');
    adapter.commitPendingHandoff('call_A', okPre.canonicalKey, okPre.settledResult);

    // 紧接着同步调用 sdkSchema.validate：严守同步返回且消耗交接槽 (0 额外 transform)
    const countBeforeSync = transformSpy.mock.calls.length;
    const syncRes = adapter.sdkSchema.validate!({ raw: 'x' });
    expect(syncRes instanceof Promise).toBe(false);
    expect(syncRes.success).toBe(true);
    expect(transformSpy.mock.calls.length).toBe(countBeforeSync);

    // 再次用不同 call_1 / call_2 + 相同参数 { raw: 'same' }：各独立执行 1 次转换且 UUID 不同
    const beforeMulti = transformSpy.mock.calls.length;
    const p1 = await adapter.preValidateForRepair('call_1', { raw: 'same' });
    expect(p1.ok).toBe(true);
    if (!p1.ok) throw new Error('p1');
    adapter.commitPendingHandoff('call_1', p1.canonicalKey, p1.settledResult);
    const v1 = adapter.sdkSchema.validate!({ raw: 'same' });

    const p2 = await adapter.preValidateForRepair('call_2', { raw: 'same' });
    expect(p2.ok).toBe(true);
    if (!p2.ok) throw new Error('p2');
    adapter.commitPendingHandoff('call_2', p2.canonicalKey, p2.settledResult);
    const v2 = adapter.sdkSchema.validate!({ raw: 'same' });

    expect(v1.success && v2.success).toBe(true);
    if (v1.success && v2.success) {
      expect((v1.value as any).uid).not.toBe((v2.value as any).uid);
    }
    expect(transformSpy.mock.calls.length - beforeMulti).toBe(2);

    // 若包含异步 .refine() 触发同步 safeParse 报错，sdkSchema.validate 必须同步返回 { success: false } 而非返回 Promise
    const asyncSchema = z
      .object({ a: z.string() })
      .transform((v) => v)
      .refine(async () => true);
    const asyncAdapter = new SinglePassZodAdapter(analyzeAndBuildZodExecutionSpec(asyncSchema));
    const syncErr = asyncAdapter.sdkSchema.validate!({ a: 'hi' });
    expect(syncErr instanceof Promise).toBe(false);
    expect(syncErr.success).toBe(false);

    // 3. 覆盖 Zod 全容器剥壳与 feature 扫描 (array, optional, nullable, default, union, discriminatedUnion, intersection, tuple, record, map, set, pipeline)
    const nestedTransformSpy = vi.fn();
    const tStr = z.string().transform((s) => {
      nestedTransformSpy();
      return s.trim();
    });
    const complexZod = z.object({
      arr: z.array(tStr).min(1).max(5),
      opt: tStr.optional(),
      nil: tStr.nullable(),
      def: tStr.default('x'),
      uni: z.union([z.string(), tStr]),
      inter: z.intersection(z.object({ a: z.string() }), z.object({ b: z.number() })),
      tup: z.tuple([tStr, z.number()]),
      rec: z.record(z.string(), tStr),
      ro: z.object({ k: z.string() }).readonly(),
      disc: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('a'), val: tStr }),
        z.object({ kind: z.literal('b'), count: z.number() }),
      ]),
      map: z.map(z.string(), z.number()),
      set: z.set(z.string()),
    });
    const strippedComplex = stripZodTransforms(complexZod);
    const complexCheck = await strippedComplex.safeParseAsync({
      arr: [' hi '],
      opt: undefined,
      nil: null,
      uni: 'ok',
      inter: { a: '1', b: 2 },
      tup: [' t ', 1],
      rec: { p: ' v ' },
      ro: { k: 'x' },
      disc: { kind: 'a', val: ' d ' },
      map: new Map(),
      set: new Set(),
    });
    expect(complexCheck.success).toBe(true);
    expect(nestedTransformSpy).toHaveBeenCalledTimes(0);

    // ZodPipeline 带前置 transform 归为 post-transform-effect
    const pipedSchema = z.string().transform((s) => s.length).pipe(z.number().min(2));
    expect(analyzeAndBuildZodExecutionSpec(pipedSchema).mode).toBe('post-transform-effect');

    // z.preprocess 搭配 raw JSONSchema wireSchema 与非法带转换的 wireSchema
    const rawPreSpec = analyzeAndBuildZodExecutionSpec(
      z.preprocess((v) => JSON.parse(String(v)), z.object({ a: z.number() })),
      { type: 'string' },
    );
    expect(rawPreSpec.mode).toBe('explicit-wire-preprocess');
    expect(() =>
      analyzeAndBuildZodExecutionSpec(
        z.preprocess((v) => v, z.object({ a: z.number() })),
        z.string().transform((s) => s),
      ),
    ).toThrow(BusinessException);

    // 4. stableCanonicalJson 与 isDeepEqualJson 边界类型（Date / BigInt / 环引用 / undefined / 类型不一致）
    const d1 = new Date('2026-01-01T00:00:00Z');
    const d2 = new Date('2026-01-01T00:00:00Z');
    const circ: any = { id: 1 };
    circ.self = circ;
    expect(stableCanonicalJson({ u: undefined, bi: BigInt(123), d: d1, circ })).toContain('"123"');
    expect(isDeepEqualJson(d1, d2)).toBe(true);
    expect(isDeepEqualJson([1, { a: 1, b: undefined }], [1, { a: 1 }])).toBe(true);
    expect(isDeepEqualJson([1], { 0: 1 })).toBe(false);
    expect(isDeepEqualJson([1], [1, 2])).toBe(false);
    expect(isDeepEqualJson([1, 2], [1, 3])).toBe(false);
    expect(isDeepEqualJson({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(isDeepEqualJson({ a: 1 }, { b: 1 })).toBe(false);
    expect(isDeepEqualJson(d1, 'not-a-date')).toBe(false);
    expect(upgradeAiSdkSchemaWithValidator(null)).toBeNull();
    expect(stableCanonicalJson(Symbol('sym'))).toContain('Symbol');
    expect(stableCanonicalJson(new Date('invalid-date'))).toContain('null');

    let deepObj: any = { v: 1 };
    let deepObj2: any = { v: 1 };
    for (let i = 0; i < 36; i += 1) {
      deepObj = { next: deepObj };
      deepObj2 = { next: deepObj2 };
    }
    expect(stableCanonicalJson(deepObj)).toContain('[MaxDepth]');
    expect(isDeepEqualJson(deepObj, deepObj2)).toBe(false);

    // 5. compileStrictJsonSchema LRU 淘汰 (>512)、非法入参、additionalProperties 错误诊断、formatAjvErrors(null)
    expect(() => compileStrictJsonSchema([] as any)).toThrow(BusinessException);
    expect(formatAjvErrors(null)).toEqual([]);
    for (let i = 0; i < 520; i += 1) {
      compileStrictJsonSchema({
        type: 'object',
        properties: { [`k_${i}`]: { type: 'string' } },
      });
    }
    const extraValidator = compileStrictJsonSchema({
      type: 'object',
      additionalProperties: false,
      properties: { only: { type: 'string' } },
    });
    const extraCheck = validateWithCompiledJsonSchema(extraValidator, { only: 'ok', extra: 1 });
    expect(extraCheck.success).toBe(false);
    if (!extraCheck.success) {
      expect(extraCheck.diagnostics[0].path).toBe('extra');
    }

    // 6. inspectZodSchemaFeatures & stripZodTransforms 覆盖 Map/Set/Branded/strict/passthrough/catchall/Pipeline/Tuple.rest
    const brandedTrans = z
      .object({
        strictObj: z.object({ x: tStr }).strict().describe('strict desc'),
        catchObj: z.object({ a: z.string() }).catchall(tStr).passthrough(),
        mapT: z.map(z.string(), tStr),
        setT: z.set(tStr),
        brandT: tStr.brand<'Tag'>(),
        tupRest: z.tuple([z.string()]).rest(tStr),
        pipePure: z.string().pipe(tStr),
        preInner: z.preprocess((v) => v, z.string()),
      })
      .describe('root desc');
    const feat = inspectZodSchemaFeatures(brandedTrans);
    expect(feat.hasPreprocess).toBe(true);
    expect(feat.hasTransform).toBe(true);

    const noPre = z.object({
      strictObj: z.object({ x: tStr }).strict().describe('strict desc'),
      catchObj: z.object({ a: z.string() }).catchall(tStr),
      mapT: z.map(z.string(), tStr),
      setT: z.set(tStr),
      brandT: tStr.brand<'Tag'>(),
      tupRest: z.tuple([z.string()]).rest(tStr),
      pipePure: z.string().pipe(tStr),
    });
    const strippedMore = stripZodTransforms(noPre);
    const beforeStripMore = nestedTransformSpy.mock.calls.length;
    const checkMore = strippedMore.safeParse({
      strictObj: { x: ' a ' },
      catchObj: { a: '1', dyn: ' b ' },
      mapT: new Map([['k', ' v ']]),
      setT: new Set([' s ']),
      brandT: ' br ',
      tupRest: ['head', ' r1 '],
      pipePure: ' pp ',
    });
    expect(checkMore.success).toBe(true);
    expect(nestedTransformSpy.mock.calls.length).toBe(beforeStripMore);

    // 7. analyzeAndBuildZodExecutionSpec 非法入参 + z.preprocess 搭配纯 Zod wireSchema + wrapToolSchemaWithSinglePassAdapter + 单槽 commitPendingHandoff 不匹配消费
    expect(() => analyzeAndBuildZodExecutionSpec({} as any)).toThrow(BusinessException);
    const zodWireSpec = analyzeAndBuildZodExecutionSpec(
      z.preprocess((v) => JSON.parse(String(v)), z.object({ id: z.number() })),
      z.string(),
    );
    expect(zodWireSpec.mode).toBe('explicit-wire-preprocess');
    const wrappedSdk = wrapToolSchemaWithSinglePassAdapter(z.object({ n: z.number() }));
    expect(getSinglePassAdapter(wrappedSdk)).toBeDefined();
    expect(getSinglePassAdapter(null)).toBeUndefined();
    const adp = getSinglePassAdapter(wrappedSdk)!;
    adp.commitPendingHandoff('tc-mismatch', { n: 1 }, { success: true, value: { n: 1 } });
    // 不匹配 key 提交时应清空槽并走 Ajv 校验失败
    expect(adp.sdkSchema.validate!({ n: 'bad' }).success).toBe(false);

    // 不同 toolCallId 进入 preValidateForRepair 自动清扫旧残留槽 + 同步 validate failing 分支
    adp.commitPendingHandoff('tc-old', { n: 1 }, { success: true, value: { n: 1 } });
    const preNewId = await adp.preValidateForRepair('tc-new', { n: 2 });
    expect(preNewId.ok).toBe(true);
    adp.clearPendingHandoff('tc-other');
    adp.clearPendingHandoff();

    const syncFailAdp = new SinglePassZodAdapter(
      analyzeAndBuildZodExecutionSpec(
        z
          .object({ x: z.number() })
          .transform((v) => v)
          .refine((v) => v.x > 10, 'must > 10'),
      ),
    );
    expect(syncFailAdp.sdkSchema.validate!({ x: 3 }).success).toBe(false);

    const throwingAsyncAdp = new SinglePassZodAdapter(
      analyzeAndBuildZodExecutionSpec(
        z
          .object({ x: z.string() })
          .transform(() => {
            throw new Error('sync crash inside transform');
          }),
      ),
    );
    const errPre = await throwingAsyncAdp.preValidateForRepair('tc-err', { x: 'hi' });
    expect(errPre.ok).toBe(false);

    // 已含 validate 的 AI SDK Schema 原样返回
    const alreadyValidated = jsonSchema(
      { type: 'object', properties: { id: { type: 'string' } } },
      { validate: (v: any) => ({ success: true, value: v }) },
    );
    expect(upgradeAiSdkSchemaWithValidator(alreadyValidated)).toBe(alreadyValidated);

    // 8. stripZodTransforms 纯净复杂结构零拷贝原样返回 + 双重链式 post-transform refine 剥离
    const pureComplex = z.object({
      opt: z.string().optional(),
      arr: z.array(z.number()),
      uni: z.union([z.string(), z.number()]),
      disc: z.discriminatedUnion('k', [z.object({ k: z.literal('a') }), z.object({ k: z.literal('b') })]),
      inter: z.intersection(z.object({ a: z.string() }), z.object({ b: z.string() })),
      rec: z.record(z.string(), z.number()),
      tup: z.tuple([z.string(), z.number()]),
      map: z.map(z.string(), z.number()),
      set: z.set(z.string()),
      pipe: z.string().pipe(z.string()),
    });
    expect(stripZodTransforms(pureComplex)).toBe(pureComplex);
    expect(stripZodTransforms(null as any)).toBeNull();
    expect(stripZodTransforms({} as any)).toEqual({});

    const doublePostRefine = z
      .object({ raw: z.string() })
      .transform((v) => ({ raw: v.raw, len: v.raw.length }))
      .refine((v) => v.len > 1)
      .refine((v) => v.raw !== 'x');
    const strippedDouble = stripZodTransforms(doublePostRefine);
    expect(strippedDouble.safeParse({ raw: 'a' }).success).toBe(true);
    expect(stripZodTransforms(pipedSchema).safeParse('hi').success).toBe(true);

    // 9. Codex 审查回归用例：
    // (a) $async: true JSON Schema 在编译期被拒绝，且 validateWithCompiledJsonSchema 防御 Promise 返回值
    expect(() =>
      compileStrictJsonSchema({
        $async: true,
        type: 'object',
        properties: { a: { type: 'string' } },
      } as any),
    ).toThrow(BusinessException);

    const asyncMockValidator = Object.assign(() => Promise.resolve(true), {
      errors: null,
    }) as any;
    const asyncGuardRes = validateWithCompiledJsonSchema(asyncMockValidator, { a: 'x' });
    expect(asyncGuardRes.success).toBe(false);
    if (!asyncGuardRes.success) {
      expect(asyncGuardRes.diagnostics[0].code).toBe('async_schema');
    }

    // (b) catchall 中的 transform / preprocess 必须被 inspectZodSchemaFeatures 检出；z.lazy 显式拒绝
    const catchallTransformSchema = z.object({ id: z.string() }).catchall(
      z.string().transform((v) => v.trim()),
    );
    const catchallSpec = analyzeAndBuildZodExecutionSpec(catchallTransformSchema);
    expect(catchallSpec.mode).toBe('stripped-transform');
    expect(catchallSpec.features.hasTransform).toBe(true);

    const catchallPreprocessSchema = z.object({ id: z.string() }).catchall(
      z.preprocess((v) => String(v), z.string()),
    );
    expect(() => analyzeAndBuildZodExecutionSpec(catchallPreprocessSchema)).toThrow(BusinessException);

    const lazySchema = z.lazy(() => z.object({ id: z.string() }));
    expect(() => inspectZodSchemaFeatures(lazySchema)).toThrow(BusinessException);
    expect(() => stripZodTransforms(lazySchema)).toThrow(BusinessException);

    // (c) 依赖子字段转换结果的对象级 refine 延后至 userSchema，不在 driverSchema 上误拒原始线值
    const dateTransformSpy = vi.fn();
    const datePostRefineObj = z
      .object({
        when: z.string().transform((s) => {
          dateTransformSpy();
          return new Date(s);
        }),
      })
      .refine((v) => v.when instanceof Date && !Number.isNaN(v.when.getTime()) && v.when.getUTCFullYear() >= 2025, {
        message: 'year must be >= 2025',
      });
    const dateSpec = analyzeAndBuildZodExecutionSpec(datePostRefineObj as z.ZodType<any>);
    expect(dateSpec.mode).toBe('post-transform-effect');
    expect(dateSpec.driverSchema.safeParse({ when: '2026-05-01T00:00:00Z' }).success).toBe(true);
    expect(dateTransformSpy).toHaveBeenCalledTimes(0);
    const dateAdapter = new SinglePassZodAdapter(dateSpec);
    const datePreBad = await dateAdapter.preValidateForRepair('date-1', { when: '2020-01-01T00:00:00Z' });
    expect(datePreBad.ok).toBe(false);
    const datePreGood = await dateAdapter.preValidateForRepair('date-2', { when: '2026-05-01T00:00:00Z' });
    expect(datePreGood.ok).toBe(true);
    if (datePreGood.ok) {
      expect(datePreGood.value.when).toBeInstanceOf(Date);
    }

    // (d) LRU 淘汰时同步释放 strictAjv 内部 _cache，防止 Schema 持续注册内存泄漏
    for (let i = 0; i < 530; i += 1) {
      compileStrictJsonSchema({
        $id: `https://example.com/lru-evict-${i}.json`,
        type: 'object',
        properties: { [`f_${i}`]: { type: 'string' } },
      });
    }
    const cacheStats = getStrictSchemaCacheStats();
    expect(cacheStats.cacheEntries).toBeLessThanOrEqual(512);
    expect(cacheStats.ajvInternalCacheSize).toBeLessThanOrEqual(515);

    // 10. Codex 二轮审查回归用例：
    // (a) 复用共享 Zod 子 Schema DAG 时二次访问不能漏判 post-transform refine
    const sharedLeaf = z.string().transform((v) => Number(v));
    const sharedDagSchema = z.object({
      a: sharedLeaf,
      b: sharedLeaf.refine((n) => n > 0, 'b must be positive'),
    });
    const dagSpec = analyzeAndBuildZodExecutionSpec(sharedDagSchema as z.ZodType<any>);
    expect(dagSpec.features.hasTransform).toBe(true);
    expect(dagSpec.features.hasPostTransformEffect).toBe(true);
    expect(dagSpec.mode).toBe('post-transform-effect');

    // (b) 连续编译失败的非法 Schema 与重名冲突 Schema 不得泄露到 Ajv 内部缓存，且不得误删已有健康 $id
    const healthySharedSchema = {
      $id: 'https://example.com/healthy-shared-id.json',
      type: 'object',
      properties: { ok: { type: 'boolean' } },
    };
    compileStrictJsonSchema(healthySharedSchema as any);
    const baselineStats = getStrictSchemaCacheStats();

    for (let i = 0; i < 60; i += 1) {
      expect(() =>
        compileStrictJsonSchema({
          $id: `https://example.com/invalid-leak-${i}.json`,
          type: 'object',
          [`xBadKw${i}`]: true,
        } as any),
      ).toThrow(BusinessException);
    }
    // 尝试用同名 $id 编译一个非法 Schema，必须报错且不得删除已有健康 $id
    expect(() =>
      compileStrictJsonSchema({
        $id: 'https://example.com/healthy-shared-id.json',
        type: 'object',
        xInvalidProp: true,
      } as any),
    ).toThrow(BusinessException);

    // 非法带 $id Schema 编译失败后，修正同一 $id 的合法定义必须可重试编译成功（证明 refs 未残留冲突）
    expect(() =>
      compileStrictJsonSchema({
        $id: 'https://example.com/invalid-leak-0.json',
        type: 'object',
        properties: { recovered: { type: 'boolean' } },
      }),
    ).not.toThrow();

    const afterRetryStats = getStrictSchemaCacheStats();
    // 上方仅新增编译成功了 1 条 healthySharedSchema 修正版（invalid-leak-0.json），其余 59 条非法定义均不得残留在 _cache 或 refs 中
    expect(afterRetryStats.ajvInternalCacheSize).toBeLessThanOrEqual(baselineStats.ajvInternalCacheSize + 1);
    expect(afterRetryStats.ajvInternalRefsSize).toBeLessThanOrEqual(baselineStats.ajvInternalRefsSize + 1);
    expect(() =>
      compileStrictJsonSchema({
        type: 'object',
        properties: {
          refCheck: { $ref: 'https://example.com/healthy-shared-id.json' },
        },
      }),
    ).not.toThrow();
  });
});
