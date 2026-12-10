import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AI_PERMISSIONS,
  type ToolPluginCategory,
  type ToolPluginMarketplaceView,
} from '@supertoolmarket/ai-agent-core';
import {
  CheckCircle2,
  GitBranch,
  Globe,
  OctagonAlert,
  Plug,
  Power,
  RefreshCw,
  Settings,
  Store,
  Trash2,
  Webhook,
  Wrench,
} from 'lucide-react';
import {
  AiForbiddenState,
  AiPermissionGate,
  fmtCopy,
  useAdminLocale,
  useAiAdmin,
  type AdminLocaleKey,
} from '../context/AiAdminContext';
import { useAiAdminApi } from '../api';
import { extractErrorMessage } from '../../utils/error';
import {
  AdminToastRegion,
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  useAdminToast,
} from '../primitives/AdminPrimitives';

type CategoryFilter = 'all' | ToolPluginCategory;

const COPY: Record<
  AdminLocaleKey,
  {
    categories: Record<CategoryFilter, string>;
    loadFailed: string;
    requiredFieldError: string;
    installSuccess: string;
    installSaveFailed: string;
    enableSuccess: string;
    disableSuccess: string;
    toggleFailed: string;
    uninstallSuccess: string;
    uninstallFailed: string;
    pageTitle: string;
    pageDesc: string;
    refreshCatalog: string;
    searchPlaceholder: string;
    statusEnabled: string;
    statusDisabled: string;
    statusUninstalled: string;
    managedToolsLabel: string;
    configureBtn: string;
    installBtn: string;
    disableBtn: string;
    enableBtn: string;
    uninstallBtn: string;
    readOnlyHint: string;
    dialogConfigureTitle: string;
    dialogInstallTitle: string;
    validationFailedTitle: string;
    noConfigNeededDesc: string;
    maskedSecretPlaceholder: string;
    cancelBtn: string;
    savingBtn: string;
    saveEnableBtn: string;
    forbiddenTitle: string;
  }
