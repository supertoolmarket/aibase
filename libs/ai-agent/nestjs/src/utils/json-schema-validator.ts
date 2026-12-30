import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { jsonSchema, type Schema } from 'ai';
import { z } from 'zod';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';

export type JSONSchema7 = Exclude<
  Parameters<typeof jsonSchema>[0],
  PromiseLike<any> | ((...args: any[]) => any)
>;
export const SINGLE_PASS_ADAPTER_SYMBOL = Symbol.for('@supertoolmarket/ai-agent/single-pass-zod-adapter');

export interface SchemaValidationDiagnostic {
  path: string;
  message: string;
  code?: string;
}

const AjvConstructor = ((Ajv as any)?.default ?? Ajv) as typeof Ajv;
const applyAjvFormats = ((addFormats as any)?.default ?? addFormats) as (ajv: Ajv) => Ajv;

const strictAjv = new AjvConstructor({
  strict: true,
  strictRequired: false,
  allowUnionTypes: true,
  allErrors: true,
  validateSchema: true,
  coerceTypes: false,
  useDefaults: false,
});
applyAjvFormats(strictAjv);

interface CompiledSchemaCacheEntry {
  validator: ValidateFunction;
  schemaRef: JSONSchema7;
}

const MAX_COMPILED_SCHEMA_CACHE = 512;
const compiledSchemaCache = new Map<string, CompiledSchemaCacheEntry>();

export function getStrictSchemaCacheStats(): {
  cacheEntries: number;
  ajvInternalCacheSize: number;
  ajvInternalRefsSize: number;
} {
  const internalCache = (strictAjv as any)?._cache;
  const internalRefs = (strictAjv as any)?.refs;
  const ajvInternalCacheSize =
    internalCache && typeof internalCache.size === 'number' ? internalCache.size : 0;
  const ajvInternalRefsSize =
    internalRefs && typeof internalRefs === 'object' ? Object.keys(internalRefs).length : 0;
  return {
    cacheEntries: compiledSchemaCache.size,
    ajvInternalCacheSize,
    ajvInternalRefsSize,
  };
}

/**
 * 确定性稳定序列化（过滤 undefined 键值，排序对象键，防御环引用）
 */
export function stableCanonicalJson(value: unknown, seen = new WeakSet<object>(), depth = 0): string {
  if (depth > 32) {
    return '"[MaxDepth]"';
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (value === undefined) {
    return 'null';
  }
  if (typeof value === 'bigint') {
    return JSON.stringify(value.toString());
  }
  if (typeof value !== 'object') {
    return JSON.stringify(String(value));
  }
  if (value instanceof Date) {
    return JSON.stringify({ $date: Number.isNaN(value.getTime()) ? null : value.toISOString() });
  }
  if (seen.has(value)) {
    return '"[Circular]"';
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((item) => stableCanonicalJson(item, seen, depth + 1)).join(',')}]`;
    }
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${stableCanonicalJson(v, seen, depth + 1)}`)
      .join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

/**
 * 深度结构等价比较（用于流式前缀一致校验与元素缓存复用）
 */
export function isDeepEqualJson(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (depth > 32) return false;
  if (a == null || b == null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime());
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!isDeepEqualJson(a[i], b[i], depth + 1)) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
    if (!isDeepEqualJson(objA[key], objB[key], depth + 1)) return false;
  }
  return true;
}

export function isZodSchema(value: unknown): value is z.ZodTypeAny {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof (value as any).safeParse === 'function' &&
      (typeof (value as any)._zod === 'object' || typeof (value as any)._def === 'object'),
  );
}

export function isAiSdkSchema(value: unknown): value is Schema<any> & { jsonSchema: JSONSchema7 } {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof Symbol !== 'undefined' &&
      (value as any)[Symbol.for('vercel.ai.schema')] === true &&
      'jsonSchema' in (value as any),
  );
}

/**
 * 格式化 Ajv 错误为统一诊断数组
 */
