import React, { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { ListPage } from '../../../components/page/ListPage.js';
import { type DataTableColumn } from '../../../components/table/DataTable.js';
import { Button } from '../../../components/ui/button.js';
import { Badge } from '../../../components/ui/badge.js';
import { RoleEditDialog } from './RoleEditDialog.js';
import { RolePermissionSheet } from './RolePermissionSheet.js';
import { apiGet, apiDelete } from '../../../http/client.js';
import { useAuthStore } from '../../../stores/auth.store.js';
import { useLocalName } from '../../../lib/local-name.js';
import { Shield, ShieldAlert, KeyRound, Edit, Trash2, Plus } from 'lucide-react';

export interface RoleRecord {
  id: string;
  code: string;
  name: string;
  description?: string;
  dataScope?: string;
  isSuperAdmin: boolean;
  isSystem: boolean;
  status: string;
  createdAt: string;
}

const DATA_SCOPE_LABEL_CONFIG: Record<string, { key: string; fallback: string }> = {
  all: { key: 'ui:rolesMgmt.scopeAll', fallback: '全租户数据' },
  dept_and_sub: { key: 'ui:rolesMgmt.scopeDeptAndSub', fallback: '本部门及子部门' },
  dept_child: { key: 'ui:rolesMgmt.scopeDeptAndSub', fallback: '本部门及子部门' },
  dept: { key: 'ui:rolesMgmt.scopeDept', fallback: '本部门数据' },
  self: { key: 'ui:rolesMgmt.scopeSelf', fallback: '仅本人数据' },
  custom: { key: 'ui:rolesMgmt.scopeCustom', fallback: '自定义范围' },
};

export function RolesListPage() {
  const { t } = useTranslation();
  const ln = useLocalName();
  const maintenanceReadOnly = useAuthStore(s => Boolean(s.currentTenant && s.isPlatformOperator && !s.member && !s.sudoActive));
  const [data, setData] = useState<RoleRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [filters, setFilters] = useState<Record<string, any>>({});
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);

  const [editOpen, setEditOpen] = useState(false);
  const [permOpen, setPermOpen] = useState(false);
  const [currentRole, setCurrentRole] = useState<RoleRecord | null>(null);

  const fetchRoles = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGet<RoleRecord[]>('/roles');
      if (Array.isArray(res)) {
        let list = res;
        if (filters.keyword && filters.keyword.trim()) {
          const kw = filters.keyword.trim().toLowerCase();
          list = list.filter(
            (r) =>
              r.name.toLowerCase().includes(kw) ||
              r.code.toLowerCase().includes(kw) ||
              (r.description && r.description.toLowerCase().includes(kw)),
          );
        }
        setData(list);
      }
    } catch {
      // Catch errors
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    fetchRoles();
  }, [fetchRoles]);

  const handleDelete = async (role: RoleRecord) => {
    if (!window.confirm(t('ui:rolesMgmt.confirmDelete', { name: role.name, defaultValue: `确定要删除角色「${role.name}」吗？` }))) return;
    try {
      await apiDelete(`/roles/${role.id}`);
      await useAuthStore.getState().refreshPermissions();
      fetchRoles();
    } catch {
      // Handled
    }
  };

  const columns: DataTableColumn<RoleRecord>[] = [
    {
      id: 'name',
      header: t('ui:rolesMgmt.colName', '角色名称'),
      cell: ({ row }) => (
        <div className="flex items-center gap-2 font-medium">
          <span>{ln(row)}</span>
          {row.isSuperAdmin && (
            <Badge variant="outline" className="text-[10px] px-1 border-primary/30 text-primary bg-primary/10">
              <Shield className="h-3 w-3 mr-0.5" /> {t('ui:rolesMgmt.superAdminBadge', '超级管理员')}
            </Badge>
          )}
          {row.isSystem && !row.isSuperAdmin && (
            <Badge variant="secondary" className="text-[10px] px-1">
              {t('ui:rolesMgmt.systemBuiltInBadge', '系统内置')}
            </Badge>
          )}
        </div>
      ),
    },
    {
      id: 'code',
      header: t('ui:rolesMgmt.colCode', '角色编码'),
      cell: ({ row }) => (
        <code className="text-xs bg-muted px-1.5 py-0.5 rounded text-foreground font-mono">
          {row.code}
        </code>
      ),
    },
    {
      id: 'dataScope',
      header: t('ui:rolesMgmt.colDataScope', '数据范围'),
      cell: ({ row }) => {
        const scope = row.isSuperAdmin ? 'all' : (row.dataScope || 'all');
        const cfg = DATA_SCOPE_LABEL_CONFIG[scope];
        return (
          <Badge variant="outline" className="text-[11px] font-normal">
            {cfg ? t(cfg.key, cfg.fallback) : scope}
          </Badge>
        );
      },
    },
    {
      id: 'description',
      header: t('ui:rolesMgmt.colDescription', '描述说明'),
      cell: ({ row }) => <span className="text-muted-foreground text-xs">{row.description || '-'}</span>,
    },
    {
      id: 'createdAt',
      header: t('ui:rolesMgmt.colCreatedAt', '创建时间'),
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">
          {row.createdAt ? new Date(row.createdAt).toLocaleDateString() : '-'}
        </span>
      ),
    },
    {
      id: 'actions',
      header: t('ui:rolesMgmt.colActions', '操作'),
      align: 'right',
      cell: ({ row }) => {
        if (maintenanceReadOnly) return null;
        const isProtected = row.isSuperAdmin || row.isSystem;
        return (
          <div className="flex items-center justify-end gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-8 px-2 text-xs"
              onClick={() => {
                setCurrentRole(row);
                setPermOpen(true);
              }}
            >
              <KeyRound className="h-3.5 w-3.5 mr-1" />
              {t('ui:rolesMgmt.actionConfigPerm', '配置权限')}
            </Button>

            {/* 内置超管与系统角色防删防篡改铁律 */}
            <Button
              variant="ghost"
              size="sm"
              disabled={isProtected}
              title={isProtected ? t('ui:rolesMgmt.systemRoleEditDisabledTooltip', '系统内置角色不可编辑') : undefined}
              className="h-8 px-2 text-xs"
              onClick={() => {
                setCurrentRole(row);
                setEditOpen(true);
              }}
            >
              <Edit className="h-3.5 w-3.5 mr-1" />
              {t('ui:rolesMgmt.actionEdit', '编辑')}
            </Button>

            <Button
              variant="ghost"
              size="sm"
              disabled={isProtected}
              title={isProtected ? t('ui:rolesMgmt.systemRoleDeleteDisabledTooltip', '系统内置角色不可删除') : undefined}
              className="h-8 px-2 text-xs text-destructive hover:text-destructive"
              onClick={() => handleDelete(row)}
            >
              <Trash2 className="h-3.5 w-3.5 mr-1" />
              {t('ui:rolesMgmt.actionDelete', '删除')}
            </Button>
          </div>
        );
      },
    },
  ];

  return (
    <>
      <ListPage
        pageId="system-roles"
        title={t('ui:rolesMgmt.pageTitle', '角色与权限')}
        description={t('ui:rolesMgmt.pageDesc', '定义组织功能角色、数据范围策略与微内核权限分配。')}
        headerActions={maintenanceReadOnly ? null : (
          <Button
            size="sm"
            onClick={() => {
              setCurrentRole(null);
              setEditOpen(true);
            }}
            className="gap-1.5"
          >
            <Plus className="h-4 w-4" />
            <span>{t('ui:rolesMgmt.createRole', '新建角色')}</span>
          </Button>
        )}
        onFilterChange={setFilters}
        columns={columns}
        data={data}
        loading={loading}
        total={data.length}
        page={1}
        pageSize={50}
        selectedKeys={selectedKeys}
        onSelectChange={(keys) => setSelectedKeys(keys as string[])}
      />

      <RoleEditDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        role={currentRole}
        onSuccess={fetchRoles}
      />

      <RolePermissionSheet
        open={permOpen}
        onOpenChange={setPermOpen}
        role={currentRole}
        onSuccess={fetchRoles}
      />
    </>
  );
}