> = {
  zh: {
    categories: {
      all: '全部插件',
      search: '联网搜索',
      network: '安全网络',
      workflow: '固化工作流',
      mcp: 'MCP 生态',
      productivity: '效率工具',
    },
    loadFailed: '加载工具应用市场失败',
    requiredFieldError: '请填写必填配置项「{label}」',
    installSuccess: '插件「{name}」已安装并热生效',
    installSaveFailed: '安装或保存配置失败，请检查参数',
    enableSuccess: '已启用「{name}」',
    disableSuccess: '已禁用「{name}」（对话立即生效）',
    toggleFailed: '切换插件状态失败',
    uninstallSuccess: '已卸载「{name}」，大模型上下文已移除对应工具',
    uninstallFailed: '卸载插件失败',
    pageTitle: 'AI 工具应用市场与动态插件中心',
    pageDesc:
      '一键安装联网搜索、安全 HTTP、固化工作流与外部 MCP Server 连接器；密钥经 AES-256-GCM 加密托管，启停与卸载零重启热生效。',
    refreshCatalog: '刷新目录',
    searchPlaceholder: '搜索插件名称、编码或描述...',
    statusEnabled: '已启用',
    statusDisabled: '已禁用',
    statusUninstalled: '未安装',
    managedToolsLabel: '托管工具：',
    configureBtn: '配置',
    installBtn: '安装',
    disableBtn: '禁用',
    enableBtn: '启用',
    uninstallBtn: '卸载',
    readOnlyHint: '只读浏览',
    dialogConfigureTitle: '配置插件：{name}',
    dialogInstallTitle: '安装插件：{name}',
    validationFailedTitle: '配置未通过',
    noConfigNeededDesc:
      '该插件无需额外密钥或端点配置，点击确认即可立即启用并注入对话工具集。',
    maskedSecretPlaceholder: '已配置 ({masked})，留空保持不变',
    cancelBtn: '取消',
    savingBtn: '保存中...',
    saveEnableBtn: '保存并启用',
    forbiddenTitle: '无权访问 AI 工具市场',
  },
  en: {
    categories: {
      all: 'All Plugins',
      search: 'Web Search',
      network: 'Secure Network',
      workflow: 'Workflows',
      mcp: 'MCP Ecosystem',
      productivity: 'Productivity',
    },
    loadFailed: 'Failed to load tool marketplace',
    requiredFieldError: 'Please fill in required field "{label}"',
    installSuccess: 'Plugin "{name}" installed and hot-reloaded',
    installSaveFailed: 'Failed to install or save configuration, please check parameters',
    enableSuccess: 'Enabled "{name}"',
    disableSuccess: 'Disabled "{name}" (effective immediately in chat)',
    toggleFailed: 'Failed to toggle plugin status',
    uninstallSuccess: 'Uninstalled "{name}"; tools removed from LLM context',
    uninstallFailed: 'Failed to uninstall plugin',
    pageTitle: 'AI Tool Marketplace & Dynamic Plugins',
    pageDesc:
      'One-click install for web search, secure HTTP, workflows, and external MCP Server connectors. Secrets are encrypted with AES-256-GCM; enable, disable, and uninstall take effect with zero restart.',
    refreshCatalog: 'Refresh Catalog',
    searchPlaceholder: 'Search plugin name, key, or description...',
    statusEnabled: 'Enabled',
    statusDisabled: 'Disabled',
    statusUninstalled: 'Not Installed',
    managedToolsLabel: 'Managed tools:',
    configureBtn: 'Configure',
    installBtn: 'Install',
    disableBtn: 'Disable',
    enableBtn: 'Enable',
    uninstallBtn: 'Uninstall',
    readOnlyHint: 'Read-only',
    dialogConfigureTitle: 'Configure Plugin: {name}',
    dialogInstallTitle: 'Install Plugin: {name}',
    validationFailedTitle: 'Validation Failed',
    noConfigNeededDesc:
      'This plugin requires no extra secrets or endpoints. Click confirm to enable and inject it into the chat toolset immediately.',
    maskedSecretPlaceholder: 'Configured ({masked}), leave blank to keep unchanged',
    cancelBtn: 'Cancel',
    savingBtn: 'Saving...',
    saveEnableBtn: 'Save & Enable',
    forbiddenTitle: 'Access Denied to AI Tool Marketplace',
  },
  ja: {
    categories: {
      all: 'すべて',
      search: 'Web 検索',
      network: 'セキュアネットワーク',
      workflow: 'ワークフロー',
      mcp: 'MCP エコシステム',
      productivity: '生産性ツール',
    },
    loadFailed: 'ツールマーケットプレイスの読み込みに失敗しました',
    requiredFieldError: '必須項目「{label}」を入力してください',
    installSuccess: 'プラグイン「{name}」をインストールし、即時反映しました',
    installSaveFailed: 'インストールまたは設定の保存に失敗しました。パラメータを確認してください',
    enableSuccess: '「{name}」を有効にしました',
    disableSuccess: '「{name}」を無効にしました（チャットに即時反映）',
    toggleFailed: 'プラグイン状態の切り替えに失敗しました',
    uninstallSuccess:
      '「{name}」をアンインストールし、LLM コンテキストからツールを削除しました',
    uninstallFailed: 'プラグインのアンインストールに失敗しました',
    pageTitle: 'AI ツールマーケットプレイス & 動的プラグイン',
    pageDesc:
      'Web 検索、セキュア HTTP、固定ワークフロー、外部 MCP Server コネクタをワンクリックで導入。シークレットは AES-256-GCM で暗号化保護され、有効化・無効化・削除は再起動不要で即時反映されます。',
    refreshCatalog: 'カタログを更新',
    searchPlaceholder: 'プラグイン名、キー、説明で検索...',
    statusEnabled: '有効',
    statusDisabled: '無効',
    statusUninstalled: '未インストール',
    managedToolsLabel: '管理ツール：',
    configureBtn: '設定',
    installBtn: 'インストール',
    disableBtn: '無効化',
    enableBtn: '有効化',
    uninstallBtn: 'アンインストール',
    readOnlyHint: '読み取り専用',
    dialogConfigureTitle: 'プラグイン設定：{name}',
    dialogInstallTitle: 'プラグイン導入：{name}',
    validationFailedTitle: '設定エラー',
    noConfigNeededDesc:
      'このプラグインは追加のシークレットやエンドポイント設定が不要です。確定をクリックすると即座に有効化され、対話ツールセットに追加されます。',
    maskedSecretPlaceholder: '設定済み ({masked})、空欄のままにすると維持されます',
    cancelBtn: 'キャンセル',
    savingBtn: '保存中...',
    saveEnableBtn: '保存して有効化',
    forbiddenTitle: 'AI ツールマーケットプレイスへのアクセス権限がありません',
  },
};

