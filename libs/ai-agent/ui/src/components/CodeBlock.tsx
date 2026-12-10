import React, { useState, useCallback } from 'react';
import { Copy, Check } from 'lucide-react';
import { AgentLocaleMessages } from '@supertoolmarket/ai-agent-core';
import { getLocaleDictionary } from '../locales';

export interface CodeBlockProps {
  /** 源码字符串 */
  code: string;
  /** 代码语言（如 ts, js, json, sql, xml, bash 等） */
  language?: string;
  /** 是否展示行号 (默认 true) */
  showLineNumbers?: boolean;
  /** 复制代码回调 */
  onCopy?: (code: string) => void;
  /** 自定义类名 */
  className?: string;
  /** 当前语言环境 */
  locale?: string;
  /** 国际化文案覆盖 */
  i18n?: Partial<AgentLocaleMessages>;
}

interface Token {
  text: string;
  className?: string;
}

const JS_KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'import', 'export', 'default',
  'from', 'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break',
  'continue', 'async', 'await', 'class', 'extends', 'interface', 'type',
  'new', 'this', 'super', 'try', 'catch', 'finally', 'throw', 'typeof',
  'instanceof', 'void', 'delete', 'in', 'of', 'true', 'false', 'null', 'undefined',
]);

const SQL_KEYWORDS = new Set([
  'select', 'from', 'where', 'insert', 'into', 'update', 'delete', 'join',
  'left', 'right', 'inner', 'outer', 'cross', 'on', 'group', 'by', 'order',
  'having', 'limit', 'offset', 'and', 'or', 'not', 'as', 'table', 'create',
  'alter', 'drop', 'index', 'view', 'set', 'values', 'distinct', 'case',
  'when', 'then', 'end', 'is', 'like', 'between', 'exists',
  'count', 'sum', 'avg', 'min', 'max',
]);

const PY_KEYWORDS = new Set([
  'def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'try',
  'except', 'finally', 'with', 'as', 'import', 'from', 'in', 'is', 'not',
  'and', 'or', 'pass', 'break', 'continue', 'lambda', 'yield', 'global',
  'nonlocal', 'assert', 'del', 'raise', 'True', 'False', 'None',
]);

/**
 * 极简安全的语法高亮切分（纯文本 Token 映射，杜绝 XSS）
 */
function tokenizeLine(line: string, lang: string): Token[] {
  if (!line) return [{ text: ' ' }];

  const normLang = (lang || '').toLowerCase();
  const isSql = normLang === 'sql';
  const isPy = normLang === 'python' || normLang === 'py';
  const isJsLike =
    normLang === 'javascript' ||
    normLang === 'js' ||
    normLang === 'typescript' ||
    normLang === 'ts' ||
    normLang === 'jsx' ||
    normLang === 'tsx';

  // 单行注释检测
  if (isSql && line.trimStart().startsWith('--')) {
    return [{ text: line, className: 'text-slate-500 dark:text-zinc-500 italic' }];
  }
  if ((isJsLike || !normLang) && line.trimStart().startsWith('//')) {
    return [{ text: line, className: 'text-slate-500 dark:text-zinc-500 italic' }];
  }
  if (isPy && line.trimStart().startsWith('#')) {
    return [{ text: line, className: 'text-slate-500 dark:text-zinc-500 italic' }];
  }

  // 通用正则切分：字符串、标识符/关键词、数字、运算符
  const regex = /(".*?"|'.*?'|`.*?`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b|[=!<>+\-*/%&|^~]+|[(),;:{}[\]]|\s+)/g;
  const tokens: Token[] = [];
  let match: RegExpExecArray | null;
  let lastIndex = 0;

  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ text: line.slice(lastIndex, match.index) });
    }
    const str = match[0];
    lastIndex = regex.lastIndex;

    // 字符串
    if (
      (str.startsWith('"') && str.endsWith('"')) ||
      (str.startsWith("'") && str.endsWith("'")) ||
      (str.startsWith('`') && str.endsWith('`'))
    ) {
      tokens.push({ text: str, className: 'text-emerald-700 dark:text-emerald-300' });
    }
    // 数字
    else if (/^\d+(?:\.\d+)?$/.test(str)) {
      tokens.push({ text: str, className: 'text-amber-700 dark:text-amber-300' });
    }
    // 关键词
    else if (isJsLike && JS_KEYWORDS.has(str)) {
      tokens.push({ text: str, className: 'text-purple-700 dark:text-purple-400 font-semibold' });
    } else if (isSql && SQL_KEYWORDS.has(str.toLowerCase())) {
      tokens.push({ text: str, className: 'text-blue-700 dark:text-cyan-400 font-semibold' });
    } else if (isPy && PY_KEYWORDS.has(str)) {
      tokens.push({ text: str, className: 'text-purple-700 dark:text-purple-400 font-semibold' });
    }
    // 标点与运算符
    else if (/^[=!<>+\-*/%&|^~]+$/.test(str)) {
      tokens.push({ text: str, className: 'text-slate-800 dark:text-rose-300' });
    }
    // 普通文本/空白
    else {
      tokens.push({ text: str });
    }
  }

  if (lastIndex < line.length) {
    tokens.push({ text: line.slice(lastIndex) });
  }

  return tokens;
}