export function formatAjvErrors(errors: ErrorObject[] | null | undefined): SchemaValidationDiagnostic[] {
  if (!errors || errors.length === 0) return [];
  return errors.map((err) => {
    const rawPath = err.instancePath ? err.instancePath.replace(/^\//, '').replace(/\//g, '.') : '';
    const missingProp =
      err.keyword === 'required' && err.params && typeof (err.params as any).missingProperty === 'string'
        ? (err.params as any).missingProperty
        : undefined;
    const extraProp =
      err.keyword === 'additionalProperties' &&
      err.params &&
      typeof (err.params as any).additionalProperty === 'string'
        ? (err.params as any).additionalProperty
        : undefined;
    const suffix = missingProp || extraProp;
    const fullPath = rawPath && suffix ? `${rawPath}.${suffix}` : suffix || rawPath || '$';
    return {
      path: fullPath,
      message: err.message || 'Schema validation failed',
      code: err.keyword,
    };
  });
}

/**
 * 格式化 ZodError 为统一诊断数组
 */
export function formatZodErrorDiagnostics(err: z.ZodError): SchemaValidationDiagnostic[] {
  return err.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.join('.') : '$',
    message: issue.message,
    code: issue.code,
  }));
}

/**
 * 严格模式编译 JSON Schema，未知关键字 / 非法 $ref / 异步 $async / 无效 Schema 一律显式抛出 BusinessException
 */
export function compileStrictJsonSchema(rawSchema: JSONSchema7): ValidateFunction {
  if (!rawSchema || typeof rawSchema !== 'object' || Array.isArray(rawSchema)) {
    throw new BusinessException(
      ErrorCode.AI_PROTOCOL_VIOLATION,
      'Tool or structured output schema must be a valid JSON Schema object.',
    );
  }
  if ((rawSchema as any).$async === true) {
    throw new BusinessException(
      ErrorCode.AI_PROTOCOL_VIOLATION,
      'Async JSON Schemas ($async: true) are not supported; schema validation must be synchronous.',
    );
  }

  const cacheKey = stableCanonicalJson(rawSchema);
  const cached = compiledSchemaCache.get(cacheKey);
  if (cached) {
    // LRU 刷新
    compiledSchemaCache.delete(cacheKey);
    compiledSchemaCache.set(cacheKey, cached);
    return cached.validator;
  }

  const internalRefs = (strictAjv as any).refs || {};
  const internalCache: Map<unknown, unknown> | undefined = (strictAjv as any)._cache;
  const refKeysBefore = new Set(Object.keys(internalRefs));
  const cacheKeysBefore = internalCache ? new Set(internalCache.keys()) : new Set<unknown>();

  const cleanupNewAjvEntries = () => {
    for (const refKey of Object.keys(internalRefs)) {
      if (!refKeysBefore.has(refKey)) {
        delete internalRefs[refKey];
      }
    }
    if (internalCache) {
      for (const cacheKey of Array.from(internalCache.keys())) {
        if (!cacheKeysBefore.has(cacheKey)) {
          internalCache.delete(cacheKey);
        }
      }
    }
  };

  let validator: ValidateFunction;
  try {
    validator = strictAjv.compile(rawSchema);
  } catch (err: any) {
    cleanupNewAjvEntries();
    throw new BusinessException(
      ErrorCode.AI_PROTOCOL_VIOLATION,
      `Invalid or unsupported JSON Schema keyword: ${err?.message || String(err)}`,
    );
  }

  if (compiledSchemaCache.size >= MAX_COMPILED_SCHEMA_CACHE) {
    const oldestKey = compiledSchemaCache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldestEntry = compiledSchemaCache.get(oldestKey);
      compiledSchemaCache.delete(oldestKey);
      if (oldestEntry) {
        strictAjv.removeSchema(oldestEntry.schemaRef as any);
        if (typeof (oldestEntry.schemaRef as any).$id === 'string') {
          strictAjv.removeSchema((oldestEntry.schemaRef as any).$id);
        }
      }
    }
  }
  compiledSchemaCache.set(cacheKey, { validator, schemaRef: rawSchema });
  return validator;
}

export function validateWithCompiledJsonSchema(
  validator: ValidateFunction,
  value: unknown,
):
  | { success: true; value: any }
  | { success: false; error: Error; diagnostics: SchemaValidationDiagnostic[] } {
  const valid = validator(value) as unknown;
  if (valid && typeof (valid as any).then === 'function') {
    (valid as Promise<unknown>).catch(() => {});
    const msg = 'Async JSON Schema validation is not supported in synchronous validation path';
    return {
      success: false,
      error: new Error(msg),
      diagnostics: [{ path: '$', message: msg, code: 'async_schema' }],
    };
  }
  if (valid === true) {
    return { success: true, value };
  }
  const diagnostics = formatAjvErrors(validator.errors);
  const summary = diagnostics.map((d) => `[${d.path}]: ${d.message}`).join('; ') || 'JSON Schema validation failed';
  return {
    success: false,
    error: new Error(summary),
    diagnostics,
  };
}

export interface ZodFeatureFlags {
  hasPreprocess: boolean;
  hasTransform: boolean;
  hasPostTransformEffect: boolean;
}

