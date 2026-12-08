import React, { useState, useEffect } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Badge,
  useTranslation,
} from '@supertoolmarket/admin-ui';
import { Loader2, FileSpreadsheet } from 'lucide-react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../ui.js';
import {
  taskGovernanceApi,
  type HandoffBatchItem,
  type HandoffBatchDetailItem,
} from '../task-governance.api.js';

interface HandoffDetailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  batch: HandoffBatchItem | null;
}

export const HandoffDetailDialog: React.FC<HandoffDetailDialogProps> = ({
  open,
  onOpenChange,
  batch,
}) => {
  const { t } = useTranslation('ui');
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<HandoffBatchDetailItem[]>([]);

  useEffect(() => {
    if (batch && open) {
      setLoading(true);
      taskGovernanceApi
        .listHandoffItems(batch.id)
        .then(setItems)
        .catch((err) => console.error('Failed to load batch items:', err))
        .finally(() => setLoading(false));
    } else {
      setItems([]);
    }
  }, [batch, open]);

  if (!batch) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[780px] max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <FileSpreadsheet className="h-5 w-5 text-primary" />
            {t('taskGov.handoff.detailTitle', '交接资产明细快照 — {{batchNo}}', { batchNo: batch.batchNo })}
          </DialogTitle>
        </DialogHeader>

        <div className="grid grid-cols-3 gap-2 py-2 text-xs rounded-md border bg-muted/40 p-3">
          <div>
            <span className="text-muted-foreground">{t('taskGov.handoff.sourceUser', '离职移交人：')}</span>
            <span className="font-semibold text-foreground">
              {batch.sourceUserName ? (
                <>
                  {batch.sourceUserName}
                  {batch.sourceUserCode && batch.sourceUserCode !== batch.sourceUserName && (
                    <span className="text-muted-foreground font-mono font-normal ml-1">
                      ({batch.sourceUserCode})
                    </span>
                  )}
                </>
              ) : (
                batch.sourceUserCode || t('taskGov.tasks.unknownUser', '未知人员')
              )}
            </span>
          </div>
          <div>
            <span className="text-muted-foreground">{t('taskGov.handoff.targetUser', '默认承接人：')}</span>
            <span className="font-semibold text-foreground">
              {batch.targetUserName ? (
                <>
                  {batch.targetUserName}
                  {batch.targetUserCode && batch.targetUserCode !== batch.targetUserName && (
                    <span className="text-muted-foreground font-mono font-normal ml-1">
                      ({batch.targetUserCode})
                    </span>
                  )}
                </>
              ) : (
                batch.targetUserCode || t('taskGov.tasks.unknownUser', '未知人员')
              )}
            </span>
          </div>
          <div>
            <span className="text-muted-foreground">{t('taskGov.handoff.totalTasks', '交接任务总量：')}</span>
            <span className="font-semibold text-foreground">
              {t('taskGov.handoff.totalTasksDesc', '{{tasks}} 任务 / {{instances}} 单据', {
                tasks: batch.totalTasksCount,
                instances: batch.totalInstancesCount,
              })}
            </span>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto border rounded-md min-h-[240px]">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/30">
                <TableHead className="text-xs">{t('taskGov.handoff.colAssetType', '资产类型')}</TableHead>
                <TableHead className="text-xs">{t('taskGov.handoff.colProcDefKey', '流程定义 Key')}</TableHead>
                <TableHead className="text-xs">{t('taskGov.handoff.colTaskDoc', '任务节点 / 单据')}</TableHead>
                <TableHead className="text-xs">{t('taskGov.handoff.colActualRecipient', '实际承接人')}</TableHead>
                <TableHead className="text-xs">{t('taskGov.handoff.colPreviousState', '原状态快照')}</TableHead>
                <TableHead className="text-xs text-right">{t('taskGov.handoff.colResult', '结果')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={6} className="h-28 text-center text-xs text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin mx-auto mb-1 text-primary" />
                    {t('taskGov.handoff.loadingDetail', '正在载入资产明细...')}
                  </TableCell>
                </TableRow>
              ) : items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="h-28 text-center text-xs text-muted-foreground">
                    {t('taskGov.handoff.noItems', '暂无交接资产明细记录')}
                  </TableCell>
                </TableRow>
              ) : (
                items.map((item) => {
                  const recipientName = item.targetUserName || batch.targetUserName;
                  const recipientCode = item.targetUserCode || batch.targetUserCode;
                  const recipientDisplay = recipientName ? (
                    recipientCode && recipientCode !== recipientName ? (
                      <span>
                        <span className="font-medium text-foreground">{recipientName}</span>
                        <span className="text-[11px] text-muted-foreground font-mono ml-1">({recipientCode})</span>
                      </span>
                    ) : (
                      <span className="font-medium text-foreground">{recipientName}</span>
                    )
                  ) : (
                    recipientCode || t('taskGov.tasks.unknownUser', '未知人员')
                  );
                  return (
                    <TableRow key={item.id} className="text-xs">
                      <TableCell>
                        <Badge variant="outline" className="text-[10px]">
                          {item.assetType === 'TASK'
                            ? t('taskGov.handoff.assetDirectTask', '直接待办')
                            : item.assetType === 'CANDIDATE'
                            ? t('taskGov.handoff.assetCandidateTask', '候选任务')
                            : t('taskGov.handoff.assetInstance', '在途单据')}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-[11px]">
                        {item.processDefinitionKey}
                      </TableCell>
                      <TableCell className="font-medium">
                        {item.taskName || item.procInstId}
                      </TableCell>
                      <TableCell className="text-xs">
                        {recipientDisplay}
                      </TableCell>
                      <TableCell className="text-muted-foreground text-[11px]">
                        {item.previousState || '-'}
                      </TableCell>
                      <TableCell className="text-right">
                        <Badge
                          className={
                            item.resultStatus === 'SUCCESS'
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-300 dark:border-emerald-800'
                              : 'bg-destructive/15 text-destructive border border-destructive/30'
                          }
                        >
                          {item.resultStatus === 'SUCCESS'
                            ? t('taskGov.handoff.statusSuccess', '已交接')
                            : t('taskGov.handoff.statusFailed', '失败')}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      </DialogContent>
    </Dialog>
  );
};
