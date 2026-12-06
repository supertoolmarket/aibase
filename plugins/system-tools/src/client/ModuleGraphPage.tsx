import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  RefreshCw,
  Search,
  RotateCcw,
  Network,
  TableProperties,
  Package,
  GitFork,
  Boxes,
  Cpu,
  Layers,
  FileCode2,
  Clock,
  ZoomIn,
  ZoomOut,
  Maximize2,
  ChevronLeft,
  ChevronRight,
  Copy,
  X,
  Puzzle,
} from 'lucide-react';
import {
  apiGet,
  useTranslation,
  toast,
  Button,
  Input,
  Badge,
  Card,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  ForbiddenView,
  cn,
} from '@stm/admin-ui';

export interface ModuleGraphNode {
  id: string;
  name: string;
  scope: string;
  isGlobal?: boolean;
  instances: number;
  sources: string[];
  controllers: string[];
  providers: string[];
  exports: string[];
  imports: string[];
  importedBy: string[];
}

export interface ModuleGraphEdge {
  from: string;
  to: string;
}

export interface ModuleGraphSummary {
  modules: number;
  edges: number;
  app: number;
  plugin?: number;
  core?: number;
  engine: number;
  framework: number;
  controllers: number;
  providers: number;
}

export interface ModuleGraph {
  generatedAt: string;
  summary: ModuleGraphSummary;
  nodes: ModuleGraphNode[];
  edges: ModuleGraphEdge[];
}

export function copyText(text: string, label = '已复制') {
  void navigator.clipboard.writeText(text);
  toast.success(label);
}

export function fmtTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

const SCOPE_CONFIG: Record<
  string,
  {
    bg: string;
    fg: string;
    border: string;
    svgAccentClass: string;
    svgBadgeBgClass: string;
    svgBadgeTextClass: string;
    pillBg: string;
    textClass: string;
    borderClass: string;
  }
> = {
  app: {
    bg: 'rgba(37,99,235,0.08)',
    fg: '#2563eb',
    border: 'rgba(37,99,235,0.3)',
    svgAccentClass: 'fill-blue-600 dark:fill-blue-400',
    svgBadgeBgClass: 'fill-blue-500/12 dark:fill-blue-400/20',
    svgBadgeTextClass: 'fill-blue-600 dark:fill-blue-300',
    pillBg: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-800/60',
    textClass: 'text-blue-600 dark:text-blue-400',
    borderClass: 'border-blue-400 dark:border-blue-500',
  },
  plugin: {
    bg: 'rgba(168,85,247,0.08)',
    fg: '#9333ea',
    border: 'rgba(168,85,247,0.3)',
    svgAccentClass: 'fill-purple-600 dark:fill-purple-400',
    svgBadgeBgClass: 'fill-purple-500/12 dark:fill-purple-400/20',
    svgBadgeTextClass: 'fill-purple-600 dark:fill-purple-300',
    pillBg: 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-200 dark:border-purple-800/60',
    textClass: 'text-purple-600 dark:text-purple-400',
    borderClass: 'border-purple-400 dark:border-purple-500',
  },
  core: {
    bg: 'rgba(14,165,233,0.08)',
    fg: '#0284c7',
    border: 'rgba(14,165,233,0.3)',
    svgAccentClass: 'fill-sky-600 dark:fill-sky-400',
    svgBadgeBgClass: 'fill-sky-500/12 dark:fill-sky-400/20',
    svgBadgeTextClass: 'fill-sky-600 dark:fill-sky-300',
    pillBg: 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-200 dark:border-sky-800/60',
    textClass: 'text-sky-600 dark:text-sky-400',
    borderClass: 'border-sky-400 dark:border-sky-500',
  },
  engine: {
    bg: 'rgba(16,185,129,0.08)',
    fg: '#059669',
    border: 'rgba(16,185,129,0.3)',
    svgAccentClass: 'fill-emerald-600 dark:fill-emerald-400',
    svgBadgeBgClass: 'fill-emerald-500/12 dark:fill-emerald-400/20',
    svgBadgeTextClass: 'fill-emerald-600 dark:fill-emerald-300',
    pillBg: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800/60',
    textClass: 'text-emerald-600 dark:text-emerald-400',
    borderClass: 'border-emerald-400 dark:border-emerald-500',
  },
  framework: {
    bg: 'rgba(100,116,139,0.08)',
    fg: '#475569',
    border: 'rgba(100,116,139,0.3)',
    svgAccentClass: 'fill-slate-500 dark:fill-slate-400',
    svgBadgeBgClass: 'fill-slate-500/12 dark:fill-slate-400/20',
    svgBadgeTextClass: 'fill-slate-600 dark:fill-slate-300',
    pillBg: 'bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800/60',
    textClass: 'text-slate-600 dark:text-slate-400',
    borderClass: 'border-slate-400 dark:border-slate-500',
  },
};