function getZodV4Def(schema: unknown): any {
  if (!schema || typeof schema !== 'object') return undefined;
  return (schema as any)?._zod?.def ?? (schema as any)?.def;
}

function rebuildZodV4(schema: z.ZodTypeAny, patch: Record<string, unknown>): z.ZodTypeAny {
  const def = getZodV4Def(schema);
  const rebuilt = new (schema as any).constructor({ ...def, ...patch }) as z.ZodTypeAny;
  const desc = (schema as any).description;
  return typeof desc === 'string' ? rebuilt.describe(desc) : rebuilt;
}

/**
 * Recursively inspect a Zod v4 schema AST for preprocess / transform / post-transform checks.
 * Uses activeStack to guard true cycles and memo to cache DAG nodes.
 */
export function inspectZodSchemaFeatures(
  schema: z.ZodTypeAny,
  activeStack = new Set<z.ZodTypeAny>(),
  memo = new Map<z.ZodTypeAny, ZodFeatureFlags>(),
): ZodFeatureFlags {
  const result: ZodFeatureFlags = {
    hasPreprocess: false,
    hasTransform: false,
    hasPostTransformEffect: false,
  };
  if (!schema || typeof schema !== 'object') {
    return result;
  }
  const cached = memo.get(schema);
  if (cached) {
    return cached;
  }
  if (activeStack.has(schema)) {
    return result;
  }
  activeStack.add(schema);

  try {
    const def = getZodV4Def(schema);
    if (!def) return result;
    const typeName: string | undefined = def.type;
    const hasChecks = Array.isArray(def.checks) && def.checks.length > 0;

    const merge = (sub: ZodFeatureFlags) => {
      if (sub.hasPreprocess) result.hasPreprocess = true;
      if (sub.hasTransform) result.hasTransform = true;
      if (sub.hasPostTransformEffect) result.hasPostTransformEffect = true;
    };

    switch (typeName) {
      case 'transform': {
        result.hasTransform = true;
        memo.set(schema, result);
        return result;
      }
      case 'pipe': {
        const inDef = getZodV4Def(def.in);
        const outDef = getZodV4Def(def.out);
        if (inDef?.type === 'transform') {
          result.hasPreprocess = true;
          if (def.out) merge(inspectZodSchemaFeatures(def.out, activeStack, memo));
        } else if (outDef?.type === 'transform') {
          if (def.in) merge(inspectZodSchemaFeatures(def.in, activeStack, memo));
          result.hasTransform = true;
          if (hasChecks) result.hasPostTransformEffect = true;
        } else {
          const inFlags = def.in
            ? inspectZodSchemaFeatures(def.in, activeStack, memo)
            : { hasPreprocess: false, hasTransform: false, hasPostTransformEffect: false };
          const outFlags = def.out
            ? inspectZodSchemaFeatures(def.out, activeStack, memo)
            : { hasPreprocess: false, hasTransform: false, hasPostTransformEffect: false };
          merge(inFlags);
          merge(outFlags);
          if (inFlags.hasTransform) {
            result.hasPostTransformEffect = true;
          }
        }
        if (hasChecks && result.hasTransform) {
          result.hasPostTransformEffect = true;
        }
        memo.set(schema, result);
        return result;
      }
      case 'object': {
        const shape = typeof def.shape === 'function' ? def.shape() : def.shape;
        if (shape && typeof shape === 'object') {
          for (const child of Object.values(shape)) {
            merge(inspectZodSchemaFeatures(child as z.ZodTypeAny, activeStack, memo));
          }
        }
        const catchallType = getZodV4Def(def.catchall)?.type;
        if (def.catchall && catchallType !== 'never' && catchallType !== 'unknown') {
          merge(inspectZodSchemaFeatures(def.catchall, activeStack, memo));
        }
        if (hasChecks && result.hasTransform) {
          result.hasPostTransformEffect = true;
        }
        memo.set(schema, result);
        return result;
      }
      case 'array':
        if (def.element) merge(inspectZodSchemaFeatures(def.element, activeStack, memo));
        if (hasChecks && result.hasTransform) result.hasPostTransformEffect = true;
        memo.set(schema, result);
        return result;
      case 'optional':
      case 'nullable':
      case 'default':
      case 'prefault':
      case 'catch':
      case 'readonly':
        if (def.innerType) merge(inspectZodSchemaFeatures(def.innerType, activeStack, memo));
        if (hasChecks && result.hasTransform) result.hasPostTransformEffect = true;
        memo.set(schema, result);
        return result;
      case 'union': {
        const options = Array.isArray(def.options)
          ? def.options
          : def.options instanceof Map
            ? Array.from(def.options.values())
            : [];
        for (const opt of options) {
          merge(inspectZodSchemaFeatures(opt, activeStack, memo));
        }
        if (hasChecks && result.hasTransform) result.hasPostTransformEffect = true;
        memo.set(schema, result);
        return result;
      }
      case 'intersection':
        if (def.left) merge(inspectZodSchemaFeatures(def.left, activeStack, memo));
        if (def.right) merge(inspectZodSchemaFeatures(def.right, activeStack, memo));
        if (hasChecks && result.hasTransform) result.hasPostTransformEffect = true;
        memo.set(schema, result);
        return result;
      case 'tuple':
        if (Array.isArray(def.items)) {
          for (const item of def.items) {
            merge(inspectZodSchemaFeatures(item, activeStack, memo));
          }
        }
        if (def.rest) merge(inspectZodSchemaFeatures(def.rest, activeStack, memo));
        if (hasChecks && result.hasTransform) result.hasPostTransformEffect = true;
        memo.set(schema, result);
        return result;
      case 'record':
      case 'map':
        if (def.keyType) merge(inspectZodSchemaFeatures(def.keyType, activeStack, memo));
        if (def.valueType) merge(inspectZodSchemaFeatures(def.valueType, activeStack, memo));
        if (hasChecks && result.hasTransform) result.hasPostTransformEffect = true;
        memo.set(schema, result);
        return result;
      case 'set':
        if (def.valueType) merge(inspectZodSchemaFeatures(def.valueType, activeStack, memo));
        if (hasChecks && result.hasTransform) result.hasPostTransformEffect = true;
        memo.set(schema, result);
        return result;
      case 'lazy':
        throw new BusinessException(
          ErrorCode.AI_PROTOCOL_VIOLATION,
          'z.lazy() schemas are not supported because recursive lazy AST nodes cannot be statically inspected or guaranteed against wire JSON Schema.',
        );
      default:
        memo.set(schema, result);
        return result;
    }
  } finally {
    activeStack.delete(schema);
  }
}

