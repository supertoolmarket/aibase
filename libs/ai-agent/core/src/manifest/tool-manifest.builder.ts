import { z } from 'zod';
import { ErrorCode } from '../enums/error-code';
import { ExecutionMode } from '../enums/execution-mode';
import { BusinessException } from '../exceptions/business-exception';
import {
  BaseToolManifest,
  ClientToolManifest,
  ServerToolManifest,
  ToolManifest,
} from './tool-manifest.interface';

/** 工具名称正则契约：1~64 位字母、数字、下划线或连字符 */
export const TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * 校验对象是否为合法 Zod Schema 实例（兼容跨包依赖多实例场景）
 */
function isZodSchema(value: unknown): value is z.ZodTypeAny {
  if (value instanceof z.ZodType) {
    return true;
  }
  return (
    typeof value === 'object' &&
    value !== null &&
    ('_zod' in value || '_def' in value) &&
    typeof (value as { safeParse?: unknown }).safeParse === 'function'
  );
}

/**
 * 校验同构工具契约公共基础字段与双 Schema 强约束
 */
function validateCommonManifestFields<TParams, TResult>(
  config: Omit<BaseToolManifest<TParams, TResult>, 'target'>,
): void {
  if (!config || typeof config !== 'object') {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      'Tool manifest configuration must be a valid object.',
    );
  }

  if (typeof config.name !== 'string' || !TOOL_NAME_PATTERN.test(config.name)) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Invalid tool name "${String(config.name)}". Must match ${TOOL_NAME_PATTERN.source}.`,
    );
  }

  if (typeof config.label !== 'string' || config.label.trim().length === 0) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Tool "${config.name}" must specify a non-empty label.`,
    );
  }

  if (typeof config.description !== 'string' || config.description.trim().length === 0) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Tool "${config.name}" must specify a non-empty description.`,
    );
  }

  if (!isZodSchema(config.parameters)) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Tool "${config.name}" parameters must be a valid Zod schema.`,
    );
  }

  if (
    config.wireSchema !== undefined &&
    (config.wireSchema === null ||
      typeof config.wireSchema !== 'object' ||
      Array.isArray(config.wireSchema))
  ) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Tool "${config.name}" wireSchema must be a Zod schema or JSON Schema object.`,
    );
  }

  if (!isZodSchema(config.outputSchema)) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Tool "${config.name}" outputSchema must be a valid Zod schema.`,
    );
  }

  if (
    config.executionMode !== undefined &&
    !Object.values(ExecutionMode).includes(config.executionMode)
  ) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Tool "${config.name}" has unsupported executionMode: ${String(config.executionMode)}.`,
    );
  }

  if (config.terminal !== undefined && typeof config.terminal !== 'boolean') {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Tool "${config.name}" terminal must be a boolean if provided.`,
    );
  }

  if (config.executionTimeoutMs !== undefined) {
    if (
      typeof config.executionTimeoutMs !== 'number' ||
      !Number.isFinite(config.executionTimeoutMs) ||
      config.executionTimeoutMs <= 0
    ) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `Tool "${config.name}" executionTimeoutMs must be a positive finite number if provided.`,
      );
    }
  }
}

/**
 * 声明并强校验服务端原子工具契约
 */
export function defineServerTool<TParams = any, TResult = any>(
  config: Omit<ServerToolManifest<TParams, TResult>, 'target'>,
): ServerToolManifest<TParams, TResult> {
  validateCommonManifestFields(config);

  if (typeof config.execute !== 'function') {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Server tool "${config.name}" must provide an execute function.`,
    );
  }

  return {
    ...config,
    target: 'server',
    executionMode: config.executionMode ?? ExecutionMode.AUTONOMOUS,
  };
}

/**
 * 声明并强校验客户端前端工具契约
 */
export function defineClientTool<TParams = any, TResult = any>(
  config: Omit<ClientToolManifest<TParams, TResult>, 'target'>,
): ClientToolManifest<TParams, TResult> {
  validateCommonManifestFields(config);

  if (config.isWriteOperation === true) {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Client tool "${config.name}" cannot declare isWriteOperation: true.`,
    );
  }

  if (config.execute !== undefined && typeof config.execute !== 'function') {
    throw new BusinessException(
      ErrorCode.AI_TOOL_VALIDATION_FAILED,
      `Client tool "${config.name}" execute property must be a function if provided.`,
    );
  }

  return {
    ...config,
    target: 'client',
    executionMode: config.executionMode ?? ExecutionMode.AUTONOMOUS,
  };
}

/**
 * 类型守卫：判定清单是否为服务端执行工具
 */
export function isServerTool<TParams = any, TResult = any>(
  manifest: ToolManifest<TParams, TResult>,
): manifest is ServerToolManifest<TParams, TResult> {
  return Boolean(manifest && manifest.target === 'server' && typeof manifest.execute === 'function');
}

/**
 * 类型守卫：判定清单是否为客户端执行工具
 */
export function isClientTool<TParams = any, TResult = any>(
  manifest: ToolManifest<TParams, TResult>,
): manifest is ClientToolManifest<TParams, TResult> {
  return Boolean(manifest && manifest.target === 'client');
}
