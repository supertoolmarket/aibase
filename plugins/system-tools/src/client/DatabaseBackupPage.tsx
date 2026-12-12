import { useCallback, useEffect, useState } from 'react';
import {
  Database,
  HardDrive,
  HardDriveUpload,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertTriangle,
  RefreshCw,
  ShieldCheck,
  Play,
  PlugZap,
  Save,
  Clock,
} from 'lucide-react';
import {
  apiGet,
  apiPost,
  apiPut,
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
} from '@supertoolmarket/admin-ui';

interface LocalStorageReadiness {
  ready: boolean;
  localRoot: string;
  instanceDir: string;
  freeBytes: number | null;
  reason: string | null;
}

interface BackupConfigView {
  configured: boolean;
  enabled: boolean;
  dailyTime: string;
  scheduleCron: string;
  nextRunAt: string | null;
  retentionDays: number;
  instanceKey: string;
  localStorage: LocalStorageReadiness;
  remoteSyncEnabled: boolean;
  webdavConfigured: boolean;
  webdavUrl: string;
  remoteDir: string;
  username: string;
  hasPassword: boolean;
  pgToolsAvailable: { pgDump: boolean; pgRestore: boolean };
  updatedAt: string | null;
}

interface BackupRecordView {
  id: string;
  instanceKey: string;
  jobId: string | null;
  triggerSource: string;
  fileName: string;
  localPath: string | null;
  localStatus: string;
  localVerifiedAt: string | null;
  localError: string | null;
  remotePath: string | null;
  remoteStatus: string;
  remoteVerifiedAt: string | null;
  remoteError: string | null;
  sizeBytes: number | null;
  sha256: string | null;
  status: string;
  startedAt: string;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || bytes === undefined) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function StatusBadge({ status, error }: { status: string; error?: string | null }) {
  const { t } = useTranslation();
  if (status === 'verified') {
    return (
      <Badge className="gap-1 bg-emerald-600 text-white">
        <CheckCircle2 className="h-3 w-3" />
        {t('ui:backup.statusVerified', '已校验')}
      </Badge>
    );
  }
  if (status === 'failed') {
    return (
      <Badge variant="destructive" title={error || undefined}>
        {t('ui:backup.statusFailed', '失败')}
      </Badge>
    );
  }
  if (status === 'disabled') {
    return <Badge variant="outline">{t('ui:backup.statusDisabled', '未启用')}</Badge>;
  }
  if (status === 'not_stored') {
    return <Badge variant="secondary">{t('ui:backup.statusNotStored', '仅远端')}</Badge>;
  }
  if (status === 'pruned') {
    return <Badge variant="secondary">{t('ui:backup.statusPruned', '已清理')}</Badge>;
  }
  return <Badge variant="secondary">{status}</Badge>;
}

