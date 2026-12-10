/**
 * 安全提取异常信息或返回降级文案
 */
export function extractErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof (err as any).message === 'string' && (err as any).message) {
    return (err as any).message;
  }
  return fallback;
}
