import { Injectable } from '@nestjs/common';
import type { ValidateFunction } from 'ajv';
import { jsonrepair } from 'jsonrepair';
import type { z } from 'zod';
import {
  compileStrictJsonSchema,
  formatZodErrorDiagnostics,
  getSinglePassAdapter,
  isAiSdkSchema,
  isZodSchema,
  type JSONSchema7,
  type SchemaValidationDiagnostic,
  type SinglePassZodAdapter,
  type ZodExecutionSpec,
  validateWithCompiledJsonSchema,
} from '../utils/json-schema-validator';

export type RobustRepairStage =
  | 'trim_noise'
  | 'strip_think'
  | 'strip_fence'
  | 'jsonrepair'
  | 'unwrap_string'
  | 'wrap_elements'
  | 'schema_coerce'
  | 'strip_extra_keys';

export interface RobustJsonParseOptions {
  expectType?: 'object' | 'array' | 'string' | 'any';
  maxUnwrapDepth?: number;
}

export interface RobustJsonParseResult {
  ok: boolean;
  value?: unknown;
  repaired: boolean;
  stages: RobustRepairStage[];
  errorMessage?: string;
}

export interface StructuralPreValidateOptions {
  toolCallId?: string;
  wireProtocol?: 'object' | 'elements-wrapper';
  jsonSchema?: JSONSchema7;
  ajvValidator?: ValidateFunction;
  zodSpec?: ZodExecutionSpec<any>;
  aiSdkSchema?: any;
  maxRecursionDepth?: number;
}

export interface StructuralPreValidateResult {
  ok: boolean;
  normalizedRawValue?: unknown;
  /** 当命中 SinglePassZodAdapter 时的已 settled 完整结果 */
  singlePassSettled?: { success: true; value: any; canonicalKey: string };
  adapter?: SinglePassZodAdapter<any>;
  repaired: boolean;
  stages: RobustRepairStage[];
  diagnostics: SchemaValidationDiagnostic[];
}

const MAX_OBJECT_DEPTH = 16;
const STRICT_NUMBER_REGEX = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const INTEGER_REGEX = /^-?(?:0|[1-9]\d*)$/;

/**
 * M07 第一道防线：确定性零 Token 鲁棒 JSON 解析与保守 Schema 引导纠偏
 * - 原生无损 JSON.parse 绝对优先，绝不误伤合法字段值内部的 <think> 或 Markdown 代码块；
 * - 失败后仅剥离 JSON 实体外围包装（字面量感知），绝不伪造缺失必填字段。
 */
@Injectable()
export class RobustJsonParser {
  /**
   * 鲁棒解析输入 JSON 文本或对象
   */
  parseJson(raw: unknown, options: RobustJsonParseOptions = {}): RobustJsonParseResult {
    const maxUnwrapDepth = Math.max(0, Math.min(options.maxUnwrapDepth ?? 3, 3));
    const expectType = options.expectType ?? 'any';
    const stages: RobustRepairStage[] = [];

    if (raw !== null && typeof raw === 'object') {
      return { ok: true, value: raw, repaired: false, stages: [] };
    }
    if (typeof raw !== 'string') {
      return {
        ok: false,
        repaired: false,
        stages: [],
        errorMessage: `Expected JSON string or object, received ${typeof raw}`,
      };
    }

    const withoutBom = raw.replace(/^\uFEFF/, '');
    const trimmed = withoutBom.trim();
    if (!trimmed) {
      return { ok: false, repaired: false, stages: [], errorMessage: 'Empty JSON input' };
    }

    // Step 0: 原生无损快路径——直接 JSON.parse 成功则绝对不对内部字符串做任何正则替换
    try {
      const nativeParsed = JSON.parse(trimmed);
      if (typeof nativeParsed === 'string' && expectType !== 'string' && maxUnwrapDepth > 0) {
        const unwrapped = this.unwrapNestedJsonString(nativeParsed, expectType, maxUnwrapDepth, stages);
        if (unwrapped.didUnwrap) {
          return { ok: true, value: unwrapped.value, repaired: true, stages };
        }
      }
      return { ok: true, value: nativeParsed, repaired: false, stages: [] };
    } catch {
      // 原生解析失败，才进入外围清理与 jsonrepair 路径
    }

    const extracted = this.stripOuterWrappersAndExtract(trimmed, stages);
    let parsed: unknown;
    let parsedOk = false;

    try {
      parsed = JSON.parse(extracted);
      parsedOk = true;
    } catch {
      try {
        const repairedText = jsonrepair(extracted);
        parsed = JSON.parse(repairedText);
        stages.push('jsonrepair');
        parsedOk = true;
      } catch (err: any) {
        return {
          ok: false,
          repaired: false,
          stages,
          errorMessage: err.message,
        };
      }
    }

    if (parsedOk && typeof parsed === 'string' && expectType !== 'string' && maxUnwrapDepth > 0) {
      const unwrapped = this.unwrapNestedJsonString(parsed, expectType, maxUnwrapDepth, stages);
      parsed = unwrapped.value;
    }

    return {
      ok: true,
      value: parsed,
      repaired: stages.length > 0,
      stages,
    };
  }

