import { describe, it, expect } from 'vitest';
import { jsonSchema } from 'ai';
import { z } from 'zod';
import { RobustJsonParser } from '../../src/parsers/robust-json.parser';
import { analyzeAndBuildZodExecutionSpec } from '../../src/utils/json-schema-validator';

describe('RobustJsonParser (UT-M07-PARSER-01 ~ PARSER-04)', () => {
  const parser = new RobustJsonParser();

  it('UT-M07-PARSER-01: 原生 JSON.parse 无损快路径 100% 保留字段值内部的 <think> 与 Markdown 代码块', () => {
    const payload = {
      note: '<think>keep me inside value</think>',
      snippet: '```json\n{"a":1}\n```',
      count: 3,
    };
    const raw = JSON.stringify(payload);
    const res = parser.parseJson(raw);

    expect(res.ok).toBe(true);
    expect(res.repaired).toBe(false);
    expect(res.stages).toEqual([]);
    expect(res.value).toEqual(payload);
    expect((res.value as any).note).toBe('<think>keep me inside value</think>');
    expect((res.value as any).snippet).toBe('```json\n{"a":1}\n```');
  });

  it('UT-M07-PARSER-02: 仅清理 JSON 实体外围的思考块与围栏，正确修复语法畸形与至多 3 层嵌套解包', () => {
    // 1. 含外层未闭合 <think>、前置中文、外层 ```json 围栏、尾部废话、内部含 <think> 字面量、尾逗号、Python True、单引号
    const dirty = [
      '<think>先分析用户意图...',
      '以下是为您生成的结果：',
      '```json',
      `{name: '张三', items: [1, 2,], flag: True, note: "<think>inside</think>"}`,
      '```',
      '如有需要请告诉我。<think>tail</think>',
    ].join('\n');

    const res1 = parser.parseJson(dirty, { expectType: 'object' });
    expect(res1.ok).toBe(true);
    expect(res1.repaired).toBe(true);
    expect(res1.value).toEqual({
      name: '张三',
      items: [1, 2],
      flag: true,
      note: '<think>inside</think>',
    });

    // 2. 双重 / 三重序列化字符串解包
    const nested2 = JSON.stringify(JSON.stringify({ q: 'abc' }));
    const resNested2 = parser.parseJson(nested2);
    expect(resNested2.ok).toBe(true);
    expect(resNested2.value).toEqual({ q: 'abc' });

    const nested3 = JSON.stringify(JSON.stringify(JSON.stringify({ q: 'deep3' })));
    const resNested3 = parser.parseJson(nested3);
    expect(resNested3.ok).toBe(true);
    expect(resNested3.value).toEqual({ q: 'deep3' });

    // 3. 超过 3 层解包上限与 expectType:'string' 时，保留原字符串不做过度解包
    const nested4 = JSON.stringify(JSON.stringify(JSON.stringify(JSON.stringify(JSON.stringify({ q: 'tooDeep' })))));
    const resNested4 = parser.parseJson(nested4);
    expect(resNested4.ok).toBe(true);
    expect(typeof resNested4.value).toBe('string');

    const strExpect = parser.parseJson(nested2, { expectType: 'string' });
    expect(strExpect.ok).toBe(true);
    expect(typeof strExpect.value).toBe('string');
  });

  it('UT-M07-PARSER-03: 保守 Schema 引导纠偏、防 JS 类型强转陷阱、禁止伪造必填项并保护 z.record()', async () => {
    const strictSchema = {
      type: 'object' as const,
      required: ['title', 'enabled', 'count'],
      additionalProperties: false,
      properties: {
        title: { type: 'string' as const },
        enabled: { type: 'boolean' as const },
        count: { type: 'integer' as const },
        ratio: { type: 'number' as const },
        tags: { type: 'array' as const, items: { type: 'string' as const } },
        zipCode: { type: 'string' as const },
        bigIdStr: { type: ['integer', 'string'] as const },
      },
    };

    // 安全纠偏: 'False' -> false, '42' -> 42, '-3.5' -> -3.5, 字符串化嵌套 array 解包, strict 剔除多余键
    const okRes = await parser.preValidateStructural(
      JSON.stringify({
        title: 'ok',
        enabled: 'False',
        count: '42',
        ratio: '-3.5',
        tags: '["a","b"]',
        extraUnknown: 'drop me',
      }),
      { jsonSchema: strictSchema as any },
    );
    expect(okRes.ok).toBe(true);
    expect(okRes.normalizedRawValue).toEqual({
      title: 'ok',
      enabled: false,
      count: 42,
      ratio: -3.5,
      tags: ['a', 'b'],
    });

    // 反陷阱 1: 禁止 Boolean('invalid_bool') 误转 true
    const badBool = await parser.preValidateStructural(
      { title: 'x', enabled: 'invalid_bool', count: 1 },
      { jsonSchema: strictSchema as any },
    );
    expect(badBool.ok).toBe(false);
    expect(badBool.normalizedRawValue).toMatchObject({ enabled: 'invalid_bool' });

    // 反陷阱 2: 禁止 Number('') === 0 误转，禁止前导零 '00123' 与超大安全整数损坏
    const badBlankNum = await parser.preValidateStructural(
      { title: 'x', enabled: true, count: '   ' },
      { jsonSchema: strictSchema as any },
    );
    expect(badBlankNum.ok).toBe(false);

    const leadingZero = await parser.preValidateStructural(
      { title: 'x', enabled: true, count: '00123' },
      { jsonSchema: strictSchema as any },
    );
    expect(leadingZero.ok).toBe(false);
    expect((leadingZero.normalizedRawValue as any).count).toBe('00123');

    const unsafeBigIntSchema = {
      type: 'object' as const,
      properties: { id: { type: 'integer' as const } },
      required: ['id'],
    };
    const bigIntCheck = await parser.preValidateStructural(
      { id: '900719925474099312' },
      { jsonSchema: unsafeBigIntSchema as any },
    );
    expect(bigIntCheck.ok).toBe(false);
    expect((bigIntCheck.normalizedRawValue as any).id).toBe('900719925474099312');

    // 反陷阱 3: 绝不伪造缺失必填字段
    const missingReq = await parser.preValidateStructural(
      { enabled: true },
      { jsonSchema: strictSchema as any },
    );
    expect(missingReq.ok).toBe(false);
    expect(missingReq.diagnostics.some((d) => d.path.includes('title') || d.path.includes('count'))).toBe(true);
    expect((missingReq.normalizedRawValue as any).title).toBeUndefined();

    // 保护 z.record() / 开放对象不被误删扩展键
    const recordZod = z.object({
      meta: z.record(z.string(), z.string()),
    });
    const recordRes = await parser.preValidateStructural(
      { meta: { env: 'prod', region: 'cn' } },
      { zodSpec: analyzeAndBuildZodExecutionSpec(recordZod) },
    );
    expect(recordRes.ok).toBe(true);
    expect(recordRes.normalizedRawValue).toEqual({ meta: { env: 'prod', region: 'cn' } });
  });

  it('UT-M07-PARSER-04: elements-wrapper 裸数组包装、环引用检测与超深层保护', async () => {
    const arrayEnvelope = {
      type: 'object' as const,
      properties: {
        elements: {
          type: 'array' as const,
          items: {
            type: 'object' as const,
            required: ['id'],
            properties: { id: { type: 'string' as const } },
          },
        },
      },
      required: ['elements'],
      additionalProperties: false,
    };

    const bareArrRes = await parser.preValidateStructural('[{"id":"row-1"}]', {
      wireProtocol: 'elements-wrapper',
      jsonSchema: arrayEnvelope as any,
    });
    expect(bareArrRes.ok).toBe(true);
    expect(bareArrRes.normalizedRawValue).toEqual({ elements: [{ id: 'row-1' }] });
    expect(bareArrRes.stages).toContain('wrap_elements');

    // 环引用保护
    const circular: any = { a: 1 };
    circular.self = circular;
    const circRes = await parser.preValidateStructural(circular);
    expect(circRes.ok).toBe(false);
    expect(circRes.diagnostics[0].code).toBe('unsafe_structure');

    // 超深嵌套保护 (> 16)
    let deep: any = { leaf: true };
    for (let i = 0; i < 20; i += 1) deep = { child: deep };
    const deepRes = await parser.preValidateStructural(deep);
    expect(deepRes.ok).toBe(false);
    expect(deepRes.diagnostics[0].code).toBe('unsafe_structure');

    // 边界分支覆盖：非字符串/空串/完全不可修复/自定义 validate 报错/$ref/nullable anyOf/数字布尔 1/0/yes/no
    expect(parser.parseJson(123).ok).toBe(false);
    expect(parser.parseJson('   ').ok).toBe(false);
    expect(parser.parseJson('totally broken {{{{ [[[').ok).toBe(false);
    expect((await parser.preValidateStructural('   ')).ok).toBe(false);

    const customSdkFail = jsonSchema(
      { type: 'object', properties: { x: { type: 'string' } } },
      {
        validate: () => ({
          success: false,
          error: new z.ZodError([{ code: 'custom', path: ['x'], message: 'custom validate fail' }]),
        }),
      },
    );
    const sdkFailRes = await parser.preValidateStructural({ x: 'a' }, { aiSdkSchema: customSdkFail });
    expect(sdkFailRes.ok).toBe(false);
    expect(sdkFailRes.diagnostics[0]).toMatchObject({ path: 'x', message: 'custom validate fail' });

    const refSchema = {
      type: 'object' as const,
      definitions: {
        Item: {
          type: 'object' as const,
          properties: {
            yesFlag: { anyOf: [{ type: 'boolean' as const }, { type: 'null' as const }] },
            numFlag: { type: 'boolean' as const },
            noFlag: { type: 'boolean' as const },
          },
        },
      },
      properties: {
        item: { $ref: '#/definitions/Item' },
      },
    };
    const coercedRef = await parser.preValidateStructural(
      { item: { yesFlag: 'yes', numFlag: 1, noFlag: 0 } },
      { jsonSchema: refSchema as any },
    );
    expect(coercedRef.ok).toBe(true);
    expect(coercedRef.normalizedRawValue).toEqual({
      item: { yesFlag: true, numFlag: true, noFlag: false },
    });

    // 外围含前置 { 且字符串内部嵌套 ```、转义引号，以及未闭合截断尾随 </think>
    const inlineFence = parser.parseJson('{"code":"hello \\"```ts\\\\nconst x=1;\\\\n```\\""}');
    expect(inlineFence.ok).toBe(true);
    const fencedWithEscaped = parser.parseJson('```json\n{"msg":"escaped \\"quote\\" and `tick`"}```');
    expect(fencedWithEscaped.ok).toBe(true);
    expect(fencedWithEscaped.value).toEqual({ msg: 'escaped "quote" and `tick`' });
    const truncatedThink = parser.parseJson('noise before {"k":"partial"</think>\n```');
    expect(truncatedThink.ok).toBe(true);
    expect(truncatedThink.value).toEqual({ k: 'partial' });

    // 嵌套字符串内含损坏/围栏 JSON（unwrapNestedJsonString 与 preValidateStructural coerceWithJsonSchema 双路径覆盖）
    const unwrappedDirect = parser.parseJson(JSON.stringify('```json\n{name: "demo", tags: ["a",]}\n```'));
    expect(unwrappedDirect.ok).toBe(true);
    expect(unwrappedDirect.value).toEqual({ name: 'demo', tags: ['a'] });

    const wrappedInnerStr = await parser.preValidateStructural(
      { payload: '```json\n{name: "demo", tags: ["a",]}\n```' },
      {
        jsonSchema: {
          type: 'object',
          properties: {
            payload: { type: 'object', properties: { name: { type: 'string' }, tags: { type: 'array' } } },
          },
        } as any,
      },
    );
    expect(wrappedInnerStr.ok).toBe(true);
    expect((wrappedInnerStr.normalizedRawValue as any).payload).toEqual({ name: 'demo', tags: ['a'] });

    // 无根 Schema 与 tuple 数组、additionalProperties 映射、未知/循环 $ref、inferExpectType 分支
    const plainDeep = await parser.preValidateStructural({
      nested: [{ a: 1 }, 'hello'],
    });
    expect(plainDeep.ok).toBe(true);

    const extraStripSchema = {
      type: 'object' as const,
      additionalProperties: false,
      properties: { keep: { type: 'number' as const } },
    };
    const strippedObj = await parser.preValidateStructural(
      { keep: '42', hallu: 'drop-me' },
      { jsonSchema: extraStripSchema as any },
    );
    expect(strippedObj.ok).toBe(true);
    expect(strippedObj.normalizedRawValue).toEqual({ keep: 42 });
    expect(strippedObj.stages).toContain('strip_extra_keys');

    const mapSchema = {
      type: 'object' as const,
      definitions: {
        Node: {
          type: 'object' as const,
          properties: {
            count: { type: 'number' as const },
            next: { $ref: '#/definitions/Node' },
          },
        },
      },
      properties: {
        tup: {
          type: 'array' as const,
          items: [{ type: 'number' as const }, { type: 'boolean' as const }],
          minItems: 2,
          maxItems: 2,
        },
        cyc: { $ref: '#/definitions/Node' },
      },
      additionalProperties: { type: 'number' as const },
    };
    const coercedComplex = await parser.preValidateStructural(
      { tup: ['12', 'true'], cyc: { count: '7' }, dynScore: '99' },
      { jsonSchema: mapSchema as any },
    );
    expect(coercedComplex.ok).toBe(true);
    expect((coercedComplex.normalizedRawValue as any).tup).toEqual([12, true]);
    expect((coercedComplex.normalizedRawValue as any).cyc).toEqual({ count: 7 });
    expect((coercedComplex.normalizedRawValue as any).dynScore).toBe(99);

    expect(
      (await parser.preValidateStructural('"hello"', { jsonSchema: { type: 'string' } as any })).normalizedRawValue,
    ).toBe('hello');
    expect(
      (
        await parser.preValidateStructural('{"a":1}', {
          jsonSchema: { type: 'object', properties: { a: { type: 'number' } } } as any,
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await parser.preValidateStructural('[{"a":"1"}]', {
          jsonSchema: { type: 'array', items: { type: 'object' } } as any,
        })
      ).ok,
    ).toBe(true);
    const badElems = await parser.preValidateStructural('{"wrong":[1]}', {
      wireProtocol: 'elements-wrapper',
      jsonSchema: arrayEnvelope as any,
    });
    expect(badElems.ok).toBe(false);

    // 截断 JSON 字符串值内部含 <think>literal</think> 不得被兜底正则误删（包括缺失尾部括号或未闭合字符串）
    const truncatedLiteralThink = parser.parseJson('prefix {"note":"keep <think>literal</think> suffix","n":1');
    expect(truncatedLiteralThink.ok).toBe(true);
    expect(truncatedLiteralThink.value).toEqual({
      note: 'keep <think>literal</think> suffix',
      n: 1,
    });

    const truncatedMidThinkStr = parser.parseJson('prose {"msg":"partial <think>keep me');
    expect(truncatedMidThinkStr.ok).toBe(true);
    expect((truncatedMidThinkStr.value as any).msg).toContain('<think>keep me');

    // 未闭合字符串恰好以 </think> 结尾，Step-3 尾部 think 状态机清理必须保留内部文本不得截取破坏
    const truncatedAtCloseThink = parser.parseJson('{"note":"keep <think>literal</think>');
    expect(truncatedAtCloseThink.ok).toBe(true);
    expect(truncatedAtCloseThink.value).toEqual({
      note: 'keep <think>literal</think>',
    });

    // 而真正位于字符串外部的尾部独立 <think>...</think> 仍被正确剥离
    const validOuterTrailingThink = parser.parseJson('{"a":1}\n<think>outer meta</think>');
    expect(validOuterTrailingThink.ok).toBe(true);
    expect(validOuterTrailingThink.value).toEqual({ a: 1 });

    // Fence without closing fence & trailing noise trimming
    const unclosedFence = parser.parseJson('```json\n{"a":1, "b":2}');
    expect(unclosedFence.ok).toBe(true);
    expect(unclosedFence.value).toEqual({ a: 1, b: 2 });

    const objWithTrailingNoise = parser.parseJson('{"a":1} some trailing extra text');
    expect(objWithTrailingNoise.ok).toBe(true);
    expect(objWithTrailingNoise.value).toEqual({ a: 1 });

    const unquotedBackticks = parser.parseJson('{"a": 1 ``` trailing');
    expect(unquotedBackticks.ok).toBe(true);
    expect(unquotedBackticks.value).toEqual({ a: 1 });

    // unwrapNestedJsonString with primitive number/boolean and with invalid JSON inside string
    const primitiveUnwrap = (parser as any).unwrapNestedJsonString('"123"', 'any', 3, []);
    expect(primitiveUnwrap.didUnwrap).toBe(false);

    // Circular $ref and invalid JSON pointers in schema
    const circularSchema: any = {
      $defs: {
        node: { $ref: '#/$defs/node' },
        prim: 42,
        nullVal: null,
      },
      $ref: '#/$defs/node',
    };
    expect((parser as any).resolveSchemaNode(circularSchema, circularSchema)).toBeUndefined();

    // Pointer not starting with #/
    expect((parser as any).lookupJsonPointer(circularSchema, 'http://invalid')).toBeUndefined();
    // Pointer to non-object
    expect((parser as any).lookupJsonPointer(circularSchema, '#/$defs/nullVal/child')).toBeUndefined();
    // Pointer to primitive
    expect((parser as any).lookupJsonPointer(circularSchema, '#/$defs/prim')).toBeUndefined();

    // getSchemaTypes branches
    expect((parser as any).getSchemaTypes({ type: ['string', 'number'] })).toEqual(['string', 'number']);
    expect((parser as any).getSchemaTypes({ items: { type: 'string' } } as any)).toEqual(['array']);
    expect((parser as any).getSchemaTypes({})).toEqual([]);
  });
});
