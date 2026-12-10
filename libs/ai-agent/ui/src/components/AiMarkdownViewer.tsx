import React, { useMemo } from 'react';
import { marked, type Token } from 'marked';
import DOMPurify from 'dompurify';
import { AgentLocaleMessages } from '@supertoolmarket/ai-agent-core';
import { isSafeUrl } from '../utils/sanitize-url';
import { CodeBlock } from './CodeBlock';

export interface AiMarkdownViewerProps {
  /** Markdown 纯文本内容 */
  content: string;
  /** 是否处于流式生成输出中（用于未闭合代码围栏容错） */
  isStreaming?: boolean;
  /** 自定义外层类名 */
  className?: string;
  /** 超链接点击拦截回调（违规伪协议将被阻断触发） */
  onLinkClick?: (href: string, event: React.MouseEvent<HTMLAnchorElement>) => void;
  /** 当前语言环境 */
  locale?: string;
  /** 国际化文案覆盖 */
  i18n?: Partial<AgentLocaleMessages>;
}

/**
 * 闭合未完成的代码块围栏（流式吐字容错）
 */
function autoCloseCodeBlocks(markdown: string): string {
  const fenceMatches = markdown.match(/```/g);
  if (fenceMatches && fenceMatches.length % 2 !== 0) {
    return `${markdown}\n\`\`\`\n`;
  }
  return markdown;
}

/**
 * 获取环境适配的 DOMPurify 实例
 */
function getPurifyInstance() {
  return DOMPurify(window);
}

/**
 * 最终边界 DOMPurify 净化 (Sanitize-at-the-boundary)
 */
function sanitizeHtml(rawHtml: string): string {
  const purify = getPurifyInstance();

  // 挂载钩子：为 <a> 强制注入 target="_blank" rel="noopener noreferrer"，并严格校验 href
  purify.removeHook('afterSanitizeAttributes');
  purify.addHook('afterSanitizeAttributes', (node: Element) => {
    if (node.tagName === 'A') {
      const href = node.getAttribute('href') || '';
      if (!isSafeUrl(href)) {
        node.removeAttribute('href');
      } else {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    }
  });

  const clean = purify.sanitize(rawHtml, {
    USE_PROFILES: { html: true },
    ADD_ATTR: ['target', 'rel'],
  });

  return clean;
}

/**
 * AI 富文本安全 Markdown 查看器
 * 1. 严格支持 GFM 规范（表格、引用、列表、删除线、代码块）；
 * 2. 代码块独立提取为 <CodeBlock /> 组件，支持语言徽标、行号展示与一键复制；
 * 3. 最终出口 DOMPurify 净化，杜绝 XSS 注入；
 * 4. 协议白名单拦截，阻断 javascript: 等伪协议触发跳转或回调；
 * 5. 流式打字机未闭合围栏自动容错。
 */
export function AiMarkdownViewer({
  content = '',
  isStreaming = false,
  className = '',
  onLinkClick,
  locale,
  i18n,
}: AiMarkdownViewerProps) {
  const preparedMarkdown = useMemo(() => {
    if (!content) return '';
    return isStreaming ? autoCloseCodeBlocks(content) : content;
  }, [content, isStreaming]);

  // 解析 Markdown AST Tokens
  const tokenGroups = useMemo(() => {
    if (!preparedMarkdown) return [];

    const tokens = marked.lexer(preparedMarkdown);

    type Group =
      | { type: 'code'; code: string; language?: string }
      | { type: 'html'; html: string };

    const groups: Group[] = [];
    let currentHtmlTokens: Token[] = [];

    const flushHtmlTokens = () => {
      if (currentHtmlTokens.length > 0) {
        const rawHtml = marked.parser(currentHtmlTokens);
        groups.push({ type: 'html', html: sanitizeHtml(rawHtml) });
        currentHtmlTokens = [];
      }
    };

    for (const token of tokens) {
      if (token.type === 'code') {
        flushHtmlTokens();
        groups.push({
          type: 'code',
          code: token.text,
          language: token.lang,
        });
      } else {
        currentHtmlTokens.push(token);
      }
    }

    flushHtmlTokens();
    return groups;
  }, [preparedMarkdown]);

  // 容器事件代理拦截危险链接与自定义回调
  const handleContainerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (e.target as HTMLElement).closest('a');
    if (!anchor) return;

    const href = anchor.getAttribute('href') || '';
    if (!isSafeUrl(href)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    if (onLinkClick) {
      e.preventDefault();
      onLinkClick(href, e as unknown as React.MouseEvent<HTMLAnchorElement>);
    }
  };

  return (
    <div
      data-testid="ai-markdown-viewer"
      onClick={handleContainerClick}
      className={`text-sm leading-relaxed text-foreground select-text space-y-3 stm-markdown-prose ${className}`}
    >
      {tokenGroups.map((group, idx) => {
        if (group.type === 'code') {
          return (
            <CodeBlock
              key={`code-${idx}`}
              code={group.code}
              language={group.language}
              locale={locale}
              i18n={i18n}
            />
          );
        }
        return (
          <div
            key={`html-${idx}`}
            dangerouslySetInnerHTML={{ __html: group.html }}
            className="space-y-2 stm-markdown-html [&_h1]:!text-base [&_h1]:!font-bold [&_h1]:!mt-3 [&_h1]:!mb-1.5 [&_h1]:!text-foreground [&_h2]:!text-sm [&_h2]:!font-semibold [&_h2]:!mt-2.5 [&_h2]:!mb-1 [&_h2]:!text-foreground [&_h3]:!text-xs [&_h3]:!font-semibold [&_h3]:!mt-2 [&_h3]:!mb-1 [&_h3]:!text-foreground [&_p]:leading-relaxed [&_table]:w-full [&_table]:border-collapse [&_table]:my-3 [&_table]:text-xs [&_table]:rounded-lg [&_table]:border [&_table]:border-border [&_table_th]:border [&_table_th]:border-border [&_table_th]:bg-muted/70 [&_table_th]:px-3.5 [&_table_th]:py-2 [&_table_th]:text-left [&_table_th]:font-semibold [&_table_th]:text-foreground [&_table_td]:border [&_table_td]:border-border [&_table_td]:px-3.5 [&_table_td]:py-2 [&_table_td]:text-foreground/90 [&_table_tbody_tr:nth-child(even)]:bg-muted/20 hover:[&_table_tbody_tr]:bg-muted/40 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_blockquote]:border-l-2 [&_blockquote]:border-primary/50 [&_blockquote]:pl-3 [&_blockquote]:italic [&_blockquote]:text-muted-foreground [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2 hover:[&_a]:text-primary/80 [&_code]:bg-muted/80 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded [&_code]:text-xs [&_code]:font-mono [&_code]:text-foreground/90"
          />
        );
      })}
    </div>
  );
}