/**
 * Recursively strip forward .transform() nodes while preserving structural and pure pre-transform checks.
 * Refinements wrapping subtrees with .transform() are deferred to userSchema.
 * z.preprocess() is never silently stripped (requires an explicit wireSchema check first).
 */
export function stripZodTransforms(
  schema: z.ZodTypeAny,
  memo = new Map<z.ZodTypeAny, z.ZodTypeAny>(),
): z.ZodTypeAny {
  if (!schema || typeof schema !== 'object') return schema;
  const cached = memo.get(schema);
  if (cached) return cached;

  const def = getZodV4Def(schema);
  if (!def) return schema;
  const typeName: string | undefined = def.type;
  const hasChecks = Array.isArray(def.checks) && def.checks.length > 0;

  if (typeName === 'lazy') {
    throw new BusinessException(
      ErrorCode.AI_PROTOCOL_VIOLATION,
      'z.lazy() schemas are not supported in stripZodTransforms.',
    );
  }

  if (typeName === 'pipe') {
    const inDef = getZodV4Def(def.in);
    const outDef = getZodV4Def(def.out);
    if (inDef?.type === 'transform') {
      // Preserve z.preprocess() intact.
      return schema;
    }
    if (outDef?.type === 'transform') {
      const strippedIn = stripZodTransforms(def.in, memo);
      memo.set(schema, strippedIn);
      return strippedIn;
    }
    const inFeatures = inspectZodSchemaFeatures(def.in);
    const strippedIn = stripZodTransforms(def.in, memo);
    if (inFeatures.hasTransform) {
      memo.set(schema, strippedIn);
      return strippedIn;
    }
    const strippedOut = stripZodTransforms(def.out, memo);
    if (strippedIn === def.in && strippedOut === def.out) return schema;
    const rebuilt = rebuildZodV4(schema, { in: strippedIn, out: strippedOut });
    memo.set(schema, rebuilt);
    return rebuilt;
  }

  if (typeName === 'object') {
    const rawShape = typeof def.shape === 'function' ? def.shape() : def.shape;
    const newShape: Record<string, z.ZodTypeAny> = {};
    let changed = false;
    let innerHasTransform = false;
    for (const [k, v] of Object.entries(rawShape || {})) {
      const vSchema = v as z.ZodTypeAny;
      if (hasChecks && !innerHasTransform && inspectZodSchemaFeatures(vSchema).hasTransform) {
        innerHasTransform = true;
      }
      const stripped = stripZodTransforms(vSchema, memo);
      newShape[k] = stripped;
      if (stripped !== vSchema) changed = true;
    }
    const catchallType = getZodV4Def(def.catchall)?.type;
    const hasCustomCatchall = def.catchall && catchallType !== 'never' && catchallType !== 'unknown';
    const strippedCatchall = hasCustomCatchall ? stripZodTransforms(def.catchall, memo) : def.catchall;
    if (hasCustomCatchall && strippedCatchall !== def.catchall) {
      changed = true;
      if (hasChecks && !innerHasTransform && inspectZodSchemaFeatures(def.catchall).hasTransform) {
        innerHasTransform = true;
      }
    }
    const dropChecks = hasChecks && innerHasTransform;
    if (!changed && !dropChecks) return schema;
    const patch: Record<string, unknown> = { shape: newShape };
    if (hasCustomCatchall) patch.catchall = strippedCatchall;
    if (dropChecks) patch.checks = undefined;
    const rebuilt = rebuildZodV4(schema, patch);
    memo.set(schema, rebuilt);
    return rebuilt;
  }

  if (typeName === 'array') {
    const innerHasTransform = hasChecks && inspectZodSchemaFeatures(def.element).hasTransform;
    const itemStripped = stripZodTransforms(def.element, memo);
    if (itemStripped === def.element && !innerHasTransform) return schema;
    const rebuilt = rebuildZodV4(schema, {
      element: itemStripped,
      ...(innerHasTransform ? { checks: undefined } : {}),
    });
    memo.set(schema, rebuilt);
    return rebuilt;
  }

  if (
    typeName === 'optional' ||
    typeName === 'nullable' ||
    typeName === 'default' ||
    typeName === 'prefault' ||
    typeName === 'catch' ||
    typeName === 'readonly'
  ) {
    const innerHasTransform = hasChecks && inspectZodSchemaFeatures(def.innerType).hasTransform;
    const stripped = stripZodTransforms(def.innerType, memo);
    if (stripped === def.innerType && !innerHasTransform) return schema;
    const rebuilt = rebuildZodV4(schema, {
      innerType: stripped,
      ...(innerHasTransform ? { checks: undefined } : {}),
    });
    memo.set(schema, rebuilt);
    return rebuilt;
  }

  if (typeName === 'union') {
    const rawOpts: z.ZodTypeAny[] = Array.isArray(def.options) ? def.options : [];
    const innerHasTransform = hasChecks && rawOpts.some((o) => inspectZodSchemaFeatures(o).hasTransform);
    const opts = rawOpts.map((o) => stripZodTransforms(o, memo));
    if (opts.every((o, idx) => o === rawOpts[idx]) && !innerHasTransform) {
      return schema;
    }
    const rebuilt = rebuildZodV4(schema, {
      options: opts,
      ...(innerHasTransform ? { checks: undefined } : {}),
    });
    memo.set(schema, rebuilt);
    return rebuilt;
  }

  if (typeName === 'intersection') {
    const innerHasTransform =
      hasChecks &&
      (inspectZodSchemaFeatures(def.left).hasTransform ||
        inspectZodSchemaFeatures(def.right).hasTransform);
    const l = stripZodTransforms(def.left, memo);
    const r = stripZodTransforms(def.right, memo);
    if (l === def.left && r === def.right && !innerHasTransform) return schema;
    const rebuilt = rebuildZodV4(schema, {
      left: l,
      right: r,
      ...(innerHasTransform ? { checks: undefined } : {}),
    });
    memo.set(schema, rebuilt);
    return rebuilt;
  }

  if (typeName === 'record' || typeName === 'map') {
    const innerHasTransform =
      hasChecks &&
      (inspectZodSchemaFeatures(def.keyType).hasTransform ||
        inspectZodSchemaFeatures(def.valueType).hasTransform);
    const key = stripZodTransforms(def.keyType, memo);
    const val = stripZodTransforms(def.valueType, memo);
    if (key === def.keyType && val === def.valueType && !innerHasTransform) return schema;
    const rebuilt = rebuildZodV4(schema, {
      keyType: key,
      valueType: val,
      ...(innerHasTransform ? { checks: undefined } : {}),
    });
    memo.set(schema, rebuilt);
    return rebuilt;
  }

  if (typeName === 'tuple') {
    const innerHasTransform =
      hasChecks &&
      (def.items.some((i: z.ZodTypeAny) => inspectZodSchemaFeatures(i).hasTransform) ||
        (def.rest && inspectZodSchemaFeatures(def.rest).hasTransform));
    const items = def.items.map((i: z.ZodTypeAny) => stripZodTransforms(i, memo));
    const rest = def.rest ? stripZodTransforms(def.rest, memo) : null;
    if (
      items.every((i: z.ZodTypeAny, idx: number) => i === def.items[idx]) &&
      rest === (def.rest ?? null) &&
      !innerHasTransform
    ) {
      return schema;
    }
    const rebuilt = rebuildZodV4(schema, {
      items,
      rest,
      ...(innerHasTransform ? { checks: undefined } : {}),
    });
    memo.set(schema, rebuilt);
    return rebuilt;
  }

  if (typeName === 'set') {
    const innerHasTransform = hasChecks && inspectZodSchemaFeatures(def.valueType).hasTransform;
    const val = stripZodTransforms(def.valueType, memo);
    if (val === def.valueType && !innerHasTransform) return schema;
    const rebuilt = rebuildZodV4(schema, {
      valueType: val,
      ...(innerHasTransform ? { checks: undefined } : {}),
    });
    memo.set(schema, rebuilt);
    return rebuilt;
  }

  return schema;
}