export function DatabaseBackupPage() {
  const { t } = useTranslation();
  const hasPermission = useAuthStore((s) => s.hasPermission);
  const canManage = hasPermission('op:backup:manage');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [running, setRunning] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [config, setConfig] = useState<BackupConfigView | null>(null);
  const [records, setRecords] = useState<BackupRecordView[]>([]);

  const [enabled, setEnabled] = useState(true);
  const [dailyTime, setDailyTime] = useState('03:00');
  const [retentionDays, setRetentionDays] = useState('14');

  const [remoteSyncEnabled, setRemoteSyncEnabled] = useState(false);
  const [webdavUrl, setWebdavUrl] = useState('');
  const [remoteDir, setRemoteDir] = useState('/aibase-backups');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [cfgRes, recRes] = await Promise.all([
        apiGet<BackupConfigView>('/system-tools/backup/config'),
        apiGet<BackupRecordView[]>('/system-tools/backup/records'),
      ]);
      const cfg = (cfgRes as any)?.data ?? cfgRes;
      const recs = (recRes as any)?.data ?? recRes;
      setConfig(cfg);
      setRecords(Array.isArray(recs) ? recs : []);
      setEnabled(Boolean(cfg.enabled));
      setDailyTime(cfg.dailyTime || '03:00');
      setRetentionDays(String(cfg.retentionDays || 14));
      setRemoteSyncEnabled(Boolean(cfg.remoteSyncEnabled));
      setWebdavUrl(cfg.webdavUrl || '');
      setRemoteDir(cfg.remoteDir || '/aibase-backups');
      setUsername(cfg.username || '');
      setPassword('');
    } catch (err) {
      setFormError((err as Error)?.message || t('ui:backup.loadError', '加载备份配置失败'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSave = async () => {
    setFormError(null);
    setSaving(true);
    try {
      const days = Math.min(365, Math.max(1, Number(retentionDays) || 14));
      const res = await apiPut<BackupConfigView>('/system-tools/backup/config', {
        enabled,
        dailyTime,
        retentionDays: days,
        remoteSyncEnabled,
        ...(webdavUrl.trim() ? { webdavUrl: webdavUrl.trim() } : {}),
        ...(remoteDir.trim() ? { remoteDir: remoteDir.trim() } : {}),
        ...(username.trim() ? { username: username.trim() } : {}),
        ...(password.trim() ? { password: password.trim() } : {}),
      });
      const updated = (res as any)?.data ?? res;
      setConfig(updated);
      setPassword('');
      toast.success(t('ui:backup.saveSuccess', '备份设置已保存'));
    } catch (err) {
      setFormError((err as Error)?.message || t('ui:backup.saveError', '保存备份设置失败'));
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setFormError(null);
    setTesting(true);
    try {
      const res = await apiPost<{ ok: boolean; latencyMs: number; message: string }>(
        '/system-tools/backup/test-connection',
        {
          ...(webdavUrl.trim() ? { webdavUrl: webdavUrl.trim() } : {}),
          ...(remoteDir.trim() ? { remoteDir: remoteDir.trim() } : {}),
          ...(username.trim() ? { username: username.trim() } : {}),
          ...(password.trim() ? { password: password.trim() } : {}),
        },
      );
      const data = (res as any)?.data ?? res;
      toast.success(data.message || t('ui:backup.testSuccess', 'WebDAV 连接成功'));
    } catch (err) {
      setFormError((err as Error)?.message || t('ui:backup.testError', 'WebDAV 连接测试失败'));
    } finally {
      setTesting(false);
    }
  };

  const handleRunNow = async () => {
    setFormError(null);
    setRunning(true);
    try {
      const res = await apiPost<{ queued?: boolean; jobId?: string }>('/system-tools/backup/run', {});
      const data = (res as any)?.data ?? res;
      toast.success(
        data?.queued && data?.jobId
          ? t('ui:backup.runQueued', { jobId: data.jobId, defaultValue: `备份任务已提交 (${data.jobId})，请稍后刷新查看结果` })
          : t('ui:backup.runDone', '数据库备份与校验完成'),
      );
      await loadAll();
    } catch (err) {
      setFormError((err as Error)?.message || t('ui:backup.runError', '执行数据库备份失败'));
      await loadAll();
    } finally {
      setRunning(false);
    }
  };

  const latestRecord = records[0];

  const restoreSteps = [
    t('ui:backup.restoreStep1', '1. 优先从本地持久备份目录获取最新已校验的 .dump 归档及 .manifest.json 清单（如本地已损坏，可从已开启的 WebDAV 远端目录下载）。'),
    t('ui:backup.restoreStep2', '2. 校验文件 SHA-256 与清单/备份记录中的 sha256 一致（sha256sum <file.dump>）。'),
    t('ui:backup.restoreStep3', '3. 创建新的隔离数据库并确保受限角色存在：CREATE DATABASE "<restore_db>";'),
    t('ui:backup.restoreStep4', '4. 使用 pg_restore 恢复至隔离数据库：pg_restore -h <host> -p <port> -U <admin_user> -d "<restore_db>" --clean --if-exists --no-owner <file.dump>'),
    t('ui:backup.restoreStep5', '5. 验证关键表数据、RLS 策略、受限角色权限及应用健康检查。'),
    t('ui:backup.restoreStep6', '6. 确认无误后，经运维停机窗口切换数据库连接或由运维人工接管流量。'),
  ];

  const restoreBoundaries = [
    t('ui:backup.restoreBoundary1', '本备份为 PostgreSQL 逻辑归档（pg_dump -F c），包含实例核心表、插件表、RLS 策略、函数与调度定义。'),
    t('ui:backup.restoreBoundary2', '不包含：.env 环境变量与加密主密钥（JWT_SECRET、AI_PROVIDER_MASTER_KEY、BACKUP_CRED_KEY）、外部对象存储/本地上传文件、PostgreSQL 集群全局角色口令（需按部署清单提前创建角色）。'),
    t('ui:backup.restoreBoundary3', '本地备份无法防止宿主机磁盘物理损坏，建议生产环境按需开启 WebDAV 远程副本。'),
  ];

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <Database className="h-6 w-6" />
            {t('ui:backup.title', '数据库备份')}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t('ui:backup.subtitle', '默认开启本地自动备份（每日北京时间 03:00、保留 14 天），可选开启 WebDAV 远程同步；与任务中心同一调度定义保持同步。')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void loadAll()} disabled={loading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {t('ui:backup.refresh', '刷新')}
          </Button>
          {canManage && (
            <Button
              size="sm"
              onClick={() => void handleRunNow()}
              disabled={running || (config ? !config.localStorage.ready : false)}
            >
              {running ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Play className="mr-2 h-4 w-4" />}
              {t('ui:backup.runNow', '立即备份')}
            </Button>
          )}
        </div>
      </div>

      {config && !config.localStorage.ready && (
        <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <span className="font-medium">{t('ui:backup.localUnavailable', '本地备份当前不可用：')}</span>
            {config.localStorage.reason}
          </div>
        </div>
      )}

      {formError && (
        <div className="flex items-start gap-2 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{formError}</span>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <HardDrive className="h-4 w-4" />
            {t('ui:backup.localCardTitle', '本地自动备份（默认）')}
          </CardTitle>
          <CardDescription>
            {t('ui:backup.localPathLabel', '本地归档位置：')}
            <code className="rounded bg-muted px-1.5 py-0.5">{config?.localStorage.instanceDir || '-'}</code>
            {config?.localStorage.freeBytes != null &&
              ` · ${t('ui:backup.freeSpace', { size: formatBytes(config.localStorage.freeBytes), defaultValue: `可用空间 ${formatBytes(config.localStorage.freeBytes)}` })}`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            <div className="flex items-center gap-3">
              <Switch checked={enabled} onCheckedChange={setEnabled} disabled={!canManage} id="bkp-enabled" />
              <Label htmlFor="bkp-enabled">{t('ui:backup.autoBackupLabel', '自动备份（每日定时执行）')}</Label>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bkp-time">{t('ui:backup.dailyTimeLabel', '每日时刻（北京时间）')}</Label>
              <Input
                id="bkp-time"
                type="time"
                value={dailyTime}
                onChange={(e) => setDailyTime(e.target.value)}
                disabled={!canManage}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bkp-days">{t('ui:backup.retentionDaysLabel', '保留天数（至少保留 1 个有效点）')}</Label>
              <Input
                id="bkp-days"
                type="number"
                min={1}
                max={365}
                value={retentionDays}
                onChange={(e) => setRetentionDays(e.target.value)}
                disabled={!canManage}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            <div className="flex flex-wrap items-center gap-4">
              <span>
                {t('ui:backup.localStorageLabel', '本地存储：')}
                {config?.localStorage.ready ? t('ui:backup.ready', '已就绪') : t('ui:backup.unavailable', '不可用')}
              </span>
              <span className="flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" />
                {t('ui:backup.nextRunLabel', '下次执行：')}
                {enabled && config?.nextRunAt
                  ? new Date(config.nextRunAt).toLocaleString()
                  : t('ui:backup.disabled', '已停用')}
              </span>
              <span>
                {t('ui:backup.latestBackupLabel', '最近备份：')}
                {!latestRecord
                  ? t('ui:backup.noBackups', '尚无备份')
                  : latestRecord.localStatus === 'verified'
                    ? t('ui:backup.latestSuccess', {
                        time: new Date(latestRecord.startedAt).toLocaleString(),
                        defaultValue: `成功 (${new Date(latestRecord.startedAt).toLocaleString()})`,
                      })
                    : t('ui:backup.latestFailed', {
                        reason: latestRecord.localError || t('ui:backup.checkRecords', '请查看记录'),
                        defaultValue: `失败 (${latestRecord.localError || '请查看记录'})`,
                      })}
              </span>
            </div>
            {canManage && (
              <Button size="sm" onClick={() => void handleSave()} disabled={saving}>
                {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                {t('ui:backup.saveSettings', '保存设置')}
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <HardDriveUpload className="h-4 w-4" />
              {t('ui:backup.remoteCardTitle', '远程同步（可选 WebDAV 副本）')}
            </CardTitle>
            <CardDescription>
              {t('ui:backup.remoteCardDesc', '开启后将同一份已校验的本地归档同步至受信任的 HTTPS WebDAV；远程失败不影响本地恢复点。')}
            </CardDescription>
          </div>
          <Switch
            checked={remoteSyncEnabled}
            onCheckedChange={setRemoteSyncEnabled}
            disabled={!canManage}
            aria-label={t('ui:backup.remoteToggleAria', '开启远程同步')}
          />
        </CardHeader>
        {remoteSyncEnabled && (
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="bkp-url">{t('ui:backup.webdavUrlLabel', 'WebDAV 地址 (HTTPS)')}</Label>
                <Input
                  id="bkp-url"
                  placeholder="https://nas.example.com:5006"
                  value={webdavUrl}
                  onChange={(e) => setWebdavUrl(e.target.value)}
                  disabled={!canManage}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bkp-dir">{t('ui:backup.remoteDirLabel', '远端根目录')}</Label>
                <Input
                  id="bkp-dir"
                  placeholder="/aibase-backups"
                  value={remoteDir}
                  onChange={(e) => setRemoteDir(e.target.value)}
                  disabled={!canManage}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bkp-user">{t('ui:backup.usernameLabel', 'WebDAV 账号')}</Label>
                <Input
                  id="bkp-user"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  disabled={!canManage}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bkp-pass">
                  {t('ui:backup.passwordLabel', 'WebDAV 密码')}{' '}
                  {config?.hasPassword && <Badge variant="secondary">{t('ui:backup.passwordConfigured', '已配置')}</Badge>}
                </Label>
                <Input
                  id="bkp-pass"
                  type="password"
                  placeholder={
                    config?.hasPassword
                      ? t('ui:backup.passwordPlaceholderKeep', '留空则保留当前已加密凭据')
                      : t('ui:backup.passwordPlaceholderEnter', '请输入密码')
                  }
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={!canManage}
                />
              </div>
            </div>
            {canManage && (
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" onClick={() => void handleTest()} disabled={testing}>
                  {testing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <PlugZap className="mr-2 h-4 w-4" />}
                  {t('ui:backup.testConnection', '测试连接')}
                </Button>
                <Button onClick={() => void handleSave()} disabled={saving}>
                  {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                  {t('ui:backup.saveSettings', '保存设置')}
                </Button>
              </div>
            )}
          </CardContent>
        )}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('ui:backup.recordsTitle', '备份记录')}</CardTitle>
          <CardDescription>{t('ui:backup.recordsDesc', '本地归档与远程同步分别独立记录校验和清理状态。')}</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('ui:backup.colTime', '时间')}</TableHead>
                <TableHead>{t('ui:backup.colFile', '文件名 / SHA-256')}</TableHead>
                <TableHead>{t('ui:backup.colSize', '大小')}</TableHead>
                <TableHead>{t('ui:backup.colLocalStatus', '本地备份状态')}</TableHead>
                <TableHead>{t('ui:backup.colRemoteStatus', '远程同步状态')}</TableHead>
                <TableHead>{t('ui:backup.colTrigger', '触发方式')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {records.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground">
                    {t('ui:backup.emptyRecords', '暂无备份记录')}
                  </TableCell>
                </TableRow>
              ) : (
                records.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap text-xs">
                      {new Date(r.startedAt).toLocaleString()}
                    </TableCell>
                    <TableCell className="max-w-[260px] text-xs">
                      <div className="truncate font-mono" title={r.localPath || r.remotePath || r.fileName}>
                        {r.fileName}
                      </div>
                      {r.sha256 && <div className="font-mono text-muted-foreground">{r.sha256.slice(0, 12)}…</div>}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{formatBytes(r.sizeBytes)}</TableCell>
                    <TableCell>
                      <StatusBadge status={r.localStatus} error={r.localError} />
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={r.remoteStatus} error={r.remoteError} />
                    </TableCell>
                    <TableCell className="text-xs">
                      {r.triggerSource === 'scheduled'
                        ? t('ui:backup.triggerScheduled', '定时任务')
                        : t('ui:backup.triggerManual', '手动触发')}
                      {r.jobId ? ` (${r.jobId})` : ''}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldCheck className="h-4 w-4" />
            {t('ui:backup.restoreTitle', '受控恢复指引与边界')}
          </CardTitle>
          <CardDescription>
            {t('ui:backup.restorePolicy', '为防止误覆盖生产库，后台不提供直接覆盖当前运行数据库的恢复按钮。所有恢复必须先在新建隔离数据库中完成验证。')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <ol className="list-inside space-y-1 text-muted-foreground">
            {restoreSteps.map((s, idx) => (
              <li key={idx} className="font-mono text-xs">
                {s}
              </li>
            ))}
          </ol>
          <ul className="list-inside list-disc space-y-1 text-xs text-muted-foreground">
            {restoreBoundaries.map((b, idx) => (
              <li key={idx}>{b}</li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