type BuiltinPluginTranslation = {
  name: string;
  description: string;
  fields?: Record<string, { label?: string; placeholder?: string; helperText?: string }>;
};

const BUILTIN_PLUGIN_I18N: Record<AdminLocaleKey, Record<string, BuiltinPluginTranslation>> = {
  zh: {
    'builtin-web-search': {
      name: '互联网实时搜索 (Web Search)',
      description: '为 AI 助手接入 Tavily / Bocha 实时联网搜索能力，自动返回 Top-5 结构化摘要与可点击溯源角标。',
      fields: {
        tavilyApiKey: {
          label: 'Tavily API Key',
          placeholder: 'tvly-...',
          helperText: '第一优先级搜索引擎密钥（可选，未填时自动尝试环境变量或 Bocha）',
        },
        bochaApiKey: {
          label: '博查 Bocha API Key',
          placeholder: 'sk-...',
          helperText: '中文实时搜索第二优先级密钥（可选）',
        },
      },
    },
    'builtin-safe-http': {
      name: '通用安全网络请求 (Safe HTTP)',
      description: '受 SSRF 防护网关保护的 HTTP/HTTPS 请求工具，支持 8 秒超时、1MB 截断、HTML 去毒与写操作 HITL 确认。',
      fields: {
        allowedDomains: {
          label: '允许访问域名白名单（逗号分隔，留空不限公网域名）',
          placeholder: 'api.example.com, *.gov.cn',
        },
      },
    },
    'builtin-approval-precheck': {
      name: '审批前置合规核验工作流',
      description: '固化代码级状态机（字段完整性校验 -> 金额风险分级 -> 确定性审批建议），杜绝大模型跳步。',
    },
    'mcp-enterprise-connector': {
      name: '外部 MCP Server 生态连接器',
      description: '快速接入企业 Wiki、GitLab、飞书或第三方标准 MCP Server，支持动态工具发现与热更新。',
      fields: {
        endpointUrl: {
          label: 'MCP Server 端点 URL',
          placeholder: 'https://mcp.corp.local/sse',
        },
        bearerToken: {
          label: '访问令牌 (Bearer Token)',
          placeholder: '可选认证密钥',
        },
      },
    },
  },
  en: {
    'builtin-web-search': {
      name: 'Web Search (Real-time)',
      description: 'Connects Tavily / Bocha real-time web search to the AI assistant, returning Top-5 structured snippets with clickable citation badges.',
      fields: {
        tavilyApiKey: {
          label: 'Tavily API Key',
          placeholder: 'tvly-...',
          helperText: 'Primary search engine key (optional; falls back to env var or Bocha when omitted)',
        },
        bochaApiKey: {
          label: 'Bocha API Key',
          placeholder: 'sk-...',
          helperText: 'Secondary search engine key optimized for Chinese queries (optional)',
        },
      },
    },
    'builtin-safe-http': {
      name: 'Safe HTTP Request',
      description: 'SSRF-protected HTTP/HTTPS request tool with 8s timeout, 1MB truncation, HTML sanitization, and HITL confirmation for write operations.',
      fields: {
        allowedDomains: {
          label: 'Allowed Domain Whitelist (comma-separated; leave empty for any public domain)',
          placeholder: 'api.example.com, *.gov.cn',
        },
      },
    },
    'builtin-approval-precheck': {
      name: 'Approval Pre-check Workflow',
      description: 'Deterministic state machine (field completeness check -> amount risk grading -> compliance recommendation) that prevents LLM step-skipping.',
    },
    'mcp-enterprise-connector': {
      name: 'External MCP Server Connector',
      description: 'Connect enterprise Wiki, GitLab, Feishu, or any standard MCP Server with dynamic tool discovery and hot reload.',
      fields: {
        endpointUrl: {
          label: 'MCP Server Endpoint URL',
          placeholder: 'https://mcp.corp.local/sse',
        },
        bearerToken: {
          label: 'Bearer Token',
          placeholder: 'Optional authentication token',
        },
      },
    },
  },
  ja: {
    'builtin-web-search': {
      name: 'リアルタイム Web 検索',
      description: 'Tavily / Bocha によるリアルタイム Web 検索を AI アシスタントに接続し、クリック可能な出典バッジ付きで上位 5 件の要約を返します。',
      fields: {
        tavilyApiKey: {
          label: 'Tavily API Key',
          placeholder: 'tvly-...',
          helperText: '第 1 優先検索エンジンのキー（任意。未入力時は環境変数または Bocha を使用）',
        },
        bochaApiKey: {
          label: 'Bocha API Key',
          placeholder: 'sk-...',
          helperText: '中国語検索向け第 2 優先キー（任意）',
        },
      },
    },
    'builtin-safe-http': {
      name: 'セキュア HTTP リクエスト',
      description: 'SSRF 防御ゲートウェイ保護下の HTTP/HTTPS ツール。8 秒タイムアウト、1MB 上限、HTML サニタイズ、書き込み時の HITL 確認に対応。',
      fields: {
        allowedDomains: {
          label: '許可ドメインホワイトリスト（カンマ区切り、空欄で全パブリックドメイン許可）',
          placeholder: 'api.example.com, *.gov.cn',
        },
      },
    },
    'builtin-approval-precheck': {
      name: '承認事前コンプライアンス検証フロー',
      description: '決定論的ステートマシン（必須項目検証 -> 金額リスク判定 -> 承認推奨生成）により、LLM の手順スキップを防止します。',
    },
    'mcp-enterprise-connector': {
      name: '外部 MCP Server コネクタ',
      description: '社内 Wiki、GitLab、Feishu や標準 MCP Server を接続し、動的ツール検出とホットリロードに対応します。',
      fields: {
        endpointUrl: {
          label: 'MCP Server エンドポイント URL',
          placeholder: 'https://mcp.corp.local/sse',
        },
        bearerToken: {
          label: 'アクセストークン (Bearer Token)',
          placeholder: '任意の認証トークン',
        },
      },
    },
  },
};