export type ZodExecutionMode =
  | 'pure'
  | 'stripped-transform'
  | 'post-transform-effect'
  | 'explicit-wire-preprocess';

export interface ZodExecutionSpec<T = unknown> {
  mode: ZodExecutionMode;
  userSchema: z.ZodType<T>;
  /** 无 .transform() / preprocess 的驱动 Schema（供 SDK/预检验证结构与前置约束） */
  driverSchema: z.ZodTypeAny;
  wireJsonSchema: JSONSchema7;
  ajvValidator: ValidateFunction;
  features: ZodFeatureFlags;
}

/**
 * 将 Zod Schema 转换为严格 JSON Schema7 并经 strict Ajv 编译
 */
export function compileJsonSchemaFromZod(schema: z.ZodTypeAny): {
  jsonSchema: JSONSchema7;
  ajvValidator: ValidateFunction;
} {
  const generated = z.toJSONSchema(schema as any, {
    target: 'draft-7',
    io: 'input',
    unrepresentable: 'any',
  }) as JSONSchema7;
  const ajvValidator = compileStrictJsonSchema(generated);
  return { jsonSchema: generated, ajvValidator };
}

/**
 * 分析用户 Zod Schema 并构造严格执行规约
 * 对含 z.preprocess() 的契约强制校验显式 wireSchema，严禁静默以内层输出结构代替原始输入协议
 */
