import React, { useState, useEffect, useCallback } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  Button,
  Input,
  Badge,
  ModalAlert,
  apiGet,
  apiClient,
  useTranslation,
} from '@supertoolmarket/admin-ui';
import { UploadCloud, Check, File, Image as ImageIcon } from 'lucide-react';
import type { StorageObjectMeta } from '../../server/storage.service.js';

export interface StoragePickerModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (files: StorageObjectMeta[]) => void;
  bucket?: string;
  allowedTypes?: string[];
  multiple?: boolean;
  maxCount?: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const StoragePickerModal: React.FC<StoragePickerModalProps> = ({
  open,
  onOpenChange,
  onSelect,
  bucket = 'attachment',
  allowedTypes,
  multiple = false,
  maxCount = 10,
}) => {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<'list' | 'upload'>('list');
  const [items, setItems] = useState<StorageObjectMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [uploading, setUploading] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);

  const fetchItems = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ bucket, pageSize: '50' });
      if (search.trim()) q.set('search', search.trim());
      const res = await apiGet<{ items: StorageObjectMeta[]; total: number }>(`/storage/objects?${q.toString()}`);
      let list = res.items;
      if (allowedTypes && allowedTypes.length > 0) {
        list = list.filter((item) =>
          allowedTypes.some((t) => (t.endsWith('/*') ? item.contentType?.startsWith(t.replace('/*', '')) : item.contentType === t)),
        );
      }
      setItems(list);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [bucket, search, allowedTypes]);

  useEffect(() => {
    if (open) {
      setSelectedIds([]);
      setError(null);
      setUploadFile(null);
      fetchItems();
    }
  }, [open, fetchItems]);

  const toggleSelect = (item: StorageObjectMeta) => {
    if (!multiple) {
      setSelectedIds([item.id]);
      return;
    }
    if (selectedIds.includes(item.id)) {
      setSelectedIds(selectedIds.filter((id) => id !== item.id));
    } else {
      if (selectedIds.length >= maxCount) {
        setError(t('ui:storagePlugin.pickerMaxCountError', '最多只能选择 {{maxCount}} 个文件', { maxCount }));
        return;
      }
      setError(null);
      setSelectedIds([...selectedIds, item.id]);
    }
  };

  const handleConfirm = () => {
    const selected = items.filter((item) => selectedIds.includes(item.id));
    if (selected.length === 0) {
      setError(t('ui:storagePlugin.pickerMinSelectError', '请选择至少一个文件'));
      return;
    }
    onSelect(selected);
    onOpenChange(false);
  };

  const handleUploadAndSelect = async () => {
    if (!uploadFile) {
      setError(t('ui:storagePlugin.selectFileRequired', '请选择要上传的文件'));
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('file', uploadFile);
      formData.append('bucket', bucket);

      const res: any = await apiClient.post('/storage/objects', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      const uploaded: StorageObjectMeta = res?.data ?? res;
      onSelect([uploaded]);
      onOpenChange(false);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setUploading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{t('ui:storagePlugin.pickerTitle', '选择存储文件（{{bucket}}）', { bucket })}</DialogTitle>
        </DialogHeader>

        {error && <ModalAlert error={error} onClose={() => setError(null)} />}

        <div className="flex border-b border-gray-200 dark:border-gray-800 mb-3">
          <button
            type="button"
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
              activeTab === 'list'
                ? 'border-primary text-primary'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
            onClick={() => setActiveTab('list')}
          >
            {t('ui:storagePlugin.pickerTabList', '从已上传文件中选择')}
          </button>
          <button
            type="button"
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
              activeTab === 'upload'
                ? 'border-primary text-primary'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
            onClick={() => setActiveTab('upload')}
          >
            {t('ui:storagePlugin.pickerTabUpload', '直接上传新文件')}
          </button>
        </div>

        {activeTab === 'list' && (
          <div className="flex-1 flex flex-col overflow-hidden space-y-3">
            <div className="flex items-center gap-2">
              <Input
                placeholder={t('ui:storagePlugin.pickerSearchPlaceholder', '搜索文件名 / 对象键...')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && fetchItems()}
                className="flex-1"
              />
              <Button variant="outline" size="sm" onClick={() => fetchItems()} disabled={loading}>
                {t('ui:storagePlugin.pickerSearchBtn', '搜索')}
              </Button>
            </div>

            <div className="flex-1 overflow-y-auto grid grid-cols-2 sm:grid-cols-3 gap-3 p-1 min-h-[240px] max-h-[360px]">
              {loading ? (
                <div className="col-span-full py-10 text-center text-sm text-gray-400">{t('ui:storagePlugin.pickerLoading', '加载中...')}</div>
              ) : items.length === 0 ? (
                <div className="col-span-full py-10 text-center text-sm text-gray-400">{t('ui:storagePlugin.pickerEmpty', '暂无符合条件的存储文件')}</div>
              ) : (
                items.map((item) => {
                  const isSelected = selectedIds.includes(item.id);
                  const isImage = item.contentType?.startsWith('image/');
                  const displayName = (item.meta?.originalname as string) || item.objectKey.split('/').pop() || 'file';

                  return (
                    <div
                      key={item.id}
                      onClick={() => toggleSelect(item)}
                      className={`relative border rounded-lg p-2.5 cursor-pointer transition-all flex flex-col items-center justify-between text-center select-none ${
                        isSelected
                          ? 'border-primary bg-primary/5 ring-2 ring-primary/20'
                          : 'border-gray-200 dark:border-gray-800 hover:border-gray-300 dark:hover:border-gray-700'
                      }`}
                    >
                      {isSelected && (
                        <div className="absolute top-1.5 right-1.5 w-5 h-5 bg-primary text-white rounded-full flex items-center justify-center text-xs">
                          <Check className="w-3 h-3" />
                        </div>
                      )}
                      <div className="w-12 h-12 rounded bg-gray-100 dark:bg-gray-800 flex items-center justify-center mb-2">
                        {isImage ? (
                          <ImageIcon className="w-6 h-6 text-sky-500" />
                        ) : (
                          <File className="w-6 h-6 text-gray-500" />
                        )}
                      </div>
                      <div className="w-full text-xs font-medium truncate" title={displayName}>
                        {displayName}
                      </div>
                      <div className="w-full flex items-center justify-between text-[11px] text-gray-400 mt-1">
                        <span>{formatBytes(item.size)}</span>
                        <Badge variant="outline" className="text-[10px] px-1 py-0 h-4">
                          {item.bucket}
                        </Badge>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {activeTab === 'upload' && (
          <div className="flex-1 py-6 flex flex-col items-center justify-center border-2 border-dashed border-gray-200 dark:border-gray-800 rounded-lg">
            <UploadCloud className="w-12 h-12 text-gray-400 mb-2" />
            <div className="text-sm font-medium mb-1">{t('ui:storagePlugin.pickerUploadHintTitle', '选择本地文件上传至「{{bucket}}」', { bucket })}</div>
            <div className="text-xs text-gray-400 mb-4">{t('ui:storagePlugin.pickerUploadHintDesc', '支持常用格式，单文件上限 50MB')}</div>
            <label className="cursor-pointer">
              <Button variant="outline" type="button" onClick={() => document.getElementById('picker-file-input')?.click()}>
                {uploadFile ? uploadFile.name : t('ui:storagePlugin.pickerBrowseFile', '浏览文件')}
              </Button>
              <input
                id="picker-file-input"
                type="file"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files[0]) {
                    setUploadFile(e.target.files[0]);
                    setError(null);
                  }
                }}
              />
            </label>
            {uploadFile && (
              <div className="mt-3 text-xs text-gray-500">
                {t('ui:storagePlugin.pickerSelectedFilePrefix', '已选文件:')} <span className="font-semibold text-gray-700 dark:text-gray-300">{uploadFile.name}</span> ({formatBytes(uploadFile.size)})
              </div>
            )}
          </div>
        )}

        <DialogFooter className="mt-3">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('ui:storagePlugin.cancel', '取消')}
          </Button>
          {activeTab === 'list' ? (
            <Button onClick={handleConfirm}>
              {t('ui:storagePlugin.pickerConfirmSelect', '确定选择 ({{count}})', { count: selectedIds.length })}
            </Button>
          ) : (
            <Button onClick={handleUploadAndSelect} disabled={uploading}>
              {uploading ? t('ui:storagePlugin.uploading', '上传中...') : t('ui:storagePlugin.pickerUploadAndSelect', '上传并选择')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