  /**
   * 对输入执行解析 + 保守 Schema 引导纠偏 + 无 .transform() 副作用结构预检
   */
  async preValidateStructural(
    raw: unknown,
    options: StructuralPreValidateOptions = {},
  ): Promise<StructuralPreValidateResult> {
    const expectType =
      options.wireProtocol === 'elements-wrapper' || options.wireProtocol === 'object'
        ? 'object'
        : this.inferExpectType(options.jsonSchema || options.zodSpec?.wireJsonSchema);

    const jsonRes = this.parseJson(raw, { expectType });
    if (!jsonRes.ok) {
      return {
        ok: false,
        repaired: jsonRes.repaired,
        stages: jsonRes.stages,
        diagnostics: [{ path: '$', message: jsonRes.errorMessage || 'Invalid JSON', code: 'invalid_json' }],
      };
    }

    const stages: RobustRepairStage[] = [...jsonRes.stages];
    let candidate = jsonRes.value;

    // 针对 output: 'array' 兼容模型脱壳输出裸数组 [...] -> 自动包装回 { elements: [...] }
    if (options.wireProtocol === 'elements-wrapper' && Array.isArray(candidate)) {
      candidate = { elements: candidate };
      stages.push('wrap_elements');
    }

    const rootSchema =
      options.jsonSchema ||
      options.zodSpec?.wireJsonSchema ||
      (isAiSdkSchema(options.aiSdkSchema) ? options.aiSdkSchema.jsonSchema : undefined);

    // 环引用与深度防爆 + 保守 Schema 引导规范化
    try {
      candidate = this.coerceWithJsonSchema(
        candidate,
        rootSchema,
        rootSchema,
        stages,
        new WeakSet<object>(),
        0,
        options.maxRecursionDepth ?? MAX_OBJECT_DEPTH,
      );
    } catch (err: any) {
      return {
        ok: false,
        repaired: stages.length > 0,
        stages,
        diagnostics: [{ path: '$', message: err.message, code: 'unsafe_structure' }],
      };
    }

    const repaired = stages.length > 0;

    // 情况 1: SinglePassZodAdapter (含 post-transform .refine())
    const adapter =
      getSinglePassAdapter(options.aiSdkSchema) || getSinglePassAdapter(options.zodSpec?.driverSchema);
    if (adapter) {
      const check = await adapter.preValidateForRepair(options.toolCallId || 'default', candidate);
      if (!check.ok) {
        return {
          ok: false,
          normalizedRawValue: candidate,
          adapter,
          repaired,
          stages,
          diagnostics: check.diagnostics,
        };
      }
      return {
        ok: true,
        normalizedRawValue: candidate,
        singlePassSettled: {
          ...check.settledResult,
          canonicalKey: check.canonicalKey,
        },
        adapter,
        repaired,
        stages,
        diagnostics: [],
      };
    }

    // 情况 2: 提供 ZodExecutionSpec (无 post-transform 污染，保留前置 .refine/.superRefine)
    if (options.zodSpec) {
      const ajvCheck = validateWithCompiledJsonSchema(options.zodSpec.ajvValidator, candidate);
      if (!ajvCheck.success) {
        return {
          ok: false,
          normalizedRawValue: candidate,
          repaired,
          stages,
          diagnostics: ajvCheck.diagnostics,
        };
      }

      if (isZodSchema(options.zodSpec.driverSchema)) {
        const driverRes = await options.zodSpec.driverSchema.safeParseAsync(candidate);
        if (!driverRes.success) {
          return {
            ok: false,
            normalizedRawValue: candidate,
            repaired,
            stages,
            diagnostics: formatZodErrorDiagnostics(driverRes.error),
          };
        }
      }

      return {
        ok: true,
        normalizedRawValue: candidate,
        repaired,
        stages,
        diagnostics: [],
      };
    }

    // 情况 3: Ajv / JSONSchema7 / AI SDK Schema
    const validator =
      options.ajvValidator || (rootSchema ? compileStrictJsonSchema(rootSchema) : undefined);

    if (validator) {
      const ajvCheck = validateWithCompiledJsonSchema(validator, candidate);
      if (!ajvCheck.success) {
        return {
          ok: false,
          normalizedRawValue: candidate,
          repaired,
          stages,
          diagnostics: ajvCheck.diagnostics,
        };
      }
    }

    if (isAiSdkSchema(options.aiSdkSchema) && typeof options.aiSdkSchema.validate === 'function') {
      const sdkCheck = options.aiSdkSchema.validate(candidate);
      if (sdkCheck && typeof (sdkCheck as any).then !== 'function' && sdkCheck.success === false) {
        const err = sdkCheck.error;
        const diagnostics: SchemaValidationDiagnostic[] = isZodErrorLike(err)
          ? formatZodErrorDiagnostics(err)
          : [{ path: '$', message: err?.message || 'Schema validation failed', code: 'validation_failed' }];
        return {
          ok: false,
          normalizedRawValue: candidate,
          repaired,
          stages,
          diagnostics,
        };
      }
    }

    return {
      ok: true,
      normalizedRawValue: candidate,
      repaired,
      stages,
      diagnostics: [],
    };
  }