export function analyzeAndBuildZodExecutionSpec<T = unknown>(
  userSchema: z.ZodType<T>,
  wireSchema?: z.ZodTypeAny | JSONSchema7,
): ZodExecutionSpec<T> {
  if (!isZodSchema(userSchema)) {
    throw new BusinessException(
      ErrorCode.AI_PROTOCOL_VIOLATION,
      'Expected a valid Zod schema for structured execution.',
    );
  }

  const features = inspectZodSchemaFeatures(userSchema);

  if (features.hasPreprocess) {
    if (!wireSchema) {
      throw new BusinessException(
        ErrorCode.AI_PROTOCOL_VIOLATION,
        'z.preprocess() requires an explicit wireSchema input contract (or rewrite using inputSchema.transform(...)) because output schema cannot replace unknown preprocess input.',
      );
    }
    if (isZodSchema(wireSchema)) {
      const wireFlags = inspectZodSchemaFeatures(wireSchema);
      if (wireFlags.hasPreprocess || wireFlags.hasTransform) {
        throw new BusinessException(
          ErrorCode.AI_PROTOCOL_VIOLATION,
          'wireSchema itself must not contain z.preprocess() or .transform() side effects.',
        );
      }
      const compiled = compileJsonSchemaFromZod(wireSchema);
      return {
        mode: 'explicit-wire-preprocess',
        userSchema,
        driverSchema: wireSchema,
        wireJsonSchema: compiled.jsonSchema,
        ajvValidator: compiled.ajvValidator,
        features,
      };
    }
    const rawJsonSchema = wireSchema as JSONSchema7;
    const ajvValidator = compileStrictJsonSchema(rawJsonSchema);
    return {
      mode: 'explicit-wire-preprocess',
      userSchema,
      driverSchema: jsonSchema(rawJsonSchema, {
        validate: (val) => validateWithCompiledJsonSchema(ajvValidator, val),
      }) as unknown as z.ZodTypeAny,
      wireJsonSchema: rawJsonSchema,
      ajvValidator,
      features,
    };
  }

  if (!features.hasTransform) {
    const compiled = compileJsonSchemaFromZod(userSchema);
    return {
      mode: 'pure',
      userSchema,
      driverSchema: userSchema,
      wireJsonSchema: compiled.jsonSchema,
      ajvValidator: compiled.ajvValidator,
      features,
    };
  }

  const strippedDriver = stripZodTransforms(userSchema);
  const compiled = compileJsonSchemaFromZod(strippedDriver);
  return {
    mode: features.hasPostTransformEffect ? 'post-transform-effect' : 'stripped-transform',
    userSchema,
    driverSchema: strippedDriver,
    wireJsonSchema: compiled.jsonSchema,
    ajvValidator: compiled.ajvValidator,
    features,
  };
}

