/**
 * 动态模块装配期唯一标识 Symbol（用于深度哈希与连续请求中的动态模块实例精准对齐，免疫运行时属性漂移）
 */
export const AI_AGENT_DYNAMIC_MODULE_ID = Symbol('AI_AGENT_DYNAMIC_MODULE_ID');
export const AI_AGENT_CONTEXT_RESOLVER = Symbol('AI_AGENT_CONTEXT_RESOLVER');

/**
 * 解包 NestJS forwardRef 引用对象
 */
export function unwrapForwardRef<T = any>(target: T): T {
  if (target && typeof target === 'object' && typeof (target as any).forwardRef === 'function') {
    return (target as any).forwardRef();
  }
  return target;
}


