import { describe, it, expect } from 'vitest';
import { isSafeUrl, sanitizeUrl } from '../../src/utils/sanitize-url';

describe('sanitize-url utility (UT-UI-06, REQ-01-12)', () => {
  it('放行标准安全 http / https / mailto / tel 协议', () => {
    expect(isSafeUrl('http://example.com')).toBe(true);
    expect(isSafeUrl('https://example.com/api/test?q=1#hash')).toBe(true);
    expect(isSafeUrl('mailto:support@platform.local')).toBe(true);
    expect(isSafeUrl('tel:+8613800000001')).toBe(true);
  });

  it('放行中台合法相对路径与哈希锚点', () => {
    expect(isSafeUrl('/workflow/tasks')).toBe(true);
    expect(isSafeUrl('./details/123')).toBe(true);
    expect(isSafeUrl('../back')).toBe(true);
    expect(isSafeUrl('#section-3')).toBe(true);
    expect(isSafeUrl('?page=2&limit=20')).toBe(true);
  });

  it('严格拦截 javascript: 及其大小写变体伪协议', () => {
    expect(isSafeUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeUrl('JAVASCRIPT:void(0)')).toBe(false);
    expect(isSafeUrl('   javascript:alert(document.cookie)')).toBe(false);
    expect(isSafeUrl('java\0script:alert(1)')).toBe(false);
    expect(isSafeUrl('jav&#x61;script:alert(1)')).toBe(false);
  });

  it('严格拦截 data: 伪协议与 vbscript: 攻击向量', () => {
    expect(isSafeUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeUrl('DATA:application/javascript,alert(1)')).toBe(false);
    expect(isSafeUrl('vbscript:msgbox("hacked")')).toBe(false);
    expect(isSafeUrl('VBSCRIPT:test')).toBe(false);
  });

  it('空字符串或无参数时安全判定', () => {
    expect(isSafeUrl('')).toBe(false);
    expect(isSafeUrl('   ')).toBe(false);
    expect(isSafeUrl(null as any)).toBe(false);
    expect(isSafeUrl(undefined as any)).toBe(false);
  });

  it('sanitizeUrl 返回安全 URL 或兜底安全链接', () => {
    expect(sanitizeUrl('https://safe.com')).toBe('https://safe.com');
    expect(sanitizeUrl('/app/tasks')).toBe('/app/tasks');
    expect(sanitizeUrl('javascript:alert(1)')).toBe('about:blank');
    expect(sanitizeUrl('data:text/html,xss', '#')).toBe('#');
  });
});