export type SinglePassPreValidateResult<T> =
  | {
      ok: true;
      value: T;
      canonicalKey: string;
      settledResult: { success: true; value: T };
    }
  | {
      ok: false;
      diagnostics: SchemaValidationDiagnostic[];
    };

/**
 * 同步契约对齐 + 按 toolCallId 严格隔离的一次性交接适配器
 * - 专治含 post-transform .refine() 的服务端 Zod Schema：
 *   1. sdkSchema.validate(value) 严格同步返回结果，绝不返回/缓存 Promise；
 *   2. 废除跨调用参数 JSON 共享缓存，仅通过 active toolCallId 一次性交接槽传递该次修复结果，
 *      确保同一流中两个不同 toolCallId 即使参数相同也各自独立执行 1 次 .transform()。
 */
export class SinglePassZodAdapter<T = unknown> {
  readonly userSchema: z.ZodType<T>;
  readonly wireJsonSchema: JSONSchema7;
  readonly sdkSchema: Schema<T>;
  private readonly ajvValidator: ValidateFunction;
  private pendingHandoff: {
    toolCallId: string;
    canonicalKey: string;
    result: { success: true; value: T };
    nonce: number;
  } | null = null;
  private nextHandoffNonce = 1;

  constructor(spec: ZodExecutionSpec<T>) {
    this.userSchema = spec.userSchema;
    this.wireJsonSchema = spec.wireJsonSchema;
    this.ajvValidator = spec.ajvValidator;

    const schemaWrapper = jsonSchema<T>(this.wireJsonSchema, {
      validate: (value) => this.validateSynchronously(value),
    });
    Object.defineProperty(schemaWrapper, SINGLE_PASS_ADAPTER_SYMBOL, {
      value: this,
      enumerable: false,
      configurable: false,
    });
    this.sdkSchema = schemaWrapper;
  }

  /**
   * 异步完整预检入口（供 experimental_repairToolCall 内部 Stage 1 / Stage 2 调用）：
   * 先过 Ajv 结构校验避免对非法输入运行 .transform()，再执行完整 userSchema.safeParseAsync 验证 post-refine。
   * 注意：本方法仅返回已 settled 结果，不提前写入交接槽。
   */
  async preValidateForRepair(
    toolCallId: string,
    candidateRawValue: unknown,
  ): Promise<SinglePassPreValidateResult<T>> {
    if (this.pendingHandoff && this.pendingHandoff.toolCallId !== toolCallId) {
      this.pendingHandoff = null;
    }

    const ajvCheck = validateWithCompiledJsonSchema(this.ajvValidator, candidateRawValue);
    if (!ajvCheck.success) {
      return { ok: false, diagnostics: ajvCheck.diagnostics };
    }

    try {
      const parsed = await this.userSchema.safeParseAsync(candidateRawValue);
      if (!parsed.success) {
        return { ok: false, diagnostics: formatZodErrorDiagnostics(parsed.error) };
      }
      const canonicalKey = stableCanonicalJson(candidateRawValue);
      return {
        ok: true,
        value: parsed.data,
        canonicalKey,
        settledResult: { success: true, value: parsed.data },
      };
    } catch (err: any) {
      return {
        ok: false,
        diagnostics: [
          {
            path: '$',
            message: err?.message || String(err),
            code: 'custom',
          },
        ],
      };
    }
  }

