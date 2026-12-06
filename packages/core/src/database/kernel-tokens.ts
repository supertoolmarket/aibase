/**
 * 内核私有依赖注入令牌（Symbol 级私有唯一，严禁对外导出，防止通过 ModuleRef.get 字符串跨模块检索）
 */
export const KERNEL_PG_POOL = Symbol('KERNEL_PG_POOL');
export const KERNEL_DRIZZLE = Symbol('KERNEL_DRIZZLE');
