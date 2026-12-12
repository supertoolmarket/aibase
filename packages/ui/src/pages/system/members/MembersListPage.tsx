import React, { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ListPage } from '../../../components/page/ListPage.js';
import { type DataTableColumn } from '../../../components/table/DataTable.js';
import { Button } from '../../../components/ui/button.js';
import { Badge } from '../../../components/ui/badge.js';
import { CreateMemberDialog } from './CreateMemberDialog.js';
import { EditMemberDialog } from './EditMemberDialog.js';
import { MemberDetailSheet } from './MemberDetailSheet.js';
import { apiGet, apiPost, apiPut, apiDelete } from '../../../http/client.js';
import { useFieldPermission } from '../../../hooks/use-field-permission.js';
import { useAuthStore } from '../../../stores/auth.store.js';
import { ResetPasswordResultDialog } from '../../../components/common/ResetPasswordResultDialog.js';
import { UserPlus, Shield, Eye, Pencil, Ban, CheckCircle, Trash2, KeyRound } from 'lucide-react';

export interface MemberRecord {
  id: string;
  accountId: string;
  name: string;
  identifier: string;
  username?: string;
  email?: string;
  phone?: string;
  status: 'active' | 'pending' | 'disabled';
  roles: Array<{ id: string; code: string; name: string; isSuperAdmin?: boolean }>;
  isSuperAdmin: boolean;
  isPlatformOperator?: boolean;
  createdAt: string;
}

