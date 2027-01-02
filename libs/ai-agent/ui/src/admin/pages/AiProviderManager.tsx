import React, { useCallback, useEffect, useState } from 'react';
import {
  AI_PERMISSIONS,
  VENDOR_PRESETS,
  type ModelProviderSummary,
  type VendorPresetMetadata,
} from '@supertoolmarket/ai-agent-core';
import {
  CheckCircle2,
  Cpu,
  KeyRound,
  OctagonAlert,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  ShieldCheck,
  Star,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  AiForbiddenState,
  AiPermissionGate,
  fmtCopy,
  useAdminLocale,
  useAiAdmin,
} from '../context/AiAdminContext';
import { useAiAdminApi, type ProviderCacheStats } from '../api';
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

interface ProviderFormState {
  providerId: string;
  displayName: string;
  vendorPreset: string;
  driverType: 'deepseek' | 'openai';
  baseUrl: string;
  apiKey: string;
  defaultModelId: string;
  timeoutMs: string;
  isDefault: boolean;
  enabled: boolean;
}

const COPY = {
  zh: {
    defaultDisplayName: 'DeepSeek 官方',
    errLoadFailed: '加载 AI 模型供应商列表失败',
    errRequiredFields: '供应商编码、显示名称与默认模型 ID 均为必填项',
    errApiKeyRequired: '新增供应商时必须填写 API Key 凭据',
    errBaseUrlProtocol: 'Base URL 仅支持 http:// 或 https:// 协议',
    errBaseUrlInvalid: 'Base URL 格式非法，请输入完整 URL（如 https://api.deepseek.com/v1）',
    toastUpdated: '供应商配置已更新，LRU 缓存已驱逐并秒级热生效',
    toastCreated: '模型供应商已加密入库并立即生效',
    errSaveFailed: '保存模型供应商配置失败，请检查输入后重试',
    toastSetDefault: '已将 {name} 设为当前租户默认供应商',
    errSetDefaultFailed: '切换默认供应商失败',
    toastDisabled: '已停用 {name}',
    toastEnabled: '已启用 {name}',
    errToggleFailed: '更新供应商状态失败',
    toastDeleted: '已删除供应商 {name}',
    errDeleteFailed: '删除供应商失败',
    toastTestPassed: '{name} 连通性测试通过 ({latencyMs}ms)',
    errTestFailed: '连通性测试失败',
    pageTitle: 'AI 模型供应商与凭据金库',
    pageDesc: '支持多厂商模型动态接入与 AES-256-GCM 密文落库，变更即刻驱逐 LRU 缓存免重启热生效。',
    refresh: '刷新',
    addProvider: '新增模型供应商',
    cardEnabled: '已启用供应商',
    cardDefaultModel: '当前默认模型',
    fallbackEnv: '回退环境变量默认配置',
    cardLruCache: 'LRU 凭据热缓存',
    quickPresets: '快速预设：',
    loadErrorTitle: '加载供应商配置失败',
    thProvider: '供应商 / 编码',
    thDriver: '驱动与端点',
    thDefaultModel: '默认模型',
    thCredential: '加密凭据',
    thStatus: '状态 / 探测',
    thActions: '操作',
    loadingList: '正在加载供应商配置...',
    emptyList: '暂未配置租户级模型供应商（当前回退使用系统环境变量默认模型）',
    badgeDefault: '默认',
    officialEndpoint: '(官方默认端点)',
    modelCount: '{count} 个模型',
    statusEnabled: '已启用',
    statusDisabled: '已停用',
    testing: '探测中',
    test: '测试',
    setDefault: '设为默认',
    disable: '停用',
    enable: '启用',
    deleteAria: '删除',
    readOnly: '只读',
    dialogEditTitle: '编辑模型供应商 · {name}',
    dialogCreateTitle: '新增 AI 模型供应商',
    presetTemplates: '厂商预设模板',
    labelProviderId: '供应商编码 *',
    placeholderProviderId: '如 siliconflow',
    labelDisplayName: '显示名称 *',
    placeholderDisplayName: '如 硅基流动 SiliconFlow',
    labelDriver: 'SDK 驱动协议',
    optionOpenai: 'openai (OpenAI 兼容协议)',
    labelDefaultModel: '默认模型 ID *',
    placeholderDefaultModel: '如 deepseek-chat',
    labelApiKeyEdit: 'API Key（留空则保持原密文不变）',
    labelApiKeyCreate: 'API Key *',
    placeholderApiKeyEdit: '已加密保存（留空保持不变，输入新值即刻热替换）',
    placeholderApiKeyCreate: '输入供应商 API Key，将通过 AES-256-GCM 加密入库',
    labelTimeout: '超时时间 (ms)',
    checkSetDefault: '设为默认供应商',
    checkEnableNow: '立即启用',
    cancel: '取消',
    saving: '加密保存中...',
    save: '保存并热生效',
    forbiddenTitle: '无权访问 AI 模型供应商配置',
  },
  en: {
    defaultDisplayName: 'DeepSeek Official',
    errLoadFailed: 'Failed to load AI model providers',
    errRequiredFields: 'Provider ID, display name, and default model ID are required',
    errApiKeyRequired: 'API Key is required when creating a new provider',
    errBaseUrlProtocol: 'Base URL only supports http:// or https:// protocol',
    errBaseUrlInvalid: 'Invalid Base URL format. Enter a full URL (e.g. https://api.deepseek.com/v1)',
    toastUpdated: 'Provider updated; LRU cache evicted and hot-reloaded',
    toastCreated: 'Model provider encrypted, stored, and activated immediately',
    errSaveFailed: 'Failed to save model provider configuration. Check your input and retry',
    toastSetDefault: 'Set {name} as the current tenant default provider',
    errSetDefaultFailed: 'Failed to switch default provider',
    toastDisabled: 'Disabled {name}',
    toastEnabled: 'Enabled {name}',
    errToggleFailed: 'Failed to update provider status',
    toastDeleted: 'Deleted provider {name}',
    errDeleteFailed: 'Failed to delete provider',
    toastTestPassed: '{name} connectivity check passed ({latencyMs}ms)',
    errTestFailed: 'Connectivity check failed',
    pageTitle: 'AI Model Providers & Credential Vault',
    pageDesc: 'Dynamic multi-vendor model integration with AES-256-GCM encrypted storage; changes evict the LRU cache for zero-restart hot reload.',
    refresh: 'Refresh',
    addProvider: 'Add Model Provider',
    cardEnabled: 'Enabled Providers',
    cardDefaultModel: 'Current Default Model',
    fallbackEnv: 'Fallback to environment variable defaults',
    cardLruCache: 'LRU Credential Hot Cache',
    quickPresets: 'Quick Presets:',
    loadErrorTitle: 'Failed to Load Provider Configuration',
    thProvider: 'Provider / Code',
    thDriver: 'Driver & Endpoint',
    thDefaultModel: 'Default Model',
    thCredential: 'Encrypted Credential',
    thStatus: 'Status / Probe',
    thActions: 'Actions',
    loadingList: 'Loading provider configurations...',
    emptyList: 'No tenant-level model providers configured (falling back to system environment defaults)',
    badgeDefault: 'Default',
    officialEndpoint: '(Official default endpoint)',
    modelCount: '{count} model(s)',
    statusEnabled: 'Enabled',
    statusDisabled: 'Disabled',
    testing: 'Probing',
    test: 'Test',
    setDefault: 'Set Default',
    disable: 'Disable',
    enable: 'Enable',
    deleteAria: 'Delete',
    readOnly: 'Read-only',
    dialogEditTitle: 'Edit Model Provider · {name}',
    dialogCreateTitle: 'Add AI Model Provider',
    presetTemplates: 'Vendor Preset Templates',
    labelProviderId: 'Provider Code *',
    placeholderProviderId: 'e.g. siliconflow',
    labelDisplayName: 'Display Name *',
    placeholderDisplayName: 'e.g. SiliconFlow',
    labelDriver: 'SDK Driver Protocol',
    optionOpenai: 'openai (OpenAI-compatible)',
    labelDefaultModel: 'Default Model ID *',
    placeholderDefaultModel: 'e.g. deepseek-chat',
    labelApiKeyEdit: 'API Key (leave blank to keep existing ciphertext)',
    labelApiKeyCreate: 'API Key *',
    placeholderApiKeyEdit: 'Encrypted & saved (leave blank to keep, or enter new key to hot-swap)',
    placeholderApiKeyCreate: 'Enter provider API Key; encrypted via AES-256-GCM before storage',
    labelTimeout: 'Timeout (ms)',
    checkSetDefault: 'Set as default provider',
    checkEnableNow: 'Enable immediately',
    cancel: 'Cancel',
    saving: 'Encrypting & saving...',
    save: 'Save & Hot-Reload',
    forbiddenTitle: 'No permission to access AI model provider configuration',
  },
  ja: {
    defaultDisplayName: 'DeepSeek 公式',
    errLoadFailed: 'AI モデルプロバイダー一覧の読み込みに失敗しました',
    errRequiredFields: 'プロバイダーコード、表示名、デフォルトモデル ID はすべて必須です',
    errApiKeyRequired: '新規プロバイダー追加時は API Key の入力が必須です',
    errBaseUrlProtocol: 'Base URL は http:// または https:// プロトコルのみ対応しています',
    errBaseUrlInvalid: 'Base URL の形式が不正です。完全な URL を入力してください（例: https://api.deepseek.com/v1）',
    toastUpdated: 'プロバイダー設定を更新し、LRU キャッシュを破棄して即時反映しました',
    toastCreated: 'モデルプロバイダーを暗号化保存し、即時有効化しました',
    errSaveFailed: 'モデルプロバイダー設定の保存に失敗しました。入力内容を確認して再試行してください',
    toastSetDefault: '{name} を現在のテナントのデフォルトプロバイダーに設定しました',
    errSetDefaultFailed: 'デフォルトプロバイダーの切り替えに失敗しました',
    toastDisabled: '{name} を無効化しました',
    toastEnabled: '{name} を有効化しました',
    errToggleFailed: 'プロバイダーステータスの更新に失敗しました',
    toastDeleted: 'プロバイダー {name} を削除しました',
    errDeleteFailed: 'プロバイダーの削除に失敗しました',
    toastTestPassed: '{name} 接続テストに成功しました ({latencyMs}ms)',
    errTestFailed: '接続テストに失敗しました',
    pageTitle: 'AI モデルプロバイダー・認証情報ボールト',
    pageDesc: 'マルチベンダーモデルの動的連携と AES-256-GCM 暗号化保存に対応。変更時は LRU キャッシュを即時破棄し無停止で反映されます。',
    refresh: '更新',
    addProvider: 'プロバイダーを追加',
    cardEnabled: '有効なプロバイダー',
    cardDefaultModel: '現在のデフォルトモデル',
    fallbackEnv: '環境変数のデフォルト設定にフォールバック',
    cardLruCache: 'LRU 認証情報ホットキャッシュ',
    quickPresets: 'クイックプリセット：',
    loadErrorTitle: 'プロバイダー設定の読み込みに失敗しました',
    thProvider: 'プロバイダー / コード',
    thDriver: 'ドライバーとエンドポイント',
    thDefaultModel: 'デフォルトモデル',
    thCredential: '暗号化認証情報',
    thStatus: 'ステータス / プローブ',
    thActions: '操作',
    loadingList: 'プロバイダー設定を読み込み中...',
    emptyList: 'テナントレベルのモデルプロバイダーは未設定です（環境変数のデフォルトモデルにフォールバック中）',
    badgeDefault: 'デフォルト',
    officialEndpoint: '(公式デフォルトエンドポイント)',
    modelCount: '{count} モデル',
    statusEnabled: '有効',
    statusDisabled: '無効',
    testing: 'テスト中',
    test: 'テスト',
    setDefault: 'デフォルトに設定',
    disable: '無効化',
    enable: '有効化',
    deleteAria: '削除',
    readOnly: '読み取り専用',
    dialogEditTitle: 'モデルプロバイダーを編集 · {name}',
    dialogCreateTitle: 'AI モデルプロバイダーを追加',
    presetTemplates: 'ベンダープリセットテンプレート',
    labelProviderId: 'プロバイダーコード *',
    placeholderProviderId: '例: siliconflow',
    labelDisplayName: '表示名 *',
    placeholderDisplayName: '例: SiliconFlow',
    labelDriver: 'SDK ドライバープロトコル',
    optionOpenai: 'openai (OpenAI 互換プロトコル)',
    labelDefaultModel: 'デフォルトモデル ID *',
    placeholderDefaultModel: '例: deepseek-chat',
    labelApiKeyEdit: 'API Key（空欄の場合は既存の暗号文を維持）',
    labelApiKeyCreate: 'API Key *',
    placeholderApiKeyEdit: '暗号化保存済み（空欄で維持、新しい値を入力すると即時置換）',
    placeholderApiKeyCreate: 'プロバイダーの API Key を入力（AES-256-GCM で暗号化保存されます）',
    labelTimeout: 'タイムアウト (ms)',
    checkSetDefault: 'デフォルトプロバイダーに設定',
    checkEnableNow: 'すぐに有効化',
    cancel: 'キャンセル',
    saving: '暗号化保存中...',
    save: '保存して即時反映',
    forbiddenTitle: 'AI モデルプロバイダー設定へのアクセス権限がありません',
  },
} as const;