  /**
   * 在修复即将返回给 AI SDK re-parse 的最后同步瞬间写入一次性交接槽
   */
  commitPendingHandoff(
    toolCallId: string,
    rawValueOrKey: unknown,
    settledResult: { success: true; value: T },
  ): void {
    const canonicalKey =
      typeof rawValueOrKey === 'string' ? rawValueOrKey : stableCanonicalJson(rawValueOrKey);
    const nonce = this.nextHandoffNonce++;
    this.pendingHandoff = {
      toolCallId,
      canonicalKey,
      result: settledResult,
      nonce,
    };
    // 兜底宏任务清理：若修复返回后 SDK 尚未重解析即异常退出，宏任务结束自动清扫未消费的孤立槽位
    const timer = setTimeout(() => {
      if (this.pendingHandoff && this.pendingHandoff.nonce === nonce) {
        this.pendingHandoff = null;
      }
    }, 0);
    if (typeof (timer as any)?.unref === 'function') {
      (timer as any).unref();
    }
  }

  /**
   * 异常/结束或进入下一个 toolCall 前强制清空残留槽位，防止残槽跨调用污染
   */
  clearPendingHandoff(toolCallId?: string): void {
    if (!toolCallId || this.pendingHandoff?.toolCallId === toolCallId) {
      this.pendingHandoff = null;
    }
  }

  /**
   * AI SDK doParseToolCall 同步调用的 Schema.validate 唯一入口
   */
  private validateSynchronously(
    value: unknown,
  ): { success: true; value: T } | { success: false; error: Error } {
    if (this.pendingHandoff) {
      const slot = this.pendingHandoff;
      // 无论匹配与否立即一次性消耗/销毁，绝对不残留到后续任何调用
      this.pendingHandoff = null;
      if (slot.canonicalKey === stableCanonicalJson(value)) {
        return slot.result;
      }
    }

    const ajvCheck = validateWithCompiledJsonSchema(this.ajvValidator, value);
    if (!ajvCheck.success) {
      return { success: false, error: ajvCheck.error };
    }

    try {
      const parsed = this.userSchema.safeParse(value);
      if (parsed.success) {
        return { success: true, value: parsed.data };
      }
      return { success: false, error: parsed.error };
    } catch (err: any) {
      // 如遇到仅支持异步的 Zod effect，同步降级返回失败而非抛出未捕获异常或返回 Promise
      return {
        success: false,
        error: err instanceof Error ? err : new Error(String(err)),
      };
    }
  }
}

export function getSinglePassAdapter(schema: unknown): SinglePassZodAdapter<any> | undefined {
  if (!schema || typeof schema !== 'object') return undefined;
  return (schema as any)[SINGLE_PASS_ADAPTER_SYMBOL];
}

export function wrapToolSchemaWithSinglePassAdapter<T>(
  userSchema: z.ZodType<T>,
  wireSchema?: z.ZodTypeAny | JSONSchema7,
): Schema<T> {
  const spec = analyzeAndBuildZodExecutionSpec(userSchema, wireSchema);
  const adapter = new SinglePassZodAdapter(spec);
  return adapter.sdkSchema;
}

/**
 * 统一规范化客户端与服务端传入的 Tool Schema：
 * 1. 客户端普通 JSON Schema 与缺失 .validate 的 AI SDK Schema 强制注入 strict Ajv .validate（未知关键字直接拒绝）；
 * 2. 服务端 Zod Schema 若含 z.preprocess() 无 wireSchema 直接拒绝；含 post-transform .refine() 自动接入 SinglePassZodAdapter。
 */
export function upgradeAiSdkSchemaWithValidator(
  rawOrSchema: any,
  wireSchema?: z.ZodTypeAny | JSONSchema7,
): any {
  if (!rawOrSchema || typeof rawOrSchema !== 'object') {
    return rawOrSchema;
  }

  if (isZodSchema(rawOrSchema)) {
    const spec = analyzeAndBuildZodExecutionSpec(rawOrSchema, wireSchema);
    if (spec.mode === 'post-transform-effect' || spec.mode === 'explicit-wire-preprocess') {
      return new SinglePassZodAdapter(spec).sdkSchema;
    }
    return rawOrSchema;
  }

  if (isAiSdkSchema(rawOrSchema)) {
    if (typeof rawOrSchema.validate === 'function') {
      return rawOrSchema;
    }
    const rawJsonSchema = rawOrSchema.jsonSchema;
    const ajvValidator = compileStrictJsonSchema(rawJsonSchema);
    return jsonSchema(rawJsonSchema, {
      validate: (value) => validateWithCompiledJsonSchema(ajvValidator, value),
    });
  }

  const rawJsonSchema = rawOrSchema as JSONSchema7;
  const ajvValidator = compileStrictJsonSchema(rawJsonSchema);
  return jsonSchema(rawJsonSchema, {
    validate: (value) => validateWithCompiledJsonSchema(ajvValidator, value),
  });
}
