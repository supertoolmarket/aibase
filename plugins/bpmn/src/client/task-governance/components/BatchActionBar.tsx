import React from 'react';
import { Button, useTranslation } from '@supertoolmarket/admin-ui';
import { UserCheck, Bell, X } from 'lucide-react';

interface BatchActionBarProps {
  selectedCount: number;
  onReassign: () => void;
  onUrge: () => void;
  onClear: () => void;
}

export const BatchActionBar: React.FC<BatchActionBarProps> = ({
  selectedCount,
  onReassign,
  onUrge,
  onClear,
}) => {
  const { t } = useTranslation('ui');
  if (selectedCount === 0) return null;

  return (
    <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 px-4 py-2.5 rounded-full bg-slate-900/90 text-white shadow-2xl backdrop-blur-md border border-slate-700 animate-in fade-in slide-in-from-bottom-4 duration-200">
      <div className="text-xs font-medium pl-1">
        {t('taskGov.batchBar.selected', '已选中')}{' '}
        <span className="font-bold text-amber-400">{selectedCount}</span>{' '}
        {t('taskGov.batchBar.items', '项待办')}
      </div>
      <div className="h-4 w-px bg-slate-700" />
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          className="h-7 text-xs gap-1.5 bg-slate-800 hover:bg-slate-700 text-slate-100 border-slate-600"
          onClick={onReassign}
        >
          <UserCheck className="h-3.5 w-3.5 text-blue-400" />
          {t('taskGov.batchBar.batchReassign', '批量改派他人')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          className="h-7 text-xs gap-1.5 bg-slate-800 hover:bg-slate-700 text-slate-100 border-slate-600"
          onClick={onUrge}
        >
          <Bell className="h-3.5 w-3.5 text-amber-400" />
          {t('taskGov.batchBar.batchUrge', '批量催办')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 w-7 p-0 text-slate-400 hover:text-white hover:bg-slate-800 rounded-full"
          onClick={onClear}
          title={t('taskGov.batchBar.clearSelection', '取消选中')}
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
};
