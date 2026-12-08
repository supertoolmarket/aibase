import React, { useState, useEffect, useCallback } from 'react';
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  Button,
  useTranslation,
} from '@supertoolmarket/admin-ui';
import {
  RotateCcw,
  ListTodo,
  UserMinus,
  ShieldCheck,
} from 'lucide-react';
import { PendingTaskList } from './components/PendingTaskList.js';
import { HandoffConsole } from './components/HandoffConsole.js';
import { DelegationRules } from './components/DelegationRules.js';
import { taskGovernanceApi } from './task-governance.api.js';

export const TaskGovernancePage: React.FC = () => {
  const { t } = useTranslation('ui');
  const [activeTab, setActiveTab] = useState<'tasks' | 'handoff' | 'delegation'>('tasks');
  const [refreshKey, setRefreshKey] = useState<number>(0);
  const [loadingSummary, setLoadingSummary] = useState(false);

  const [summaryCounts, setSummaryCounts] = useState({
    total: 0,
    warn24h: 0,
    alert48h: 0,
    critical72h: 0,
  });
  const [handoffTotal, setHandoffTotal] = useState<number>(0);
  const [delegationTotal, setDelegationTotal] = useState<number>(0);
  const [externalStalenessLevel, setExternalStalenessLevel] = useState<string>('ALL');

  const loadSummaryStats = useCallback(async () => {
    setLoadingSummary(true);
    try {
      const [pendingRes, handoffRes, delegationRes] = await Promise.allSettled([
        taskGovernanceApi.listPendingTasks({ page: 1, pageSize: 1 }),
        taskGovernanceApi.listHandoffBatches({ page: 1, pageSize: 1 }),
        taskGovernanceApi.listDelegationRules({ page: 1, pageSize: 1 }),
      ]);

      if (pendingRes.status === 'fulfilled') {
        setSummaryCounts(pendingRes.value?.counts ?? {
          total: 0,
          warn24h: 0,
          alert48h: 0,
          critical72h: 0,
        });
      }
      if (handoffRes.status === 'fulfilled') {
        setHandoffTotal(handoffRes.value?.total ?? 0);
      }
      if (delegationRes.status === 'fulfilled') {
        setDelegationTotal(delegationRes.value?.total ?? 0);
      }
    } finally {
      setLoadingSummary(false);
    }
  }, []);

  useEffect(() => {
    loadSummaryStats();
  }, [loadSummaryStats]);

  const handleRefreshAll = () => {
    loadSummaryStats();
    setRefreshKey((prev) => prev + 1);
  };

  const handleCardClick = (targetTab: 'tasks' | 'handoff' | 'delegation', staleness?: string) => {
    setActiveTab(targetTab);
    if (targetTab === 'tasks' && staleness !== undefined) {
      setExternalStalenessLevel(staleness);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden p-3 md:p-4">
      <div className="min-h-0 flex-1 flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <div className="h-full w-full overflow-y-auto overflow-x-hidden p-6 space-y-6 text-foreground font-sans box-border">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border">
            <div>
              <div className="flex items-center gap-2.5">
                <span className="w-3.5 h-3.5 rounded-full bg-blue-500 animate-pulse" />
                <h1 className="text-xl font-bold tracking-tight">
                  {t('taskGov.title', '待办治理与交接中心')}
                </h1>
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                {t('taskGov.desc', '在途待办多维检索与催办、离职人员资产一键全量交接、代理委托规则生命周期管控')}
              </p>
            </div>

            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs font-medium gap-1.5 shadow-xs self-start sm:self-auto bg-background hover:bg-muted"
              onClick={handleRefreshAll}
              disabled={loadingSummary}
            >
              <RotateCcw className={`h-3.5 w-3.5 ${loadingSummary ? 'animate-spin' : ''}`} />
              <span>{loadingSummary ? t('taskGov.refreshing', '刷新中...') : t('taskGov.refresh', '刷新看板与数据')}</span>
            </Button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div
              onClick={() => handleCardClick('tasks', 'ALL')}
              className={`p-3.5 rounded-xl border transition-all cursor-pointer shadow-xs ${
                activeTab === 'tasks' && externalStalenessLevel === 'ALL'
                  ? 'border-blue-400 bg-blue-50/40 dark:bg-blue-950/30'
                  : 'border-border bg-card hover:border-muted-foreground/30'
              }`}
            >
              <div className="text-[11px] font-medium text-muted-foreground">
                {t('taskGov.kpi.totalTasks', '待办任务总数')}
              </div>
              <div className="mt-1 text-2xl font-bold font-mono text-blue-600 dark:text-blue-400">
                {summaryCounts.total}
              </div>
              <div className="text-[10px] text-muted-foreground mt-1">
                {t('taskGov.kpi.totalTasksSub', '全租户在途审批')}
              </div>
            </div>

            <div
              onClick={() => handleCardClick('tasks', 'WARN_24H')}
              className={`p-3.5 rounded-xl border transition-all cursor-pointer shadow-xs ${
                activeTab === 'tasks' && externalStalenessLevel === 'WARN_24H'
                  ? 'border-yellow-400 bg-yellow-50/40 dark:bg-yellow-950/30'
                  : 'border-border bg-card hover:border-muted-foreground/30'
              }`}
            >
              <div className="text-[11px] font-medium text-muted-foreground">
                {t('taskGov.kpi.warn24h', '滞留预警 (>24h)')}
              </div>
              <div className="mt-1 text-2xl font-bold font-mono text-yellow-600 dark:text-yellow-400">
                {summaryCounts.warn24h}
              </div>
              <div className="text-[10px] text-muted-foreground mt-1">
                {t('taskGov.kpi.warn24hSub', '停留超过 1 天')}
              </div>
            </div>

            <div
              onClick={() => handleCardClick('tasks', 'ALERT_48H')}
              className={`p-3.5 rounded-xl border transition-all cursor-pointer shadow-xs ${
                activeTab === 'tasks' && externalStalenessLevel === 'ALERT_48H'
                  ? 'border-amber-400 bg-amber-50/40 dark:bg-amber-950/30'
                  : 'border-border bg-card hover:border-muted-foreground/30'
              }`}
            >
              <div className="text-[11px] font-medium text-muted-foreground">
                {t('taskGov.kpi.alert48h', '超时警告 (>48h)')}
              </div>
              <div className="mt-1 text-2xl font-bold font-mono text-amber-600 dark:text-amber-400">
                {summaryCounts.alert48h}
              </div>
              <div className="text-[10px] text-muted-foreground mt-1">
                {t('taskGov.kpi.alert48hSub', '停留超过 2 天')}
              </div>
            </div>

            <div
              onClick={() => handleCardClick('tasks', 'CRITICAL_72H')}
              className={`p-3.5 rounded-xl border transition-all cursor-pointer shadow-xs ${
                activeTab === 'tasks' && externalStalenessLevel === 'CRITICAL_72H'
                  ? 'border-rose-400 bg-rose-50/40 dark:bg-rose-950/30'
                  : 'border-border bg-card hover:border-muted-foreground/30'
              }`}
            >
              <div className="text-[11px] font-medium text-muted-foreground">
                {t('taskGov.kpi.critical72h', '严重停滞 (>72h)')}
              </div>
              <div className="mt-1 text-2xl font-bold font-mono text-rose-600 dark:text-rose-400">
                {summaryCounts.critical72h}
              </div>
              <div className="text-[10px] text-muted-foreground mt-1">
                {t('taskGov.kpi.critical72hSub', '需重点督办催办')}
              </div>
            </div>

            <div
              onClick={() => handleCardClick('handoff')}
              className={`p-3.5 rounded-xl border transition-all cursor-pointer shadow-xs ${
                activeTab === 'handoff'
                  ? 'border-purple-400 bg-purple-50/40 dark:bg-purple-950/30'
                  : 'border-border bg-card hover:border-muted-foreground/30'
              }`}
            >
              <div className="text-[11px] font-medium text-muted-foreground">
                {t('taskGov.kpi.handoffBatches', '离职交接批次')}
              </div>
              <div className="mt-1 text-2xl font-bold font-mono text-purple-600 dark:text-purple-400">
                {handoffTotal}
              </div>
              <div className="text-[10px] text-muted-foreground mt-1">
                {t('taskGov.kpi.handoffBatchesSub', '资产交接历史记录')}
              </div>
            </div>

            <div
              onClick={() => handleCardClick('delegation')}
              className={`p-3.5 rounded-xl border transition-all cursor-pointer shadow-xs ${
                activeTab === 'delegation'
                  ? 'border-emerald-400 bg-emerald-50/40 dark:bg-emerald-950/30'
                  : 'border-border bg-card hover:border-muted-foreground/30'
              }`}
            >
              <div className="text-[11px] font-medium text-muted-foreground">
                {t('taskGov.kpi.delegationRules', '有效代理规则')}
              </div>
              <div className="mt-1 text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400">
                {delegationTotal}
              </div>
              <div className="text-[10px] text-muted-foreground mt-1">
                {t('taskGov.kpi.delegationRulesSub', '自动代批委托规则')}
              </div>
            </div>
          </div>

          <Tabs
            value={activeTab}
            onValueChange={(val) => {
              setActiveTab(val as any);
              setExternalStalenessLevel('ALL');
            }}
            className="w-full space-y-4"
          >
            <div className="flex items-center justify-between border-b border-border pb-1">
              <TabsList className="h-9 p-1 bg-muted/60">
                <TabsTrigger value="tasks" className="gap-2 text-xs data-[state=active]:bg-background">
                  <ListTodo className="h-3.5 w-3.5 text-blue-500" />
                  <span>{t('taskGov.tabs.pendingTasks', '在途待办与催办')}</span>
                  <span className="ml-1 rounded-full bg-blue-500/15 text-blue-700 dark:text-blue-300 px-1.5 py-0.2 text-[10px] font-medium">
                    {summaryCounts.total}
                  </span>
                </TabsTrigger>
                <TabsTrigger value="handoff" className="gap-2 text-xs data-[state=active]:bg-background">
                  <UserMinus className="h-3.5 w-3.5 text-purple-500" />
                  <span>{t('taskGov.tabs.handoff', '离职人员交接')}</span>
                  {handoffTotal > 0 && (
                    <span className="ml-1 rounded-full bg-purple-500/15 text-purple-700 dark:text-purple-300 px-1.5 py-0.2 text-[10px] font-medium">
                      {handoffTotal}
                    </span>
                  )}
                </TabsTrigger>
                <TabsTrigger value="delegation" className="gap-2 text-xs data-[state=active]:bg-background">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                  <span>{t('taskGov.tabs.delegation', '代理委托规则')}</span>
                  {delegationTotal > 0 && (
                    <span className="ml-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.2 text-[10px] font-medium">
                      {delegationTotal}
                    </span>
                  )}
                </TabsTrigger>
              </TabsList>
            </div>

            <TabsContent value="tasks" className="m-0 focus-visible:outline-hidden">
              <PendingTaskList
                refreshKey={refreshKey}
                externalStalenessLevel={externalStalenessLevel}
                onCountsUpdate={setSummaryCounts}
              />
            </TabsContent>

            <TabsContent value="handoff" className="m-0 focus-visible:outline-hidden">
              <HandoffConsole
                refreshKey={refreshKey}
                onTotalUpdate={setHandoffTotal}
              />
            </TabsContent>

            <TabsContent value="delegation" className="m-0 focus-visible:outline-hidden">
              <DelegationRules
                refreshKey={refreshKey}
                onTotalUpdate={setDelegationTotal}
              />
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>
  );
};

export default TaskGovernancePage;
