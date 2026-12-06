import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { Button } from '../ui/button.js';
import { Input } from '../ui/input.js';

export interface PaginationBarProps {
  current: number;
  pageSize: number;
  total: number;
  onChange: (page: number, pageSize: number) => void;
  loading?: boolean;
  pageSizeOptions?: number[];
  className?: string;
}

const PAGINATION_COPY = {
  zh: {
    totalItems: (total: number) => `共 ${total} 条数据`,
    pageOf: (current: number, totalPages: number) => `第 ${current} / ${totalPages} 页`,
    firstPage: '首页',
    lastPage: '末页',
    prevPage: '上一页',
    nextPage: '下一页',
    perPage: (size: number) => `${size} 条/页`,
    jumpTo: '跳至',
    pageUnit: '页',
    jumpConfirm: '跳转',
  },
  en: {
    totalItems: (total: number) => `${total} items total`,
    pageOf: (current: number, totalPages: number) => `Page ${current} of ${totalPages}`,
    firstPage: 'First',
    lastPage: 'Last',
    prevPage: 'Previous',
    nextPage: 'Next',
    perPage: (size: number) => `${size} / page`,
    jumpTo: 'Go to',
    pageUnit: 'page',
    jumpConfirm: 'Go',
  },
  ja: {
    totalItems: (total: number) => `全 ${total} 件`,
    pageOf: (current: number, totalPages: number) => `${current} / ${totalPages} ページ`,
    firstPage: '先頭',
    lastPage: '末尾',
    prevPage: '前へ',
    nextPage: '次へ',
    perPage: (size: number) => `${size} 件/ページ`,
    jumpTo: '移動',
    pageUnit: 'ページ',
    jumpConfirm: '実行',
  },
} as const;

export type PageToken = number | 'ellipsis-left' | 'ellipsis-right';

/** 生成带省略号的标准页码序列（始终保留首页与末页，当前页前后各保留 1 页）。 */
export function buildPageTokens(current: number, totalPages: number): PageToken[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, idx) => idx + 1);
  }
  const safeCurrent = Math.max(1, Math.min(totalPages, current));
  const tokens: PageToken[] = [1];

  let start = Math.max(2, safeCurrent - 1);
  let end = Math.min(totalPages - 1, safeCurrent + 1);

  if (safeCurrent <= 3) {
    start = 2;
    end = 4;
  } else if (safeCurrent >= totalPages - 2) {
    start = totalPages - 3;
    end = totalPages - 1;
  }

  if (start > 2) tokens.push('ellipsis-left');
  for (let p = start; p <= end; p++) tokens.push(p);
  if (end < totalPages - 1) tokens.push('ellipsis-right');
  tokens.push(totalPages);
  return tokens;
}

/**
 * 通用标准列表底部分页控制条（支持首页/末页、页码切换、每页条数与指定页跳转，与 ListPage 标准对齐）
 */
export function PaginationBar({
  current,
  pageSize,
  total,
  onChange,
  loading = false,
  pageSizeOptions = [10, 20, 50, 100],
  className,
}: PaginationBarProps): React.ReactElement {
  const { i18n } = useTranslation();
  const langKey = (i18n.language || 'zh').slice(0, 2) as 'zh' | 'en' | 'ja';
  const copy = PAGINATION_COPY[langKey] || PAGINATION_COPY.zh;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safeCurrent = Math.max(1, Math.min(totalPages, current));
  const tokens = React.useMemo(() => buildPageTokens(safeCurrent, totalPages), [safeCurrent, totalPages]);
  const [jumpInput, setJumpInput] = React.useState('');

  const sizeOptions = React.useMemo(() => {
    const set = new Set([...pageSizeOptions, pageSize]);
    return Array.from(set).sort((a, b) => a - b);
  }, [pageSizeOptions, pageSize]);

  const commitJump = () => {
    const parsed = parseInt(jumpInput.trim(), 10);
    setJumpInput('');
    if (Number.isNaN(parsed)) return;
    const target = Math.max(1, Math.min(totalPages, parsed));
    if (target !== safeCurrent) {
      onChange(target, pageSize);
    }
  };

  return (
    <div
      className={cn(
        'flex flex-col lg:flex-row items-center justify-between gap-3 text-xs text-muted-foreground py-2',
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <span>{copy.totalItems(total)}</span>
        <span>·</span>
        <span>{copy.pageOf(safeCurrent, totalPages)}</span>
        <select
          aria-label="pageSize"
          value={pageSize}
          disabled={loading}
          onChange={(e) => onChange(1, Number(e.target.value))}
          className="h-7 px-2 rounded-md border border-input bg-background text-xs text-foreground"
        >
          {sizeOptions.map((sz) => (
            <option key={sz} value={sz}>
              {copy.perPage(sz)}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={safeCurrent <= 1 || loading}
          onClick={() => onChange(1, pageSize)}
          aria-label={copy.firstPage}
          title={copy.firstPage}
          className="h-7 w-7 p-0"
        >
          <ChevronsLeft className="h-3.5 w-3.5" />
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={safeCurrent <= 1 || loading}
          onClick={() => onChange(safeCurrent - 1, pageSize)}
          className="h-7 px-2 gap-1"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
          <span>{copy.prevPage}</span>
        </Button>

        <div className="flex items-center gap-1">
          {tokens.map((token) =>
            typeof token === 'number' ? (
              <Button
                key={token}
                type="button"
                variant={token === safeCurrent ? 'default' : 'outline'}
                size="sm"
                disabled={loading}
                onClick={() => token !== safeCurrent && onChange(token, pageSize)}
                className="h-7 min-w-7 px-2 font-mono text-xs"
              >
                {token}
              </Button>
            ) : (
              <span key={token} className="px-1 text-muted-foreground select-none">
                …
              </span>
            ),
          )}
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={safeCurrent >= totalPages || loading}
          onClick={() => onChange(safeCurrent + 1, pageSize)}
          className="h-7 px-2 gap-1"
        >
          <span>{copy.nextPage}</span>
          <ChevronRight className="h-3.5 w-3.5" />
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={safeCurrent >= totalPages || loading}
          onClick={() => onChange(totalPages, pageSize)}
          aria-label={copy.lastPage}
          title={copy.lastPage}
          className="h-7 w-7 p-0"
        >
          <ChevronsRight className="h-3.5 w-3.5" />
        </Button>

        {totalPages > 1 && (
          <div className="flex items-center gap-1.5 ml-1.5">
            <span>{copy.jumpTo}</span>
            <Input
              type="number"
              min={1}
              max={totalPages}
              aria-label="jumpPage"
              value={jumpInput}
              disabled={loading}
              onChange={(e) => setJumpInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitJump();
                }
              }}
              placeholder={String(safeCurrent)}
              className="h-7 w-14 px-2 text-xs font-mono text-center"
            />
            <span>{copy.pageUnit}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading || !jumpInput.trim()}
              onClick={commitJump}
              className="h-7 px-2 text-xs"
            >
              {copy.jumpConfirm}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
