import { useAuthStore, type FieldMode } from '../stores/auth.store.js';

/**
 * 获取当前登录成员在当前租户下对指定字段权限点的三态模式：'editable' | 'readonly' | 'hidden'。
 * 超级管理员 / 平台运营或未显式配置的字段默认返回 'editable'。
 */
export function useFieldPermission(code: string): FieldMode {
  const permissions = useAuthStore((s) => s.permissions);
  const isPlatformOperator = useAuthStore((s) => s.isPlatformOperator);
  const fieldModes = useAuthStore((s) => s.fieldModes);

  if (isPlatformOperator || permissions.includes('*')) {
    return 'editable';
  }
  return fieldModes[code] ?? 'editable';
}

export function useFieldPermissions(): Record<string, FieldMode> {
  return useAuthStore((s) => s.fieldModes);
}