/** 计算多层拓扑深度，使得根节点在顶层，子依赖逐层排列 */
export function computeLevels(
  names: string[],
  deps: Map<string, string[]>,
): Map<string, number> {
  const level = new Map<string, number>();
  for (const n of names) level.set(n, 0);

  const inbound = new Map<string, number>();
  for (const n of names) inbound.set(n, 0);
  for (const [, list] of deps) {
    for (const to of list) {
      inbound.set(to, (inbound.get(to) || 0) + 1);
    }
  }

  // 顶层入口模块（无其他模块显式引入）为第 0 层
  const roots = names.filter((n) => (inbound.get(n) || 0) === 0);
  const queue = roots.length ? [...roots] : [...names];
  for (const r of queue) level.set(r, 0);

  // 逐层递推依赖层级
  for (let pass = 0; pass < names.length; pass += 1) {
    let changed = false;
    for (const from of names) {
      const fromLv = level.get(from) || 0;
      for (const to of deps.get(from) || []) {
        const next = fromLv + 1;
        const current = level.get(to) || 0;
        if (current < next && next < 12) {
          level.set(to, next);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return level;
}

export function ModuleGraphPage() {
  const { t } = useTranslation();
  const [data, setData] = useState<ModuleGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [permError, setPermError] = useState<{ status?: number; message?: string } | null>(null);

  // 搜索、筛选与视图模式
  const [keyword, setKeyword] = useState('');
  const [selectedScope, setSelectedScope] = useState<string>('all');
  const [view, setView] = useState<'graph' | 'table'>('graph');

  // 节点交互
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  // 画布缩放
  const [zoom, setZoom] = useState(1);
  const canvasRef = useRef<HTMLDivElement>(null);

  // 表格分页
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const load = useCallback(async () => {
    setLoading(true);
    setPermError(null);
    try {
      const res = await apiGet<ModuleGraph>('/system-tools/module-graph');
      setData(res);
    } catch (e: any) {
      if (e?.status === 403 || e?.statusCode === 403) {
        setPermError({ status: 403, message: e.message || t('ui:moduleGraph.errForbidden', '操作权限不足') });
      } else {
        toast.error(e?.message || t('ui:moduleGraph.errLoadFailed', '获取模块依赖拓扑失败'));
      }
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const nodes = useMemo(() => data?.nodes ?? [], [data]);

  // 作用域标签
  const getScopeLabel = useCallback(
    (scopeName: string) => {
      if (scopeName === 'app') return t('ui:moduleGraph.scopeApp', '业务应用');
      if (scopeName === 'plugin') return t('ui:moduleGraph.scopePlugin', '插件扩展');
      if (scopeName === 'core') return t('ui:moduleGraph.scopeCore', '微内核');
      if (scopeName === 'engine') return t('ui:moduleGraph.scopeEngine', '引擎核心');
      if (scopeName === 'framework') return t('ui:moduleGraph.scopeFramework', '底层框架');
      return scopeName;
    },
    [t],
  );

  // 作用域统计
  const availableScopes = useMemo(() => {
    const set = new Set<string>();
    for (const n of nodes) set.add(n.scope);
    return ['all', ...Array.from(set)];
  }, [nodes]);

  const scopeCounts = useMemo(() => {
    const counts: Record<string, number> = { all: nodes.length };
    for (const n of nodes) {
      counts[n.scope] = (counts[n.scope] ?? 0) + 1;
    }
    return counts;
  }, [nodes]);

  // 筛选后的节点集合
  const visible = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return nodes.filter((n) => {
      if (selectedScope !== 'all' && n.scope !== selectedScope) return false;
      if (!kw) return true;
      return (
        n.name.toLowerCase().includes(kw) ||
        n.sources.some((s) => s.toLowerCase().includes(kw)) ||
        n.controllers.some((c) => c.toLowerCase().includes(kw)) ||
        n.providers.some((p) => p.toLowerCase().includes(kw))
      );
    });
  }, [nodes, keyword, selectedScope]);

  const visibleIds = useMemo(() => new Set(visible.map((n) => n.id)), [visible]);

  // 依赖邻接表
  const adjacency = useMemo(() => {
    const out = new Map<string, string[]>();
    const inbound = new Map<string, string[]>();
    for (const e of data?.edges ?? []) {
      out.set(e.from, [...(out.get(e.from) ?? []), e.to]);
      inbound.set(e.to, [...(inbound.get(e.to) ?? []), e.from]);
    }
    return { out, inbound };
  }, [data]);

  const visibleEdges = useMemo(
    () => (data?.edges ?? []).filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to)),
    [data, visibleIds],
  );

  // 拓扑布局计算 (分层居中 + 同层自动折行防横向无限溢出)
  const layout = useMemo(() => {
    const deps = new Map<string, string[]>();
    for (const n of visible) {
      deps.set(n.id, (adjacency.out.get(n.id) ?? []).filter((id) => visibleIds.has(id)));
    }
    const ids = visible.map((n) => n.id);
    const level = computeLevels(ids, deps);

    const NODE_W = 224;
    const NODE_H = 60;
    const GAP_X = 24;
    const SUB_ROW_GAP = 18;
    const LEVEL_GAP = 64;
    const MAX_PER_ROW = 5;

    const rows = new Map<number, string[]>();
    for (const id of ids) {
      const lv = level.get(id) || 0;
      if (!rows.has(lv)) rows.set(lv, []);
      rows.get(lv)!.push(id);
    }

    const sortedLevels = [...rows.keys()].sort((a, b) => a - b);
    let maxCols = 1;
    for (const lv of sortedLevels) {
      const cnt = rows.get(lv)!.length;
      maxCols = Math.max(maxCols, Math.min(MAX_PER_ROW, cnt));
    }
    const width = Math.max(1060, 64 + maxCols * NODE_W + Math.max(0, maxCols - 1) * GAP_X);

    const pos = new Map<string, { x: number; y: number }>();
    let curY = 28;

    for (const lv of sortedLevels) {
      const rowIds = rows.get(lv)!.slice().sort();
      const chunks: string[][] = [];
      for (let i = 0; i < rowIds.length; i += MAX_PER_ROW) {
        chunks.push(rowIds.slice(i, i + MAX_PER_ROW));
      }
      chunks.forEach((chunk, chunkIdx) => {
        const totalRowW = chunk.length * NODE_W + Math.max(0, chunk.length - 1) * GAP_X;
        const startX = Math.max(32, Math.round((width - totalRowW) / 2));
        chunk.forEach((id, i) => {
          pos.set(id, {
            x: startX + i * (NODE_W + GAP_X),
            y: curY,
          });
        });
        curY += NODE_H + (chunkIdx < chunks.length - 1 ? SUB_ROW_GAP : LEVEL_GAP);
      });
    }

    const height = Math.max(520, curY + 24);
    return { pos, width, height, nodeW: NODE_W, nodeH: NODE_H };
  }, [visible, visibleIds, adjacency]);

  // 高亮与选中焦点
  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedId) ?? null,
    [nodes, selectedId],
  );
  const focus = hoveredId ?? selectedId;
  const focusIn = useMemo(
    () => new Set(focus ? (adjacency.out.get(focus) || []) : []),
    [focus, adjacency],
  );
  const focusOut = useMemo(
    () => new Set(focus ? (adjacency.inbound.get(focus) || []) : []),
    [focus, adjacency],
  );

  // 表格分页切片
  const tableTotal = visible.length;
  const totalPages = Math.max(1, Math.ceil(tableTotal / pageSize));
  const pagedNodes = useMemo(() => {
    const start = (page - 1) * pageSize;
    return visible.slice(start, start + pageSize);
  }, [visible, page, pageSize]);

  // 画布自适应宽度
  const fitWidth = () => {
    const containerW = (canvasRef.current?.clientWidth || 0) - 40;
    if (layout.width > 0 && containerW > 0) {
      const calculated = Math.min(1, Math.max(0.35, containerW / layout.width));
      setZoom(Number(calculated.toFixed(2)));
    }
  };

  if (permError && permError.status === 403) {
    return <ForbiddenView requiredPermissions={['menu:module-graph']} />;
  }

  return (
    <div className="flex flex-1 flex-col gap-5 p-4 sm:p-6 overflow-y-auto w-full">
      {/* 顶部标题与操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="relative flex size-2.5">
              <span className="absolute inline-flex h-full w-full rounded-full opacity-75 bg-emerald-400" />
              <span className="relative inline-flex size-2.5 rounded-full bg-emerald-500" />
            </span>
            <h1 className="text-xl font-bold tracking-tight text-foreground flex items-center gap-2">
              <Network className="h-6 w-6 text-primary" /> {t('ui:moduleGraph.title', '系统模块依赖拓扑')}
            </h1>
            {data && (
              <Badge variant="outline" className="text-xs font-normal text-muted-foreground border-border/60">
                {data.summary.modules} {t('ui:moduleGraph.metricModules', '个模块')} · {data.summary.edges}{' '}
                {t('ui:moduleGraph.metricEdges', '条依赖边')}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {t('ui:moduleGraph.desc', '基于运行时自省与微内核+插件分层架构，可视化呈现 NestJS 模块拓扑关系、控制器与提供者依赖。')}
          </p>
        </div>

        <div className="flex items-center gap-3">
          {data?.generatedAt && (
            <span className="text-xs text-muted-foreground font-mono flex items-center gap-1.5">
              <Clock className="size-3.5" />
              {fmtTime(data.generatedAt)}
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs rounded-lg gap-1.5 shadow-xs"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
            {t('ui:moduleGraph.refresh', '刷新拓扑')}
          </Button>
        </div>
      </div>

      {/* 6 维核心指标监控 KPI 卡片 */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3.5">
        <Card className="rounded-xl border border-border/80 bg-card p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">{t('ui:moduleGraph.metricModules', '总模块数')}</span>
            <div className="flex size-7 items-center justify-center rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400">
              <Package className="size-4" />
            </div>
          </div>
          <div className="mt-2.5">
            <div className="text-xl font-bold tracking-tight text-foreground">{data ? data.summary.modules : '—'}</div>
            <p className="mt-0.5 text-[11px] text-muted-foreground truncate">{t('ui:moduleGraph.kpiModulesSub', '运行时装配全模块')}</p>
          </div>
        </Card>

        <Card className="rounded-xl border border-border/80 bg-card p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">{t('ui:moduleGraph.metricEdges', '依赖关系')}</span>
            <div className="flex size-7 items-center justify-center rounded-lg bg-purple-500/10 text-purple-600 dark:text-purple-400">
              <GitFork className="size-4" />
            </div>
          </div>
          <div className="mt-2.5">
            <div className="text-xl font-bold tracking-tight text-foreground">{data ? data.summary.edges : '—'}</div>
            <p className="mt-0.5 text-[11px] text-muted-foreground truncate">{t('ui:moduleGraph.kpiEdgesSub', '模块显式 imports 边')}</p>
          </div>
        </Card>

        <Card className="rounded-xl border border-border/80 bg-card p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">{t('ui:moduleGraph.scopePlugin', '插件扩展')}</span>
            <div className="flex size-7 items-center justify-center rounded-lg bg-purple-500/10 text-purple-600 dark:text-purple-400">
              <Puzzle className="size-4" />
            </div>
          </div>
          <div className="mt-2.5">
            <div className="text-xl font-bold tracking-tight text-foreground">
              {data ? (data.summary.plugin || scopeCounts.plugin || 0) : '—'}
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground truncate">{t('ui:moduleGraph.kpiPluginSub', '官方与业务插件')}</p>
          </div>
        </Card>

        <Card className="rounded-xl border border-border/80 bg-card p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">{t('ui:moduleGraph.scopeCore', '微内核')}</span>
            <div className="flex size-7 items-center justify-center rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-400">
              <Boxes className="size-4" />
            </div>
          </div>
          <div className="mt-2.5">
            <div className="text-xl font-bold tracking-tight text-foreground">
              {data ? (data.summary.core || scopeCounts.core || 0) : '—'}
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground truncate">{t('ui:moduleGraph.kpiCoreSub', '认证/权限/租户核心')}</p>
          </div>
        </Card>

        <Card className="rounded-xl border border-border/80 bg-card p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">{t('ui:moduleGraph.scopeEngine', '引擎/调度')}</span>
            <div className="flex size-7 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <Cpu className="size-4" />
            </div>
          </div>
          <div className="mt-2.5">
            <div className="text-xl font-bold tracking-tight text-foreground">{data ? data.summary.engine : '—'}</div>
            <p className="mt-0.5 text-[11px] text-muted-foreground truncate">{t('ui:moduleGraph.kpiEngineSub', 'BPMN与pg-scheduler')}</p>
          </div>
        </Card>

        <Card className="rounded-xl border border-border/80 bg-card p-3.5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">{t('ui:moduleGraph.kpiControllersProviders', '控制器/提供者')}</span>
            <div className="flex size-7 items-center justify-center rounded-lg bg-rose-500/10 text-rose-600 dark:text-rose-400">
              <FileCode2 className="size-4" />
            </div>
          </div>
          <div className="mt-2.5">
            <div className="text-lg font-bold tracking-tight text-foreground font-mono">
              {data ? `${data.summary.controllers} / ${data.summary.providers}` : '—'}
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground truncate">{t('ui:moduleGraph.kpiControllersProvidersSub', '端点与服务实例数')}</p>
          </div>
        </Card>
      </div>

      {/* 搜索过滤与视图切换栏 */}
      <Card className="rounded-xl border border-border/80 bg-card p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[280px]">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
              <Input
                value={keyword}
                onChange={(e) => {
                  setKeyword(e.target.value);
                  setPage(1);
                }}
                placeholder={t('ui:moduleGraph.searchPlaceholder', '搜索模块名、控制器、提供者或路径…')}
                className="pl-9 h-8.5 text-xs rounded-lg"
              />
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {availableScopes.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    setSelectedScope(s);
                    setPage(1);
                  }}
                  className={cn(
                    'h-8 px-3 rounded-lg text-xs font-medium transition-all flex items-center gap-1.5 border',
                    selectedScope === s
                      ? 'bg-primary text-primary-foreground border-primary shadow-xs'
                      : 'bg-muted/40 text-muted-foreground border-border/60 hover:bg-muted hover:text-foreground',
                  )}
                >
                  <span>{s === 'all' ? t('ui:moduleGraph.scopeAll', '全部') : getScopeLabel(s)}</span>
                  <span
                    className={cn(
                      'text-[10px] px-1 rounded-full',
                      selectedScope === s ? 'bg-primary-foreground/20 text-primary-foreground' : 'bg-muted text-muted-foreground',
                    )}
                  >
                    {scopeCounts[s] || 0}
                  </span>
                </button>
              ))}
            </div>

            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs rounded-lg px-2.5 gap-1"
              onClick={() => {
                setKeyword('');
                setSelectedScope('all');
                setPage(1);
              }}
            >
              <RotateCcw className="size-3" />
              {t('ui:moduleGraph.resetBtn', '重置')}
            </Button>
          </div>

          <div className="flex items-center rounded-lg border border-border/80 bg-muted/40 p-0.5">
            <button
              type="button"
              onClick={() => setView('graph')}
              className={cn(
                'flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md transition-colors',
                view === 'graph'
                  ? 'bg-card text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Network className="size-3.5" />
              <span>{t('ui:moduleGraph.viewGraph', '拓扑图')}</span>
            </button>
            <button
              type="button"
              onClick={() => setView('table')}
              className={cn(
                'flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md transition-colors',
                view === 'table'
                  ? 'bg-card text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <TableProperties className="size-3.5" />
              <span>{t('ui:moduleGraph.viewTable', '清单明细')}</span>
            </button>
          </div>
        </div>
      </Card>

      {/* 主画布卡片：拓扑图视图 (Graph) 或 清单视图 (Table) */}
      {view === 'graph' ? (
        <Card className="rounded-xl border border-border/80 bg-card shadow-xs overflow-hidden flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-border/60 bg-muted/20">
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                {t('ui:moduleGraph.graphTitle', '分层依赖拓扑图')}
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                {t('ui:moduleGraph.graphHint', '点击任意模块可在右下方查看其控制器、提供者与源码路径；悬停高亮依赖上下游连线。')}
              </p>
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="flex items-center gap-1">
                  <span className="size-2 rounded-full bg-purple-500" />
                  <span>{t('ui:moduleGraph.scopePlugin', '插件')}</span>
                </span>
                <span className="flex items-center gap-1">
                  <span className="size-2 rounded-full bg-sky-500" />
                  <span>{t('ui:moduleGraph.scopeCore', '内核')}</span>
                </span>
                <span className="flex items-center gap-1">
                  <span className="size-2 rounded-full bg-emerald-500" />
                  <span>{t('ui:moduleGraph.scopeEngine', '引擎')}</span>
                </span>
                <span className="flex items-center gap-1">
                  <span className="size-2 rounded-full bg-slate-500" />
                  <span>{t('ui:moduleGraph.scopeFramework', '框架')}</span>
                </span>
              </div>

              <div className="flex items-center gap-1 bg-card rounded-lg border border-border/80 p-0.5">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 w-7 p-0 rounded-md"
                  title={t('ui:moduleGraph.zoomOut', '缩小')}
                  onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.15).toFixed(2))))}
                >
                  <ZoomOut className="size-3.5" />
                </Button>
                <span className="text-[11px] font-mono px-1.5 text-muted-foreground min-w-[38px] text-center select-none">
                  {Math.round(zoom * 100)}%
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 w-7 p-0 rounded-md"
                  title={t('ui:moduleGraph.zoomIn', '放大')}
                  onClick={() => setZoom((z) => Math.min(1.5, Number((z + 0.15).toFixed(2))))}
                >
                  <ZoomIn className="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs rounded-md"
                  title={t('ui:moduleGraph.zoomReset', '复位')}
                  onClick={() => setZoom(1)}
                >
                  100%
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs rounded-md gap-1"
                  title={t('ui:moduleGraph.zoomFit', '适应宽度')}
                  onClick={fitWidth}
                >
                  <Maximize2 className="size-3" />
                  <span>{t('ui:moduleGraph.zoomFit', '适应')}</span>
                </Button>
              </div>
            </div>
          </div>

          <div
            ref={canvasRef}
            className="h-[580px] overflow-auto relative bg-muted/20 dark:bg-background/40 select-none"
          >
            <div
              className="mx-auto"
              style={{
                width: layout.width * zoom,
                height: layout.height * zoom,
                transform: `scale(${zoom})`,
                transformOrigin: 'top left',
              }}
            >
              <svg
                width={layout.width}
                height={layout.height}
                className="block"
                style={{ overflow: 'visible' }}
              >
                <defs>
                  <pattern id="nmg-grid-dot" width="24" height="24" patternUnits="userSpaceOnUse">
                    <circle cx="2" cy="2" r="1.1" fill="var(--color-border)" opacity="0.65" />
                  </pattern>

                  <filter id="nmg-card-shadow" x="-8%" y="-12%" width="116%" height="132%">
                    <feDropShadow dx="0" dy="2" stdDeviation="3" floodColor="#000000" floodOpacity="0.06" />
                  </filter>

                  <marker id="nmg-arr-idle" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                    <path d="M0,0 L8,4 L0,8 z" fill="rgba(148, 163, 184, 0.7)" />
                  </marker>
                  <marker id="nmg-arr-out" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                    <path d="M0,0 L8,4 L0,8 z" fill="#3b82f6" />
                  </marker>
                  <marker id="nmg-arr-in" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                    <path d="M0,0 L8,4 L0,8 z" fill="#f59e0b" />
                  </marker>
                </defs>

                <rect width={layout.width} height={layout.height} fill="url(#nmg-grid-dot)" />

                {visibleEdges.map((e) => {
                  const a = layout.pos.get(e.from)!;
                  const b = layout.pos.get(e.to)!;

                  const x1 = a.x + layout.nodeW / 2;
                  const y1 = a.y + layout.nodeH;
                  const x2 = b.x + layout.nodeW / 2;
                  const y2 = b.y;

                  const isOut = focus === e.from;
                  const isInbound = focus === e.to;
                  const isDimmed = !!focus && !isOut && !isInbound;

                  const stroke = isOut ? '#3b82f6' : isInbound ? '#f59e0b' : 'rgba(148, 163, 184, 0.45)';
                  const marker = isOut
                    ? 'url(#nmg-arr-out)'
                    : isInbound
                      ? 'url(#nmg-arr-in)'
                      : 'url(#nmg-arr-idle)';
                  const my = (y1 + y2) / 2;

                  return (
                    <path
                      key={`${e.from}->${e.to}`}
                      d={`M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2}`}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={isOut || isInbound ? 2.2 : 1.3}
                      strokeOpacity={isDimmed ? 0.14 : 0.85}
                      markerEnd={marker}
                      className="transition-all duration-150"
                    />
                  );
                })}

                {visible.map((n) => {
                  const p = layout.pos.get(n.id)!;

                  const cfg = SCOPE_CONFIG[n.scope] || SCOPE_CONFIG.app;
                  const isSelected = selectedId === n.id;
                  const isHovered = hoveredId === n.id;
                  const isFocus = focus === n.id;
                  const isConnected = focusIn.has(n.id) || focusOut.has(n.id);
                  const isDimmed = !!focus && !isFocus && !isConnected;
                  const scopeBadgeText = n.scope.toUpperCase();
                  const scopeBadgeW = Math.max(38, scopeBadgeText.length * 6.2 + 12);
                  const displayName = n.name.length > 18 ? `${n.name.slice(0, 17)}…` : n.name;

                  return (
                    <g
                      key={n.id}
                      transform={`translate(${p.x},${p.y})`}
                      onMouseEnter={() => setHoveredId(n.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      onClick={() => setSelectedId(selectedId === n.id ? null : n.id)}
                      className="cursor-pointer transition-opacity duration-150"
                      style={{ opacity: isDimmed ? 0.28 : 1 }}
                    >
                      {(isSelected || isHovered) && (
                        <rect
                          x={-3}
                          y={-3}
                          width={layout.nodeW + 6}
                          height={layout.nodeH + 6}
                          rx={13}
                          fill="none"
                          stroke={isSelected ? 'rgba(59, 130, 246, 0.35)' : 'rgba(59, 130, 246, 0.2)'}
                          strokeWidth={3}
                        />
                      )}

                      <rect
                        width={layout.nodeW}
                        height={layout.nodeH}
                        rx={10}
                        fill="var(--color-card)"
                        filter="url(#nmg-card-shadow)"
                        stroke={
                          isSelected
                            ? '#3b82f6'
                            : isHovered
                              ? '#60a5fa'
                              : isConnected
                                ? focusIn.has(n.id)
                                  ? '#3b82f6'
                                  : '#f59e0b'
                                : 'var(--color-border)'
                        }
                        strokeWidth={isSelected ? 2 : isHovered || isConnected ? 1.6 : 1}
                        className="transition-colors"
                      />

                      <rect
                        x={7}
                        y={10}
                        width={3.5}
                        height={layout.nodeH - 20}
                        rx={2}
                        className={cfg.svgAccentClass}
                      />

                      <text
                        x={18}
                        y={24}
                        fontSize={12.5}
                        fontWeight={600}
                        fill="var(--color-foreground)"
                      >
                        {displayName}
                      </text>

                      <rect
                        x={layout.nodeW - scopeBadgeW - 10}
                        y={11}
                        width={scopeBadgeW}
                        height={18}
                        rx={5}
                        className={cfg.svgBadgeBgClass}
                      />
                      <text
                        x={layout.nodeW - scopeBadgeW / 2 - 10}
                        y={23}
                        textAnchor="middle"
                        fontSize={8.5}
                        fontWeight={600}
                        className={cn('font-mono tracking-tight', cfg.svgBadgeTextClass)}
                      >
                        {scopeBadgeText}
                      </text>

                      <text
                        x={18}
                        y={44}
                        fontSize={10.5}
                        fill="var(--color-muted-foreground)"
                        className="font-mono"
                      >
                        C:{n.controllers.length} · P:{n.providers.length}
                      </text>

                      {n.isGlobal && (
                        <g transform={`translate(${layout.nodeW - 58}, 34)`}>
                          <rect
                            width={48}
                            height={16}
                            rx={4}
                            fill="rgba(245, 158, 11, 0.14)"
                          />
                          <text
                            x={24}
                            y={11.5}
                            textAnchor="middle"
                            fontSize={8.5}
                            fontWeight={600}
                            className="fill-amber-600 dark:fill-amber-300"
                          >
                            {t('ui:moduleGraph.globalTag', '全局')}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>
        </Card>
      ) : (
        /* 清单视图 (Table) */
        <div className="rounded-xl border border-border/80 bg-card shadow-xs overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/30 hover:bg-muted/30">
                <TableHead className="font-semibold text-xs text-muted-foreground">
                  {t('ui:moduleGraph.colModule', '模块名称')}
                </TableHead>
                <TableHead className="font-semibold text-xs text-muted-foreground w-[120px]">
                  {t('ui:moduleGraph.colScope', '层级作用域')}
                </TableHead>
                <TableHead className="font-semibold text-xs text-muted-foreground">
                  {t('ui:moduleGraph.colImports', '显式依赖 (Imports)')}
                </TableHead>
                <TableHead className="font-semibold text-xs text-muted-foreground">
                  {t('ui:moduleGraph.colImportedBy', '被依赖方 (Imported By)')}
                </TableHead>
                <TableHead className="font-semibold text-xs text-muted-foreground text-center w-[90px]">
                  {t('ui:moduleGraph.colControllers', '控制器')}
                </TableHead>
                <TableHead className="font-semibold text-xs text-muted-foreground text-center w-[90px]">
                  {t('ui:moduleGraph.colProviders', '提供者')}
                </TableHead>
                <TableHead className="font-semibold text-xs text-muted-foreground w-[180px]">
                  {t('ui:moduleGraph.colSource', '入口源文件')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-muted-foreground py-16 text-xs">
                    <div className="flex items-center justify-center gap-2">
                      <RefreshCw className="size-4 animate-spin text-muted-foreground/70" />
                      <span>{t('common:loading', '加载中…')}</span>
                    </div>
                  </TableCell>
                </TableRow>
              ) : pagedNodes.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-muted-foreground py-16 text-xs">
                    {t('ui:moduleGraph.noMatching', '无匹配的模块')}
                  </TableCell>
                </TableRow>
              ) : (
                pagedNodes.map((n) => {
                  const cfg = SCOPE_CONFIG[n.scope] || SCOPE_CONFIG.app;
                  const isSelected = selectedId === n.id;

                  return (
                    <TableRow
                      key={n.id}
                      onClick={() => setSelectedId(isSelected ? null : n.id)}
                      className={cn(
                        'cursor-pointer transition-colors hover:bg-muted/30',
                        isSelected && 'bg-muted/50',
                      )}
                    >
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-sm text-foreground">{n.name}</span>
                          {n.isGlobal && (
                            <Badge
                              variant="outline"
                              className="text-[10px] font-normal py-0 px-1 bg-amber-500/10 text-amber-600 border-amber-300 dark:border-amber-700/60"
                            >
                              {t('ui:moduleGraph.globalTag', '全局')}
                            </Badge>
                          )}
                          {n.instances > 1 && (
                            <span className="text-[10px] text-muted-foreground font-mono">
                              ×{n.instances}
                            </span>
                          )}
                        </div>
                      </TableCell>

                      <TableCell>
                        <Badge
                          variant="outline"
                          className={cn('text-xs font-normal py-0 px-2 border', cfg.pillBg)}
                        >
                          {getScopeLabel(n.scope)}
                        </Badge>
                      </TableCell>

                      <TableCell className="max-w-[260px]">
                        <div className="flex flex-wrap gap-1">
                          {n.imports.slice(0, 4).map((imp) => (
                            <Badge
                              key={imp}
                              variant="secondary"
                              className="text-[10px] font-mono py-0 px-1.5 font-normal text-blue-600 dark:text-blue-400 bg-blue-500/10"
                            >
                              {imp}
                            </Badge>
                          ))}
                          {n.imports.length > 4 && (
                            <span className="text-[10px] text-muted-foreground">
                              +{n.imports.length - 4}
                            </span>
                          )}
                        </div>
                      </TableCell>

                      <TableCell className="max-w-[220px]">
                        <div className="flex flex-wrap gap-1">
                          {n.importedBy.slice(0, 3).map((by) => (
                            <Badge
                              key={by}
                              variant="secondary"
                              className="text-[10px] font-mono py-0 px-1.5 font-normal text-muted-foreground"
                            >
                              {by}
                            </Badge>
                          ))}
                          {n.importedBy.length > 3 && (
                            <span className="text-[10px] text-muted-foreground">
                              +{n.importedBy.length - 3}
                            </span>
                          )}
                        </div>
                      </TableCell>

                      <TableCell className="text-center font-mono text-xs text-foreground/80">
                        {n.controllers.length}
                      </TableCell>

                      <TableCell className="text-center font-mono text-xs text-foreground/80">
                        {n.providers.length}
                      </TableCell>

                      <TableCell className="text-xs text-muted-foreground font-mono truncate max-w-[180px]">
                        {n.sources[0] || '—'}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>

          {/* 分页条 */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs text-muted-foreground border-t border-border/40 bg-card/60 select-none">
            <div className="flex items-center gap-2">
              <span>{t('ui:moduleGraph.paginationTotal', '共 {{count}} 个模块', { count: tableTotal })}</span>
              <div className="flex items-center gap-1.5 ml-2">
                <span>{t('ui:moduleGraph.paginationPerPage', '每页')}</span>
                <select
                  aria-label="pageSize"
                  value={String(pageSize)}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="h-7 w-[70px] text-xs rounded-md border border-input bg-background text-foreground px-2"
                >
                  <option value="10" className="bg-popover text-popover-foreground">10</option>
                  <option value="20" className="bg-popover text-popover-foreground">20</option>
                  <option value="50" className="bg-popover text-popover-foreground">50</option>
                  <option value="100" className="bg-popover text-popover-foreground">100</option>
                </select>
                <span>{t('ui:moduleGraph.paginationUnit', '个')}</span>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <span>{t('ui:moduleGraph.paginationPage', '第 {{page}} / {{totalPages}} 页', { page, totalPages })}</span>
              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 w-7 p-0 rounded-md"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="size-3.5" />
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 w-7 p-0 rounded-md"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  <ChevronRight className="size-3.5" />
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 选中模块详情检视卡片 */}
      {selectedNode && (
        <Card className="rounded-xl border border-border/80 bg-card p-5 shadow-xs transition-all animate-in fade-in slide-in-from-bottom-2">
          <div className="flex items-start justify-between gap-4 border-b border-border/60 pb-3">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h3 className="text-base font-bold text-foreground">{selectedNode.name}</h3>
              <Badge
                variant="outline"
                className={cn(
                  'text-xs font-normal py-0 px-2 border',
                  SCOPE_CONFIG[selectedNode.scope]?.pillBg || SCOPE_CONFIG.app.pillBg,
                )}
              >
                {getScopeLabel(selectedNode.scope)}
              </Badge>
              {selectedNode.isGlobal && (
                <Badge
                  variant="outline"
                  className="text-xs font-normal bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30"
                >
                  {t('ui:moduleGraph.globalTag', '全局')}
                </Badge>
              )}
              {selectedNode.instances > 1 && (
                <span className="text-xs text-muted-foreground font-mono">
                  {t('ui:moduleGraph.instances', '实例数')}: {selectedNode.instances}
                </span>
              )}
            </div>

            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground rounded-md"
              onClick={() => setSelectedId(null)}
              title={t('ui:moduleGraph.closeDetail', '关闭详情')}
            >
              <X className="size-4" />
            </Button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mt-4 text-xs">
            <div className="space-y-1.5">
              <div className="font-semibold text-foreground flex items-center justify-between">
                <span>{t('ui:moduleGraph.detailImports', '依赖模块 (Imports)')}</span>
                <span className="text-[11px] text-muted-foreground font-mono">
                  {selectedNode.imports.length}
                </span>
              </div>
              <div className="flex flex-wrap gap-1 max-h-36 overflow-y-auto p-1.5 rounded-lg border border-border/60 bg-muted/20">
                {selectedNode.imports.length === 0 ? (
                  <span className="text-muted-foreground/60 text-xs">{t('ui:moduleGraph.none', '无')}</span>
                ) : (
                  selectedNode.imports.map((d) => {
                    const targetNode = nodes.find((x) => x.name === d);
                    return (
                      <button
                        key={d}
                        type="button"
                        onClick={() => {
                          if (targetNode) setSelectedId(targetNode.id);
                        }}
                        className="rounded px-1.5 py-0.5 font-mono text-[11px] bg-blue-500/10 text-blue-600 dark:text-blue-400 hover:bg-blue-500/20 transition-colors"
                      >
                        {d}
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="font-semibold text-foreground flex items-center justify-between">
                <span>{t('ui:moduleGraph.detailImportedBy', '被依赖方 (Imported By)')}</span>
                <span className="text-[11px] text-muted-foreground font-mono">
                  {selectedNode.importedBy.length}
                </span>
              </div>
              <div className="flex flex-wrap gap-1 max-h-36 overflow-y-auto p-1.5 rounded-lg border border-border/60 bg-muted/20">
                {selectedNode.importedBy.length === 0 ? (
                  <span className="text-muted-foreground/60 text-xs">{t('ui:moduleGraph.none', '无')}</span>
                ) : (
                  selectedNode.importedBy.map((d) => {
                    const targetNode = nodes.find((x) => x.name === d);
                    return (
                      <button
                        key={d}
                        type="button"
                        onClick={() => {
                          if (targetNode) setSelectedId(targetNode.id);
                        }}
                        className="rounded px-1.5 py-0.5 font-mono text-[11px] bg-muted/80 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                      >
                        {d}
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="font-semibold text-foreground flex items-center justify-between">
                <span>{t('ui:moduleGraph.detailControllers', '控制器清单')}</span>
                <span className="text-[11px] text-muted-foreground font-mono">
                  {selectedNode.controllers.length}
                </span>
              </div>
              <div className="flex flex-wrap gap-1 max-h-36 overflow-y-auto p-1.5 rounded-lg border border-border/60 bg-muted/20 font-mono text-[11px]">
                {selectedNode.controllers.length === 0 ? (
                  <span className="text-muted-foreground/60 text-xs font-sans">
                    {t('ui:moduleGraph.none', '无')}
                  </span>
                ) : (
                  selectedNode.controllers.map((c) => (
                    <span
                      key={c}
                      className="rounded bg-rose-500/10 text-rose-600 dark:text-rose-400 px-1.5 py-0.5"
                    >
                      {c}
                    </span>
                  ))
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="font-semibold text-foreground flex items-center justify-between">
                <span>{t('ui:moduleGraph.detailProviders', '提供者清单')}</span>
                <span className="text-[11px] text-muted-foreground font-mono">
                  {selectedNode.providers.length}
                </span>
              </div>
              <div className="flex flex-wrap gap-1 max-h-36 overflow-y-auto p-1.5 rounded-lg border border-border/60 bg-muted/20 font-mono text-[11px]">
                {selectedNode.providers.length === 0 ? (
                  <span className="text-muted-foreground/60 text-xs font-sans">
                    {t('ui:moduleGraph.none', '无')}
                  </span>
                ) : (
                  selectedNode.providers.map((p) => (
                    <span
                      key={p}
                      className="rounded bg-muted text-muted-foreground px-1.5 py-0.5 border border-border/40"
                    >
                      {p}
                    </span>
                  ))
                )}
              </div>
            </div>
          </div>

          {selectedNode.sources.length > 0 && (
            <div className="mt-3.5 pt-3 border-t border-border/60 flex items-center justify-between text-xs text-muted-foreground">
              <div className="flex items-center gap-1.5 font-mono truncate mr-2">
                <span className="font-sans font-medium text-foreground/80 shrink-0">
                  {t('ui:moduleGraph.sourcePathLabel', '源码路径')}:
                </span>
                <span className="truncate">{selectedNode.sources[0]}</span>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px] gap-1 shrink-0 rounded"
                onClick={() =>
                  copyText(selectedNode.sources[0], t('ui:moduleGraph.copiedSource', '已复制源码路径'))
                }
              >
                <Copy className="size-3" />
                <span>{t('ui:moduleGraph.copyBtn', '复制')}</span>
              </Button>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}

export default ModuleGraphPage;