  /**
   * 仅剥离 JSON 实体外围的 <think> 块、外层 Markdown 围栏与多余说明文字（引号状态机感知）
   */
  private stripOuterWrappersAndExtract(input: string, stages: RobustRepairStage[]): string {
    let text = input.trim();

    // 1. 剥离前置闭合 <think>...</think>（负向前瞻确保未闭合的 <think> 绝不会跨过外层 ``` 或内嵌字符串中的 <think> 吞掉正文）
    const leadingClosedThink = /^\s*<think\b[^>]*>(?:(?!<think\b|```)[\s\S])*?<\/think>\s*/i;
    while (leadingClosedThink.test(text)) {
      text = text.replace(leadingClosedThink, '');
      this.pushStage(stages, 'strip_think');
    }

    // 2. 剥离前置未闭合 <think>... 至首个疑似围栏或 JSON 起始字符之前
    const unclosedLeadThink = /^\s*<think\b[^>]*>([\s\S]*)$/i.exec(text);
    if (unclosedLeadThink) {
      const rest = unclosedLeadThink[1];
      const nextBoundary = rest.search(/(?:```|\{|\[)/);
      if (nextBoundary >= 0) {
        text = rest.slice(nextBoundary).trim();
        this.pushStage(stages, 'strip_think');
      }
    }

    // 3. 剥离尾部独立闭合 <think>...</think>（引号状态机感知：绝不误删未闭合引号字符串内部以 </think> 结尾的内容）
    const strippedTrailingThink = this.stripTrailingThinkOutsideStrings(text);
    if (strippedTrailingThink !== null) {
      text = strippedTrailingThink;
      this.pushStage(stages, 'strip_think');
    }

    // 4. 仅剥离位于外层的 Markdown 代码围栏（不损坏字符串内部 ```）
    const outerFenceMatch = /^([\s\S]*?)```(?:json5?|javascript|typescript|ts|js)?(?:\r?\n|[ \t]+)([\s\S]*)$/i.exec(
      text,
    );
    if (outerFenceMatch) {
      const prefix = outerFenceMatch[1].trim();
      // 只有围栏真正处于最外层头部（之前不存在任何 { 或 [ JSON 起始符号）时才拆包外围栏
      if (!/[{\[]/.test(prefix)) {
        const innerAfterOpen = outerFenceMatch[2];
        const closingIdx = this.findClosingFenceOutsideStrings(innerAfterOpen);
        text = (closingIdx >= 0 ? innerAfterOpen.slice(0, closingIdx) : innerAfterOpen).trim();
        this.pushStage(stages, 'strip_fence');
      }
    }

    // 5. 若首尾仍被废话/注释包裹，则基于字符串状态机精确裁出最外层 JSON 实体片段
    if (!text.startsWith('{') && !text.startsWith('[')) {
      const span = this.extractOuterJsonSpan(text);
      if (span !== null) {
        this.pushStage(stages, 'trim_noise');
        return span;
      }
    } else {
      const span = this.extractOuterJsonSpan(text);
      if (span !== null && span.length < text.length) {
        this.pushStage(stages, 'trim_noise');
        return span;
      }
    }

    return text;
  }

  /**
   * 仅当扫描位于字符串引号之外时，剥离文本尾部独立的闭合 <think>...</think> 包装块
   */
  private stripTrailingThinkOutsideStrings(text: string): string | null {
    let quote: '"' | "'" | null = null;
    let escaped = false;
    const trailingThinkSeq = /^(?:<think\b[^>]*>(?:(?!<think\b|\{|\[|```)[\s\S])*?<\/think>\s*)+$/i;

    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (quote) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }

      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }

      if (ch === '<' && /^<think\b/i.test(text.slice(i))) {
        const rest = text.slice(i);
        if (trailingThinkSeq.test(rest)) {
          return text.slice(0, i).trim();
        }
      }
    }

    return null;
  }

  /**
   * 在跳过引号字面量的前提下，查找闭合的外层 ``` 围栏起点
   */
  private findClosingFenceOutsideStrings(content: string): number {
    let quote: '"' | "'" | null = null;
    let escaped = false;
    let depth = 0;

    for (let i = 0; i < content.length; i += 1) {
      const ch = content[i];
      if (quote) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }

      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === '{' || ch === '[') {
        depth += 1;
        continue;
      }
      if (ch === '}' || ch === ']') {
        depth = Math.max(0, depth - 1);
        continue;
      }
      if (depth === 0 && ch === '`' && content.startsWith('```', i)) {
        return i;
      }
    }
    return -1;
  }

  /**
   * 使用引号与括号深度状态机定位最外层 JSON 对象/数组片段（未闭合则返回从起点到尾部，交由 jsonrepair 补全）
   */
  private extractOuterJsonSpan(text: string): string | null {
    const startIdx = text.search(/[{\[]/);
    if (startIdx < 0) return null;

    let quote: '"' | "'" | null = null;
    let escaped = false;
    let depth = 0;

    for (let i = startIdx; i < text.length; i += 1) {
      const ch = text[i];
      if (quote) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }

      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      // 仅当扫描处于字符串字面量之外时，若遇到截断前残留的外围 ``` 或 <think>/</think> 包装标记，
      // 说明 JSON 到此为止已被外围文本打断，仅剥离标记之后的外围片段，绝不误伤引号字符串内部的 <think> 内容
      if (
        (ch === '`' && text.startsWith('```', i)) ||
        (ch === '<' && /^<\/?think\b/i.test(text.slice(i)))
      ) {
        return text.slice(startIdx, i).trim();
      }
      if (ch === '{' || ch === '[') {
        depth += 1;
      } else if (ch === '}' || ch === ']') {
        depth -= 1;
        if (depth === 0) {
          return text.slice(startIdx, i + 1).trim();
        }
      }
    }

    // 未闭合截断 JSON：保留完整扫到的实体片段（字符串内部与截断上下文原样保留交由 jsonrepair 修复）
    return text.slice(startIdx).trim();
  }

  private unwrapNestedJsonString(
    strValue: string,
    _expectType: 'object' | 'array' | 'string' | 'any',
    maxDepth: number,
    stages: RobustRepairStage[],
  ): { value: unknown; didUnwrap: boolean } {
    let current: unknown = strValue;
    const localStages: RobustRepairStage[] = [];

    for (let depth = 0; depth < maxDepth; depth += 1) {
      const t = (current as string).trim();
      if (!t) break;

      const looksLikeStructured =
        t.startsWith('{') ||
        t.startsWith('[') ||
        (t.startsWith('"') && t.endsWith('"')) ||
        t.startsWith('```') ||
        /^<think\b/i.test(t);
      if (!looksLikeStructured) break;

      let nextVal: unknown;
      let ok = false;
      try {
        nextVal = JSON.parse(t);
        ok = true;
      } catch {
        const cleaned = this.stripOuterWrappersAndExtract(t, localStages);
        try {
          nextVal = JSON.parse(cleaned);
          ok = true;
        } catch {
          try {
            nextVal = JSON.parse(jsonrepair(cleaned));
            this.pushStage(localStages, 'jsonrepair');
            ok = true;
          } catch {
            ok = false;
          }
        }
      }

      if (!ok) break;
      if (typeof nextVal === 'string') {
        current = nextVal;
        this.pushStage(localStages, 'unwrap_string');
        continue;
      }

      if (nextVal !== null && typeof nextVal === 'object') {
        for (const s of localStages) this.pushStage(stages, s);
        this.pushStage(stages, 'unwrap_string');
        return { value: nextVal, didUnwrap: true };
      }
      break;
    }

    // 超过最大解包深度仍为字符串或无法解出结构化目标：保留原始字符串不做过度解包
    return { value: strValue, didUnwrap: false };
  }

  /**
   * 保守 Schema 引导纠偏（禁止伪造必填项、禁止 Boolean("false")/Number("")/前导零损坏）
   */
  private coerceWithJsonSchema(
    value: unknown,
    schemaNode: JSONSchema7 | boolean | undefined,
    rootSchema: JSONSchema7 | undefined,
    stages: RobustRepairStage[],
    seen: WeakSet<object>,
    depth: number,
    maxDepth: number,
  ): unknown {
    if (depth > maxDepth) {
      throw new Error(`Maximum JSON nesting depth (${maxDepth}) exceeded`);
    }

    if (value !== null && typeof value === 'object') {
      if (seen.has(value)) {
        throw new Error('Circular reference detected in JSON structure');
      }
      seen.add(value);
      try {
        return this.coerceObjectOrArray(value, schemaNode, rootSchema, stages, seen, depth, maxDepth);
      } finally {
        seen.delete(value);
      }
    }

    const resolved = this.resolveSchemaNode(schemaNode, rootSchema);
    if (!resolved) return value;

    const types = this.getSchemaTypes(resolved);
    const allowsString = types.includes('string');

    // 字符串化嵌套对象/数组解包
    if (typeof value === 'string' && !allowsString && (types.includes('object') || types.includes('array'))) {
      const expected = types.includes('array') && !types.includes('object') ? 'array' : 'object';
      const inner = this.parseJson(value, { expectType: expected, maxUnwrapDepth: 2 });
      if (inner.ok && inner.value !== null && typeof inner.value === 'object') {
        this.pushStage(stages, 'schema_coerce');
        return this.coerceWithJsonSchema(inner.value, resolved, rootSchema, stages, seen, depth, maxDepth);
      }
    }

    // 保守布尔纠偏
    if (types.includes('boolean') && !allowsString) {
      if (typeof value === 'string') {
        const norm = value.trim().toLowerCase();
        if (norm === 'true' || norm === '1' || norm === 'yes') {
          this.pushStage(stages, 'schema_coerce');
          return true;
        }
        if (norm === 'false' || norm === '0' || norm === 'no') {
          this.pushStage(stages, 'schema_coerce');
          return false;
        }
      } else if (typeof value === 'number') {
        if (value === 1) {
          this.pushStage(stages, 'schema_coerce');
          return true;
        }
        if (value === 0) {
          this.pushStage(stages, 'schema_coerce');
          return false;
        }
      }
      return value;
    }

    // 保守数值/整数纠偏
    if ((types.includes('number') || types.includes('integer')) && !allowsString) {
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed && STRICT_NUMBER_REGEX.test(trimmed)) {
          const isIntTarget = types.includes('integer') && !types.includes('number');
          if (INTEGER_REGEX.test(trimmed)) {
            const num = Number(trimmed);
            if (Number.isSafeInteger(num)) {
              this.pushStage(stages, 'schema_coerce');
              return num;
            }
            // 超过 MAX_SAFE_INTEGER 的长整数串保留原串防精度丢失
            return value;
          }
          if (!isIntTarget) {
            const num = Number(trimmed);
            if (Number.isFinite(num)) {
              this.pushStage(stages, 'schema_coerce');
              return num;
            }
          }
        }
      }
      return value;
    }

    return value;
  }

  private coerceObjectOrArray(
    value: object,
    schemaNode: JSONSchema7 | boolean | undefined,
    rootSchema: JSONSchema7 | undefined,
    stages: RobustRepairStage[],
    seen: WeakSet<object>,
    depth: number,
    maxDepth: number,
  ): unknown {
    const resolved = this.resolveSchemaNode(schemaNode, rootSchema);

    if (Array.isArray(value)) {
      const itemSchema = resolved?.items;
      return value.map((item, idx) => {
        const subSchema = Array.isArray(itemSchema) ? itemSchema[idx] : itemSchema;
        return this.coerceWithJsonSchema(item, subSchema, rootSchema, stages, seen, depth + 1, maxDepth);
      });
    }

    const obj = value as Record<string, unknown>;
    if (!resolved) {
      // 无 schema 时仍做深度与环检查
      const copy: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        copy[k] = this.coerceWithJsonSchema(v, undefined, rootSchema, stages, seen, depth + 1, maxDepth);
      }
      return copy;
    }

    const hasUnresolvedUnion = Boolean(resolved.anyOf || resolved.oneOf);
    const props = resolved.properties || {};
    const declaredKeys = new Set(Object.keys(props));
    const strictAdditionalFalse = resolved.additionalProperties === false && !hasUnresolvedUnion;

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (strictAdditionalFalse && !declaredKeys.has(k)) {
        this.pushStage(stages, 'strip_extra_keys');
        continue;
      }
      const propSchema = Object.prototype.hasOwnProperty.call(props, k)
        ? props[k]
        : resolved.additionalProperties && typeof resolved.additionalProperties === 'object'
          ? resolved.additionalProperties
          : undefined;
      out[k] = this.coerceWithJsonSchema(v, propSchema, rootSchema, stages, seen, depth + 1, maxDepth);
    }

    return out;
  }

  private resolveSchemaNode(
    schemaNode: JSONSchema7 | boolean | undefined,
    rootSchema: JSONSchema7 | undefined,
    refSeen = new Set<string>(),
  ): JSONSchema7 | undefined {
    if (!schemaNode || typeof schemaNode !== 'object') return undefined;
    if (schemaNode.$ref && rootSchema) {
      if (refSeen.has(schemaNode.$ref)) return undefined;
      refSeen.add(schemaNode.$ref);
      const target = this.lookupJsonPointer(rootSchema, schemaNode.$ref);
      if (target) {
        return this.resolveSchemaNode(target, rootSchema, refSeen);
      }
    }

    // 处理平凡 nullable 联合：{ anyOf: [T, { type: 'null' }] }
    const union = schemaNode.anyOf || schemaNode.oneOf;
    if (Array.isArray(union)) {
      const nonNullBranches = union.filter(
        (b): b is JSONSchema7 => typeof b === 'object' && b !== null && b.type !== 'null',
      );
      if (nonNullBranches.length === 1 && union.length === 2) {
        return this.resolveSchemaNode(nonNullBranches[0], rootSchema, refSeen);
      }
    }

    return schemaNode;
  }

  private lookupJsonPointer(root: JSONSchema7, pointer: string): JSONSchema7 | undefined {
    if (!pointer.startsWith('#/')) return undefined;
    const parts = pointer
      .slice(2)
      .split('/')
      .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
    let cur: any = root;
    for (const part of parts) {
      if (!cur || typeof cur !== 'object') return undefined;
      cur = cur[part];
    }
    return cur && typeof cur === 'object' ? (cur as JSONSchema7) : undefined;
  }

  private getSchemaTypes(node: JSONSchema7): string[] {
    if (Array.isArray(node.type)) return node.type;
    if (typeof node.type === 'string') return [node.type];
    if (node.properties) return ['object'];
    if (node.items) return ['array'];
    return [];
  }

  private inferExpectType(schema?: JSONSchema7): 'object' | 'array' | 'string' | 'any' {
    if (!schema) return 'any';
    if (schema.type === 'object' || schema.properties) return 'object';
    if (schema.type === 'array' || schema.items) return 'array';
    if (schema.type === 'string') return 'string';
    return 'any';
  }

  private pushStage(stages: RobustRepairStage[], stage: RobustRepairStage): void {
    if (!stages.includes(stage)) {
      stages.push(stage);
    }
  }
}

function isZodErrorLike(err: unknown): err is z.ZodError {
  return Boolean(err && typeof err === 'object' && Array.isArray((err as any).issues));
}