const EMPTY_FORM: ProviderFormState = {
  providerId: 'deepseek-official',
  displayName: 'DeepSeek Official',
  vendorPreset: 'deepseek',
  driverType: 'deepseek',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  defaultModelId: 'deepseek-chat',
  timeoutMs: '60000',
  isDefault: true,
  enabled: true,
};

function AiProviderManagerInner() {
  const lang = useAdminLocale();
  const c = COPY[lang];
  const { hasPermission } = useAiAdmin();
  const api = useAiAdminApi();
  const { toasts, toast, dismiss } = useAdminToast();
  const canManage = hasPermission(AI_PERMISSIONS.PROVIDER_MANAGE);

  const [items, setItems] = useState<ModelProviderSummary[]>([]);
  const [presets, setPresets] = useState<VendorPresetMetadata[]>(VENDOR_PRESETS);
  const [cacheStats, setCacheStats] = useState<ProviderCacheStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ModelProviderSummary | null>(null);
  const [form, setForm] = useState<ProviderFormState>(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const fetchProviders = useCallback(async () => {
    setLoading(true);
    setPageError(null);
    try {
      const res = await api.listAiProviders();
      setItems(res.items);
      if (res.presets && res.presets.length > 0) {
        setPresets(res.presets);
      }
      setCacheStats(res.cacheStats ?? null);
    } catch (err: any) {
      setPageError(extractErrorMessage(err, c.errLoadFailed));
    } finally {
      setLoading(false);
    }
  }, [api, c.errLoadFailed]);

  useEffect(() => {
    void fetchProviders();
  }, [fetchProviders]);

  const applyPreset = (preset: VendorPresetMetadata) => {
    setForm((prev) => ({
      ...prev,
      providerId: preset.providerId,
      displayName: preset.displayName,
      vendorPreset: preset.vendorPreset,
      driverType: preset.driverType,
      baseUrl: preset.defaultBaseUrl,
      defaultModelId: preset.defaultModelId,
    }));
  };

  const openCreateDialog = (preset?: VendorPresetMetadata) => {
    setEditingItem(null);
    setDialogError(null);
    if (preset) {
      setForm({
        providerId: preset.providerId,
        displayName: preset.displayName,
        vendorPreset: preset.vendorPreset,
        driverType: preset.driverType,
        baseUrl: preset.defaultBaseUrl,
        apiKey: '',
        defaultModelId: preset.defaultModelId,
        timeoutMs: '60000',
        isDefault: items.length === 0,
        enabled: true,
      });
    } else {
      setForm({
        ...EMPTY_FORM,
        displayName: c.defaultDisplayName,
        isDefault: items.length === 0,
      });
    }
    setDialogOpen(true);
  };

  const openEditDialog = (item: ModelProviderSummary) => {
    setEditingItem(item);
    setDialogError(null);
    setForm({
      providerId: item.providerId,
      displayName: item.displayName,
      vendorPreset: item.vendorPreset,
      driverType: item.driverType,
      baseUrl: item.baseUrl || '',
      apiKey: '',
      defaultModelId: item.defaultModelId,
      timeoutMs: String(item.timeoutMs || 60000),
      isDefault: item.isDefault,
      enabled: item.enabled,
    });
    setDialogOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setDialogError(null);

    if (!form.providerId.trim() || !form.displayName.trim() || !form.defaultModelId.trim()) {
      setDialogError(c.errRequiredFields);
      return;
    }
    if (!editingItem && !form.apiKey.trim()) {
      setDialogError(c.errApiKeyRequired);
      return;
    }
    if (form.baseUrl.trim()) {
      try {
        const parsed = new URL(form.baseUrl.trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          setDialogError(c.errBaseUrlProtocol);
          return;
        }
      } catch {
        setDialogError(c.errBaseUrlInvalid);
        return;
      }
    }

    const matchedPreset = presets.find((p) => p.vendorPreset === form.vendorPreset);
    setSubmitting(true);
    try {
      if (editingItem) {
        await api.updateAiProvider(editingItem.id, {
          displayName: form.displayName.trim(),
          vendorPreset: form.vendorPreset,
          driverType: form.driverType,
          baseUrl: form.baseUrl.trim() || null,
          ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
          defaultModelId: form.defaultModelId.trim(),
          timeoutMs: Number(form.timeoutMs || 60000),
          isDefault: form.isDefault,
          enabled: form.enabled,
        });
        toast.success(c.toastUpdated);
      } else {
        await api.createAiProvider({
          providerId: form.providerId.trim(),
          displayName: form.displayName.trim(),
          vendorPreset: form.vendorPreset,
          driverType: form.driverType,
          baseUrl: form.baseUrl.trim() || null,
          apiKey: form.apiKey.trim(),
          defaultModelId: form.defaultModelId.trim(),
          models: matchedPreset?.recommendedModels,
          timeoutMs: Number(form.timeoutMs || 60000),
          isDefault: form.isDefault,
          enabled: form.enabled,
        });
        toast.success(c.toastCreated);
      }
      setDialogOpen(false);
      await fetchProviders();
    } catch (err: any) {
      setDialogError(extractErrorMessage(err, c.errSaveFailed));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSetDefault = async (item: ModelProviderSummary) => {
    try {
      await api.setDefaultAiProvider(item.id);
      toast.success(fmtCopy(c.toastSetDefault, { name: item.displayName }));
      await fetchProviders();
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.errSetDefaultFailed));
    }
  };

  const handleToggleEnabled = async (item: ModelProviderSummary) => {
    try {
      await api.updateAiProvider(item.id, { enabled: !item.enabled });
      toast.success(fmtCopy(item.enabled ? c.toastDisabled : c.toastEnabled, { name: item.displayName }));
      await fetchProviders();
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.errToggleFailed));
    }
  };

  const handleDelete = async (item: ModelProviderSummary) => {
    try {
      await api.deleteAiProvider(item.id);
      toast.success(fmtCopy(c.toastDeleted, { name: item.displayName }));
      await fetchProviders();
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.errDeleteFailed));
    }
  };

  const handleTestConnection = async (item: ModelProviderSummary) => {
    setTestingId(item.id);
    try {
      const res = await api.testAiProviderConnection(item.id);
      if (res.ok) {
        toast.success(fmtCopy(c.toastTestPassed, { name: item.displayName, latencyMs: res.latencyMs }));
      } else {
        toast.error(res.message);
      }
      await fetchProviders();
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.errTestFailed));
    } finally {
      setTestingId(null);
    }
  };

  const activeDefault = items.find((i) => i.isDefault && i.enabled) || items.find((i) => i.enabled);
  const enabledCount = items.filter((i) => i.enabled).length;

  return (
    <div className="stm-agent-root p-6 space-y-5" data-testid="ai-model-provider-page">
      <AdminToastRegion toasts={toasts} onDismiss={dismiss} />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight flex items-center gap-2">
            <Cpu className="w-5 h-5 text-primary" />
            <span>{c.pageTitle}</span>
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {c.pageDesc}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void fetchProviders()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-1 ${loading ? 'animate-spin' : ''}`} />
            {c.refresh}
          </Button>
          {canManage && (
            <Button size="sm" onClick={() => openCreateDialog()}>
              <Plus className="w-4 h-4 mr-1" />
              {c.addProvider}
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-muted-foreground">{c.cardEnabled}</div>
            <div className="text-2xl font-semibold mt-1">
              {enabledCount}{' '}
              <span className="text-xs font-normal text-muted-foreground">/ {items.length}</span>
            </div>
          </div>
          <ShieldCheck className="w-8 h-8 text-emerald-600/80" />
        </Card>

        <Card className="p-4 flex items-center justify-between">
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground">{c.cardDefaultModel}</div>
            <div className="text-sm font-semibold mt-1 truncate">
              {activeDefault
                ? `${activeDefault.displayName} · ${activeDefault.defaultModelId}`
                : c.fallbackEnv}
            </div>
          </div>
          <Star className="w-7 h-7 text-amber-500/80 shrink-0" />
        </Card>

        <Card className="p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-muted-foreground">{c.cardLruCache}</div>
            <div className="text-sm font-mono mt-1">
              {cacheStats
                ? `Size ${cacheStats.size}/${cacheStats.maxEntries} · Hit ${cacheStats.hits}`
                : 'AES-256-GCM Ready'}
            </div>
          </div>
          <KeyRound className="w-7 h-7 text-primary/80" />
        </Card>
      </div>

      {canManage && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted-foreground">{c.quickPresets}</span>
          {presets.map((preset) => (
            <Button
              key={preset.vendorPreset}
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={() => openCreateDialog(preset)}
            >
              + {preset.displayName}
            </Button>
          ))}
        </div>
      )}

      {pageError && (
        <Alert variant="destructive">
          <OctagonAlert className="w-4 h-4 shrink-0" />
          <div>
            <AlertTitle>{c.loadErrorTitle}</AlertTitle>
            <AlertDescription>{pageError}</AlertDescription>
          </div>
        </Alert>
      )}

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-muted/50 border-b text-xs text-muted-foreground">
              <tr>
                <th className="py-3 px-4 font-medium">{c.thProvider}</th>
                <th className="py-3 px-4 font-medium">{c.thDriver}</th>
                <th className="py-3 px-4 font-medium">{c.thDefaultModel}</th>
                <th className="py-3 px-4 font-medium">{c.thCredential}</th>
                <th className="py-3 px-4 font-medium">{c.thStatus}</th>
                <th className="py-3 px-4 font-medium text-right">{c.thActions}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-muted-foreground">
                    {loading ? c.loadingList : c.emptyList}
                  </td>
                </tr>
              ) : (
                items.map((item) => (
                  <tr key={item.id} className="hover:bg-muted/30 transition-colors">
                    <td className="py-3 px-4 align-top">
                      <div className="flex items-center gap-2 font-medium">
                        <span>{item.displayName}</span>
                        {item.isDefault && <Badge variant="default">{c.badgeDefault}</Badge>}
                      </div>
                      <div className="font-mono text-xs text-muted-foreground mt-0.5">
                        {item.providerId}
                      </div>
                    </td>
                    <td className="py-3 px-4 align-top">
                      <Badge variant="outline" className="font-mono text-[11px]">
                        {item.driverType}
                      </Badge>
                      <div className="font-mono text-[11px] text-muted-foreground mt-1 max-w-[240px] truncate">
                        {item.baseUrl || c.officialEndpoint}
                      </div>
                    </td>
                    <td className="py-3 px-4 align-top">
                      <div className="font-mono text-xs font-medium">{item.defaultModelId}</div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        {fmtCopy(c.modelCount, { count: item.models?.length || 1 })} · {item.timeoutMs}ms
                      </div>
                    </td>
                    <td className="py-3 px-4 align-top">
                      <div className="font-mono text-xs">{item.apiKeyMasked}</div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        AES-256-GCM ({item.keyVersion})
                      </div>
                    </td>
                    <td className="py-3 px-4 align-top">
                      <div className="flex items-center gap-1.5">
                        <Badge variant={item.enabled ? 'secondary' : 'outline'}>
                          {item.enabled ? c.statusEnabled : c.statusDisabled}
                        </Badge>
                        {item.lastTestStatus === 'SUCCESS' && (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        )}
                        {item.lastTestStatus === 'FAILED' && (
                          <XCircle className="w-4 h-4 text-destructive" />
                        )}
                      </div>
                      {item.lastTestMessage && (
                        <div className="text-[11px] text-muted-foreground mt-1 max-w-[200px] truncate">
                          {item.lastTestMessage}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 align-top text-right">
                      {canManage ? (
                        <div className="inline-flex items-center gap-1">
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={testingId === item.id}
                            onClick={() => void handleTestConnection(item)}
                          >
                            <PlugZap className="w-3.5 h-3.5 mr-1" />
                            {testingId === item.id ? c.testing : c.test}
                          </Button>
                          {!item.isDefault && item.enabled && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => void handleSetDefault(item)}
                            >
                              {c.setDefault}
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => openEditDialog(item)}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleToggleEnabled(item)}
                          >
                            {item.enabled ? c.disable : c.enable}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={c.deleteAria}
                            onClick={() => void handleDelete(item)}
                          >
                            <Trash2 className="w-3.5 h-3.5 text-destructive" />
                          </Button>
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">{c.readOnly}</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) setDialogError(null);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editingItem ? fmtCopy(c.dialogEditTitle, { name: editingItem.displayName }) : c.dialogCreateTitle}
            </DialogTitle>
          </DialogHeader>

          <form onSubmit={handleSave} className="space-y-4">
            {dialogError && (
              <Alert variant="destructive" data-testid="provider-dialog-error">
                <OctagonAlert className="w-4 h-4 shrink-0" />
                <AlertDescription>{dialogError}</AlertDescription>
              </Alert>
            )}

            {!editingItem && (
              <div className="space-y-1.5">
                <Label>{c.presetTemplates}</Label>
                <div className="flex flex-wrap gap-1.5">
                  {presets.map((preset) => (
                    <Button
                      key={preset.vendorPreset}
                      type="button"
                      variant={form.vendorPreset === preset.vendorPreset ? 'default' : 'outline'}
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => applyPreset(preset)}
                    >
                      {preset.displayName}
                    </Button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="provider-id">{c.labelProviderId}</Label>
                <Input
                  id="provider-id"
                  value={form.providerId}
                  disabled={Boolean(editingItem)}
                  onChange={(e) => setForm((f) => ({ ...f, providerId: e.target.value }))}
                  placeholder={c.placeholderProviderId}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="provider-name">{c.labelDisplayName}</Label>
                <Input
                  id="provider-name"
                  value={form.displayName}
                  onChange={(e) => setForm((f) => ({ ...f, displayName: e.target.value }))}
                  placeholder={c.placeholderDisplayName}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="provider-driver">{c.labelDriver}</Label>
                <select
                  id="provider-driver"
                  className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
                  value={form.driverType}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      driverType: e.target.value as 'openai' | 'deepseek',
                    }))
                  }
                >
                  <option value="deepseek">deepseek (@ai-sdk/deepseek)</option>
                  <option value="openai">{c.optionOpenai}</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="provider-model">{c.labelDefaultModel}</Label>
                <Input
                  id="provider-model"
                  value={form.defaultModelId}
                  onChange={(e) => setForm((f) => ({ ...f, defaultModelId: e.target.value }))}
                  placeholder={c.placeholderDefaultModel}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="provider-url">API Base URL</Label>
              <Input
                id="provider-url"
                value={form.baseUrl}
                onChange={(e) => setForm((f) => ({ ...f, baseUrl: e.target.value }))}
                placeholder="https://api.siliconflow.cn/v1"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="provider-key">
                {editingItem ? c.labelApiKeyEdit : c.labelApiKeyCreate}
              </Label>
              <Input
                id="provider-key"
                type="password"
                value={form.apiKey}
                onChange={(e) => setForm((f) => ({ ...f, apiKey: e.target.value }))}
                placeholder={editingItem ? c.placeholderApiKeyEdit : c.placeholderApiKeyCreate}
              />
            </div>

            <div className="grid grid-cols-2 gap-3 items-center">
              <div className="space-y-1.5">
                <Label htmlFor="provider-timeout">{c.labelTimeout}</Label>
                <Input
                  id="provider-timeout"
                  type="number"
                  min={1000}
                  max={600000}
                  value={form.timeoutMs}
                  onChange={(e) => setForm((f) => ({ ...f, timeoutMs: e.target.value }))}
                />
              </div>
              <div className="flex items-center gap-4 pt-5 text-xs">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.isDefault}
                    onChange={(e) => setForm((f) => ({ ...f, isDefault: e.target.checked }))}
                  />
                  <span>{c.checkSetDefault}</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.enabled}
                    onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
                  />
                  <span>{c.checkEnableNow}</span>
                </label>
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
                {c.cancel}
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? c.saving : c.save}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AiProviderManager() {
  const lang = useAdminLocale();
  const c = COPY[lang];

  return (
    <AiPermissionGate
      permission={[AI_PERMISSIONS.PROVIDER_VIEW, AI_PERMISSIONS.PROVIDER_MANAGE]}
      fallback={
        <AiForbiddenState
          requiredPermission={[AI_PERMISSIONS.PROVIDER_VIEW, AI_PERMISSIONS.PROVIDER_MANAGE]}
          title={c.forbiddenTitle}
        />
      }
    >
      <AiProviderManagerInner />
    </AiPermissionGate>
  );
}