function localizeBuiltinPlugin(plugin: ToolPluginMarketplaceView, lang: AdminLocaleKey): ToolPluginMarketplaceView {
  const tr = BUILTIN_PLUGIN_I18N[lang]?.[plugin.pluginKey];
  if (!tr) return plugin;
  return {
    ...plugin,
    name: tr.name,
    description: tr.description,
    configSchema: plugin.configSchema.map((f) => {
      const fTr = tr.fields?.[f.key];
      if (!fTr) return f;
      return {
        ...f,
        ...fTr,
      };
    }),
  };
}

function renderPluginIcon(icon?: string) {
  switch (icon) {
    case 'Globe':
      return <Globe className="h-5 w-5 text-primary" />;
    case 'Webhook':
      return <Webhook className="h-5 w-5 text-sky-500" />;
    case 'GitBranch':
      return <GitBranch className="h-5 w-5 text-emerald-500" />;
    case 'Plug':
      return <Plug className="h-5 w-5 text-violet-500" />;
    default:
      return <Wrench className="h-5 w-5 text-primary" />;
  }
}

function AiToolMarketplaceInner() {
  const lang = useAdminLocale();
  const c = COPY[lang];
  const { hasPermission } = useAiAdmin();
  const api = useAiAdminApi();
  const { toasts, toast, dismiss } = useAdminToast();
  const canManage = hasPermission(AI_PERMISSIONS.MCP_MANAGE);

  const [plugins, setPlugins] = useState<ToolPluginMarketplaceView[]>([]);
  const [loading, setLoading] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [configuring, setConfiguring] = useState<ToolPluginMarketplaceView | null>(null);
  const [configValues, setConfigValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listMarketplacePlugins();
      setPlugins(res.plugins);
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.loadFailed));
    } finally {
      setLoading(false);
    }
  }, [api, c.loadFailed]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const localizedPlugins = useMemo(
    () => plugins.map((p) => localizeBuiltinPlugin(p, lang)),
    [plugins, lang],
  );

  const filteredPlugins = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return localizedPlugins.filter((p) => {
      if (categoryFilter !== 'all' && p.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.pluginKey.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q)
      );
    });
  }, [localizedPlugins, categoryFilter, searchQuery]);

  const openConfigDialog = (plugin: ToolPluginMarketplaceView) => {
    setConfiguring(plugin);
    setDialogError(null);
    const initial: Record<string, string> = {};
    for (const f of plugin.configSchema) {
      initial[f.key] = '';
    }
    setConfigValues(initial);
  };

  const handleInstallSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configuring) return;
    setDialogError(null);

    for (const f of configuring!.configSchema) {
      const val = (configValues[f.key] || '').trim();
      if (f.required && !val && !configuring.configMasked?.[f.key]) {
        setDialogError(fmtCopy(c.requiredFieldError, { label: f.label }));
        return;
      }
    }

    setSaving(true);
    try {
      await api.installMarketplacePlugin(configuring.pluginKey, {
        enabled: true,
        config: configValues,
      });
      toast.success(fmtCopy(c.installSuccess, { name: configuring.name }));
      setConfiguring(null);
      await loadData();
    } catch (err: any) {
      setDialogError(extractErrorMessage(err, c.installSaveFailed));
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (plugin: ToolPluginMarketplaceView) => {
    try {
      await api.toggleMarketplacePlugin(plugin.pluginKey, !plugin.enabled);
      toast.success(
        fmtCopy(!plugin.enabled ? c.enableSuccess : c.disableSuccess, { name: plugin.name }),
      );
      await loadData();
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.toggleFailed));
    }
  };

  const handleUninstall = async (plugin: ToolPluginMarketplaceView) => {
    try {
      await api.uninstallMarketplacePlugin(plugin.pluginKey);
      toast.success(fmtCopy(c.uninstallSuccess, { name: plugin.name }));
      await loadData();
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.uninstallFailed));
    }
  };

  return (
    <div className="stm-agent-root space-y-6 p-6" data-testid="ai-tool-marketplace">
      <AdminToastRegion toasts={toasts} onDismiss={dismiss} />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <Store className="h-6 w-6 text-primary" />
            {c.pageTitle}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {c.pageDesc}
          </p>
        </div>
        <Button variant="outline" onClick={() => void loadData()} disabled={loading}>
          <RefreshCw className={`mr-1.5 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          {c.refreshCatalog}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Input
          className="max-w-xs"
          placeholder={c.searchPlaceholder}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'search', 'network', 'workflow', 'mcp'] as CategoryFilter[]).map((cat) => (
            <Button
              key={cat}
              size="sm"
              variant={categoryFilter === cat ? 'default' : 'outline'}
              onClick={() => setCategoryFilter(cat)}
            >
              {c.categories[cat]}
            </Button>
          ))}
        </div>
      </div>

      <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(300px,1fr))]">
        {filteredPlugins.map((plugin) => (
          <Card key={plugin.pluginKey} className="flex flex-col justify-between p-4 min-w-0">
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border bg-muted/40">
                    {renderPluginIcon(plugin.icon)}
                  </div>
                  <div className="min-w-0">
                    <div className="font-semibold text-sm truncate">{plugin.name}</div>
                    <div className="font-mono text-[11px] text-muted-foreground truncate">
                      {plugin.pluginKey} · v{plugin.version}
                    </div>
                  </div>
                </div>
                {plugin.installed && plugin.enabled ? (
                  <Badge className="bg-emerald-600 text-white shrink-0 whitespace-nowrap">
                    <CheckCircle2 className="mr-1 h-3 w-3" />
                    {c.statusEnabled}
                  </Badge>
                ) : plugin.installed ? (
                  <Badge variant="secondary" className="shrink-0 whitespace-nowrap">
                    {c.statusDisabled}
                  </Badge>
                ) : (
                  <Badge variant="outline" className="shrink-0 whitespace-nowrap">
                    {c.statusUninstalled}
                  </Badge>
                )}
              </div>

              <p className="text-xs leading-relaxed text-muted-foreground">{plugin.description}</p>

              {(plugin.managedToolNames || []).length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="text-muted-foreground">{c.managedToolsLabel}</span>
                  {plugin.managedToolNames.map((t) => (
                    <Badge key={t} variant="secondary" className="font-mono text-[10px]">
                      {t}
                    </Badge>
                  ))}
                </div>
              )}

              {plugin.configMasked && Object.keys(plugin.configMasked).length > 0 && (
                <div className="rounded-md border bg-muted/30 px-2.5 py-1.5 text-[11px] font-mono text-muted-foreground space-y-0.5">
                  {Object.entries(plugin.configMasked).map(([k, v]) => (
                    <div key={k} className="truncate">
                      {k}: {v}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {canManage ? (
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t pt-3">
                <Button size="sm" variant="default" onClick={() => openConfigDialog(plugin)}>
                  <Settings className="mr-1 h-3.5 w-3.5" />
                  {plugin.installed ? c.configureBtn : c.installBtn}
                </Button>
                {plugin.installed && (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void handleToggle(plugin)}
                    >
                      <Power className="mr-1 h-3.5 w-3.5" />
                      {plugin.enabled ? c.disableBtn : c.enableBtn}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-destructive hover:text-destructive"
                      onClick={() => void handleUninstall(plugin)}
                    >
                      <Trash2 className="mr-1 h-3.5 w-3.5" />
                      {c.uninstallBtn}
                    </Button>
                  </>
                )}
              </div>
            ) : (
              <div className="mt-4 border-t pt-2.5 text-[11px] text-muted-foreground">
                {c.readOnlyHint}
              </div>
            )}
          </Card>
        ))}
      </div>

      <Dialog open={Boolean(configuring)} onOpenChange={(open) => !open && setConfiguring(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {fmtCopy(
                configuring?.installed ? c.dialogConfigureTitle : c.dialogInstallTitle,
                { name: configuring?.name ?? '' },
              )}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={(e) => void handleInstallSave(e)} className="space-y-4">
            {dialogError && (
              <Alert variant="destructive">
                <OctagonAlert className="h-4 w-4 shrink-0" />
                <div>
                  <AlertTitle>{c.validationFailedTitle}</AlertTitle>
                  <AlertDescription>{dialogError}</AlertDescription>
                </div>
              </Alert>
            )}

            {configuring?.configSchema.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {c.noConfigNeededDesc}
              </p>
            ) : (
              configuring?.configSchema.map((field) => (
                <div key={field.key} className="space-y-1.5">
                  <Label htmlFor={`plugin-cfg-${field.key}`}>
                    {field.label}
                    {field.required && <span className="ml-0.5 text-destructive">*</span>}
                  </Label>
                  <Input
                    id={`plugin-cfg-${field.key}`}
                    type={field.type === 'secret' ? 'password' : 'text'}
                    placeholder={
                      field.type === 'secret' && configuring.configMasked?.[field.key]
                        ? fmtCopy(c.maskedSecretPlaceholder, { masked: configuring.configMasked[field.key] })
                        : field.placeholder
                    }
                    value={configValues[field.key] || ''}
                    onChange={(e) =>
                      setConfigValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                    }
                  />
                  {field.helperText && (
                    <p className="text-[11px] text-muted-foreground">{field.helperText}</p>
                  )}
                </div>
              ))
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setConfiguring(null)}>
                {c.cancelBtn}
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? c.savingBtn : c.saveEnableBtn}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AiToolMarketplace() {
  const lang = useAdminLocale();
  const c = COPY[lang];
  return (
    <AiPermissionGate
      permission={[AI_PERMISSIONS.MCP_VIEW, AI_PERMISSIONS.MCP_MANAGE]}
      fallback={
        <AiForbiddenState
          requiredPermission={[AI_PERMISSIONS.MCP_VIEW, AI_PERMISSIONS.MCP_MANAGE]}
          title={c.forbiddenTitle}
        />
      }
    >
      <AiToolMarketplaceInner />
    </AiPermissionGate>
  );
}
