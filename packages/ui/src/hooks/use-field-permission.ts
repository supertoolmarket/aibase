import { useAuthStore, type FieldMode } from '../stores/auth.store.js';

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