/**
 * 高质感代码块组件
 * 提供多语言标签展示、代码行号、横向自适应滚动与一键复制对勾动效。
 */
export function CodeBlock({
  code,
  language = 'text',
  showLineNumbers = true,
  onCopy,
  className = '',
  locale,
  i18n,
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const dict = getLocaleDictionary(locale, i18n);

  const handleCopy = useCallback(async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(code);
      }
      setCopied(true);
      onCopy?.(code);
      setTimeout(() => {
        setCopied(false);
      }, 2000);
    } catch {
      // 容错降级
      setCopied(false);
    }
  }, [code, onCopy]);

  const lines = code.split('\n');

  return (
    <div
      className={`relative my-3 rounded-lg border border-slate-200 dark:border-zinc-800 bg-[#f8fafc] dark:bg-[#0d1117] text-slate-900 dark:text-zinc-100 font-mono text-xs overflow-hidden shadow-xs ${className}`}
    >
      {/* 顶部标题栏 */}
      <div className="flex items-center justify-between px-3.5 py-1.5 bg-slate-100 dark:bg-[#161b22] border-b border-slate-200 dark:border-zinc-800/80 text-[11px] text-slate-600 dark:text-zinc-400 select-none">
        <span className="font-semibold uppercase tracking-wider text-slate-700 dark:text-zinc-300">
          {language || 'text'}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-slate-200/80 dark:hover:bg-zinc-800 text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
          title={copied ? dict.common.copied : dict.common.copy}
          aria-label={copied ? dict.common.copied : dict.common.copy}
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">{dict.common.copied}</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span className="text-[10px]">{dict.common.copy}</span>
            </>
          )}
        </button>
      </div>

      {/* 代码正文区 */}
      <div className="p-3 overflow-x-auto flex bg-[#f8fafc] dark:bg-[#0d1117]">
        {showLineNumbers && (
          <div className="pr-3 text-right text-slate-400 dark:text-zinc-600 select-none border-r border-slate-200 dark:border-zinc-800/80 mr-3 shrink-0">
            {lines.map((_, idx) => (
              <div key={idx} className="leading-relaxed">
                {idx + 1}
              </div>
            ))}
          </div>
        )}
        <pre
          className="flex-1 leading-relaxed whitespace-pre font-mono text-slate-900 dark:text-zinc-100 !bg-transparent !p-0 !m-0 !border-none !rounded-none"
          style={{ backgroundColor: 'transparent', padding: 0, margin: 0, border: 'none' }}
        >
          <code className="!bg-transparent !p-0 !m-0 !border-none" style={{ backgroundColor: 'transparent', padding: 0 }}>
            {lines.map((line, idx) => {
              const tokens = tokenizeLine(line, language);
              return (
                <div key={idx} className="leading-relaxed">
                  {tokens.map((token, tIdx) =>
                    token.className ? (
                      <span key={tIdx} className={token.className}>
                        {token.text}
                      </span>
                    ) : (
                      <span key={tIdx} className="text-slate-900 dark:text-zinc-100">
                        {token.text}
                      </span>
                    )
                  )}
                </div>
              );
            })}
          </code>
        </pre>
      </div>
    </div>
  );
}
