/** Instance-wide operations are not tenant-delegable in a multi-tenant deployment. */
export interface InstanceOperatorContext {
  deploymentMode?: 'singleTenant' | 'multiTenant';
  hasTenantContext?: boolean;
  isSystemTenant?: boolean;
  isPlatformOperator?: boolean;
  isTenantSuperAdmin?: boolean;
  passwordResetRequired?: boolean;
}

export function canOperateInstance(ctx: InstanceOperatorContext): boolean {
  if (!ctx.hasTenantContext || ctx.passwordResetRequired) return false;
  if (ctx.deploymentMode === 'singleTenant') return ctx.isTenantSuperAdmin === true && ctx.isSystemTenant === false;
  if (ctx.deploymentMode === 'multiTenant') return ctx.isPlatformOperator === true && ctx.isSystemTenant === true;
  return false;
}
