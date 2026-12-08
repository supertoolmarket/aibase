import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Input,
  Button,
  Badge,
  useTranslation,
} from '@supertoolmarket/admin-ui';
import {
  Search,
  RotateCcw,
  UserMinus,
  FileSpreadsheet,
  Loader2,
  Calendar,
} from 'lucide-react';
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
} from '../task-governance.api.js';
import { HandoffWizardSheet } from './HandoffWizardSheet.js';
import { HandoffDetailDialog } from './HandoffDetailDialog.js';
import { PaginationBar } from './PaginationBar.js';

interface HandoffConsoleProps {
  refreshKey?: number;
  onTotalUpdate?: (total: number) => void;
}

export const HandoffConsole: React.FC<HandoffConsoleProps> = ({
  refreshKey,
  onTotalUpdate,
}) => {
  const { t } = useTranslation('ui');
  const [loading, setLoading] = useState(false);
  const [batches, setBatches] = useState<HandoffBatchItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [keyword, setKeyword] = useState('');

  const [wizardOpen, setWizardOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [selectedBatch, setSelectedBatch] = useState<HandoffBatchItem | null>(null);

  const onTotalUpdateRef = useRef(onTotalUpdate);
  onTotalUpdateRef.current = onTotalUpdate;

  const fetchBatches = useCallback(async () => {
    setLoading(true);
    try {
      const res = await taskGovernanceApi.listHandoffBatches({
        searchKeyword: keyword.trim() || undefined,
        page,
        pageSize,
      });
      const items = res?.items ?? [];
      setBatches(items);
      const totalCount = res?.total ?? 0;
      setTotal(totalCount);
      onTotalUpdateRef.current?.(totalCount);
    } catch (err) {
      console.error('Failed to load handoff batches:', err);
    } finally {
      setLoading(false);
    }
  }, [keyword, page, pageSize]);

  useEffect(() => {
    fetchBatches();
  }, [fetchBatches, refreshKey]);

  const handleOpenDetail = (batch: HandoffBatchItem) => {
    setSelectedBatch(batch);
    setDetailOpen(true);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-3 shadow-xs">
        <div className="flex flex-1 items-center gap-2.5">
          <div className="relative min-w-[240px] max-w-sm">
            <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && fetchBatches()}
              placeholder={t('taskGov.handoff.searchPlaceholder', '搜索批次单号 / 移交人 / 承接人...')}
              className="h-8 pl-8 text-xs"
            />
          </div>
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs gap-1.5"
            onClick={fetchBatches}
            disabled={loading}
          >
            <RotateCcw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('taskGov.tasks.refresh', '刷新')}
          </Button>
        </div>

        <div>
          <Button
            size="sm"
            className="h-8 text-xs gap-1.5 bg-primary text-primary-foreground shadow-xs"
            onClick={() => setWizardOpen(true)}
          >
            <UserMinus className="h-3.5 w-3.5" />
            {t('taskGov.handoff.startHandoff', '+ 发起离职人员交接')}
          </Button>
        </div>
      </div>

      <div className="rounded-lg border bg-card shadow-xs overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/30">
              <TableHead className="text-xs">{t('taskGov.handoff.colBatchNo', '交接批次单号')}</TableHead>
              <TableHead className="text-xs">{t('taskGov.handoff.colSource', '离职移交人')}</TableHead>
              <TableHead className="text-xs">{t('taskGov.handoff.colTarget', '接收承接人')}</TableHead>
              <TableHead className="text-xs">{t('taskGov.handoff.colTaskCount', '交接任务量')}</TableHead>
              <TableHead className="text-xs">{t('taskGov.handoff.colInstances', '发起人单据继承')}</TableHead>
              <TableHead className="text-xs">{t('taskGov.handoff.colCompletedAt', '交接完成时刻')}</TableHead>
              <TableHead className="text-xs text-right w-24">{t('taskGov.handoff.colActions', '操作')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={7} className="h-32 text-center text-xs text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin text-primary mx-auto mb-1" />
                  {t('taskGov.handoff.loading', '正在加载交接台账...')}
                </TableCell>
              </TableRow>
            ) : batches.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="h-32 text-center text-xs text-muted-foreground">
                  {t('taskGov.handoff.noBatches', '暂无离职人员资产交接记录')}
                </TableCell>
              </TableRow>
            ) : (
              batches.map((batch) => (
                <TableRow key={batch.id} className="text-xs">
                  <TableCell className="font-mono font-medium text-foreground">
                    {batch.batchNo}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col">
                      <span className="font-medium text-foreground">
                        {batch.sourceUserName || batch.sourceUserCode || t('taskGov.tasks.unknownUser', '未知人员')}
                      </span>
                      {batch.sourceUserCode && batch.sourceUserCode !== batch.sourceUserName && (
                        <span className="text-[11px] text-muted-foreground font-mono">
                          {batch.sourceUserCode}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col">
                      <span className="font-medium text-primary">
                        {batch.targetUserName || batch.targetUserCode || t('taskGov.tasks.unknownUser', '未知人员')}
                      </span>
                      {batch.targetUserCode && batch.targetUserCode !== batch.targetUserName && (
                        <span className="text-[11px] text-muted-foreground font-mono">
                          {batch.targetUserCode}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary" className="text-[11px] font-normal">
                      {t('taskGov.handoff.itemsCount', '{{count}} 项', { count: batch.totalTasksCount })}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {batch.totalInstancesCount > 0 ? (
                      <span className="text-muted-foreground">
                        {t('taskGov.handoff.instancesCount', '{{count}} 笔在途单据', { count: batch.totalInstancesCount })}
                      </span>
                    ) : (
                      <span className="text-muted-foreground/60">-</span>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    <div className="flex items-center gap-1 text-[11px]">
                      <Calendar className="h-3 w-3" />
                      {new Date(batch.createdAt).toLocaleString()}
                    </div>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs px-2 gap-1 text-primary hover:bg-primary/10"
                      onClick={() => handleOpenDetail(batch)}
                    >
                      <FileSpreadsheet className="h-3.5 w-3.5" />
                      {t('taskGov.handoff.detail', '详情')}
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <PaginationBar
        page={page}
        pageSize={pageSize}
        total={total}
        onPageChange={setPage}
        onPageSizeChange={(newSize) => {
          setPageSize(newSize);
          setPage(1);
        }}
      />

      <HandoffWizardSheet
        open={wizardOpen}
        onOpenChange={setWizardOpen}
        onSuccess={fetchBatches}
      />

      <HandoffDetailDialog
        open={detailOpen}
        onOpenChange={setDetailOpen}
        batch={selectedBatch}
      />
    </div>
  );
};
