import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { z } from 'zod';
import { definePageAction } from '@stm/ai-agent-core';
import { useBusinessBridge, useRegisterPageActions } from '@stm/ai-agent-react';
import {
  Input,
  Button,
  Badge,
  MemberSelect,
  useTranslation,
} from '@stm/admin-ui';
import {
  Search,
  RotateCcw,
  UserCheck,
  Bell,
  Clock,
  ShieldAlert,
  Loader2,
  Users,
} from 'lucide-react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Checkbox,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui.js';
import {
  taskGovernanceApi,
  type PendingTaskItem,
  type PendingTaskListResult,
} from '../task-governance.api.js';
import { TaskReassignModal } from './TaskReassignModal.js';
import { TaskUrgeModal } from './TaskUrgeModal.js';
import { BatchActionBar } from './BatchActionBar.js';
import { PaginationBar } from './PaginationBar.js';

interface PendingTaskListProps {
  refreshKey?: number;
  externalStalenessLevel?: string;
  onCountsUpdate?: (counts: { total: number; warn24h: number; alert48h: number; critical72h: number }) => void;
}

export const PendingTaskList: React.FC<PendingTaskListProps> = ({
  refreshKey,
  externalStalenessLevel,
  onCountsUpdate,
}) => {
  const { t } = useTranslation('ui');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<PendingTaskListResult>({
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    counts: { total: 0, warn24h: 0, alert48h: 0, critical72h: 0 },
  });

  const [keyword, setKeyword] = useState('');
  const [stalenessLevel, setStalenessLevel] = useState<string>('ALL');
  type ClaimStatusFilter = 'ALL' | 'CLAIMED' | 'UNCLAIMED';
  const [claimStatus, setClaimStatus] = useState<ClaimStatusFilter>('ALL');
  const [assigneeId, setAssigneeId] = useState<string>('');
  const [processDefinitionKey, setProcessDefinitionKey] = useState<string>('');

  useEffect(() => {
    if (externalStalenessLevel !== undefined) {
      setStalenessLevel(externalStalenessLevel);
    }
  }, [externalStalenessLevel]);

  // M22 REQ-07-02: 挂载工作台待办局部业务上下文与筛选状态
  const currentFilters = useMemo(
    () => ({
      keyword,
      stalenessLevel,
      claimStatus,
      assigneeId,
      processDefinitionKey,
    }),
    [keyword, stalenessLevel, claimStatus, assigneeId, processDefinitionKey],
  );
  const currentFields = useMemo(
    () => ({
      total: data.total,
      counts: data.counts,
    }),
    [data.total, data.counts],
  );

  useBusinessBridge({
    entityType: 'todo_list',
    entityId: 'task-governance-pending',
    title: '待办治理与交接中心',
    version: 1,
    fields: currentFields,
    filters: currentFilters,
  });

  const applyFilterParams = useCallback((params: Record<string, any>) => {
    if (params.reset) {
      setKeyword('');
      setStalenessLevel('ALL');
      setClaimStatus('ALL');
      setAssigneeId('');
      setProcessDefinitionKey('');
    } else {
      if (params.keyword !== undefined) setKeyword(String(params.keyword));
      if (params.stalenessLevel !== undefined) setStalenessLevel(String(params.stalenessLevel));
      if (params.assignee !== undefined) setAssigneeId(String(params.assignee));
      if (params.assigneeId !== undefined) setAssigneeId(String(params.assigneeId));
      if (params.processDefinitionKey !== undefined) {
        setProcessDefinitionKey(String(params.processDefinitionKey));
      }
    }
    setData((prev) => ({ ...prev, page: 1 }));
  }, []);

  const filterAction = useMemo(
    () =>
      definePageAction({
        name: 'ui_filter_workbench_tasks',
        label: '工作台自然语言筛选待办',
        description:
          '根据自然语言查询条件（关键词、超时等级 WARN_24H/ALERT_48H/CRITICAL_72H、经办人、流程定义等）实时筛选并刷新待办治理列表。',
        parameters: z.object({
          keyword: z.string().optional().describe('搜索关键词'),
          stalenessLevel: z
            .enum(['ALL', 'WARN_24H', 'ALERT_48H', 'CRITICAL_72H'])
            .optional()
            .describe('超时告警等级'),
          assignee: z.string().optional().describe('经办人 ID 或关键字'),
          processDefinitionKey: z.string().optional().describe('流程定义 Key'),
          reset: z.boolean().optional().describe('是否重置筛选条件'),
        }),
        execute: async (params) => {
          applyFilterParams(params || {});
          return {
            success: true,
            appliedFilters: params,
            message: params?.reset
              ? '已重置待办筛选条件并刷新列表。'
              : '已按自然语言条件更新工作台待办筛选。',
          };
        },
      }),
    [applyFilterParams],
  );

  useRegisterPageActions([filterAction], []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onCardAction = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (detail?.action === 'apply_filter' && detail?.payload?.filterParams) {
        applyFilterParams(detail.payload.filterParams);
      }
    };
    window.addEventListener('ai-card-action', onCardAction);
    return () => window.removeEventListener('ai-card-action', onCardAction);
  }, [applyFilterParams]);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [reassignModalOpen, setReassignModalOpen] = useState(false);
  const [reassignTargetTasks, setReassignTargetTasks] = useState<PendingTaskItem[]>([]);
  const [urgeModalOpen, setUrgeModalOpen] = useState(false);
  const [urgeTargetTasks, setUrgeTargetTasks] = useState<PendingTaskItem[]>([]);

  const onCountsUpdateRef = useRef(onCountsUpdate);
  onCountsUpdateRef.current = onCountsUpdate;

  const fetchTasks = useCallback(async () => {
    setLoading(true);
    try {
      const res = await taskGovernanceApi.listPendingTasks({
        searchKeyword: keyword.trim() || undefined,
        stalenessLevel: stalenessLevel === 'ALL' ? undefined : (stalenessLevel as any),
        claimStatus: claimStatus === 'ALL' ? undefined : claimStatus,
        assigneeId: assigneeId || undefined,
        processDefinitionKey: processDefinitionKey.trim() || undefined,
        page: data.page,
        pageSize: data.pageSize,
      });
      const items = res?.items ?? [];
      const counts = res?.counts ?? {
        total: 0,
        warn24h: 0,
        alert48h: 0,
        critical72h: 0,
      };
      setData({
        items,
        total: res?.total ?? 0,
        page: res?.page ?? 1,
        pageSize: res?.pageSize ?? 20,
        counts,
      });
      onCountsUpdateRef.current?.(counts);

      setSelectedIds((prev) => {
        const validIds = new Set(items.map((i: PendingTaskItem) => i.id));
        return new Set([...prev].filter((id) => validIds.has(id)));
      });
    } catch (err) {
      console.error('Failed to load pending tasks:', err);
    } finally {
      setLoading(false);
    }
  }, [keyword, stalenessLevel, claimStatus, assigneeId, processDefinitionKey, data.page, data.pageSize]);

  useEffect(() => {
    fetchTasks();
  }, [fetchTasks, refreshKey]);

  const items = data.items;
  const isAllSelected = items.length > 0 && items.every((item) => selectedIds.has(item.id));
  const toggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(items.map((i) => i.id)));
    }
  };

  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleSingleReassign = (task: PendingTaskItem) => {
    setReassignTargetTasks([task]);
    setReassignModalOpen(true);
  };

  const handleBatchReassign = () => {
    const targets = data.items.filter((item) => selectedIds.has(item.id));
    setReassignTargetTasks(targets);
    setReassignModalOpen(true);
  };

  const handleSingleUrge = (task: PendingTaskItem) => {
    setUrgeTargetTasks([task]);
    setUrgeModalOpen(true);
  };

  const handleBatchUrge = () => {
    const targets = data.items.filter((item) => selectedIds.has(item.id));
    setUrgeTargetTasks(targets);
    setUrgeModalOpen(true);
  };

  const renderStalenessBadge = (level: PendingTaskItem['stalenessLevel'], text: string) => {
    switch (level) {
      case 'CRITICAL_72H':
        return (
          <Badge variant="destructive" className="gap-1 text-[11px] font-normal px-2 py-0.5">
            <ShieldAlert className="h-3 w-3" />
            {text}
          </Badge>
        );
      case 'ALERT_48H':
        return (
          <Badge className="gap-1 bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-300 dark:border-amber-800 text-[11px] font-normal px-2 py-0.5">
            <Clock className="h-3 w-3" />
            {text}
          </Badge>
        );
      case 'WARN_24H':
        return (
          <Badge className="gap-1 bg-yellow-500/15 text-yellow-700 dark:text-yellow-400 border border-yellow-300 dark:border-yellow-800 text-[11px] font-normal px-2 py-0.5">
            <Clock className="h-3 w-3" />
            {text}
          </Badge>
        );
      default:
        return <span className="text-muted-foreground text-xs">{text}</span>;
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-3 shadow-xs">
        <div className="flex flex-1 flex-wrap items-center gap-2.5">
          <div className="relative min-w-[240px] max-w-sm">
            <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && fetchTasks()}
              placeholder={t('taskGov.tasks.searchPlaceholder', '搜索单据号 / 任务名称 / 经办人...')}
              className="h-8 pl-8 text-xs"
            />
          </div>

          <Select value={stalenessLevel} onValueChange={setStalenessLevel}>
            <SelectTrigger className="h-8 w-[160px] text-xs">
              <SelectValue placeholder={t('taskGov.tasks.stalenessFilter', '滞留时长筛选')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">
                {t('taskGov.tasks.allStaleness', '全部待办')} ({data.counts.total})
              </SelectItem>
              <SelectItem value="WARN_24H">
                {t('taskGov.tasks.stalenessWarn', '🟡 滞留 > 24h')} ({data.counts.warn24h})
              </SelectItem>
              <SelectItem value="ALERT_48H">
                {t('taskGov.tasks.stalenessAlert', '🟠 超时 > 48h')} ({data.counts.alert48h})
              </SelectItem>
              <SelectItem value="CRITICAL_72H">
                {t('taskGov.tasks.stalenessCritical', '🔴 严重 > 72h')} ({data.counts.critical72h})
              </SelectItem>
            </SelectContent>
          </Select>

          <Select
            value={claimStatus}
            onValueChange={setClaimStatus as any}
          >
            <SelectTrigger className="h-8 w-[140px] text-xs">
              <SelectValue placeholder={t('taskGov.tasks.claimFilter', '认领状态')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">{t('taskGov.tasks.allClaims', '全部认领状态')}</SelectItem>
              <SelectItem value="CLAIMED">{t('taskGov.tasks.claimed', '已认领 / 已指定')}</SelectItem>
              <SelectItem value="UNCLAIMED">{t('taskGov.tasks.unclaimed', '未认领 / 待认领')}</SelectItem>
            </SelectContent>
          </Select>

          <div className="w-32">
            <Input
              value={processDefinitionKey}
              onChange={(e) => setProcessDefinitionKey(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && fetchTasks()}
              placeholder={t('taskGov.tasks.procKeyPlaceholder', '流程标识 Key...')}
              className="h-8 text-xs"
            />
          </div>

          <div className="w-52">
            <MemberSelect
              value={assigneeId}
              onChange={setAssigneeId}
              placeholder={t('taskGov.tasks.assigneePlaceholder', '按经办人筛选...')}
              allowClear={true}
              className="h-8 text-xs"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs gap-1.5"
            onClick={fetchTasks}
            disabled={loading}
          >
            <RotateCcw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('taskGov.tasks.refresh', '刷新')}
          </Button>
        </div>
      </div>

      <div className="rounded-lg border bg-card shadow-xs overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/30">
              <TableHead className="w-10">
                <Checkbox
                  checked={isAllSelected}
                  onCheckedChange={toggleSelectAll}
                  aria-label="Select all"
                />
              </TableHead>
              <TableHead className="text-xs">{t('taskGov.tasks.colDocProcess', '单据编号 / 流程名称')}</TableHead>
              <TableHead className="text-xs">{t('taskGov.tasks.colNode', '当前节点')}</TableHead>
              <TableHead className="text-xs">{t('taskGov.tasks.colAssignee', '当前经办人')}</TableHead>
              <TableHead className="text-xs">{t('taskGov.tasks.colStayDuration', '停留时长')}</TableHead>
              <TableHead className="text-xs text-right w-36">{t('taskGov.tasks.colActions', '操作')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={6} className="h-32 text-center">
                  <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin text-primary" />
                    {t('taskGov.tasks.loading', '正在加载待办任务...')}
                  </div>
                </TableCell>
              </TableRow>
            ) : items.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="h-32 text-center text-xs text-muted-foreground">
                  {t('taskGov.tasks.noTasks', '暂无符合条件的在途待办任务')}
                </TableCell>
              </TableRow>
            ) : (
              items.map((task) => {
                const isSelected = selectedIds.has(task.id);
                const isCooling = (task.urgingCooldownRemainingSeconds ?? 0) > 0;
                return (
                  <TableRow key={task.id} data-state={isSelected ? 'selected' : undefined}>
                    <TableCell>
                      <Checkbox
                        checked={isSelected}
                        onCheckedChange={() => toggleSelectRow(task.id)}
                        aria-label="Select row"
                      />
                    </TableCell>
                    <TableCell className="text-xs">
                      <div className="font-medium text-foreground">
                        {task.businessKey || task.id.slice(0, 8)}
                      </div>
                      <div className="text-[11px] text-muted-foreground truncate max-w-[260px]">
                        {task.processDefinitionName || task.processDefinitionKey}
                      </div>
                    </TableCell>
                    <TableCell className="text-xs">
                      <div className="font-medium">{task.name}</div>
                      <div className="text-[11px] text-muted-foreground">{task.taskDefinitionKey}</div>
                    </TableCell>
                    <TableCell className="text-xs">
                      {task.assignee ? (
                        <div className="flex flex-col">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-foreground">
                              {task.assigneeName || t('taskGov.tasks.unknownUser', '未知人员')}
                            </span>
                            {task.isDelegated && (
                              <Badge variant="outline" className="text-[10px] px-1 py-0 text-emerald-600 border-emerald-300 dark:border-emerald-800">
                                {t('taskGov.tasks.delegatedBadge', '🪶 代 {{name}} 批', {
                                  name: task.delegationOwnerName || t('taskGov.tasks.unknownUser', '未知人员'),
                                })}
                              </Badge>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1 text-muted-foreground">
                          <Users className="h-3 w-3" />
                          <span>
                            {t('taskGov.tasks.candidateGroup', '候选组 ({{count}} 人待认领)', {
                              count: task.candidateCount ?? 0,
                            })}
                          </span>
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      {renderStalenessBadge(task.stalenessLevel, task.stayDurationDesc)}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 text-xs px-2 gap-1 text-primary hover:bg-primary/10"
                          onClick={() => handleSingleReassign(task)}
                        >
                          <UserCheck className="h-3.5 w-3.5" />
                          {t('taskGov.tasks.reassign', '改派')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={isCooling}
                          className={`h-7 text-xs px-2 gap-1 ${
                            task.stalenessLevel === 'CRITICAL_72H'
                              ? 'text-destructive hover:bg-destructive/10'
                              : 'text-amber-600 hover:bg-amber-500/10'
                          }`}
                          onClick={() => handleSingleUrge(task)}
                          title={
                            isCooling
                              ? t('taskGov.tasks.coolingTooltip', '冷却中 (剩余约 {{min}} 分钟)', {
                                  min: Math.ceil(Number(task.urgingCooldownRemainingSeconds) / 60),
                                })
                              : t('taskGov.tasks.urgeTooltip', '发送催办提醒')
                          }
                        >
                          <Bell className="h-3.5 w-3.5" />
                          {isCooling ? t('taskGov.tasks.cooling', '冷却中') : t('taskGov.tasks.urge', '催办')}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      <PaginationBar
        page={data.page}
        pageSize={data.pageSize}
        total={data.total}
        onPageChange={(newPage) => setData((prev) => ({ ...prev, page: newPage }))}
        onPageSizeChange={(newSize) => setData((prev) => ({ ...prev, pageSize: newSize, page: 1 }))}
      />

      <BatchActionBar
        selectedCount={selectedIds.size}
        onReassign={handleBatchReassign}
        onUrge={handleBatchUrge}
        onClear={() => setSelectedIds(new Set())}
      />

      <TaskReassignModal
        open={reassignModalOpen}
        onOpenChange={setReassignModalOpen}
        tasks={reassignTargetTasks}
        onSuccess={fetchTasks}
      />

      <TaskUrgeModal
        open={urgeModalOpen}
        onOpenChange={setUrgeModalOpen}
        tasks={urgeTargetTasks}
        onSuccess={fetchTasks}
      />
    </div>
  );
};
