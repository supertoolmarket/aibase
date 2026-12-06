/**
 * DictManagePage.tsx — 系统数据字典全栈管理页面
 * 左侧字典分类列表 + 右侧字典项明细表格 + 平台模板一键派生 + 弹窗内 Alert 报错规范
 * 复用宿主 apiGet/apiPost/apiPut/apiDelete 客户端，享统一 Token 自动续签与错误映射
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { apiGet, apiPost, apiPut, apiDelete, useTranslation } from '@stm/admin-ui';
import type { DictType, DictItem, DictTemplateMeta } from '../server/dict.entities.js';

const DICT_COLOR_OPTIONS = [
  { value: 'default', label: '默认灰', dot: 'bg-gray-400', badge: 'bg-gray-50 text-gray-700 border-gray-200' },
  { value: 'green', label: '成功绿', dot: 'bg-emerald-500', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  { value: 'blue', label: '业务蓝', dot: 'bg-sky-500', badge: 'bg-sky-50 text-sky-700 border-sky-200' },
  { value: 'yellow', label: '警告黄', dot: 'bg-amber-500', badge: 'bg-amber-50 text-amber-700 border-amber-200' },
  { value: 'red', label: '危险红', dot: 'bg-rose-500', badge: 'bg-rose-50 text-rose-700 border-rose-200' },
  { value: 'purple', label: '特殊紫', dot: 'bg-purple-500', badge: 'bg-purple-50 text-purple-700 border-purple-200' },
];

export const getDictColorMeta = (color?: string | null) => {
  const c = (color || 'default').toLowerCase();
  if (c === 'success') return DICT_COLOR_OPTIONS[1];
  if (c === 'primary') return DICT_COLOR_OPTIONS[2];
  if (c === 'warning') return DICT_COLOR_OPTIONS[3];
  if (c === 'danger') return DICT_COLOR_OPTIONS[4];
  return DICT_COLOR_OPTIONS.find((opt) => opt.value === c) || DICT_COLOR_OPTIONS[0];
};

export const DictManagePage: React.FC = () => {
  const { t } = useTranslation();

  const getColorLabel = useCallback(
    (value: string, fallback: string) => {
      switch (value) {
        case 'green':
          return t('ui:dictPlugin.colorGreen', '成功绿');
        case 'blue':
          return t('ui:dictPlugin.colorBlue', '业务蓝');
        case 'yellow':
          return t('ui:dictPlugin.colorYellow', '警告黄');
        case 'red':
          return t('ui:dictPlugin.colorRed', '危险红');
        case 'purple':
          return t('ui:dictPlugin.colorPurple', '特殊紫');
        default:
          return t('ui:dictPlugin.colorDefault', fallback);
      }
    },
    [t],
  );

  const [types, setTypes] = useState<DictType[]>([]);
  const [selectedTypeId, setSelectedTypeId] = useState<string | null>(null);
  const selectedTypeIdRef = useRef<string | null>(null);
  selectedTypeIdRef.current = selectedTypeId;
  const [items, setItems] = useState<DictItem[]>([]);
  const [loadingTypes, setLoadingTypes] = useState(false);
  const [loadingItems, setLoadingItems] = useState(false);
  const [keyword, setKeyword] = useState('');

  // 弹窗状态管理
  const [typeModalOpen, setTypeModalOpen] = useState(false);
  const [editingType, setEditingType] = useState<Partial<DictType> | null>(null);
  const [typeModalError, setTypeModalError] = useState<string | null>(null);

  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<Partial<DictItem> | null>(null);
  const [itemModalError, setItemModalError] = useState<string | null>(null);

  const [cloneModalOpen, setCloneModalOpen] = useState(false);
  const [templates, setTemplates] = useState<DictTemplateMeta[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<DictTemplateMeta | null>(null);
  const [cloneModalError, setCloneModalError] = useState<string | null>(null);

  // 页面全局操作错误
  const [pageError, setPageError] = useState<string | null>(null);

  // 请求代数与中止器引用 (防跨分类迟到响应覆盖)
  const itemsReqIdRef = useRef<number>(0);
  const itemsAbortRef = useRef<AbortController | null>(null);

  // 当前选中类型
  const selectedType = types.find((t) => t.id === selectedTypeId) || null;

  // 加载类型列表 (仅依赖 keyword，解除对 selectedType 对象的引用循环)
  const fetchTypes = useCallback(async () => {
    setLoadingTypes(true);
    setPageError(null);
    try {
      const q = keyword ? `?keyword=${encodeURIComponent(keyword)}` : '';
      const data = await apiGet<{ items: DictType[]; total: number } | DictType[]>(`/dict/types${q}`);
      const list: DictType[] = Array.isArray(data) ? data : data.items;
      setTypes(list);

      setSelectedTypeId((prevId) => {
        if (prevId && list.some((t) => t.id === prevId)) {
          return prevId;
        }
        return list[0]?.id || null;
      });
    } catch (e: any) {
      console.error('Failed to fetch dict types', e);
      setPageError(e.message);
    } finally {
      setLoadingTypes(false);
    }
  }, [keyword]);

  // 加载字典项列表 (严格代数屏障 + 主动取消旧请求，防止分类切换后迟到响应混淆)
  const fetchItems = useCallback(async (typeId: string) => {
    itemsAbortRef.current?.abort();
    const abortController = new AbortController();
    itemsAbortRef.current = abortController;

    const currentReqId = ++itemsReqIdRef.current;
    setLoadingItems(true);
    setItems([]); // 立即清空旧条目，防止显示分类 B 却残留 A 的条目

    try {
      const data = await apiGet<DictItem[]>(
        `/dict/types/${encodeURIComponent(typeId)}/items?includeDisabled=true`,
        undefined,
        { signal: abortController.signal },
      );
      // 双重屏障：必须匹配最新请求代数且当前用户仍选在该分类上
      if (currentReqId === itemsReqIdRef.current && selectedTypeIdRef.current === typeId) {
        setItems(Array.isArray(data) ? data : []);
      }
    } catch (e: any) {
      if (e?.name === 'CanceledError' || e?.name === 'AbortError') return;
      console.error('Failed to fetch dict items', e);
      setPageError(e.message);
      setItems([]);
    } finally {
      setLoadingItems(false);
    }
  }, []);

  useEffect(() => {
    fetchTypes();
  }, [fetchTypes]);

  useEffect(() => {
    if (selectedTypeId) {
      fetchItems(selectedTypeId);
    } else {
      itemsAbortRef.current?.abort();
      setItems([]);
    }
    return () => {
      itemsAbortRef.current?.abort();
    };
  }, [selectedTypeId, fetchItems]);

  // 租户类型保存提交 (DTO 显式小驼峰映射)
  const handleSaveType = async (e: React.FormEvent) => {
    e.preventDefault();
    setTypeModalError(null);
    try {
      const isEdit = Boolean(editingType?.id);
      const url = isEdit ? `/dict/types/${editingType!.id}` : '/dict/types';

      const payload = isEdit
        ? {
            name: editingType!.name,
            description: editingType!.description,
            sortOrder: editingType!.sort_order,
            isEnabled: editingType!.is_enabled,
          }
        : {
            code: editingType!.code,
            name: editingType!.name,
            description: editingType!.description,
            sortOrder: editingType!.sort_order,
          };

      if (isEdit) {
        await apiPut(url, payload);
      } else {
        await apiPost(url, payload);
      }

      setTypeModalOpen(false);
      await fetchTypes();

      // 通知前端其他组件刷新字典缓存
      window.dispatchEvent(
        new CustomEvent('rtm:dict:invalidate', { detail: { typeCode: editingType!.code } }),
      );
    } catch (err: any) {
      setTypeModalError(err.message);
    }
  };

  // 删除字典类型
  const handleDeleteType = async (type: DictType) => {
    if (!confirm(t('ui:dictPlugin.confirmDeleteType', '确认删除字典分类 "{{name}}" 及其所有字典项吗？', { name: type.name }))) return;
    try {
      await apiDelete(`/dict/types/${type.id}`);
      await fetchTypes();
      window.dispatchEvent(
        new CustomEvent('rtm:dict:invalidate', { detail: { typeCode: type.code } }),
      );
    } catch (err: any) {
      alert(t('ui:dictPlugin.deleteTypeFailed', '删除失败: {{message}}', { message: err.message }));
    }
  };

  // 字典项保存提交 (DTO 显式小驼峰映射，含 isEnabled 贯通)
  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setItemModalError(null);
    const targetType = selectedType!;

    try {
      const isEdit = Boolean(editingItem?.id);
      const url = isEdit ? `/dict/items/${editingItem!.id}` : '/dict/items';

      const payload = {
        dictTypeId: targetType.id,
        label: editingItem!.label,
        value: editingItem!.value,
        color: editingItem!.color,
        icon: editingItem!.icon,
        extra: editingItem!.extra,
        sortOrder: editingItem!.sort_order,
        isDefault: editingItem!.is_default,
        isEnabled: editingItem!.is_enabled,
      };

      const targetTypeId = targetType.id;
      if (isEdit) {
        await apiPut(url, payload);
      } else {
        await apiPost(url, payload);
      }

      setItemModalOpen(false);
      await fetchItems(targetTypeId);

      // 通知前端其他组件刷新字典缓存
      window.dispatchEvent(
        new CustomEvent('rtm:dict:invalidate', { detail: { typeCode: targetType.code } }),
      );
    } catch (err: any) {
      setItemModalError(err.message);
    }
  };

  // 删除字典项
  const handleDeleteItem = async (item: DictItem) => {
    const targetTypeId = selectedType!.id;
    if (!confirm(t('ui:dictPlugin.confirmDeleteItem', '确认删除字典项 "{{label}}" 吗？', { label: item.label }))) return;
    try {
      await apiDelete(`/dict/items/${item.id}`);
      await fetchItems(targetTypeId);
      window.dispatchEvent(
        new CustomEvent('rtm:dict:invalidate', { detail: { typeCode: selectedType!.code } }),
      );
    } catch (err: any) {
      alert(t('ui:dictPlugin.deleteItemFailed', '删除字典项失败: {{message}}', { message: err.message }));
    }
  };

  // 一键从平台模板克隆
  const handleOpenClone = async () => {
    setCloneModalError(null);
    setSelectedTemplate(null);
    try {
      const data = await apiGet<DictTemplateMeta[]>('/dict/templates');
      setTemplates(data);
      setCloneModalOpen(true);
    } catch (err: any) {
      alert(t('ui:dictPlugin.loadTemplatesFailed', '加载平台共享模板失败: {{message}}', { message: err.message }));
    }
  };

  const handleExecuteClone = async () => {
    setCloneModalError(null);
    try {
      await apiPost(`/dict/templates/${selectedTemplate!.id}/clone`);
      setCloneModalOpen(false);
      await fetchTypes();
      window.dispatchEvent(
        new CustomEvent('rtm:dict:invalidate', { detail: { typeCode: selectedTemplate!.code } }),
      );
    } catch (err: any) {
      setCloneModalError(err.message);
    }
  };

  return (
    <div className="dict-manage-page flex h-[calc(100vh-4rem)] bg-gray-50 border-t border-gray-200">
      {/* 顶部全局错误提示 */}
      {pageError && (
        <div className="absolute top-2 right-4 z-40 p-3 bg-red-100 border border-red-300 text-red-800 text-xs rounded shadow">
          {pageError}
        </div>
      )}

      {/* 左侧：字典类型分类列表 */}
      <div className="w-80 border-r border-gray-200 bg-white flex flex-col">
        <div className="p-4 border-b border-gray-200 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-gray-900">{t('ui:dictPlugin.title', '数据字典')}</h2>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleOpenClone}
                className="px-2 py-1 text-xs font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 rounded border border-gray-300"
              >
                {t('ui:dictPlugin.importTemplate', '导入模板')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingType({ code: '', name: '', sort_order: 0, is_enabled: true });
                  setTypeModalError(null);
                  setTypeModalOpen(true);
                }}
                className="px-2 py-1 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded"
              >
                {t('ui:dictPlugin.newTypeBtn', '+ 新建')}
              </button>
            </div>
          </div>
          <input
            type="text"
            placeholder={t('ui:dictPlugin.searchPlaceholder', '搜索字典编码或名称...')}
            className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-blue-500"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-gray-100">
          {loadingTypes ? (
            <div className="p-4 text-center text-sm text-gray-400">{t('ui:dictPlugin.loadingTypes', '加载字典类型中...')}</div>
          ) : types.length === 0 ? (
            <div className="p-4 text-center text-sm text-gray-400">{t('ui:dictPlugin.emptyTypes', '暂无字典类型')}</div>
          ) : (
            types.map((type) => {
              const isSelected = selectedTypeId === type.id;
              return (
                <div
                  key={type.id}
                  onClick={() => setSelectedTypeId(type.id)}
                  className={`p-3 cursor-pointer transition-colors flex items-center justify-between ${
                    isSelected ? 'bg-blue-50 border-l-4 border-blue-600' : 'hover:bg-gray-50'
                  }`}
                >
                  <div className="min-w-0 pr-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-medium text-gray-900 truncate">{type.name}</span>
                      {type.is_builtin && (
                        <span className="px-1.5 py-0.2 text-[10px] font-medium bg-amber-100 text-amber-700 rounded">
                          {t('ui:dictPlugin.builtinBadge', '内置')}
                        </span>
                      )}
                      {!type.is_enabled && (
                        <span className="px-1.5 py-0.2 text-[10px] font-medium bg-gray-100 text-gray-500 rounded">
                          {t('ui:dictPlugin.disabledBadge', '停用')}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-gray-500 truncate">{type.code}</div>
                  </div>
                  {isSelected && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingType(type);
                          setTypeModalError(null);
                          setTypeModalOpen(true);
                        }}
                        className="text-xs text-blue-600 hover:text-blue-800"
                      >
                        {t('ui:dictPlugin.edit', '编辑')}
                      </button>
                      {!type.is_builtin && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteType(type);
                          }}
                          className="text-xs text-red-600 hover:text-red-800 ml-1"
                        >
                          {t('ui:dictPlugin.delete', '删除')}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* 右侧：字典项明细表格 */}
      <div className="flex-1 flex flex-col bg-white overflow-hidden">
        {selectedType ? (
          <>
            <div className="p-4 border-b border-gray-200 flex items-center justify-between bg-gray-50">
              <div>
                <h3 className="text-base font-semibold text-gray-900 flex items-center gap-2">
                  <span>{selectedType.name}</span>
                  <span className="text-xs font-mono text-gray-500 bg-gray-200 px-1.5 py-0.5 rounded">
                    {selectedType.code}
                  </span>
                </h3>
                {selectedType.description && (
                  <p className="text-xs text-gray-500 mt-0.5">{selectedType.description}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingItem({
                    label: '',
                    value: '',
                    color: 'default',
                    is_default: false,
                    is_enabled: true,
                    sort_order: items.length,
                  });
                  setItemModalError(null);
                  setItemModalOpen(true);
                }}
                className="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded"
              >
                {t('ui:dictPlugin.addItemBtn', '+ 添加字典项')}
              </button>
            </div>

            <div className="flex-1 overflow-auto p-4">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-gray-200 text-xs font-semibold text-gray-500 uppercase bg-gray-50">
                    <th className="py-2.5 px-3">{t('ui:dictPlugin.colSort', '排序')}</th>
                    <th className="py-2.5 px-3">{t('ui:dictPlugin.colLabel', '显示标签')}</th>
                    <th className="py-2.5 px-3">{t('ui:dictPlugin.colValue', '键值 (Value)')}</th>
                    <th className="py-2.5 px-3">{t('ui:dictPlugin.colColor', '色彩')}</th>
                    <th className="py-2.5 px-3">{t('ui:dictPlugin.colDefault', '默认项')}</th>
                    <th className="py-2.5 px-3">{t('ui:dictPlugin.colStatus', '状态')}</th>
                    <th className="py-2.5 px-3 text-right">{t('ui:dictPlugin.colActions', '操作')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {loadingItems ? (
                    <tr>
                      <td colSpan={7} className="text-center py-6 text-gray-400">
                        {t('ui:dictPlugin.loadingItems', '加载条目中...')}
                      </td>
                    </tr>
                  ) : items.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="text-center py-6 text-gray-400">
                        {t('ui:dictPlugin.emptyItems', '暂无数据项')}
                      </td>
                    </tr>
                  ) : (
                    items.map((item) => (
                      <tr key={item.id} className="hover:bg-gray-50">
                        <td className="py-2.5 px-3 text-gray-400 font-mono text-xs">{item.sort_order}</td>
                        <td className="py-2.5 px-3 font-medium text-gray-900">{item.label}</td>
                        <td className="py-2.5 px-3 font-mono text-xs text-gray-600">{item.value}</td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-medium border ${
                              getDictColorMeta(item.color).badge
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                getDictColorMeta(item.color).dot
                              }`}
                            />
                            {getColorLabel(getDictColorMeta(item.color).value, getDictColorMeta(item.color).label)}
                          </span>
                        </td>
                        <td className="py-2.5 px-3">
                          {item.is_default && (
                            <span className="px-1.5 py-0.5 text-xs font-medium bg-emerald-100 text-emerald-800 rounded">
                              {t('ui:dictPlugin.defaultBadge', '默认')}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          {item.is_enabled ? (
                            <span className="text-xs text-emerald-600 font-medium">{t('ui:dictPlugin.enabledStatus', '启用')}</span>
                          ) : (
                            <span className="text-xs text-gray-400">{t('ui:dictPlugin.disabledStatus', '禁用')}</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingItem(item);
                              setItemModalError(null);
                              setItemModalOpen(true);
                            }}
                            className="text-xs text-blue-600 hover:text-blue-800 mr-2"
                          >
                            {t('ui:dictPlugin.edit', '编辑')}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteItem(item)}
                            className="text-xs text-red-600 hover:text-red-800"
                          >
                            {t('ui:dictPlugin.delete', '删除')}
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center text-sm text-gray-400">
            {t('ui:dictPlugin.selectTypeHint', '请从左侧选择一个字典分类')}
          </div>
        )}
      </div>

      {/* 弹窗一：新建/编辑字典类型 (带弹窗内 Alert 报错) */}
      {typeModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-md p-6">
            <h3 className="text-base font-semibold text-gray-900 mb-4">
              {editingType?.id ? t('ui:dictPlugin.editTypeTitle', '编辑字典类型') : t('ui:dictPlugin.createTypeTitle', '新建字典类型')}
            </h3>

            {/* 弹窗内部 Alert 警示条 (铁律规范) */}
            {typeModalError && (
              <div
                role="alert"
                data-testid="type-modal-alert"
                className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded flex items-center gap-2"
              >
                <span className="font-bold">{t('ui:dictPlugin.errorPrefix', '错误：')}</span>
                <span>{typeModalError}</span>
              </div>
            )}

            <form onSubmit={handleSaveType} className="flex flex-col gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">{t('ui:dictPlugin.typeCodeLabel', '字典编码 (不可变)')}</label>
                <input
                  type="text"
                  required
                  disabled={Boolean(editingType?.id)}
                  value={editingType?.code || ''}
                  onChange={(e) => setEditingType({ ...editingType, code: e.target.value })}
                  placeholder={t('ui:dictPlugin.typeCodePlaceholder', '如 user_status')}
                  className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded disabled:bg-gray-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">{t('ui:dictPlugin.typeNameLabel', '字典名称')}</label>
                <input
                  type="text"
                  required
                  value={editingType?.name || ''}
                  onChange={(e) => setEditingType({ ...editingType, name: e.target.value })}
                  placeholder={t('ui:dictPlugin.typeNamePlaceholder', '如 用户状态')}
                  className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">{t('ui:dictPlugin.typeDescLabel', '业务说明')}</label>
                <textarea
                  rows={2}
                  value={editingType?.description || ''}
                  onChange={(e) => setEditingType({ ...editingType, description: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded"
                />
              </div>

              <div className="flex justify-end gap-2 mt-2">
                <button
                  type="button"
                  onClick={() => setTypeModalOpen(false)}
                  className="px-3 py-1.5 text-xs text-gray-600 bg-gray-100 hover:bg-gray-200 rounded"
                >
                  {t('ui:dictPlugin.cancel', '取消')}
                </button>
                <button
                  type="submit"
                  className="px-3 py-1.5 text-xs text-white bg-blue-600 hover:bg-blue-700 rounded font-medium"
                >
                  {t('ui:dictPlugin.saveTypeBtn', '确定保存')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 弹窗二：新建/编辑字典项 (带弹窗内 Alert 报错) */}
      {itemModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-lg p-6 sm:p-7">
            <h3 className="text-base font-semibold text-gray-900 mb-4">
              {editingItem?.id ? t('ui:dictPlugin.editItemTitle', '编辑字典项') : t('ui:dictPlugin.createItemTitle', '添加字典项')}
            </h3>

            {itemModalError && (
              <div
                role="alert"
                data-testid="item-modal-alert"
                className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded flex items-center gap-2"
              >
                <span className="font-bold">{t('ui:dictPlugin.errorPrefix', '错误：')}</span>
                <span>{itemModalError}</span>
              </div>
            )}

            <form onSubmit={handleSaveItem} className="flex flex-col gap-4">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">{t('ui:dictPlugin.colLabel', '显示标签')}</label>
                <input
                  type="text"
                  required
                  value={editingItem?.label || ''}
                  onChange={(e) => setEditingItem({ ...editingItem, label: e.target.value })}
                  placeholder={t('ui:dictPlugin.itemLabelPlaceholder', '如 启用')}
                  className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">{t('ui:dictPlugin.itemValueLabel', '字典键值 (Value)')}</label>
                <input
                  type="text"
                  required
                  value={editingItem?.value || ''}
                  onChange={(e) => setEditingItem({ ...editingItem, value: e.target.value })}
                  placeholder={t('ui:dictPlugin.itemValuePlaceholder', '如 active')}
                  className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              {/* 色彩标识：可视化色块手选 + 实时效果预览 */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="block text-xs font-medium text-gray-700">{t('ui:dictPlugin.colorBadgeLabel', '色彩标识 (Badge 样式)')}</label>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-gray-400">{t('ui:dictPlugin.livePreview', '实时预览效果:')}</span>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded text-xs font-medium border transition-colors ${
                        getDictColorMeta(editingItem?.color).badge
                      }`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${getDictColorMeta(editingItem?.color).dot}`} />
                      {editingItem?.label || t('ui:dictPlugin.badgePreviewPlaceholder', '徽标预览')}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-6 gap-2">
                  {DICT_COLOR_OPTIONS.map((opt) => {
                    const isSelected = editingItem?.color?.toLowerCase() === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setEditingItem({ ...editingItem, color: opt.value })}
                        className={`flex flex-col items-center gap-1.5 py-2 px-1 rounded-md border text-center transition-all cursor-pointer ${
                          isSelected
                            ? 'border-blue-600 ring-2 ring-blue-500/20 bg-blue-50/50 shadow-xs'
                            : 'border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                        }`}
                      >
                        <span className={`w-3.5 h-3.5 rounded-full ${opt.dot} shadow-xs`} />
                        <span className={`text-[11px] leading-tight ${isSelected ? 'font-semibold text-blue-700' : 'text-gray-600'}`}>
                          {getColorLabel(opt.value, opt.label)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 排序序号与状态控制 */}
              <div className="grid grid-cols-2 gap-4 items-center pt-1 border-t border-gray-100">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">{t('ui:dictPlugin.sortOrderLabel', '排序序号')}</label>
                  <input
                    type="number"
                    value={editingItem?.sort_order}
                    onChange={(e) => setEditingItem({ ...editingItem, sort_order: parseInt(e.target.value, 10) || 0 })}
                    placeholder="0"
                    className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                </div>
                <div className="flex flex-col gap-2 pt-4">
                  <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={Boolean(editingItem?.is_default)}
                      onChange={(e) => setEditingItem({ ...editingItem, is_default: e.target.checked })}
                      className="rounded text-blue-600 focus:ring-blue-500"
                    />
                    {t('ui:dictPlugin.isDefaultLabel', '设为默认选项')}
                  </label>
                  <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={Boolean(editingItem?.is_enabled)}
                      onChange={(e) => setEditingItem({ ...editingItem, is_enabled: e.target.checked })}
                      className="rounded text-blue-600 focus:ring-blue-500"
                    />
                    {t('ui:dictPlugin.isEnabledLabel', '启用该条目')}
                  </label>
                </div>
              </div>

              <div className="flex justify-end gap-2 mt-4 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setItemModalOpen(false)}
                  className="px-3 py-1.5 text-xs text-gray-600 bg-gray-100 hover:bg-gray-200 rounded font-medium cursor-pointer"
                >
                  {t('ui:dictPlugin.cancel', '取消')}
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 text-xs text-white bg-blue-600 hover:bg-blue-700 rounded font-medium shadow-xs cursor-pointer"
                >
                  {t('ui:dictPlugin.saveItemBtn', '保存条目')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 弹窗三：从平台共享模板导入派生 (带弹窗内 Alert 报错) */}
      {cloneModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-lg p-6">
            <h3 className="text-base font-semibold text-gray-900 mb-3">{t('ui:dictPlugin.cloneModalTitle', '从平台共享模板派生私有字典')}</h3>
            <p className="text-xs text-gray-500 mb-4">
              {t('ui:dictPlugin.cloneModalDesc', '选择平台预设标准字典后，系统将自动深拷贝该模板及其字典项为本租户私有数据，支持后续独立定制。')}
            </p>

            {cloneModalError && (
              <div
                role="alert"
                data-testid="clone-modal-alert"
                className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 text-sm rounded flex items-center gap-2"
              >
                <span className="font-bold">{t('ui:dictPlugin.errorPrefix', '错误：')}</span>
                <span>{cloneModalError}</span>
              </div>
            )}

            <div className="max-h-60 overflow-y-auto divide-y divide-gray-100 border border-gray-200 rounded mb-4">
              {templates.length === 0 ? (
                <div className="p-4 text-center text-sm text-gray-400">{t('ui:dictPlugin.emptyTemplates', '暂无可用平台模板')}</div>
              ) : (
                templates.map((tpl) => (
                  <div
                    key={tpl.id}
                    onClick={() => setSelectedTemplate(tpl)}
                    className={`p-3 cursor-pointer flex items-center justify-between ${
                      selectedTemplate?.id === tpl.id ? 'bg-blue-50 border-l-4 border-blue-600' : 'hover:bg-gray-50'
                    }`}
                  >
                    <div>
                      <div className="text-sm font-medium text-gray-900">{tpl.name}</div>
                      <div className="text-xs text-gray-500">{tpl.code}</div>
                    </div>
                    <span className="text-xs text-gray-400 bg-gray-100 px-2 py-0.5 rounded">
                      {t('ui:dictPlugin.templateItemCount', '{{count}} 个条目', { count: tpl.item_count })}
                    </span>
                  </div>
                ))
              )}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCloneModalOpen(false)}
                className="px-3 py-1.5 text-xs text-gray-600 bg-gray-100 hover:bg-gray-200 rounded"
              >
                {t('ui:dictPlugin.cancel', '取消')}
              </button>
              <button
                type="button"
                disabled={!selectedTemplate}
                onClick={handleExecuteClone}
                className="px-3 py-1.5 text-xs text-white bg-blue-600 hover:bg-blue-700 rounded font-medium disabled:bg-gray-300"
              >
                {t('ui:dictPlugin.confirmCloneBtn', '确定派生导入')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
