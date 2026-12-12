import { useCallback, useEffect, useState } from 'react';
import {
  Database,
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
} from 'lucide-react';
import {
  apiGet,
  apiPost,
  apiPut,
  useAuthStore,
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

interface BackupConfigView {
  configured: boolean;
  enabled: boolean;
  webdavUrl: string;
  remoteDir: string;
  username: string;
  hasPassword: boolean;
  retentionDays: number;
  instanceKey: string;
  pgToolsAvailable: { pgDump: boolean; pgRestore: boolean };
  updatedAt: string | null;
}

interface BackupRecordView {
  id: string;
  instanceKey: string;
  jobId: string | null;
  triggerSource: string;
  fileName: string;
  remotePath: string;
  targetOrigin: string;
  databaseName: string;
  sizeBytes: number | null;
  sha256: string | null;
  status: string;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
  verifiedAt: string | null;
}

interface RestoreGuide {
  policy: string;
  steps: string[];
  scopeBoundaries: string[];
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || bytes === undefined) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DatabaseBackupPage() {
  const hasPermission = useAuthStore((s) => s.hasPermission);
  const canManage = hasPermission('op:backup:manage');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [running, setRunning] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [config, setConfig] = useState<BackupConfigView | null>(null);
  const [records, setRecords] = useState<BackupRecordView[]>([]);
  const [guide, setGuide] = useState<RestoreGuide | null>(null);

  const [enabled, setEnabled] = useState(false);
  const [webdavUrl, setWebdavUrl] = useState('');
  const [remoteDir, setRemoteDir] = useState('/aibase-backups');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [retentionDays, setRetentionDays] = useState('14');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [cfgRes, recRes, guideRes] = await Promise.all([
        apiGet<BackupConfigView>('/system-tools/backup/config'),
        apiGet<BackupRecordView[]>('/system-tools/backup/records'),
        apiGet<RestoreGuide>('/system-tools/backup/restore-guide'),
      ]);
      const cfg = (cfgRes as any)?.data ?? cfgRes;
      const recs = (recRes as any)?.data ?? recRes;
      const gd = (guideRes as any)?.data ?? guideRes;
      setConfig(cfg);
      setRecords(Array.isArray(recs) ? recs : []);
      setGuide(gd);
      setEnabled(Boolean(cfg.enabled));
      setWebdavUrl(cfg.webdavUrl || '');
      setRemoteDir(cfg.remoteDir || '/aibase-backups');
      setUsername(cfg.username || '');
      setRetentionDays(String(cfg.retentionDays || 14));
      setPassword('');
    } catch (err) {
      setFormError((err as Error)?.message || '加载备份配置失败');
    } finally {
      setLoading(false);
    }
  }, []);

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
        webdavUrl: webdavUrl.trim(),
        remoteDir: remoteDir.trim(),
        username: username.trim(),
        ...(password.trim() ? { password: password.trim() } : {}),
        retentionDays: days,
      });
      const updated = (res as any)?.data ?? res;
      setConfig(updated);
      setPassword('');
      toast.success('备份配置已保存');
    } catch (err) {
      setFormError((err as Error)?.message || '保存备份配置失败');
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
      toast.success(data.message || 'WebDAV 连接成功');
    } catch (err) {
      setFormError((err as Error)?.message || 'WebDAV 连接测试失败');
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
          ? `备份任务已提交任务中心 (${data.jobId})，请稍后刷新查看校验结果`
          : '数据库备份与 SHA-256 回读校验完成',
      );
      await loadAll();
    } catch (err) {
      setFormError((err as Error)?.message || '执行数据库备份失败');
      await loadAll();
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <Database className="h-6 w-6" />
            实例数据库备份
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            基于 pg_dump 自定义归档与 HTTPS WebDAV 的实例级逻辑备份，支持 SHA-256 回读校验与 14 天保留策略；定时调度请在任务中心管理。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void loadAll()} disabled={loading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
          {canManage && (
            <Button size="sm" onClick={() => void handleRunNow()} disabled={running || !config?.configured}>
              {running ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Play className="mr-2 h-4 w-4" />}
              立即执行备份
            </Button>
          )}
        </div>
      </div>

      {config && (!config.pgToolsAvailable.pgDump || !config.pgToolsAvailable.pgRestore) && (
        <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            检测到当前服务器 PATH 中缺少 PostgreSQL 客户端工具（pg_dump: {String(config.pgToolsAvailable.pgDump)}，pg_restore:{' '}
            {String(config.pgToolsAvailable.pgRestore)}），请先安装 postgresql-client 后再执行备份。
          </div>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <HardDriveUpload className="h-4 w-4" />
            WebDAV 备份目标配置
          </CardTitle>
          <CardDescription>
            实例隔离目录标识：<code className="rounded bg-muted px-1 py-0.5">{config?.instanceKey || '-'}</code>
            {' · '}密码采用独立用途 AES-256-GCM 密钥落库，不在接口或日志中回显。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {formError && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="bkp-url">WebDAV 地址 (HTTPS)</Label>
              <Input
                id="bkp-url"
                placeholder="https://nas.example.com:5006"
                value={webdavUrl}
                onChange={(e) => setWebdavUrl(e.target.value)}
                disabled={!canManage}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bkp-dir">远端根目录</Label>
              <Input
                id="bkp-dir"
                placeholder="/aibase-backups"
                value={remoteDir}
                onChange={(e) => setRemoteDir(e.target.value)}
                disabled={!canManage}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bkp-user">WebDAV 账号</Label>
              <Input
                id="bkp-user"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={!canManage}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bkp-pass">
                WebDAV 密码 {config?.hasPassword && <Badge variant="secondary">已配置</Badge>}
              </Label>
              <Input
                id="bkp-pass"
                type="password"
                placeholder={config?.hasPassword ? '留空则保留当前已加密凭据' : '请输入密码'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={!canManage}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bkp-days">保留天数（至少保留 1 个有效恢复点）</Label>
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
            <div className="flex items-center gap-3 pt-6">
              <Switch checked={enabled} onCheckedChange={setEnabled} disabled={!canManage} id="bkp-enabled" />
              <Label htmlFor="bkp-enabled">允许定时备份任务运行（同时需在任务中心启用定时调度）</Label>
            </div>
          </div>

          {canManage && (
            <div className="flex flex-wrap items-center gap-2 pt-2">
              <Button variant="outline" onClick={() => void handleTest()} disabled={testing}>
                {testing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <PlugZap className="mr-2 h-4 w-4" />}
                测试 WebDAV 连接
              </Button>
              <Button onClick={() => void handleSave()} disabled={saving}>
                {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                保存配置
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">备份校验记录</CardTitle>
          <CardDescription>仅回读 SHA-256 校验通过的归档会标记为 verified 并作为有效恢复点。</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>备份时间</TableHead>
                <TableHead>文件名</TableHead>
                <TableHead>大小</TableHead>
                <TableHead>SHA-256</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>触发方式 / Job</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {records.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground">
                    暂无备份记录
                  </TableCell>
                </TableRow>
              ) : (
                records.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap text-xs">
                      <div>{new Date(r.startedAt).toLocaleString()}</div>
                      {r.verifiedAt && (
                        <div className="text-muted-foreground">校验：{new Date(r.verifiedAt).toLocaleString()}</div>
                      )}
                    </TableCell>
                    <TableCell className="max-w-[260px] truncate font-mono text-xs" title={r.remotePath}>
                      {r.fileName}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{formatBytes(r.sizeBytes)}</TableCell>
                    <TableCell className="font-mono text-xs">{r.sha256 ? `${r.sha256.slice(0, 12)}…` : '-'}</TableCell>
                    <TableCell>
                      {r.status === 'verified' ? (
                        <Badge className="gap-1 bg-emerald-600 text-white">
                          <CheckCircle2 className="h-3 w-3" />
                          已校验
                        </Badge>
                      ) : r.status === 'failed' ? (
                        <Badge variant="destructive" title={r.errorMessage || undefined}>
                          失败
                        </Badge>
                      ) : (
                        <Badge variant="secondary">{r.status}</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {r.triggerSource === 'scheduled' ? '定时任务' : '手动触发'}
                      {r.jobId ? ` (${r.jobId})` : ''}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {guide && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck className="h-4 w-4" />
              受控恢复说明与边界
            </CardTitle>
            <CardDescription>{guide.policy}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div>
              <div className="mb-1 font-medium">标准隔离恢复步骤：</div>
              <ol className="list-inside space-y-1 text-muted-foreground">
                {guide.steps.map((s, idx) => (
                  <li key={idx} className="font-mono text-xs">
                    {s}
                  </li>
                ))}
              </ol>
            </div>
            <div>
              <div className="mb-1 font-medium">备份范围与灾备前提：</div>
              <ul className="list-inside list-disc space-y-1 text-xs text-muted-foreground">
                {guide.scopeBoundaries.map((b, idx) => (
                  <li key={idx}>{b}</li>
                ))}
              </ul>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
