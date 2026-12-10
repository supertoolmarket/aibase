import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { AiMarkdownViewer } from '../../src/components/AiMarkdownViewer';

describe('AiMarkdownViewer XSS 防御与安全渗透专项 (UT-UI-10, UT-UI-11, REQ-01-12)', () => {
  beforeAll(() => {
    // 修复 happy-dom 环境 Node.prototype.nodeName getter 空字符串缺陷与 alert 缺失
    if (typeof window !== 'undefined') {
      if (!(window as any).alert) {
        (window as any).alert = vi.fn();
      }
      if (window.Node && window.Node.prototype) {
        const origDesc = Object.getOwnPropertyDescriptor(window.Node.prototype, 'nodeName');
        if (origDesc && origDesc.get) {
          Object.defineProperty(window.Node.prototype, 'nodeName', {
            get() {
              return (
                (this as any).tagName ||
                (this.nodeType === 3
                  ? '#text'
                  : this.nodeType === 8
                  ? '#comment'
                  : origDesc.get?.call(this) || '')
              );
            },
            configurable: true,
          });
        }
      }
    }
  });

  it('1. <script> 标签注入攻击：DOMPurify 彻底清除 script 标签', () => {
    const maliciousInput = '这是一段正常文字 <script>alert("xss-token")</script> 后续正常文字';
    const { container } = render(<AiMarkdownViewer content={maliciousInput} />);

    // 断言 script 标签完全被剥离
    expect(container.querySelector('script')).toBeNull();
    // 正常文本依然安全保留
    expect(screen.getByText(/这是一段正常文字/)).toBeDefined();
    expect(screen.getByText(/后续正常文字/)).toBeDefined();
  });

  it('2. 内联事件处理器与畸变属性注入：彻底剥离 onerror 属性', () => {
    (window as any).__xss_hacked = undefined;

    const maliciousInput = '图片测试：<img src="invalid-pic" onerror="window.__xss_hacked=true" />';
    const { container } = render(<AiMarkdownViewer content={maliciousInput} />);

    const img = container.querySelector('img');
    if (img) {
      expect(img.getAttribute('onerror')).toBeNull();
    }
    expect((window as any).__xss_hacked).toBeUndefined();
  });

  it('3. 超链接伪协议攻击：剔除 javascript: / vbscript: 链接', () => {
    const maliciousInput = '[点此领取奖品](javascript:alert(document.cookie))';
    const { container } = render(<AiMarkdownViewer content={maliciousInput} />);

    const anchor = container.querySelector('a');
    if (anchor) {
      const href = anchor.getAttribute('href');
      expect(href === null || href === '' || href === 'about:blank').toBe(true);
      expect(Boolean(href?.includes('javascript:'))).toBe(false);
    }
  });

  it('4. 违规链接阻止触发 onLinkClick，合法链接正常透传 (UT-UI-11)', () => {
    const onLinkClick = vi.fn();
    const mixedInput = `
[恶意链接](javascript:alert(1))
[合法链接](https://platform.local/dashboard)
`;

    const { container } = render(
      <AiMarkdownViewer content={mixedInput} onLinkClick={onLinkClick} />,
    );

    const links = container.querySelectorAll('a');
    expect(links.length).toBeGreaterThanOrEqual(1);

    // 点击恶意链接 (如果有渲染 a 标签)
    const maliciousLink = Array.from(links).find((el) => el.textContent?.includes('恶意链接'));
    if (maliciousLink) {
      fireEvent.click(maliciousLink);
      expect(onLinkClick).not.toHaveBeenCalled();
    }

    // 点击合法链接
    const safeLink = Array.from(links).find((el) => el.textContent?.includes('合法链接'));
    expect(safeLink).toBeDefined();
    if (safeLink) {
      fireEvent.click(safeLink);
      expect(onLinkClick).toHaveBeenCalledWith('https://platform.local/dashboard', expect.anything());
    }
  });

  it('5. 外部链接强制追加 target="_blank" rel="noopener noreferrer"', () => {
    const externalInput = '[外部系统跳转](https://open.example.com)';
    const { container } = render(<AiMarkdownViewer content={externalInput} />);

    const anchor = container.querySelector('a');
    expect(anchor).toBeDefined();
    expect(anchor?.getAttribute('target')).toBe('_blank');
    expect(anchor?.getAttribute('rel')).toBe('noopener noreferrer');
  });
});
