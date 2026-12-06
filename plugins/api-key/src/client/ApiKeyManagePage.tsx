import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ListPage,
  type DataTableColumn,
  Button,
  Input,
  Badge,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  ModalAlert,
  apiGet,
  apiPost,
  apiPut,
  apiDelete,
  useAuthStore,
  useTranslation,
} from '@stm/admin-ui';
import { Plus, KeyRound, Copy, Trash2, Ban, CheckCircle2, ShieldAlert, Check } from 'lucide-react';
import type { ApiAppMeta, ApiKeyMeta } from '../server/api-key.types.js';

export const ApiKeyManagePage: React.FC = () => {
  const { t } = useTranslation();
  const canManageApp = useAuthStore((s) => s.hasPermission('api-key:app:manage'));
  const canViewKeys = useAuthStore((s) => s.hasPermission('api-key:key:view'));
  const canCreateKey = useAuthStore((s) => s.hasPermission('api-key:key:create'));
  const canRevokeKey = useAuthStore((s) => s.hasPermission('api-key:key:revoke'));

  const [apps, setApps] = useState<ApiAppMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  const staticCategories = useMemo(
    () => [
      { value: 'integration', label: t('ui:apiKeyPlugin.catIntegration', '三方集成 (Integration)') },
      { value: 'automation', label: t('ui:apiKeyPlugin.catAutomation', '自动化流水线 (Automation)') },
      { value: 'analytics', label: t('ui:apiKeyPlugin.catAnalytics', '数据分析/大屏 (Analytics)') },
      { value: 'custom', label: t('ui:apiKeyPlugin.catCustom', '定制扩展 (Custom)') },
    ],
    [t],
  );

  // 字典分类状态（动态探活）
  const [dictCategories, setDictCategories] = useState<Array<{ value: string; label: string }> | null>(null);
  const categories = dictCategories ?? staticCategories;

  // 创建应用弹窗
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    name: '',
    description: '',
    category: 'integration',
    scopesText: 'storage:view, user:read',
    allowIpsText: '',
    rateLimitPerMin: 60,
  });
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // 凭证单次揭示弹窗
  const [secretReveal, setSecretReveal] = useState<{ appId: string; appSecret: string; title: string } | null>(null);
  const [copied, setCopied] = useState(false);

  // 密钥列表与轮转弹窗
  const [keysModalApp, setKeysModalApp] = useState<ApiAppMeta | null>(null);
  const [keys, setKeys] = useState<ApiKeyMeta[]>([]);
  const [keysLoading, setKeysLoading] = useState(false);
  const [keysError, setKeysError] = useState<string | null>(null);

  // 编辑应用弹窗
  const [editApp, setEditApp] = useState<ApiAppMeta | null>(null);
  const [editForm, setEditForm] = useState({
    name: '',
    description: '',
    category: '',
    scopesText: '',
    allowIpsText: '',
    rateLimitPerMin: 60,
    status: 'active' as 'active' | 'disabled',
  });
  const [editError, setEditError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  // 1. 动态探活数据字典（落实 Finding 13 & 方案第六章 & Codex Finding 7）
  const [categoryDisabled, setCategoryDisabled] = useState(false);
  const [dictError, setDictError] = useState<string | null>(null);

  const probeDict = useCallback(async () => {
    setDictError(null);
    try {
      const probeRes = await apiGet<any>('/dict/types/active/api_app_category');
      if (probeRes?.exists) {
        if (!probeRes.isEnabled) {
          // 字典已停用，禁用分类并置空可选列表
          setCategoryDisabled(true);
          setDictCategories([]);
          return;
        }
        // 字典已启用，通过通用消费端点获取条目
        setCategoryDisabled(false);
        const consumeRes = await apiGet<any>('/dict/consume/api_app_category');
        const rawItems: any[] = Array.isArray(consumeRes) ? consumeRes : [];
        setDictCategories(
          rawItems.map((item: any) => ({
            value: item.value,
            label: item.label,
          })),
        );
        return;
      }
      // 字典类型不存在，降级为静态分类
      setCategoryDisabled(false);
      setDictCategories(null);
    } catch (err: any) {
      const status = err.status || err.code;
      if (status === 404 || status === 'NOT_FOUND') {
        // 404 或未装配 dict 插件时优雅降级为静态分类
        setCategoryDisabled(false);
        setDictCategories(null);
      } else {
        // 区分 404 与网络/500 错误：网络或 500 服务端异常暴露错误，不静默伪装成静态分类
        setDictError(err.message);
      }
    }
  }, []);

  useEffect(() => {
    probeDict();
  }, [probeDict]);

  const fetchApps = useCallback(async () => {
    setLoading(true);
    setPageError(null);
    try {
      const data = await apiGet<ApiAppMeta[]>('/api-key/apps');
      setApps(data);
    } catch (err: any) {
      setPageError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchApps();
  }, [fetchApps]);

  const handleCreateApp = async () => {
    if (!createForm.name.trim()) {
      setCreateError(t('ui:apiKeyPlugin.nameRequired', '应用名称为必填项'));
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const scopes = createForm.scopesText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const allowIps = createForm.allowIpsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await apiPost<{ app: ApiAppMeta; appId: string; appSecret: string }>('/api-key/apps', {
        name: createForm.name.trim(),
        description: createForm.description.trim() || undefined,
        category: createForm.category || undefined,
        scopes,
        allowIps: allowIps.length > 0 ? allowIps : undefined,
        rateLimitPerMin: Number(createForm.rateLimitPerMin) || 60,
      });

      setCreateModalOpen(false);
      setCreateForm({
        name: '',
        description: '',
        category: 'integration',
        scopesText: 'storage:view, user:read',
        allowIpsText: '',
        rateLimitPerMin: 60,
      });
      fetchApps();

      // 单次揭示生成的明文密钥
      setSecretReveal({
        appId: res.appId,
        appSecret: res.appSecret,
        title: t('ui:apiKeyPlugin.appCreatedTitle', '开放应用「{{name}}」创建成功', { name: res.app.name }),
      });
    } catch (err: any) {
      setCreateError(err.message);
    } finally {
      setCreating(false);
    }
  };

  const openKeysModal = async (app: ApiAppMeta) => {
    setKeysModalApp(app);
    setKeysLoading(true);
    setKeysError(null);
    try {
      const data = await apiGet<ApiKeyMeta[]>(`/api-key/apps/${app.id}/keys`);
      setKeys(data);
    } catch (err: any) {
      setKeysError(err.message);
    } finally {
      setKeysLoading(false);
    }
  };

  const handleRotateKey = async () => {
    const currentApp = keysModalApp!;
    setKeysLoading(true);
    setKeysError(null);
    try {
      const res = await apiPost<{ key: ApiKeyMeta; appSecret: string }>(`/api-key/apps/${currentApp.id}/keys`, {});
      openKeysModal(currentApp);
      setSecretReveal({
        appId: currentApp.appId,
        appSecret: res.appSecret,
        title: t('ui:apiKeyPlugin.keyRotatedTitle', '应用「{{name}}」新密钥凭证增发成功', { name: currentApp.name }),
      });
    } catch (err: any) {
      setKeysError(err.message);
    } finally {
      setKeysLoading(false);
    }
  };

  const handleRevokeKey = async (keyId: string) => {
    if (!confirm(t('ui:apiKeyPlugin.confirmRevokeKey', '确认吊销该密钥凭证吗？吊销后该凭据及名下有效令牌将立即失效！'))) return;
    setKeysLoading(true);
    setKeysError(null);
    try {
      await apiPost(`/api-key/keys/${keyId}/revoke`, {});
      openKeysModal(keysModalApp!);
    } catch (err: any) {
      setKeysError(err.message);
    } finally {
      setKeysLoading(false);
    }
  };

  const openEditModal = (app: ApiAppMeta) => {
    setEditApp(app);
    setEditForm({
      name: app.name,
      description: app.description || '',
      category: app.category || '',
      scopesText: app.scopes.join(', '),
      allowIpsText: (app.allowIps || []).join(', '),
      rateLimitPerMin: app.rateLimitPerMin,
      status: app.status,
    });
    setEditError(null);
  };

  const handleSaveEdit = async () => {
    const targetApp = editApp!;
    setEditing(true);
    setEditError(null);
    try {
      const scopes = editForm.scopesText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const allowIps = editForm.allowIpsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      await apiPut(`/api-key/apps/${targetApp.id}`, {
        name: editForm.name.trim(),
        description: editForm.description.trim() || undefined,
        category: editForm.category || undefined,
        scopes,
        allowIps,
        rateLimitPerMin: Number(editForm.rateLimitPerMin) || 60,
        status: editForm.status,
      });

      setEditApp(null);
      fetchApps();
    } catch (err: any) {
      setEditError(err.message);
    } finally {
      setEditing(false);
    }
  };

  const handleDeleteApp = async (app: ApiAppMeta) => {
    if (!confirm(t('ui:apiKeyPlugin.confirmDeleteApp', '确认物理删除开放应用「{{name}}」吗？关联的所有密钥、Token 将被级联清空！', { name: app.name }))) return;
    try {
      await apiDelete(`/api-key/apps/${app.id}`);
      fetchApps();
    } catch (err: any) {
      setPageError(err.message);
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // 数据表格列定义（编码先行：第一列固定为 appId ClientId）
  const columns: DataTableColumn<ApiAppMeta>[] = useMemo(
    () => [
      {
        id: 'appId',
        header: 'App ID (ClientId)',
        width: 180,
        cell: ({ row }: { row: ApiAppMeta }) => (
          <Badge variant="outline" className="font-mono text-xs px-2 py-0.5 border-primary/30 text-primary">
            {row.appId}
          </Badge>
        ),
      },
      {
        id: 'name',
        header: t('ui:apiKeyPlugin.colName', '应用名称'),
        width: 180,
        cell: ({ row }: { row: ApiAppMeta }) => (
          <div>
            <div className="font-medium text-xs text-foreground">{row.name}</div>
            {row.description && (
              <div className="text-[11px] text-muted-foreground truncate max-w-xs">{row.description}</div>
            )}
          </div>
        ),
      },
      {
        id: 'status',
        header: t('ui:apiKeyPlugin.colStatus', '状态'),
        width: 90,
        cell: ({ row }: { row: ApiAppMeta }) => (
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium ${
              row.status === 'active'
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                : 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
            }`}
          >
            {row.status === 'active'
              ? t('ui:apiKeyPlugin.statusActive', '启用中')
              : t('ui:apiKeyPlugin.statusDisabled', '已停用')}
          </span>
        ),
      },
      {
        id: 'scopes',
        header: t('ui:apiKeyPlugin.colScopes', '权限范围 (Scopes)'),
        cell: ({ row }: { row: ApiAppMeta }) => (
          <div className="flex flex-wrap gap-1 max-w-xs">
            {row.scopes && row.scopes.length > 0 ? (
              row.scopes.map((s) => (
                <Badge key={s} variant="secondary" className="text-[10px] font-mono px-1.5 py-0">
                  {s}
                </Badge>
              ))
            ) : (
              <span className="text-xs text-muted-foreground">{t('ui:apiKeyPlugin.allRestricted', '全部受限')}</span>
            )}
          </div>
        ),
      },
      {
        id: 'rateLimit',
        header: t('ui:apiKeyPlugin.colRateLimit', '频次限流'),
        width: 100,
        cell: ({ row }: { row: ApiAppMeta }) => (
          <span className="font-mono text-xs">{t('ui:apiKeyPlugin.rateLimitUnit', '{{count}} 次/分', { count: row.rateLimitPerMin })}</span>
        ),
      },
      {
        id: 'createdAt',
        header: t('ui:apiKeyPlugin.colCreatedAt', '创建时间'),
        width: 150,
        cell: ({ row }: { row: ApiAppMeta }) => (
          <span className="text-xs text-muted-foreground">{new Date(row.createdAt).toLocaleDateString()}</span>
        ),
      },
      {
        id: 'actions',
        header: t('ui:apiKeyPlugin.colActions', '操作'),
        width: 180,
        cell: ({ row }: { row: ApiAppMeta }) => (
          <div className="flex items-center gap-1">
            {canViewKeys && (
              <Button variant="ghost" size="sm" onClick={() => openKeysModal(row)} title={t('ui:apiKeyPlugin.manageKeysTitle', '管理密钥')}>
                <KeyRound className="w-3.5 h-3.5 mr-1" />
                {t('ui:apiKeyPlugin.keysBtn', '密钥')}
              </Button>
            )}
            {canManageApp && (
              <>
                <Button variant="ghost" size="sm" onClick={() => openEditModal(row)} title={t('ui:apiKeyPlugin.editConfigTitle', '编辑配置')}>
                  {t('ui:apiKeyPlugin.editBtn', '编辑')}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => handleDeleteApp(row)} title={t('ui:apiKeyPlugin.deleteAppTitle', '删除应用')}>
                  <Trash2 className="w-3.5 h-3.5 text-destructive" />
                </Button>
              </>
            )}
          </div>
        ),
      },
    ],
    [canViewKeys, canManageApp, t],
  );

  return (
    <>
      <ListPage
        pageId="system:api-key"
        title={t('ui:apiKeyPlugin.pageTitle', '开放应用与 API 密钥')}
        description={t('ui:apiKeyPlugin.pageDesc', '管理第三方系统开放集成凭证，支持 OAuth2 短期令牌交换、CIDR IP 白名单与分布式滑动窗口限流')}
        headerActions={
          canManageApp ? (
            <Button size="sm" onClick={() => { setCreateModalOpen(true); setCreateError(null); }}>
              <Plus className="w-4 h-4 mr-1.5" />
              {t('ui:apiKeyPlugin.createAppBtn', '创建开放应用')}
            </Button>
          ) : undefined
        }
        filterBar={
          pageError ? <ModalAlert error={pageError} onClose={() => setPageError(null)} className="w-full" /> : undefined
        }
        columns={columns}
        data={apps}
        loading={loading}
      />

      {/* 创建应用弹窗（带 ModalAlert） */}
      <Dialog open={createModalOpen} onOpenChange={setCreateModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('ui:apiKeyPlugin.createDialogTitle', '新建开放应用')}</DialogTitle>
          </DialogHeader>

          {createError && <ModalAlert error={createError} onClose={() => setCreateError(null)} />}

          <div className="space-y-3 py-2">
            <div>
              <label className="text-xs font-medium block mb-1">{t('ui:apiKeyPlugin.labelNameRequired', '应用名称 *')}</label>
              <Input
                placeholder={t('ui:apiKeyPlugin.placeholderName', '例如: ERP 数据同步服务')}
                value={createForm.name}
                onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-medium">{t('ui:apiKeyPlugin.labelCategory', '业务分类')}</label>
                {categoryDisabled && (
                  <span className="text-[11px] text-destructive font-normal">{t('ui:apiKeyPlugin.dictDisabledNotice', '（字典分类已被停用）')}</span>
                )}
                {dictError && (
                  <span className="text-[11px] text-destructive font-normal">（{dictError}）</span>
                )}
              </div>
              <select
                disabled={categoryDisabled}
                value={categoryDisabled ? '' : createForm.category}
                onChange={(e) => setCreateForm({ ...createForm, category: e.target.value })}
                className="w-full border rounded-md px-3 py-1.5 text-sm bg-background disabled:bg-muted disabled:opacity-60"
              >
                {categoryDisabled ? (
                  <option value="">{t('ui:apiKeyPlugin.dictDisabledOpt', '字典分类已停用')}</option>
                ) : (
                  categories.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div>
              <label className="text-xs font-medium block mb-1">{t('ui:apiKeyPlugin.labelDesc', '用途描述')}</label>
              <Input
                placeholder={t('ui:apiKeyPlugin.placeholderDesc', '说明该应用的业务用途与对接团队')}
                value={createForm.description}
                onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })}
              />
            </div>

            <div>
              <label className="text-xs font-medium block mb-1">{t('ui:apiKeyPlugin.labelScopesCreate', '权限范围 (Scopes，以逗号分隔)')}</label>
              <Input
                placeholder="storage:view, user:read"
                value={createForm.scopesText}
                onChange={(e) => setCreateForm({ ...createForm, scopesText: e.target.value })}
              />
            </div>

            <div>
              <label className="text-xs font-medium block mb-1">{t('ui:apiKeyPlugin.labelAllowIpsCreate', 'IP 访问白名单 (选填，逗号分隔，支持 CIDR)')}</label>
              <Input
                placeholder={t('ui:apiKeyPlugin.placeholderAllowIps', '例如: 192.168.1.0/24, 10.0.0.1')}
                value={createForm.allowIpsText}
                onChange={(e) => setCreateForm({ ...createForm, allowIpsText: e.target.value })}
              />
            </div>

            <div>
              <label className="text-xs font-medium block mb-1">{t('ui:apiKeyPlugin.labelRateLimit', '每分钟请求频次限流阈值')}</label>
              <Input
                type="number"
                min="1"
                max="10000"
                value={createForm.rateLimitPerMin}
                onChange={(e) => setCreateForm({ ...createForm, rateLimitPerMin: Number(e.target.value) })}
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateModalOpen(false)}>
              {t('ui:apiKeyPlugin.cancel', '取消')}
            </Button>
            <Button onClick={handleCreateApp} disabled={creating}>
              {creating ? t('ui:apiKeyPlugin.creating', '创建中...') : t('ui:apiKeyPlugin.createSubmit', '立即创建')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 密钥管理与轮转弹窗 */}
      <Dialog open={Boolean(keysModalApp)} onOpenChange={(open) => !open && setKeysModalApp(null)}>
        {keysModalApp && (
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{t('ui:apiKeyPlugin.keysModalTitle', '密钥凭据管理 — {{name}}', { name: keysModalApp.name })}</DialogTitle>
            </DialogHeader>

            {keysError && <ModalAlert error={keysError} onClose={() => setKeysError(null)} />}

            <div className="py-2 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">{t('ui:apiKeyPlugin.clientIdLabel', '客户端 ID (ClientId):')}</span>
                <span className="font-mono text-xs font-semibold">{keysModalApp.appId}</span>
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="text-xs font-medium">{t('ui:apiKeyPlugin.existingKeys', '已有密钥清单')}</span>
                {canCreateKey && (
                  <Button size="sm" variant="outline" onClick={handleRotateKey} disabled={keysLoading}>
                    <Plus className="w-3.5 h-3.5 mr-1" />
                    {t('ui:apiKeyPlugin.rotateKeyBtn', '增发新密钥 (轮转)')}
                  </Button>
                )}
              </div>

              <div className="border rounded-lg divide-y divide-border overflow-hidden">
                {keysLoading ? (
                  <div className="py-6 text-center text-xs text-muted-foreground">{t('ui:apiKeyPlugin.loading', '加载中...')}</div>
                ) : keys.length === 0 ? (
                  <div className="py-6 text-center text-xs text-muted-foreground">{t('ui:apiKeyPlugin.noActiveKeys', '暂无活跃密钥')}</div>
                ) : (
                  keys.map((k) => (
                    <div key={k.id} className="p-3 flex items-center justify-between text-xs">
                      <div>
                        <div className="font-mono font-medium">{k.secretPrefix}</div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                          {t('ui:apiKeyPlugin.createdAtPrefix', '创建于:')} {new Date(k.createdAt).toLocaleDateString()}
                          {k.status === 'revoked' && <span className="text-destructive ml-2">{t('ui:apiKeyPlugin.revokedTag', '(已吊销)')}</span>}
                        </div>
                      </div>
                      {k.status === 'active' ? (
                        canRevokeKey ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleRevokeKey(k.id)}
                            className="text-destructive hover:bg-destructive/10"
                          >
                            <Ban className="w-3.5 h-3.5 mr-1" />
                            {t('ui:apiKeyPlugin.revokeBtn', '吊销')}
                          </Button>
                        ) : (
                          <Badge variant="outline" className="text-[10px]">
                            {t('ui:apiKeyPlugin.activeBadge', '活跃')}
                          </Badge>
                        )
                      ) : (
                        <Badge variant="secondary" className="text-[10px]">
                          {t('ui:apiKeyPlugin.inactiveBadge', '已失效')}
                        </Badge>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => setKeysModalApp(null)}>
                {t('ui:apiKeyPlugin.close', '关闭')}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>

      {/* 凭证明文单次揭示安全弹窗 */}
      <Dialog open={Boolean(secretReveal)} onOpenChange={(open) => !open && setSecretReveal(null)}>
        {secretReveal && (
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base text-amber-600 dark:text-amber-500">
                <ShieldAlert className="w-5 h-5" />
                {secretReveal.title}
              </DialogTitle>
            </DialogHeader>

            <div className="py-2 space-y-3">
              <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 rounded-lg p-3 text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
                <strong>{t('ui:apiKeyPlugin.securityWarningPrefix', '安全警示：')}</strong>
                {t('ui:apiKeyPlugin.securityWarningBody', '明文密钥（AppSecret）仅在创建或轮转时显示一次，关闭弹窗后系统将永不以明文形式展示。请妥善复制并保存在安全凭据库中！')}
              </div>

              <div>
                <label className="text-xs text-muted-foreground block mb-1">{t('ui:apiKeyPlugin.publicClientId', '公开客户端标识 (ClientId / AppId)')}</label>
                <div className="flex items-center gap-2">
                  <Input readOnly value={secretReveal.appId} className="font-mono text-xs flex-1 bg-muted" />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => copyToClipboard(secretReveal.appId)}
                    title={t('ui:apiKeyPlugin.copyClientId', '复制 ClientId')}
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>

              <div>
                <label className="text-xs text-muted-foreground block mb-1">{t('ui:apiKeyPlugin.plainSecretLabel', '明文机密密钥 (AppSecret)')}</label>
                <div className="flex items-center gap-2">
                  <Input
                    readOnly
                    value={secretReveal.appSecret}
                    className="font-mono text-xs flex-1 bg-muted text-destructive font-semibold"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => copyToClipboard(secretReveal.appSecret)}
                    title={t('ui:apiKeyPlugin.copyAppSecret', '复制 AppSecret')}
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </Button>
                </div>
              </div>
            </div>

            <DialogFooter>
              <Button
                onClick={() => {
                  setSecretReveal(null);
                  setCopied(false);
                }}
              >
                {t('ui:apiKeyPlugin.confirmSavedSecret', '我已安全保存密钥')}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>

      {/* 编辑应用配置弹窗 */}
      <Dialog open={Boolean(editApp)} onOpenChange={(open) => !open && setEditApp(null)}>
        {editApp && (
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{t('ui:apiKeyPlugin.editModalTitle', '编辑开放应用 — {{name}}', { name: editApp.name })}</DialogTitle>
            </DialogHeader>

          {editError && <ModalAlert error={editError} onClose={() => setEditError(null)} />}

          <div className="space-y-3 py-2">
            <div>
              <label className="text-xs font-medium block mb-1">{t('ui:apiKeyPlugin.labelNameRequired', '应用名称 *')}</label>
              <Input
                value={editForm.name}
                onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
              />
            </div>

            <div>
              <label className="text-xs font-medium block mb-1">{t('ui:apiKeyPlugin.colStatus', '状态')}</label>
              <select
                value={editForm.status}
                onChange={(e) => setEditForm({ ...editForm, status: e.target.value as any })}
                className="w-full border rounded-md px-3 py-1.5 text-sm bg-background"
              >
                <option value="active">{t('ui:apiKeyPlugin.optActive', '启用 (Active)')}</option>
                <option value="disabled">{t('ui:apiKeyPlugin.optDisabled', '停用 (Disabled)')}</option>
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-medium">{t('ui:apiKeyPlugin.labelCategory', '业务分类')}</label>
                {categoryDisabled && (
                  <span className="text-[11px] text-destructive font-normal">{t('ui:apiKeyPlugin.dictDisabledReadonly', '（字典分类已停用，保持原值只读）')}</span>
                )}
                {dictError && (
                  <span className="text-[11px] text-destructive font-normal">（{dictError}）</span>
                )}
              </div>
              <select
                disabled={categoryDisabled}
                value={editForm.category}
                onChange={(e) => setEditForm({ ...editForm, category: e.target.value })}
                className="w-full border rounded-md px-3 py-1.5 text-sm bg-background disabled:bg-muted disabled:opacity-60"
              >
                <option value="">{t('ui:apiKeyPlugin.unspecifiedCategory', '未指定分类')}</option>
                {/* 若已有历史值但不在当前可用字典中（如停用或历史分类），予以保留展示 */}
                {editForm.category && !categories.some((c) => c.value === editForm.category) && (
                  <option value={editForm.category}>
                    {editForm.category} {categoryDisabled ? t('ui:apiKeyPlugin.dictDisabledShort', '(字典已停用)') : t('ui:apiKeyPlugin.legacyCategory', '(历史分类)')}
                  </option>
                )}
                {categories.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs font-medium block mb-1">{t('ui:apiKeyPlugin.labelDesc', '用途描述')}</label>
              <Input
                value={editForm.description}
                onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
              />
            </div>

            <div>
              <label className="text-xs font-medium block mb-1">{t('ui:apiKeyPlugin.labelScopesEdit', '权限范围 (Scopes，逗号分隔)')}</label>
              <Input
                value={editForm.scopesText}
                onChange={(e) => setEditForm({ ...editForm, scopesText: e.target.value })}
              />
            </div>

            <div>
              <label className="text-xs font-medium block mb-1">{t('ui:apiKeyPlugin.labelAllowIpsEdit', 'IP 白名单 (逗号分隔)')}</label>
              <Input
                value={editForm.allowIpsText}
                onChange={(e) => setEditForm({ ...editForm, allowIpsText: e.target.value })}
              />
            </div>

            <div>
              <label className="text-xs font-medium block mb-1">{t('ui:apiKeyPlugin.labelRateLimit', '每分钟请求频次限流阈值')}</label>
              <Input
                type="number"
                min="1"
                max="10000"
                value={editForm.rateLimitPerMin}
                onChange={(e) => setEditForm({ ...editForm, rateLimitPerMin: Number(e.target.value) })}
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setEditApp(null)}>
              {t('ui:apiKeyPlugin.cancel', '取消')}
            </Button>
            <Button onClick={handleSaveEdit} disabled={editing}>
              {editing ? t('ui:apiKeyPlugin.saving', '保存中...') : t('ui:apiKeyPlugin.saveChanges', '保存更改')}
            </Button>
          </DialogFooter>
        </DialogContent>
        )}
      </Dialog>
    </>
  );
};
