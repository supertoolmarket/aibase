import { useCallback, useEffect, useState } from 'react';
import {
  RefreshCw,
  Play,
  RotateCcw,
  Pencil,
  CheckCircle2,
  XCircle,
  Clock,
  AlarmClock,
  Loader2,
  AlertTriangle,
  Activity,
  Layers,
  Skull,
  Server,
} from 'lucide-react';
import {
  apiGet,
  apiPatch,
  apiPost,
  useAuthStore,
  useTranslation,
  toast,
  Button,
  Input,
  Label,
  Badge,
  Switch,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  ModalAlert,
  MultiLangInput,
  type MultiLangValue,
  type LangCode,
  EMPTY_MULTI_LANG_VALUE,
  toI18nName,
  fromI18nName,
  getMultiLangText,
  MULTI_LANG_OPTIONS,
} from '@stm/admin-ui';

export interface TaskDefinition {
  code: string;
  name?: string;
  remark?: string;
  cronOrRepeat: string;
  defaultCron?: string;
  category?: string;
  appModule?: string;
  enabled: boolean;
  handlerType: string;
  registered?: boolean;
  pluginMissing?: boolean;
  priority: number;
  lastRunAt?: string | null;
  lastResult?: string | null;
  lastError?: string | null;
  nextRunAt?: string | null;
  nextRuns?: string[];
}

export interface TaskMonitor {
  running: Array<{ id: string; handlerType: string; startedAt?: string; durationMs?: number }>;
  deadletter: Array<{ id: string; handlerType: string; errorMessage?: string; failedAt?: string; retries?: number }>;
  ready: number;
  nodes: Array<{ nodeId: string; ip?: string; heartbeatAt?: string }>;
}

export function errMsg(e: unknown, fallback = '操作失败'): string {
  if (e && typeof e === 'object' && 'message' in e) {
    return String((e as any).message);
  }
  return fallback;
}

export function fmt(dt: string | null | undefined): string {
  if (!dt) return '—';
  const d = new Date(dt);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
}

export function ResultBadge({ result }: { result: string | null }) {
  const { t } = useTranslation();
  if (!result) return <span className="text-muted-foreground text-xs">{t('ui:taskCenter.statusNone', '未执行')}</span>;
  if (result === 'success')
    return (
      <Badge variant="default" className="gap-1 bg-emerald-600 hover:bg-emerald-600 text-white">
        <CheckCircle2 className="h-3 w-3" /> {t('ui:taskCenter.statusSuccess', '成功')}
      </Badge>
    );
  return (
    <Badge variant="destructive" className="gap-1">
      <XCircle className="h-3 w-3" /> {t('ui:taskCenter.statusFailed', '失败')}
    </Badge>
  );
}

/** 归一化当前 i18next 语言码为 MultiLangInput 支持的语种。 */
export function normalizeUiLang(lang?: string): LangCode {
  const lower = (lang || '').toLowerCase();
  if (lower.startsWith('en')) return 'en';
  if (lower.startsWith('ja')) return 'ja';
  return 'zh';
}

/** 解析结构化多语言备注 JSON；纯文本或非法 JSON 返回 null。 */
export function parseStructuredRemark(remark?: string | null): MultiLangValue | null {
  const raw = remark?.trim();
  if (!raw || !raw.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const hasKnownKey = ['default', 'zh_cn', 'en_us', 'ja_jp', 'zh', 'en', 'ja'].some(
      (k) => typeof obj[k] === 'string',
    );
    if (!hasKnownKey) return null;
    const base = fromI18nName(
      {
        zh_cn: typeof obj.zh_cn === 'string' ? obj.zh_cn : typeof obj.zh === 'string' ? obj.zh : '',
        en_us: typeof obj.en_us === 'string' ? obj.en_us : typeof obj.en === 'string' ? obj.en : '',
        ja_jp: typeof obj.ja_jp === 'string' ? obj.ja_jp : typeof obj.ja === 'string' ? obj.ja : '',
      },
      typeof obj.default === 'string' ? obj.default : '',
    );
    return base;
  } catch {
    return null;
  }
}

