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
  apiDelete,
  apiClient,
  useAuthStore,
  useTranslation,
} from '@stm/admin-ui';
import { UploadCloud, Trash2, Download, Eye, Sparkles } from 'lucide-react';
import type { StorageObjectMeta, StorageStats } from '../server/storage.service.js';
import { STORAGE_BUCKETS } from '../server/storage.constants.js';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function extractBlob(res: any): Blob | null {
  const target = res?.data ?? res;
  if (target && typeof target.size === 'number' && typeof target.type === 'string') {
    return target as Blob;
  }
  return null;
}

export const StorageManagePage: React.FC = () => {
  const { t } = useTranslation();
  const canManage = useAuthStore((s) => s.hasPermission('storage:object:manage'));

  const [items, setItems] = useState<StorageObjectMeta[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [bucketFilter, setBucketFilter] = useState<string>('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  // 用量统计
  const [stats, setStats] = useState<StorageStats | null>(null);

  // 上传弹窗
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadBucket, setUploadBucket] = useState<string>('attachment');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // 预览弹窗
  const [previewItem, setPreviewItem] = useState<StorageObjectMeta | null>(null);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!previewItem) {
      if (previewBlobUrl) {
        URL.revokeObjectURL(previewBlobUrl);
        setPreviewBlobUrl(null);
      }
      return;
    }
    let active = true;
    apiClient
      .get<Blob>(`/storage/objects/${previewItem.id}/download`, {
        params: { tenantId: previewItem.tenantId },
        responseType: 'blob',
      })
      .then((res: any) => {
        const blob = extractBlob(res);
        if (blob && active) {
          const url = URL.createObjectURL(blob);
          setPreviewBlobUrl(url);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [previewItem]);

  const fetchStats = useCallback(async () => {
    try {
      const data = await apiGet<StorageStats>('/storage/stats');
      setStats(data);
    } catch {
      // 忽略用量统计非关键错误
    }
  }, []);

  const fetchItems = useCallback(async () => {
    setLoading(true);
    setPageError(null);
    try {
      const q = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (bucketFilter) q.set('bucket', bucketFilter);
      if (search.trim()) q.set('search', search.trim());

      const res = await apiGet<{ items: StorageObjectMeta[]; total: number }>(`/storage/objects?${q.toString()}`);
      setItems(res.items);
      setTotal(res.total);
    } catch (err: any) {
      setPageError(err.message);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, bucketFilter, search]);

  useEffect(() => {
    fetchItems();
    fetchStats();
  }, [fetchItems, fetchStats]);

  const handleUpload = async () => {
    if (!uploadFile) {
      setUploadError(t('ui:storagePlugin.selectFileRequired', '请选择要上传的文件'));
      return;
    }
    setUploading(true);
    setUploadError(null);
    try {
      const formData = new FormData();
      formData.append('file', uploadFile);
      formData.append('bucket', uploadBucket);

      await apiClient.post('/storage/objects', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });

      setUploadModalOpen(false);
      setUploadFile(null);
      fetchItems();
      fetchStats();
    } catch (err: any) {
      setUploadError(err.message);
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (item: StorageObjectMeta) => {
    if (!confirm(t('ui:storagePlugin.confirmDeleteObject', '确认永久删除该存储对象「{{key}}」吗？', { key: item.objectKey }))) return;
    try {
      await apiDelete(`/storage/objects/${item.id}`);
      fetchItems();
      fetchStats();
    } catch (err: any) {
      setPageError(err.message);
    }
  };

  const handleCleanup = async () => {
    if (!confirm(t('ui:storagePlugin.confirmCleanup', '确认立即清理所有已过期的临时存储对象吗？'))) return;
    try {
      const res = await apiPost<{ deletedCount: number }>('/storage/cleanup', {});
      alert(t('ui:storagePlugin.cleanupSuccess', '成功清理 {{count}} 个过期存储对象', { count: res.deletedCount }));
      fetchItems();
      fetchStats();
    } catch (err: any) {
      setPageError(err.message);
    }
  };

  const handleDownload = async (row: StorageObjectMeta) => {
    try {
      const res: any = await apiClient.get<Blob>(`/storage/objects/${row.id}/download`, {
        params: { tenantId: row.tenantId },
        responseType: 'blob',
      });
      const blob = extractBlob(res);
      if (!blob) {
        throw new Error(t('ui:storagePlugin.downloadEmpty', '下载数据为空'));
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = (row.meta?.originalname as string) || 'file';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err: any) {
      setPageError(err.message);
    }
  };

  // 数据表格列定义（编码先行：第一列固定为 bucket 存储桶）
  const columns: DataTableColumn<StorageObjectMeta>[] = useMemo(
    () => [
      {
        id: 'bucket',
        header: t('ui:storagePlugin.colBucket', '存储桶 (Bucket)'),
        width: 140,
        cell: ({ row }: { row: StorageObjectMeta }) => (
          <Badge variant="outline" className="font-mono text-xs uppercase px-2 py-0.5">
            {row.bucket}
          </Badge>
        ),
      },
      {
        id: 'objectKey',
        header: t('ui:storagePlugin.colObjectKey', '对象键 / 原始名'),
        cell: ({ row }: { row: StorageObjectMeta }) => {
          const originalName = (row.meta?.originalname as string) || '';
          return (
            <div className="max-w-md">
              <div className="text-xs font-mono truncate text-foreground" title={row.objectKey}>
                {row.objectKey}
              </div>
              {originalName && (
                <div className="text-[11px] text-muted-foreground truncate" title={originalName}>
                  {t('ui:storagePlugin.originalFilename', '原文件名: {{name}}', { name: originalName })}
                </div>
              )}
            </div>
          );
        },
      },
      {
        id: 'size',
        header: t('ui:storagePlugin.colSize', '大小'),
        width: 100,
        cell: ({ row }: { row: StorageObjectMeta }) => <span className="font-mono text-xs">{formatBytes(row.size)}</span>,
      },
      {
        id: 'contentType',
        header: t('ui:storagePlugin.colMimeType', 'MIME 类型'),
        width: 160,
        cell: ({ row }: { row: StorageObjectMeta }) => (
          <span className="text-xs text-muted-foreground font-mono">{row.contentType}</span>
        ),
      },
      {
        id: 'createdAt',
        header: t('ui:storagePlugin.colCreatedAt', '创建时间'),
        width: 160,
        cell: ({ row }: { row: StorageObjectMeta }) => (
          <span className="text-xs text-muted-foreground">
            {new Date(row.createdAt).toLocaleString()}
          </span>
        ),
      },
      {
        id: 'actions',
        header: t('ui:storagePlugin.colActions', '操作'),
        width: 140,
        cell: ({ row }: { row: StorageObjectMeta }) => (
          <div className="flex items-center gap-1">
            {row.contentType?.startsWith('image/') && (
              <Button variant="ghost" size="sm" onClick={() => setPreviewItem(row)} title={t('ui:storagePlugin.previewTitle', '预览')}>
                <Eye className="w-3.5 h-3.5" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleDownload(row)}
              title={t('ui:storagePlugin.downloadTitle', '下载文件')}
              className="inline-flex items-center justify-center p-1.5 hover:bg-accent rounded text-foreground"
            >
              <Download className="w-3.5 h-3.5" />
            </Button>
            {canManage && (
              <Button variant="ghost" size="sm" onClick={() => handleDelete(row)} title={t('ui:storagePlugin.deleteTitle', '删除')}>
                <Trash2 className="w-3.5 h-3.5 text-destructive" />
              </Button>
            )}
          </div>
        ),
      },
    ],
    [canManage, t],
  );

  return (
    <>
      <ListPage
        pageId="system:storage"
        title={t('ui:storagePlugin.pageTitle', '文件存储管理')}
        description={t('ui:storagePlugin.pageDesc', '管理多租户文件与对象存储，支持 Postgres BYTEA 与 S3/MinIO 双驱动及附件绑定')}
        headerActions={
          <div className="flex items-center gap-2">
            {canManage && (
              <Button variant="outline" size="sm" onClick={handleCleanup}>
                <Sparkles className="w-4 h-4 mr-1.5" />
                {t('ui:storagePlugin.cleanupBtn', '清理过期对象')}
              </Button>
            )}
            <Button size="sm" onClick={() => { setUploadModalOpen(true); setUploadError(null); }}>
              <UploadCloud className="w-4 h-4 mr-1.5" />
              {t('ui:storagePlugin.uploadBtn', '上传文件')}
            </Button>
          </div>
        }
        filterBar={
          <div className="flex flex-col gap-3 w-full">
            {/* 顶部用量面板 */}
            {stats && (
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div className="border rounded-lg p-3 bg-card">
                  <div className="text-xs text-muted-foreground">{t('ui:storagePlugin.totalStorage', '总存储量')}</div>
                  <div className="text-lg font-bold mt-1 font-mono">{formatBytes(stats.totalBytes)}</div>
                  <div className="text-xs text-muted-foreground mt-0.5">{t('ui:storagePlugin.totalObjects', '共 {{count}} 个对象', { count: stats.totalCount })}</div>
                </div>
                {STORAGE_BUCKETS.map((b) => {
                  const bStat = stats.buckets.find((x) => x.bucket === b);
                  return (
                    <div key={b} className="border rounded-lg p-3 bg-card">
                      <div className="text-xs font-mono font-medium text-muted-foreground uppercase">{b}</div>
                      <div className="text-base font-semibold mt-1 font-mono">{formatBytes(bStat?.bytes || 0)}</div>
                      <div className="text-xs text-muted-foreground mt-0.5">{t('ui:storagePlugin.bucketObjectCount', '{{count}} 个', { count: bStat?.count || 0 })}</div>
                    </div>
                  );
                })}
              </div>
            )}

            {pageError && <ModalAlert error={pageError} onClose={() => setPageError(null)} />}

            {/* 搜索过滤条 */}
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={bucketFilter}
                onChange={(e) => { setBucketFilter(e.target.value); setPage(1); }}
                className="border rounded-md px-3 py-1.5 text-sm bg-background"
              >
                <option value="">{t('ui:storagePlugin.allBuckets', '全部存储桶 (All Buckets)')}</option>
                {STORAGE_BUCKETS.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
              <Input
                placeholder={t('ui:storagePlugin.searchPlaceholder', '按对象键 / 原始文件名搜索...')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && fetchItems()}
                className="w-64"
              />
              <Button variant="outline" size="sm" onClick={() => fetchItems()}>
                {t('ui:storagePlugin.searchBtn', '查询')}
              </Button>
            </div>
          </div>
        }
        columns={columns}
        data={items}
        loading={loading}
        pagination={{
          current: page,
          pageSize,
          total,
          onChange: (p: number, s: number) => {
            setPage(p);
            setPageSize(s);
          },
        }}
      />

      {/* 上传弹窗（采用 ModalAlert 弹窗内告警） */}
      <Dialog open={uploadModalOpen} onOpenChange={setUploadModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('ui:storagePlugin.uploadModalTitle', '上传文件至存储底座')}</DialogTitle>
          </DialogHeader>

          {uploadError && <ModalAlert error={uploadError} onClose={() => setUploadError(null)} />}

          <div className="space-y-3 py-2">
            <div>
              <label className="text-xs font-medium text-foreground block mb-1">{t('ui:storagePlugin.bucketNamespaceLabel', '存储命名空间 (Bucket)')}</label>
              <select
                value={uploadBucket}
                onChange={(e) => setUploadBucket(e.target.value)}
                className="w-full border rounded-md px-3 py-1.5 text-sm bg-background"
              >
                {STORAGE_BUCKETS.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs font-medium text-foreground block mb-1">{t('ui:storagePlugin.selectFileLabel', '选择文件 (单文件上限 50MB)')}</label>
              <input
                type="file"
                className="w-full border rounded-md p-1.5 text-sm bg-background"
                onChange={(e) => {
                  if (e.target.files && e.target.files[0]) {
                    setUploadFile(e.target.files[0]);
                    setUploadError(null);
                  }
                }}
              />
              {uploadFile && (
                <div className="mt-1 text-xs text-muted-foreground font-mono">
                  {t('ui:storagePlugin.selectedFilePrefix', '已选:')} {uploadFile.name} ({formatBytes(uploadFile.size)})
                </div>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setUploadModalOpen(false)}>
              {t('ui:storagePlugin.cancel', '取消')}
            </Button>
            <Button onClick={handleUpload} disabled={uploading}>
              {uploading ? t('ui:storagePlugin.uploading', '上传中...') : t('ui:storagePlugin.confirmUpload', '确认上传')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 图片预览弹窗 */}
      <Dialog open={Boolean(previewItem)} onOpenChange={(open) => !open && setPreviewItem(null)}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="truncate text-sm font-mono">{previewItem?.objectKey}</DialogTitle>
          </DialogHeader>
          {previewItem && (
            <div className="py-2 flex items-center justify-center bg-gray-50 dark:bg-gray-900 rounded-lg min-h-[200px]">
              {previewBlobUrl ? (
                <img
                  src={previewBlobUrl}
                  alt={previewItem.objectKey}
                  className="max-h-[400px] max-w-full object-contain rounded"
                />
              ) : (
                <div className="text-xs text-muted-foreground">{t('ui:storagePlugin.loadingPreview', '正在加载安全图片...')}</div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPreviewItem(null)}>
              {t('ui:storagePlugin.close', '关闭')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};
