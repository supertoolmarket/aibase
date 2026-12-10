/**
 * 校验 URL 是否安全（协议白名单校验，杜绝 XSS 注入）
 * 仅允许 http:, https:, mailto:, tel: 协议及合法相对路径。
 * 严禁 javascript:, data:, vbscript: 等危险伪协议。
 */
export function isSafeUrl(url: unknown): boolean {
  if (typeof url !== 'string') {
    return false;
  }

  const trimmed = url.trim();
  if (!trimmed) {
    return false;
  }

  // 严格拦截危险协议前缀与畸变字符
  const dangerousProtocols = [
    'javascript:',
    'data:',
    'vbscript:',
    'blob:',
    'file:',
  ];

  // 移除空白与空字符以防绕过
  const normalized = trimmed.replace(/[\0\s]+/g, '').toLowerCase();
  for (const protocol of dangerousProtocols) {
    if (normalized.startsWith(protocol)) {
      return false;
    }
  }

  // 安全相对路径放行
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../') ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('?')
  ) {
    return true;
  }

  // 安全绝对协议放行
  const safeProtocols = ['http://', 'https://', 'mailto:', 'tel:'];
  for (const protocol of safeProtocols) {
    if (normalized.startsWith(protocol)) {
      return true;
    }
  }

  // 其余未声明协议一律拦截
  return false;
}

/**
 * 获取净化后的安全 URL，若不合法则降级为 fallback (默认 'about:blank')
 */
export function sanitizeUrl(url: unknown, fallback = 'about:blank'): string {
  return isSafeUrl(url) ? (url as string).trim() : fallback;
}

/**
 * 兼容旧命名别名
 */
export const getSafeUrl = sanitizeUrl;
