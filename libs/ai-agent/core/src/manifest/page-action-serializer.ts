import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { PageActionManifest, SerializedToolDefinition } from './page-action.interface';

/**
 * Check whether an action is available in the current viewport state.
 */
export function isPageActionAvailable(action?: PageActionManifest | null): boolean {
  if (!action) return false;
  if (typeof action.available === 'function') {
    try {
      return Boolean(action.available());
    } catch {
      return false;
    }
  }
  if (typeof action.available === 'boolean') {
    return action.available;
  }
  return true;
}

/**
 * 将 PageAction 的参数定义（ZodType 或纯 JSON Schema）序列化为标准 JSON Schema
 */
export function serializePageActionParameters(
  parameters?: z.ZodType<any> | Record<string, any>
): Record<string, any> {
  if (!parameters) {
    return { type: 'object', properties: {} };
  }
  // 若传入的是 Zod Schema (具有 _def 或 safeParse)
  if (
    typeof (parameters as any)?._def === 'object' ||
    typeof (parameters as any)?.safeParse === 'function'
  ) {
    const rawSchema = zodToJsonSchema(parameters as any, {
      target: 'jsonSchema7',
      $refStrategy: 'none',
    }) as any;
    // 移除外层 $schema 避免部分模型客户端协议报未知关键字警告
    const { $schema, ...clean } = rawSchema;
    return clean;
  }
  // 已经是纯 JSON Schema 对象
  return parameters;
}

/**
 * 将活动 PageAction 清单转换为适用于 AI SDK / 大模型调用的 tools 映射结构
 * 物理过滤：自动剔除 available 为 false 的动作
 */
export function serializePageActionsToTools(
  actions?: PageActionManifest[],
  existingTools?: Record<string, any>,
  extraTools?: Record<string, any>
): Record<string, any> | undefined {
  const result: Record<string, any> = {};

  if (existingTools && typeof existingTools === 'object') {
    Object.assign(result, existingTools);
  }
  if (extraTools && typeof extraTools === 'object') {
    Object.assign(result, extraTools);
  }

  if (Array.isArray(actions)) {
    for (const action of actions) {
      if (!action || !action.name) continue;
      // 🌟 Plan 06 物理过滤器：过滤掉当前处于不可用状态的动作
      if (!isPageActionAvailable(action)) continue;

      result[action.name] = {
        description: action.description || action.label || action.name,
        parameters: serializePageActionParameters(action.parameters),
      };
    }
  }

  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * 将活跃且可用的 PageAction 清单序列化为标准纯 JSON 格式工具定义快照
 * 去除执行函数与 Zod 对象，供跨路由与切签握手回传
 */
export function serializeActiveToolsSnapshot(
  actions?: PageActionManifest[]
): SerializedToolDefinition[] {
  if (!Array.isArray(actions)) return [];
  const snapshot: SerializedToolDefinition[] = [];
  for (const action of actions) {
    if (!action || !action.name) continue;
    if (!isPageActionAvailable(action)) continue;

    snapshot.push({
      name: action.name,
      description: action.description || action.label || action.name,
      parameters: serializePageActionParameters(action.parameters),
    });
  }
  return snapshot;
}