/** 将 MultiLangValue 序列化为备注存储字符串：含多语译文时存 JSON，否则存纯文本。 */
export function serializeRemarkValue(val: MultiLangValue): string {
  const fallback = val.default.trim();
  const i18nMap = toI18nName(val);
  if (!i18nMap) return fallback;
  return JSON.stringify({ default: fallback, ...i18nMap });
}

export function TaskCenterPage() {
  const { t, i18n } = useTranslation();
  const activeLang = normalizeUiLang(i18n?.language);

  const resolveTaskTitle = (def: TaskDefinition): string => {
    const structured = parseStructuredRemark(def.remark);
    if (structured) {
      const resolved = getMultiLangText(structured, activeLang);
      return resolved !== '—' ? resolved : def.name || def.code;
    }
    const key = `ui:taskCenter.taskNames.${def.code}`;
    const hasCjkOrEmpty = !def.remark || /[\u4e00-\u9fff]/.test(def.remark);
    if (hasCjkOrEmpty && i18n?.exists?.(key)) {
      return t(key, def.remark || def.code);
    }
    return def.remark || def.name || def.code;
  };
  const hasPermission = useAuthStore((s) => s.hasPermission);
  const isPlatformOperator = useAuthStore((s) => s.isPlatformOperator);
  const canManage = isPlatformOperator || hasPermission('op:task-center:manage');

  const [activeTab, setActiveTab] = useState<'tasks' | 'deadletter'>('tasks');
  const [defs, setDefs] = useState<TaskDefinition[]>([]);
  const [monitor, setMonitor] = useState<TaskMonitor | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  // 编辑频率对话框
  const [editing, setEditing] = useState<TaskDefinition | null>(null);
  const [editCron, setEditCron] = useState('');
  const [editRemark, setEditRemark] = useState<MultiLangValue>(EMPTY_MULTI_LANG_VALUE);
  const [editPriority, setEditPriority] = useState(2);
  const [editError, setEditError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // 死信重投
  const [reprocessingId, setReprocessingId] = useState<string | null>(null);
  const [monitorError, setMonitorError] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [d, m] = await Promise.all([
        apiGet<TaskDefinition[]>('/task-center/definitions'),
        apiGet<TaskMonitor>('/task-center/monitor').then(
          (res) => {
            setMonitorError(null);
            return res;
          },
          (err) => {
            setMonitorError(errMsg(err));
            return null;
          },
        ),
      ]);
      setDefs(Array.isArray(d) ? d : []);
      if (m !== null) {
        setMonitor(m);
      }
    } catch (e) {
      if (!silent) toast.error(errMsg(e));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  // 挂载加载一次 + 后台静默轮询（3s），让「处理中」实时状态与上次结果自动刷新
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      void load(true);
    }, 3000);
    return () => clearInterval(timer);
  }, [load]);

  // 当前正在执行的平台任务 handler 类型集合（来自调度器运行中 job）
  const runningTypes = new Set((monitor?.running ?? []).map((j) => j.handlerType));

  const toggleEnabled = async (def: TaskDefinition, enabled: boolean) => {
    setBusy(def.code);
    try {
      await apiPatch(`/task-center/definitions/${def.code}`, { enabled });
      toast.success(
        enabled
          ? t('ui:taskCenter.enabledSuccess', '已启用任务')
          : t('ui:taskCenter.disabledSuccess', '已停用任务'),
      );
      await load(true);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  const runNow = async (def: TaskDefinition) => {
    if (def.pluginMissing) {
      toast.error(t('ui:taskCenter.pluginMissingRunBlocked', '该任务所属插件当前未启用，无法执行补跑'));
      return;
    }
    setBusy(def.code);
    try {
      await apiPost(`/task-center/definitions/${def.code}/run`);
      toast.success(t('ui:taskCenter.runNowSuccess', '已触发立即运行'));
      setTimeout(() => void load(true), 1500);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  const resetDefault = () => {
    setEditCron(editing!.defaultCron!);
  };

  const resolveEditInitialRemark = (def: TaskDefinition): MultiLangValue => {
    const structured = parseStructuredRemark(def.remark);
    if (structured) {
      return {
        ...structured,
        default: structured[activeLang]?.trim() || structured.default?.trim() || '',
      };
    }
    const key = `ui:taskCenter.taskNames.${def.code}`;
    const hasCjkOrEmpty = !def.remark || /[\u4e00-\u9fff]/.test(def.remark);
    if (hasCjkOrEmpty && i18n?.exists?.(key)) {
      const pickLocale = (lng: LangCode, fallback = '') => {
        if (typeof i18n?.getFixedT === 'function') {
          return String(i18n.getFixedT(lng)(key, fallback) || fallback);
        }
        return lng === activeLang ? String(t(key, fallback) || fallback) : fallback;
      };
      const zh = pickLocale('zh', def.remark || '');
      const en = pickLocale('en', '');
      const ja = pickLocale('ja', '');
      const activeText = { zh, en, ja }[activeLang]?.trim() || def.remark || '';
      return { default: activeText, zh, en, ja };
    }
    return { ...EMPTY_MULTI_LANG_VALUE, default: def.remark || '' };
  };

  const handleRemarkChange = (next: MultiLangValue) => {
    setEditRemark((prev) => {
      if (next.default !== prev.default && prev[activeLang] === prev.default) {
        return { ...next, [activeLang]: next.default };
      }
      return next;
    });
  };

  const openEdit = (def: TaskDefinition) => {
    setEditing(def);
    setEditCron(def.cronOrRepeat);
    setEditRemark(resolveEditInitialRemark(def));
    setEditPriority(def.priority || 2);
    setEditError(null);
  };

  const saveEdit = async () => {
    const def = editing!;
    setSaving(true);
    setEditError(null);
    try {
      await apiPatch(`/task-center/definitions/${def.code}`, {
        cronOrRepeat: editCron.trim(),
        remark: serializeRemarkValue(editRemark),
        priority: editPriority,
      });
      toast.success(t('ui:taskCenter.saveSuccess', '保存成功'));
      setEditing(null);
      await load(true);
    } catch (e) {
      const msg = errMsg(e);
      // 弹窗表单报错展示：在弹窗内部以 Alert 警示条展示，严禁仅依靠屏幕边缘 Toast (Rule 4)
      setEditError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const reprocessDeadletter = async (id: string) => {
    setReprocessingId(id);
    try {
      await apiPost(`/task-center/deadletter/${id}/reprocess`);
      toast.success(t('ui:taskCenter.reprocessSuccess', '已重新提交死信作业'));
      await load(true);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setReprocessingId(null);
    }
  };

  return (
    <div className="flex flex-1 flex-col gap-6 p-6 md:p-8 overflow-y-auto max-w-7xl mx-auto w-full">
      {/* 顶部标题与操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="relative flex size-2.5">
              <span className="absolute inline-flex h-full w-full rounded-full opacity-75 bg-blue-400" />
              <span className="relative inline-flex size-2.5 rounded-full bg-blue-500" />
            </span>
            <h1 className="text-xl font-bold tracking-tight text-foreground flex items-center gap-2">
              <AlarmClock className="h-6 w-6 text-primary" /> {t('ui:taskCenter.title', '平台任务中心')}
            </h1>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              'ui:taskCenter.desc',
              '集中管控微内核与已装配插件的平台定时调度作业，支持频率调整、在线启停、手动补跑与死信恢复。',
            )}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading} className="h-8 text-xs gap-1.5">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> {t('ui:taskCenter.refresh', '刷新')}
        </Button>
      </div>

      {/* 4 维核心调度监控 KPI 卡片 */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
        <Card className="rounded-xl border border-border/80 bg-card p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">
              {t('ui:taskCenter.kpiRunning', '运行中任务')}
            </span>
            <div className="flex size-7 items-center justify-center rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400">
              <Activity className="size-4" />
            </div>
          </div>
          <div className="mt-2.5">
            <div className="text-xl font-bold tracking-tight text-foreground">
              {monitorError ? '—' : monitor ? monitor.running.length : 0}
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground truncate">
              {t('ui:taskCenter.kpiRunningSub', '当前正在执行的作业')}
            </p>
          </div>
        </Card>

        <Card className="rounded-xl border border-border/80 bg-card p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">
              {t('ui:taskCenter.kpiReady', '就绪待调度')}
            </span>
            <div className="flex size-7 items-center justify-center rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400">
              <Layers className="size-4" />
            </div>
          </div>
          <div className="mt-2.5">
            <div className="text-xl font-bold tracking-tight text-foreground">
              {monitorError ? '—' : monitor ? monitor.ready : 0}
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground truncate">
              {t('ui:taskCenter.kpiReadySub', '排队等待 Worker 领取的作业')}
            </p>
          </div>
        </Card>

        <Card className="rounded-xl border border-border/80 bg-card p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">
              {t('ui:taskCenter.kpiDeadletter', '死信队列')}
            </span>
            <div className="flex size-7 items-center justify-center rounded-lg bg-rose-500/10 text-rose-600 dark:text-rose-400">
              <Skull className="size-4" />
            </div>
          </div>
          <div className="mt-2.5">
            <div className="text-xl font-bold tracking-tight text-foreground">
              {monitorError ? '—' : monitor ? monitor.deadletter.length : 0}
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground truncate">
              {t('ui:taskCenter.kpiDeadletterSub', '重试耗尽待人工处理的失败作业')}
            </p>
          </div>
        </Card>

        <Card className="rounded-xl border border-border/80 bg-card p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">
              {t('ui:taskCenter.kpiNodes', '活跃 Worker 节点')}
            </span>
            <div className="flex size-7 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <Server className="size-4" />
            </div>
          </div>
          <div className="mt-2.5">
            <div className="text-xl font-bold tracking-tight text-foreground">
              {monitorError ? '—' : monitor ? monitor.nodes.length : 0}
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground truncate">
              {t('ui:taskCenter.kpiNodesSub', '持锁集群分布式调度节点')}
            </p>
          </div>
        </Card>
      </div>

      {/* 视图 Tab：任务定义清单 / 死信队列 */}
      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as 'tasks' | 'deadletter')}>
        <TabsList className="grid w-full max-w-[320px] grid-cols-2">
          <TabsTrigger value="tasks" className="text-xs">
            {t('ui:taskCenter.tabTasks', '平台任务定义')} ({defs.length})
          </TabsTrigger>
          <TabsTrigger value="deadletter" className="text-xs">
            {t('ui:taskCenter.tabDeadletter', '死信作业')} ({monitor?.deadletter?.length ?? 0})
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: 平台任务定义 */}
        <TabsContent value="tasks" className="mt-4">
          <Card className="rounded-xl border border-border/80 bg-card shadow-xs overflow-hidden">
            <CardHeader className="p-4 border-b border-border/60 bg-muted/20">
              <CardTitle className="text-sm font-semibold">{t('ui:taskCenter.cardTitle', '定时任务列表')}</CardTitle>
              <CardDescription className="text-xs">
                {t('ui:taskCenter.cardDesc', '包含微内核与各插件装配的平台级任务，可在线启停、热修频率与手动补跑。')}
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/30 hover:bg-muted/30">
                    <TableHead className="text-xs font-semibold">{t('ui:taskCenter.colTask', '任务名称 / 编码')}</TableHead>
                    <TableHead className="text-xs font-semibold w-[120px]">{t('ui:taskCenter.colCategory', '所属插件 / 分类')}</TableHead>
                    <TableHead className="text-xs font-semibold">{t('ui:taskCenter.colFrequency', '执行频率 (Cron)')}</TableHead>
                    <TableHead className="text-xs font-semibold text-center w-[90px]">{t('ui:taskCenter.colEnabled', '启停状态')}</TableHead>
                    <TableHead className="text-xs font-semibold">{t('ui:taskCenter.colLastRun', '上次执行')}</TableHead>
                    <TableHead className="text-xs font-semibold">{t('ui:taskCenter.colNextRun', '下次计划执行')}</TableHead>
                    <TableHead className="text-right text-xs font-semibold w-[120px]">{t('ui:taskCenter.colAction', '操作')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {defs.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={7} className="text-muted-foreground py-12 text-center text-xs">
                        {loading ? t('common:loading', '加载中…') : t('ui:taskCenter.empty', '暂无平台任务定义')}
                      </TableCell>
                    </TableRow>
                  )}
                  {defs.map((def) => {
                    const isRunning = runningTypes.has(def.handlerType);

                    return (
                      <TableRow key={def.code} className="hover:bg-muted/30 transition-colors">
                        <TableCell>
                          <div className="font-medium text-sm text-foreground">{resolveTaskTitle(def)}</div>
                          <div className="text-muted-foreground font-mono text-xs">{def.code}</div>
                          {def.pluginMissing && (
                            <Badge
                              variant="outline"
                              className="mt-1 gap-1 text-[10px] font-normal border-amber-400 bg-amber-50 text-amber-700 dark:border-amber-700/50 dark:bg-amber-950/40 dark:text-amber-300"
                            >
                              <AlertTriangle className="h-3 w-3" />
                              {t('ui:taskCenter.pluginMissingBadge', '插件未启用')}
                            </Badge>
                          )}
                          {!def.pluginMissing && !def.registered && (
                            <Badge variant="secondary" className="mt-1 text-[10px] font-normal">
                              {t('ui:taskCenter.handlerUnregistered', 'handler 未注册')}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary" className="font-mono text-[10px] font-normal">
                            {def.appModule || def.category || 'core'}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <code className="bg-muted/80 rounded px-1.5 py-0.5 text-xs font-mono">{def.cronOrRepeat}</code>
                        </TableCell>
                        <TableCell className="text-center">
                          <Switch
                            checked={def.enabled}
                            disabled={!canManage || busy === def.code || def.pluginMissing}
                            onCheckedChange={(v) => void toggleEnabled(def, v)}
                          />
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-1">
                            {isRunning && (
                              <Badge
                                variant="secondary"
                                className="inline-flex w-fit gap-1 border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-700/50 dark:bg-amber-950/40 dark:text-amber-300 text-[10px]"
                              >
                                <Loader2 className="h-3 w-3 animate-spin" /> {t('ui:taskCenter.running', '执行中…')}
                              </Badge>
                            )}
                            <ResultBadge result={def.lastResult || null} />
                            <span className="text-muted-foreground text-xs font-mono">{fmt(def.lastRunAt)}</span>
                            {def.lastResult === 'failed' && def.lastError && (
                              <span className="text-destructive max-w-[200px] truncate text-xs" title={def.lastError}>
                                {def.lastError}
                              </span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="text-muted-foreground flex items-center gap-1 text-xs font-mono">
                            <Clock className="h-3 w-3 shrink-0" />
                            {def.pluginMissing
                              ? '—'
                              : def.enabled
                                ? fmt(def.nextRunAt)
                                : t('ui:taskCenter.disabledTag', '已停用')}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          {canManage ? (
                            <div className="flex justify-end gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 w-7 p-0 rounded-md"
                                onClick={() => openEdit(def)}
                                disabled={Boolean(def.pluginMissing)}
                                title={
                                  def.pluginMissing
                                    ? t('ui:taskCenter.pluginMissingEditBlocked', '该任务所属插件当前未启用，无法修改参数')
                                    : t('ui:taskCenter.editFrequency', '调整频率')
                                }
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 w-7 p-0 rounded-md"
                                onClick={() => void runNow(def)}
                                disabled={busy === def.code || !def.registered || !def.enabled}
                                title={
                                  def.pluginMissing
                                    ? t('ui:taskCenter.pluginMissingRunBlocked', '该任务所属插件当前未启用，无法执行补跑')
                                    : !def.enabled
                                      ? t('ui:taskCenter.disabledRunBlocked', '任务已停用，无法执行补跑')
                                      : t('ui:taskCenter.runNow', '立即补跑')
                                }
                              >
                                <Play className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          ) : (
                            <span className="text-muted-foreground text-xs">{t('ui:taskCenter.readOnly', '只读')}</span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 2: 死信队列 */}
        <TabsContent value="deadletter" className="mt-4">
          <Card className="rounded-xl border border-border/80 bg-card shadow-xs overflow-hidden">
            <CardHeader className="p-4 border-b border-border/60 bg-muted/20">
              <CardTitle className="text-sm font-semibold">{t('ui:taskCenter.deadletterTitle', '死信队列管理')}</CardTitle>
              <CardDescription className="text-xs">
                {t('ui:taskCenter.deadletterDesc', '当任务多次重试仍失败后落入死信队列，排障后可手动一键重新提交执行。')}
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/30 hover:bg-muted/30">
                    <TableHead className="text-xs font-semibold">{t('ui:taskCenter.colDeadletterJob', '作业标识 / 处理器')}</TableHead>
                    <TableHead className="text-xs font-semibold">{t('ui:taskCenter.colError', '失败原因')}</TableHead>
                    <TableHead className="text-xs font-semibold w-[160px]">{t('ui:taskCenter.colFailedAt', '失败时间')}</TableHead>
                    <TableHead className="text-xs font-semibold text-center w-[90px]">{t('ui:taskCenter.colRetries', '重试次数')}</TableHead>
                    <TableHead className="text-right text-xs font-semibold w-[120px]">{t('ui:taskCenter.colAction', '操作')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {monitorError ? (
                    <TableRow>
                      <TableCell colSpan={5} className="text-destructive py-8 text-center text-xs">
                        <AlertTriangle className="inline-block w-4 h-4 mr-1.5 text-destructive align-sub" />
                        {t('ui:taskCenter.monitorError', '监控服务不可用或无权访问：')}{monitorError}
                      </TableCell>
                    </TableRow>
                  ) : !monitor ? (
                    <TableRow>
                      <TableCell colSpan={5} className="text-muted-foreground py-8 text-center text-xs">
                        {t('ui:common.loading', '正在加载监控数据...')}
                      </TableCell>
                    </TableRow>
                  ) : monitor.deadletter.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="text-muted-foreground py-12 text-center text-xs">
                        {t('ui:taskCenter.deadletterEmpty', '暂无死信作业，调度系统运行健康')}
                      </TableCell>
                    </TableRow>
                  ) : null}
                  {!monitorError && monitor && monitor.deadletter.map((job) => (
                    <TableRow key={job.id} className="hover:bg-muted/30 transition-colors">
                      <TableCell>
                        <div className="font-mono text-xs font-medium text-foreground">{job.id}</div>
                        <div className="text-muted-foreground font-mono text-[11px]">{job.handlerType}</div>
                      </TableCell>
                      <TableCell>
                        <span className="text-destructive text-xs font-mono break-all line-clamp-2" title={job.errorMessage || (job as any).errorMsg}>
                          {job.errorMessage || (job as any).errorMsg || '—'}
                        </span>
                      </TableCell>
                      <TableCell className="text-xs font-mono text-muted-foreground">
                        {fmt(job.failedAt || (job as any).createdAt)}
                      </TableCell>
                      <TableCell className="text-center font-mono text-xs">
                        {job.retries ?? '—'}
                      </TableCell>
                      <TableCell className="text-right">
                        {canManage ? (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 text-xs rounded-md gap-1"
                            onClick={() => void reprocessDeadletter(job.id)}
                            disabled={reprocessingId === job.id}
                          >
                            <RotateCcw className={`h-3 w-3 ${reprocessingId === job.id ? 'animate-spin' : ''}`} />
                            {t('ui:taskCenter.reprocess', '重投补跑')}
                          </Button>
                        ) : (
                          <span className="text-muted-foreground text-xs">{t('ui:taskCenter.readOnly', '只读')}</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* 在线调整频率与优先级弹窗（内嵌 ModalAlert 警示条，遵循系统铁律 4） */}
      <Dialog open={!!editing} onOpenChange={() => setEditing(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('ui:taskCenter.dialogTitle', '调整任务执行参数')}</DialogTitle>
            <DialogDescription className="text-xs">
              {t(
                'ui:taskCenter.dialogDesc',
                '支持 5 位标准 Cron 表达式（如 "0 3 * * *"）或 ISO 8601 重复间隔（如 "R/PT5M"）。',
              )}
            </DialogDescription>
          </DialogHeader>

          {/* 弹窗表单报错展示警示条 (Rule 4) */}
          {editError && (
            <ModalAlert message={editError} onClose={() => setEditError(null)} />
          )}

          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-medium">{t('ui:taskCenter.cronLabel', '执行频率 (Cron / Repeat)')}</Label>
                {editing?.defaultCron && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 gap-1 px-2 text-[11px] text-muted-foreground"
                    onClick={resetDefault}
                    disabled={editCron === editing.defaultCron}
                    title={t('ui:taskCenter.resetDefault', '恢复默认频率')}
                  >
                    <RotateCcw className="h-3 w-3" /> {t('ui:taskCenter.resetDefault', '恢复默认')}
                  </Button>
                )}
              </div>
              <Input
                value={editCron}
                onChange={(e) => setEditCron(e.target.value)}
                placeholder={t('ui:taskCenter.cronPlaceholder', '0 3 * * * 或 R/PT5M')}
                className="h-8.5 text-xs font-mono"
              />
              {editing?.defaultCron && (
                <p className="text-muted-foreground text-[11px] font-mono">
                  {t('ui:taskCenter.defaultCronTag', '系统预置默认值')}: {editing.defaultCron}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label className="text-xs font-medium">{t('ui:taskCenter.remarkLabel', '任务说明 / 备注')}</Label>
              <MultiLangInput
                value={editRemark}
                onChange={handleRemarkChange}
                placeholder={t('ui:taskCenter.remarkPlaceholder', '例如：每日凌晨清理 180 天前合规审计日志')}
              />
              {MULTI_LANG_OPTIONS.some((opt) => editRemark[opt.code]?.trim()) && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {MULTI_LANG_OPTIONS.filter((opt) => editRemark[opt.code]?.trim()).map((opt) => (
                    <Badge key={opt.code} variant="secondary" className="h-5 px-1.5 text-[10px] font-normal">
                      {t(`common:lang.${opt.code}`)}
                    </Badge>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <Label className="text-xs font-medium">
                {t('ui:taskCenter.priorityLabel', '优先级')} {t('ui:taskCenter.priorityHint', '(0-9，数值越小优先级越高)')}
              </Label>
              <Input
                type="number"
                min={0}
                max={9}
                value={editPriority}
                onChange={(e) => setEditPriority(Number(e.target.value))}
                className="h-8.5 text-xs font-mono"
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setEditing(null)} disabled={saving} className="h-8 text-xs">
              {t('common:cancel', '取消')}
            </Button>
            <Button
              size="sm"
              onClick={() => void saveEdit()}
              disabled={saving || !editCron.trim()}
              className="h-8 text-xs gap-1.5"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {saving ? t('common:saving', '保存中…') : t('common:save', '保存生效')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default TaskCenterPage;