export function MembersListPage() {
  const { t } = useTranslation();
  const currentAuthMember = useAuthStore((s) => s.member);
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const isPlatformOperator = useAuthStore(s => s.isPlatformOperator);
  const sudoActive = useAuthStore(s => s.sudoActive);
  const isSingleTenant = useAuthStore((s) => s.deploymentMode) === 'singleTenant';
  const maintenanceReadOnly = Boolean(currentTenant && isPlatformOperator && !currentAuthMember && !sudoActive);
  const [data, setData] = useState<MemberRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [filters, setFilters] = useState<Record<string, any>>({});
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);

  const [createOpen, setCreateOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editMemberId, setEditMemberId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [currentMember, setCurrentMember] = useState<MemberRecord | null>(null);
  const [availableRoles, setAvailableRoles] = useState<any[]>([]);
  const [resetTarget, setResetTarget] = useState<MemberRecord | null>(null);

  const nameMode = useFieldPermission('field:member:name');
  const identifierMode = useFieldPermission('field:member:identifier');
  const statusMode = useFieldPermission('field:member:status');

  const handleOpenEdit = (record: MemberRecord) => {
    setEditMemberId(record.id);
    setEditOpen(true);
  };

  const fetchMembers = useCallback(async () => {
    setLoading(true);
    try {
      const queryParams = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        ...(filters.keyword ? { keyword: filters.keyword } : {}),
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.roleId ? { roleId: filters.roleId } : {}),
      });
      const res = await apiGet<{ items: MemberRecord[]; total: number }>(
        `/members?${queryParams.toString()}`,
      );
      if (res) {
        setData(res.items || []);
        setTotal(res.total || 0);
      }
    } catch {
      // Catch errors silently
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, filters]);

  const fetchRoles = useCallback(async () => {
    try {
      const res = await apiGet<any[]>('/roles');
      if (Array.isArray(res)) {
        setAvailableRoles(res);
      }
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    fetchMembers();
  }, [fetchMembers]);

  useEffect(() => {
    fetchRoles();
  }, [fetchRoles]);

  const handleToggleStatus = async (record: MemberRecord) => {
    const nextStatus = record.status === 'active' ? 'disabled' : 'active';
    try {
      await apiPut(`/members/${record.id}/status`, { status: nextStatus });
      toast.success(
        nextStatus === 'disabled'
          ? t('ui:membersMgmt.disableSuccess', { name: record.name, defaultValue: `已停用成员「${record.name}」` })
          : t('ui:membersMgmt.enableSuccess', { name: record.name, defaultValue: `已启用成员「${record.name}」` }),
      );
      fetchMembers();
    } catch (err: any) {
      toast.error(err?.message || t('ui:membersMgmt.toggleStatusFailed', '更新成员状态失败'));
    }
  };

  const handleDelete = async (record: MemberRecord) => {
    if (!window.confirm(t('ui:membersMgmt.confirmRemove', { name: record.name, defaultValue: `确定要移除成员「${record.name}」吗？` }))) return;
    try {
      await apiDelete(`/members/${record.id}`);
      toast.success(t('ui:membersMgmt.removeSuccess', { name: record.name, defaultValue: `已移除成员「${record.name}」` }));
      fetchMembers();
    } catch (err: any) {
      toast.error(err?.message || t('ui:membersMgmt.removeFailed', '移除成员失败'));
    }
  };

  const columns: DataTableColumn<MemberRecord>[] = [
    ...(nameMode !== 'hidden'
      ? [
          {
            id: 'name',
            header: t('ui:membersMgmt.colName', '成员姓名'),
            width: 140,
            cell: ({ row }: { row: MemberRecord }) => (
              <div className="flex items-center gap-1.5 font-medium whitespace-nowrap">
                <span>{row.name}</span>
                {row.isSuperAdmin && (
                  <Badge variant="outline" className="text-[10px] px-1 border-primary/30 text-primary bg-primary/10 shrink-0">
                    <Shield className="h-3 w-3 mr-0.5" /> {t('ui:membersMgmt.superAdminBadge', '超管')}
                  </Badge>
                )}
              </div>
            ),
          },
        ]
      : []),
    ...(identifierMode !== 'hidden'
      ? [
          {
            id: 'username',
            header: t('ui:membersMgmt.colUsername', '用户名'),
            width: 120,
            cell: ({ row }: { row: MemberRecord }) => (
              <span className="text-muted-foreground font-mono whitespace-nowrap">{row.username || '-'}</span>
            ),
          },
          {
            id: 'phone',
            header: t('ui:membersMgmt.colPhone', '手机号'),
            width: 130,
            cell: ({ row }: { row: MemberRecord }) => (
              <span className="text-muted-foreground font-mono whitespace-nowrap">{row.phone || '-'}</span>
            ),
          },
          {
            id: 'email',
            header: t('ui:membersMgmt.colEmail', '邮箱'),
            width: 180,
            cell: ({ row }: { row: MemberRecord }) => (
              <span className="text-muted-foreground font-mono whitespace-nowrap">{row.email || '-'}</span>
            ),
          },
        ]
      : []),
    {
      id: 'roles',
      header: t('ui:membersMgmt.colRoles', '所属角色'),
      width: 130,
      cell: ({ row }) => (
        <div className="flex items-center gap-1 whitespace-nowrap">
          {row.roles?.length > 0 ? (
            row.roles.map((r: any) => (
              <Badge key={r.id} variant="secondary" className="text-xs whitespace-nowrap">
                {r.name}
              </Badge>
            ))
          ) : (
            <span className="text-xs text-muted-foreground">{t('ui:membersMgmt.unassigned', '未分配')}</span>
          )}
        </div>
      ),
    },
    ...(statusMode !== 'hidden'
      ? [
          {
            id: 'status',
            header: t('ui:membersMgmt.colStatus', '状态'),
            width: 80,
            cell: ({ row }: { row: MemberRecord }) => {
              if (row.status === 'active') {
                return (
                  <Badge variant="outline" className="text-xs border-green-500/30 text-green-600 bg-green-500/10 whitespace-nowrap">
                    {t('ui:membersMgmt.statusActive', '正常')}
                  </Badge>
                );
              }
              if (row.status === 'pending') {
                return (
                  <Badge variant="outline" className="text-xs border-amber-500/30 text-amber-600 bg-amber-500/10 whitespace-nowrap">
                    {t('ui:membersMgmt.statusPending', '待确认')}
                  </Badge>
                );
              }
              return (
                <Badge variant="outline" className="text-xs border-muted text-muted-foreground bg-muted/40 whitespace-nowrap">
                  {t('ui:membersMgmt.statusDisabled', '已禁用')}
                </Badge>
              );
            },
          },
        ]
      : []),
    {
      id: 'createdAt',
      header: t('ui:membersMgmt.colCreatedAt', '加入时间'),
      width: 110,
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground whitespace-nowrap">
          {row.createdAt ? new Date(row.createdAt).toLocaleDateString() : '-'}
        </span>
      ),
    },
    {
      id: 'actions',
      header: t('ui:membersMgmt.colActions', '操作'),
      align: 'right',
      width: 250,
      cell: ({ row }) => {
        const isCurrentLoginMember = Boolean(currentAuthMember?.id && row.id === currentAuthMember.id);
        const isSystemTenant = Boolean(
          currentTenant && (currentTenant.slug === 'platform' || (currentTenant as any).isSystem === true),
        );
        const activeSuperAdminCount = data.filter((m) => m.isSuperAdmin && m.status === 'active').length;
        const isLastActiveSuper = Boolean(row.isSuperAdmin && row.status === 'active' && activeSuperAdminCount <= 1);
        const isProtectedSuper = Boolean(isLastActiveSuper || (isSystemTenant && row.isPlatformOperator));
        const disableAction = isProtectedSuper || isCurrentLoginMember;
        const actionTooltip = isProtectedSuper
          ? t('ui:membersMgmt.superAdminProtectedTooltip', '系统内置超级管理员不可停用或移除')
          : isCurrentLoginMember
            ? t('ui:membersMgmt.cannotOperateSelfTooltip', '当前登录成员不可停用或移除自己')
            : undefined;

        return (
        <div className="flex items-center justify-end gap-1 whitespace-nowrap">
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-xs"
            onClick={() => {
              setCurrentMember(row);
              setDetailOpen(true);
            }}
          >
            <Eye className="h-3.5 w-3.5 mr-1" />
            {t('ui:membersMgmt.actionDetail', '详情')}
          </Button>

          {!maintenanceReadOnly && <>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-xs text-primary hover:text-primary"
            onClick={() => handleOpenEdit(row)}
          >
            <Pencil className="h-3.5 w-3.5 mr-1" />
            {t('ui:membersMgmt.actionEdit', '编辑')}
          </Button>

          {isSingleTenant && (
            <Button
              variant="ghost"
              size="sm"
              disabled={isCurrentLoginMember}
              className="h-8 px-2 text-xs"
              onClick={() => setResetTarget(row)}
            >
              <KeyRound className="h-3.5 w-3.5 mr-1" />
              {t('ui:membersMgmt.actionResetPassword', '重置密码')}
            </Button>
          )}

          {/* 系统铁律：内置超级管理员与当前登录成员禁止停用或移除，操作列置灰 */}
          <Button
            variant="ghost"
            size="sm"
            disabled={disableAction}
            title={actionTooltip}
            className={`h-8 px-2 text-xs ${row.status === 'active' ? 'text-amber-600 hover:text-amber-700' : 'text-green-600 hover:text-green-700'}`}
            onClick={() => handleToggleStatus(row)}
          >
            {row.status === 'active' ? (
              <>
                <Ban className="h-3.5 w-3.5 mr-1" />
                {t('ui:membersMgmt.actionDisable', '停用')}
              </>
            ) : (
              <>
                <CheckCircle className="h-3.5 w-3.5 mr-1" />
                {t('ui:membersMgmt.actionEnable', '启用')}
              </>
            )}
          </Button>

          <Button
            variant="ghost"
            size="sm"
            disabled={disableAction}
            title={actionTooltip}
            className="h-8 px-2 text-xs text-destructive hover:text-destructive"
            onClick={() => handleDelete(row)}
          >
            <Trash2 className="h-3.5 w-3.5 mr-1" />
            {t('ui:membersMgmt.actionRemove', '移除')}
          </Button>
          </>}
        </div>
        );
      },
    },
  ];

  const filterFields = [
    {
      id: 'status',
      label: t('ui:membersMgmt.filterStatus', '状态'),
      options: [
        { label: t('ui:membersMgmt.filterAllStatus', '全部状态'), value: '' },
        { label: t('ui:membersMgmt.statusActive', '正常'), value: 'active' },
        { label: t('ui:membersMgmt.statusPending', '待确认'), value: 'pending' },
        { label: t('ui:membersMgmt.statusDisabled', '已禁用'), value: 'disabled' },
      ],
    },
    {
      id: 'roleId',
      label: t('ui:membersMgmt.filterRole', '所属角色'),
      options: [
        { label: t('ui:membersMgmt.filterAllRoles', '全部角色'), value: '' },
        ...availableRoles.map((r) => ({ label: r.name, value: r.id })),
      ],
    },
  ];

  return (
    <>
      <ListPage
        pageId="system-members"
        title={t('ui:membersMgmt.pageTitle', '成员管理')}
        description={t('ui:membersMgmt.pageDesc', '管理企业租户成员、账号关联、入职邀请与部门分配。')}
        headerActions={maintenanceReadOnly ? null : (
          <Button size="sm" onClick={() => setCreateOpen(true)} className="gap-1.5">
            <UserPlus className="h-4 w-4" />
            <span>{t('ui:membersMgmt.addMember', '添加成员')}</span>
          </Button>
        )}
        filterFields={filterFields}
        onFilterChange={(newFilters) => {
          setFilters(newFilters);
          setPage(1);
        }}
        columns={columns}
        data={data}
        loading={loading}
        total={total}
        page={page}
        pageSize={pageSize}
        onPageChange={setPage}
        selectedKeys={selectedKeys}
        onSelectChange={(keys) => setSelectedKeys(keys as string[])}
      />

      <CreateMemberDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onSuccess={fetchMembers}
        availableRoles={availableRoles}
      />

      <EditMemberDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        onSuccess={fetchMembers}
        memberId={editMemberId}
        availableRoles={availableRoles}
      />

      <MemberDetailSheet
        open={detailOpen}
        onOpenChange={setDetailOpen}
        member={currentMember}
        onEdit={maintenanceReadOnly ? undefined : (m) => handleOpenEdit(m)}
      />

      {isSingleTenant && (
        <ResetPasswordResultDialog
          open={Boolean(resetTarget)}
          onOpenChange={(open) => {
            if (!open) setResetTarget(null);
          }}
          targetLabel={resetTarget?.name || resetTarget?.identifier || ''}
          onConfirm={() => apiPost<{ temporaryPassword: string }>(`/members/${resetTarget!.id}/reset-password`, {})}
        />
      )}
    </>
  );
}
