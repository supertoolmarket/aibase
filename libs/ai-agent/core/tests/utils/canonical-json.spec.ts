import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { stableJsonSerialize } from '../../src/utils/canonical-json';

describe('canonical-json (CJ-01 ~ CJ-03)', () => {
  it('CJ-01: stableJsonSerialize 递归字典序与等价参数哈希一致性', () => {
    const obj1 = { b: 2, a: { d: 4, c: 3 } };
    const obj2 = { a: { c: 3, d: 4 }, b: 2 };

    const str1 = stableJsonSerialize(obj1);
    const str2 = stableJsonSerialize(obj2);

    expect(str1).toBe('{"a":{"c":3,"d":4},"b":2}');
    expect(str2).toBe('{"a":{"c":3,"d":4},"b":2}');

    const hash1 = createHash('md5').update(str1).digest('hex');
    const hash2 = createHash('md5').update(str2).digest('hex');
    expect(hash1).toBe(hash2);
  });

  it('CJ-02: 数组顺序保持与内部对象键排序', () => {
    const list = [{ y: 1, x: 2 }, { b: 3, a: 4 }];
    const serialized = stableJsonSerialize(list);
    expect(serialized).toBe('[{"x":2,"y":1},{"a":4,"b":3}]');
  });

  it('CJ-03: WeakSet 环引用安全检测，抛出 TypeError', () => {
    const obj: any = {};
    obj.self = obj;

    expect(() => stableJsonSerialize(obj)).toThrow(TypeError);
    expect(() => stableJsonSerialize(obj)).toThrow('Converting circular structure to JSON');
  });

  it('处理基础类型、null、undefined 与特殊浮点数', () => {
    expect(stableJsonSerialize(null)).toBe('null');
    expect(stableJsonSerialize(true)).toBe('true');
    expect(stableJsonSerialize(false)).toBe('false');
    expect(stableJsonSerialize(123)).toBe('123');
    expect(stableJsonSerialize('hello')).toBe('"hello"');
    expect(stableJsonSerialize(undefined)).toBe('undefined');
    expect(stableJsonSerialize(NaN)).toBe('null');
    expect(stableJsonSerialize(Infinity)).toBe('null');
    expect(stableJsonSerialize({ a: undefined, b: 'valid' })).toBe('{"b":"valid"}');
    expect(stableJsonSerialize([undefined, 1])).toBe('[null,1]');
  });
});
