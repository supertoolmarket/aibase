/**
 * 确定性递归键排序 JSON 序列化工具
 * 保证相同内容的参数对象生成完全一致的字符串表征，用于计算稳定的 MD5 签名
 */
export function stableJsonSerialize(value: unknown): string {
  const seen = new WeakSet();

  function serialize(val: unknown): string {
    if (val === null) return 'null';
    if (typeof val === 'boolean' || typeof val === 'number') {
      if (typeof val === 'number' && !Number.isFinite(val)) {
        return 'null';
      }
      return String(val);
    }
    if (typeof val === 'string') {
      return JSON.stringify(val);
    }
    if (typeof val === 'undefined' || typeof val === 'function' || typeof val === 'symbol') {
      return 'undefined';
    }

    if (seen.has(val as object)) {
      throw new TypeError('Converting circular structure to JSON');
    }
    seen.add(val as object);

    try {
      if (Array.isArray(val)) {
        const items = val.map((item) => {
          const s = serialize(item);
          return s === 'undefined' ? 'null' : s;
        });
        return `[${items.join(',')}]`;
      }

      const entries: string[] = [];
      const keys = Object.keys(val as Record<string, unknown>).sort();
      for (const k of keys) {
        const propVal = (val as Record<string, unknown>)[k];
        if (typeof propVal === 'undefined' || typeof propVal === 'function' || typeof propVal === 'symbol') {
          continue;
        }
        entries.push(`${JSON.stringify(k)}:${serialize(propVal)}`);
      }
      return `{${entries.join(',')}}`;
    } finally {
      seen.delete(val as object);
    }
  }

  const result = serialize(value);
  return result === 'undefined' ? 'undefined' : result;
}
