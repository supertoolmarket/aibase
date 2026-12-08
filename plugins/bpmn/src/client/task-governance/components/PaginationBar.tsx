import React from 'react';
import { Button, useTranslation } from '@supertoolmarket/admin-ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui.js';

interface PaginationBarProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (newPage: number) => void;
  onPageSizeChange?: (newSize: number) => void;
}

export const PaginationBar: React.FC<PaginationBarProps> = ({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
}) => {
  const { t } = useTranslation('ui');
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-xs text-muted-foreground border-t bg-card/50">
      <div className="flex items-center gap-2">
        <span>
          {t('taskGov.pagination.total', '共')}{' '}
          <strong className="text-foreground font-medium">{total}</strong>{' '}
          {t('taskGov.pagination.records', '条记录')}
        </span>
        {onPageSizeChange && (
          <div className="flex items-center gap-1.5 ml-2">
            <span>{t('taskGov.pagination.perPage', '每页')}</span>
            <Select
              value={String(pageSize)}
              onValueChange={(val) => onPageSizeChange(Number(val))}
            >
              <SelectTrigger className="h-7 w-[70px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="10">10</SelectItem>
                <SelectItem value="20">20</SelectItem>
                <SelectItem value="50">50</SelectItem>
                <SelectItem value="100">100</SelectItem>
              </SelectContent>
            </Select>
            <span>{t('taskGov.pagination.unit', '条')}</span>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        <span>
          {t('taskGov.pagination.page', '第')}{' '}
          <strong className="text-foreground font-medium">{page}</strong> / {totalPages}{' '}
          {t('taskGov.pagination.pageOf', '页')}
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="sm"
            className="h-7 w-7 p-0"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-7 w-7 p-0"
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
};
