import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ListPage,
  type DataTableColumn,
  FilterBar,
  Button,
  Input,
  Label,
  Badge,
  ModalAlert,
  MemberSelect,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  apiGet,
  apiPost,
  apiPut,
  apiDelete,
  cn,
  useTranslation,
} from '@stm/admin-ui';
import {
  Plus,
  Search,
  Users,
  Shield,
  Pencil,
  Trash2,
  UserPlus,
  Check,
  Loader2,
} from 'lucide-react';
import { getErrMsg } from './DeptManagePage.js';

interface UserGroupItem {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  isActive: boolean;
  memberCount: number;
  roleCount: number;
}

interface GroupMemberItem {
  memberId: string;
  name: string;
}

export function UserGroupManagePage() {
  const { t } = useTranslation('ui');
  const [groups, setGroups] = useState<UserGroupItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disabled'>('all');
  const [selectedGroup, setSelectedGroup] = useState<UserGroupItem | null>(null);

  // 分页状态
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // 弹窗状态
  const [editOpen, setEditOpen] = useState(false);
  const [isNew, setIsNew] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [rolesOpen, setRolesOpen] = useState(false);

  // 表单数据 (业务编码先行!)
  const [formData, setFormData] = useState({
    code: '',
    name: '',
    description: '',
    isActive: true,
  });

  // 成员与角色状态
  const [groupMembers, setGroupMembers] = useState<GroupMemberItem[]>([]);
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [addingMember, setAddingMember] = useState(false);

  const [groupRoles, setGroupRoles] = useState<Array<{ roleId: string; roleName: string }>>([]);
  const [allRoles, setAllRoles] = useState<Array<{ id: string; name: string; code?: string }>>([]);
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([]);
  const [roleSearch, setRoleSearch] = useState('');
  const [savingRoles, setSavingRoles] = useState(false);

  // 弹窗内报错 (系统铁律 4: Modal 内聚 Alert)
  const [modalAlert, setModalAlert] = useState<{ variant: 'destructive' | 'warning'; message: string } | null>(null);

  const fetchGroups = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiGet<UserGroupItem[]>(`/org/groups?keyword=${encodeURIComponent(search)}`);
      setGroups(Array.isArray(data) ? data : []);
    } catch {
      setGroups([]);
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    fetchGroups();
  }, [fetchGroups]);

  const filteredGroups = useMemo(() => {
    return groups.filter((g) => {
      if (statusFilter === 'active') return g.isActive;
      if (statusFilter === 'disabled') return !g.isActive;
      return true;
    });
  }, [groups, statusFilter]);

  const pagedGroups = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredGroups.slice(start, start + pageSize);
  }, [filteredGroups, page, pageSize]);

  const filterFields = useMemo(
    () => [
      {
        id: 'status',
        label: t('ui:org.group.filterStatusLabel', '状态'),
        options: [
          { label: t('ui:org.group.filterStatusActive', '已启用'), value: 'active' },
          { label: t('ui:org.group.filterStatusDisabled', '已停用'), value: 'disabled' },
        ],
      },
    ],
    [t],
  );

  const handleFilterChange = useCallback((filters: Record<string, any>) => {
    setSearch(filters.keyword || '');
    setStatusFilter(filters.status || 'all');
    setPage(1);
  }, []);

  // 新建/编辑操作
  const handleOpenCreate = () => {
    setIsNew(true);
    setFormData({ code: '', name: '', description: '', isActive: true });
    setModalAlert(null);
    setEditOpen(true);
  };

  const handleOpenEdit = (group: UserGroupItem) => {
    setIsNew(false);
    setSelectedGroup(group);
    setFormData({
      code: group.code,
      name: group.name,
      description: group.description || '',
      isActive: group.isActive,
    });
    setModalAlert(null);
    setEditOpen(true);
  };

  const handleSaveGroup = async () => {
    if (!formData.code.trim()) {
      setModalAlert({ variant: 'destructive', message: t('ui:org.group.errCodeRequired', '用户组编码为必填项') });
      return;
    }
    if (!formData.name.trim()) {
      setModalAlert({ variant: 'destructive', message: t('ui:org.group.errNameRequired', '用户组名称为必填项') });
      return;
    }

    try {
      if (isNew) {
        await apiPost('/org/groups', formData);
      } else {
        await apiPut(`/org/groups/${selectedGroup!.id}`, formData);
      }
      setEditOpen(false);
      fetchGroups();
    } catch (err: any) {
      setModalAlert({ variant: 'destructive', message: getErrMsg(err, t('ui:org.group.errSave', '保存用户组失败')) });
    }
  };

  const handleDeleteGroup = async (group: UserGroupItem) => {
    if (
      !window.confirm(
        t('ui:org.group.confirmDelete', '确定要删除用户组「{{name}}」吗？组内成员关系和继承角色将被同时清理。', {
          name: group.name,
        }),
      )
    ) {
      return;
    }
    try {
      await apiDelete(`/org/groups/${group.id}`);
      fetchGroups();
    } catch (err: any) {
      window.alert(getErrMsg(err, t('ui:org.group.errDelete', '删除用户组失败')));
    }
  };

  // 成员维护
  const handleOpenMembers = async (group: UserGroupItem) => {
    setSelectedGroup(group);
    setModalAlert(null);
    setSelectedMemberIds([]);
    setMembersLoading(true);
    setMembersOpen(true);
    try {
      const data = await apiGet<GroupMemberItem[]>(`/org/groups/${group.id}/members`);
      setGroupMembers(Array.isArray(data) ? data : []);
    } catch {
      setGroupMembers([]);
    } finally {
      setMembersLoading(false);
    }
  };

  const handleBatchAddMembers = async () => {
    setAddingMember(true);
    setModalAlert(null);
    try {
      await Promise.all(
        selectedMemberIds.map((mId) =>
          apiPost(`/org/groups/${selectedGroup!.id}/members`, { memberId: mId }),
        ),
      );
      setSelectedMemberIds([]);
      // 重新拉取最新组成员
      const memRes = await apiGet<GroupMemberItem[]>(`/org/groups/${selectedGroup!.id}/members`);
      setGroupMembers(Array.isArray(memRes) ? memRes : []);
      fetchGroups();
    } catch (err: any) {
      setModalAlert({ variant: 'destructive', message: getErrMsg(err, t('ui:org.group.errAddMembers', '添加成员失败')) });
    } finally {
      setAddingMember(false);
    }
  };

  const handleRemoveMember = async (memberId: string) => {
    try {
      await apiDelete(`/org/groups/${selectedGroup!.id}/members/${memberId}`);
      setGroupMembers((prev) => prev.filter((m) => m.memberId !== memberId));
      fetchGroups();
    } catch (err: any) {
      setModalAlert({ variant: 'destructive', message: getErrMsg(err, t('ui:org.group.errRemoveMember', '移除成员失败')) });
    }
  };

  // 角色分配
  const handleOpenRoles = async (group: UserGroupItem) => {
    setSelectedGroup(group);
    setModalAlert(null);
    setRoleSearch('');
    try {
      const [rRes, allRes] = await Promise.all([
        apiGet<Array<{ roleId: string; roleName: string }>>(`/org/groups/${group.id}/roles`),
        apiGet<Array<{ id: string; name: string; code?: string }>>('/roles'),
      ]);
      const bound = Array.isArray(rRes) ? rRes : [];
      setGroupRoles(bound);
      setSelectedRoleIds(bound.map((r: any) => r.roleId));
      setAllRoles(Array.isArray(allRes) ? allRes : []);
    } catch {
      setGroupRoles([]);
      setAllRoles([]);
    }
    setRolesOpen(true);
  };

  const handleSaveRoles = async () => {
    setSavingRoles(true);
    try {
      await apiPut(`/org/groups/${selectedGroup!.id}/roles`, { roleIds: selectedRoleIds });
      setRolesOpen(false);
      fetchGroups();
    } catch (err: any) {
      setModalAlert({ variant: 'destructive', message: getErrMsg(err, t('ui:org.group.errSaveRoles', '保存角色失败')) });
    } finally {
      setSavingRoles(false);
    }
  };

  const filteredRoles = useMemo(() => {
    if (!roleSearch.trim()) return allRoles;
    const term = roleSearch.trim().toLowerCase();
    return allRoles.filter((r) => r.name.toLowerCase().includes(term) || (r.code && r.code.toLowerCase().includes(term)));
  }, [allRoles, roleSearch]);

  const columns: DataTableColumn<UserGroupItem>[] = useMemo(
    () => [
      {
        id: 'code',
        header: t('ui:org.group.colCode', '用户组编码'),
        width: 170,
        cell: ({ row }) => (
          <span className="bg-muted/60 text-foreground px-2 py-0.5 rounded border border-border/50 font-mono text-xs font-semibold select-all">
            {row.code}
          </span>
        ),
      },
      {
        id: 'name',
        header: t('ui:org.group.colName', '用户组名称'),
        width: 180,
        cell: ({ row }) => (
          <span className="font-medium text-foreground text-sm">{row.name}</span>
        ),
      },
      {
        id: 'description',
        header: t('ui:org.group.colDescription', '职责描述'),
        width: 260,
        cell: ({ row }) => (
          <span className="text-xs text-muted-foreground truncate block max-w-xs" title={row.description || ''}>
            {row.description || '-'}
          </span>
        ),
      },
      {
        id: 'memberCount',
        header: t('ui:org.group.colMemberCount', '成员数'),
        align: 'center',
        width: 90,
        cell: ({ row }) => (
          <Badge variant="outline" className="font-mono text-xs font-normal bg-muted/20">
            {row.memberCount ?? 0}
          </Badge>
        ),
      },
      {
        id: 'roleCount',
        header: t('ui:org.group.colRoleCount', '角色数'),
        align: 'center',
        width: 90,
        cell: ({ row }) => (
          <Badge variant="outline" className="font-mono text-xs font-normal bg-muted/20">
            {row.roleCount ?? 0}
          </Badge>
        ),
      },
      {
        id: 'status',
        header: t('ui:org.group.colStatus', '状态'),
        align: 'center',
        width: 90,
        cell: ({ row }) => (
          <Badge
            variant="outline"
            className={cn(
              'text-xs font-normal whitespace-nowrap',
              row.isActive
                ? 'border-green-500/30 text-green-600 bg-green-500/10'
                : 'border-muted text-muted-foreground bg-muted/40',
            )}
          >
            {row.isActive ? t('ui:org.group.statusActive', '启用') : t('ui:org.group.statusDisabled', '已停用')}
          </Badge>
        ),
      },
      {
        id: 'actions',
        header: t('ui:org.group.colActions', '操作'),
        align: 'right',
        width: 250,
        cell: ({ row }) => (
          <div className="flex items-center justify-end gap-1 whitespace-nowrap">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleOpenMembers(row)}
              className="h-8 px-2 text-xs text-primary hover:text-primary hover:bg-primary/10"
            >
              <Users className="h-3.5 w-3.5 mr-1" /> {t('ui:org.group.btnMembers', '成员')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleOpenRoles(row)}
              className="h-8 px-2 text-xs text-foreground hover:bg-muted"
            >
              <Shield className="h-3.5 w-3.5 mr-1" /> {t('ui:org.group.btnRoles', '角色')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleOpenEdit(row)}
              className="h-8 px-2 text-xs text-foreground hover:bg-muted"
            >
              <Pencil className="h-3.5 w-3.5 mr-1" /> {t('ui:org.group.btnEdit', '编辑')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleDeleteGroup(row)}
              className="h-8 px-2 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
              title={t('ui:org.group.btnDeleteTitle', '删除该用户组')}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        ),
      },
    ],
    [t],
  );

  return (
    <>
      <ListPage<UserGroupItem>
        pageId="org-groups"
        title={t('ui:org.group.title', '用户组管理')}
        description={t('ui:org.group.subtitle', '维护跨部门的扁平化用户组，支持快速按组批量授权与流程审批人寻址')}
        headerActions={
          <Button size="sm" onClick={handleOpenCreate} className="gap-1.5">
            <Plus className="h-4 w-4" />
            <span>{t('ui:org.group.btnCreate', '新建用户组')}</span>
          </Button>
        }
        filterBar={
          <FilterBar
            keywordPlaceholder={t('ui:org.group.searchPlaceholder', '搜索用户组编码或名称...')}
            fields={filterFields}
            onFilterChange={handleFilterChange}
          />
        }
        columns={columns}
        data={pagedGroups}
        loading={loading}
        total={filteredGroups.length}
        page={page}
        pageSize={pageSize}
        onPageChange={setPage}
        emptyText={t('ui:org.group.emptyText', '暂无用户组数据')}
      />

      {/* 弹窗 1：新建 / 编辑用户组 (统一步调：编码先行!) */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Users className="h-5 w-5 text-primary" />
              <span>{isNew ? t('ui:org.group.dialogTitleCreate', '新增用户组') : t('ui:org.group.dialogTitleEdit', '编辑用户组')}</span>
            </DialogTitle>
          </DialogHeader>

          {modalAlert && (
            <ModalAlert
              variant={modalAlert.variant}
              message={modalAlert.message}
              onClose={() => setModalAlert(null)}
            />
          )}

          <div className="space-y-4 py-2">
            {/* 1. 业务编码先行 */}
            <div className="space-y-1.5">
              <Label htmlFor="grp-code" className="text-xs font-medium">
                {t('ui:org.group.fieldCodeLabel', '用户组编码')} <span className="text-destructive">*</span>
              </Label>
              <Input
                id="grp-code"
                disabled={!isNew}
                value={formData.code}
                onChange={(e) => setFormData((p) => ({ ...p, code: e.target.value }))}
                placeholder={t('ui:org.group.fieldCodePlaceholder', '如：sec_squad')}
                className="h-9 font-mono text-xs"
              />
              <p className="text-[11px] text-muted-foreground">{t('ui:org.group.fieldCodeHint', '全局业务唯一标识，创建后不可修改')}</p>
            </div>

            {/* 2. 用户组名称 */}
            <div className="space-y-1.5">
              <Label htmlFor="grp-name" className="text-xs font-medium">
                {t('ui:org.group.fieldNameLabel', '用户组名称')} <span className="text-destructive">*</span>
              </Label>
              <Input
                id="grp-name"
                value={formData.name}
                onChange={(e) => setFormData((p) => ({ ...p, name: e.target.value }))}
                placeholder={t('ui:org.group.fieldNamePlaceholder', '如：技术敏捷攻坚组')}
                className="h-9 text-xs"
              />
            </div>

            {/* 3. 描述说明 */}
            <div className="space-y-1.5">
              <Label htmlFor="grp-desc" className="text-xs font-medium">
                {t('ui:org.group.fieldDescLabel', '职责描述')}
              </Label>
              <Input
                id="grp-desc"
                value={formData.description}
                onChange={(e) => setFormData((p) => ({ ...p, description: e.target.value }))}
                placeholder={t('ui:org.group.fieldDescPlaceholder', '跨部门协同目标或审批职责说明')}
                className="h-9 text-xs"
              />
            </div>

            {/* 4. 状态 */}
            <div className="flex items-center gap-2 pt-1">
              <input
                type="checkbox"
                id="grp-active"
                checked={formData.isActive}
                onChange={(e) => setFormData((p) => ({ ...p, isActive: e.target.checked }))}
                className="h-4 w-4 rounded border-input text-primary focus:ring-ring"
              />
              <Label htmlFor="grp-active" className="text-xs font-medium cursor-pointer">
                {t('ui:org.group.fieldActiveLabel', '启用此用户组')}
              </Label>
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" size="sm" onClick={() => setEditOpen(false)}>
              {t('ui:org.common.cancel', '取消')}
            </Button>
            <Button size="sm" onClick={handleSaveGroup}>
              {isNew ? t('ui:org.group.btnConfirmCreate', '确定创建') : t('ui:org.group.btnConfirmEdit', '保存修改')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 弹窗 2：管理组成员 (使用带搜索提示的企业级选人框 MemberSelect) */}
      <Dialog open={membersOpen} onOpenChange={setMembersOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Users className="h-5 w-5 text-primary" />
              <span>{t('ui:org.group.dialogTitleMembers', '管理组成员')}</span>
              {selectedGroup && (
                <Badge variant="outline" className="font-mono text-xs font-normal ml-1">
                  {selectedGroup.code} · {selectedGroup.name}
                </Badge>
              )}
            </DialogTitle>
          </DialogHeader>

          {modalAlert && (
            <ModalAlert
              variant={modalAlert.variant}
              message={modalAlert.message}
              onClose={() => setModalAlert(null)}
            />
          )}

          <div className="space-y-4 py-1">
            {/* 选人输入区 */}
            <div className="space-y-2 bg-muted/20 p-3 rounded-lg border border-border/50">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <UserPlus className="h-3.5 w-3.5 text-primary" />
                  {t('ui:org.group.addMembersHeading', '添加成员至该组')}
                </Label>
                <span className="text-[11px] text-muted-foreground">{t('ui:org.group.addMembersTip', '支持姓名、手机号输入提示与多选')}</span>
              </div>

              <div className="flex gap-2 items-center">
                <div className="flex-1 min-w-0">
                  <MemberSelect
                    multiple
                    value={selectedMemberIds}
                    onChange={(ids) => setSelectedMemberIds(ids)}
                    placeholder={t('ui:org.group.addMembersPlaceholder', '输入姓名或手机号搜索候选成员（可多选）...')}
                    excludeIds={groupMembers.map((m) => m.memberId)}
                  />
                </div>
                <Button
                  size="sm"
                  disabled={selectedMemberIds.length === 0 || addingMember}
                  onClick={handleBatchAddMembers}
                  className="h-9 px-3 text-xs shrink-0 gap-1"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {selectedMemberIds.length > 0
                    ? t('ui:org.group.btnAddMembersCount', '添加 ({{count}})', { count: selectedMemberIds.length })
                    : t('ui:org.group.btnAddMembers', '添加')}
                </Button>
              </div>
            </div>

            {/* 组成员清单 */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-foreground">{t('ui:org.group.currentMembersHeading', '当前组成员')}</span>
                <span className="text-muted-foreground font-mono">
                  {t('ui:org.group.currentMembersCount', '共 {{count}} 名成员', { count: groupMembers.length })}
                </span>
              </div>

              <div className="max-h-64 overflow-y-auto divide-y divide-border/40 border border-border/60 rounded-lg">
                {membersLoading ? (
                  <div className="flex items-center justify-center py-8 text-xs text-muted-foreground gap-2">
                    <Loader2 className="h-4 w-4 animate-spin text-primary" />
                    {t('ui:org.group.loadingMembers', '正在获取成员列表...')}
                  </div>
                ) : groupMembers.length === 0 ? (
                  <div className="py-8 text-center text-xs text-muted-foreground">
                    {t('ui:org.group.emptyMembers', '该用户组暂无成员，请在上方搜索并添加成员')}
                  </div>
                ) : (
                  groupMembers.map((m) => (
                    <div key={m.memberId} className="flex items-center justify-between p-2.5 hover:bg-muted/20 transition-colors">
                      <div className="flex items-center gap-2.5">
                        <div className="h-7 w-7 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-xs shrink-0 select-none">
                          {(m.name || 'M').slice(0, 1)}
                        </div>
                        <div className="flex flex-col">
                          <span className="text-xs font-semibold text-foreground">{m.name || m.memberId}</span>
                          <span className="text-[10px] text-muted-foreground font-mono">{m.memberId}</span>
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleRemoveMember(m.memberId)}
                        className="text-muted-foreground hover:text-destructive hover:bg-destructive/10 h-7 px-2 text-xs"
                        title={t('ui:org.group.btnRemoveMemberTitle', '从该组移除')}
                      >
                        <Trash2 className="h-3.5 w-3.5 mr-1" />
                        {t('ui:org.group.btnRemoveMember', '移出')}
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setMembersOpen(false)}>
              {t('ui:org.group.btnDone', '完成')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 弹窗 3：组角色分配 (统一标准化样式) */}
      <Dialog open={rolesOpen} onOpenChange={setRolesOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5 text-primary" />
              <span>{t('ui:org.group.dialogTitleRoles', '分配角色')}</span>
              {selectedGroup && (
                <Badge variant="outline" className="font-mono text-xs font-normal ml-1">
                  {selectedGroup.code} · {selectedGroup.name}
                </Badge>
              )}
            </DialogTitle>
          </DialogHeader>

          {modalAlert && (
            <ModalAlert
              variant={modalAlert.variant}
              message={modalAlert.message}
              onClose={() => setModalAlert(null)}
            />
          )}

          <div className="space-y-3 py-1">
            <p className="text-xs text-muted-foreground">
              {t('ui:org.group.rolesModalDesc', '用户组继承角色将直接赋予该组下的所有有效成员（支持正向角色派生）')}
            </p>

            {/* 角色搜索 */}
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                placeholder={t('ui:org.group.searchRolesPlaceholder', '搜索角色名称或编码...')}
                value={roleSearch}
                onChange={(e) => setRoleSearch(e.target.value)}
                className="pl-8 h-8 text-xs"
              />
            </div>

            {/* 角色选项列表 */}
            <div className="max-h-64 overflow-y-auto space-y-1.5 border border-border/60 rounded-lg p-2.5 bg-muted/10">
              {filteredRoles.length === 0 ? (
                <div className="text-xs text-muted-foreground text-center py-6">{t('ui:org.group.noMatchingRoles', '无匹配角色')}</div>
              ) : (
                filteredRoles.map((r) => {
                  const checked = selectedRoleIds.includes(r.id);
                  return (
                    <label
                      key={r.id}
                      className={cn(
                        'flex items-center justify-between p-2.5 rounded-md border text-xs cursor-pointer transition-all select-none',
                        checked
                          ? 'bg-primary/5 border-primary/30 text-foreground font-medium'
                          : 'bg-card border-border/40 text-muted-foreground hover:bg-muted/40',
                      )}
                    >
                      <div className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedRoleIds((prev) => [...prev, r.id]);
                            } else {
                              setSelectedRoleIds((prev) => prev.filter((id) => id !== r.id));
                            }
                          }}
                          className="h-4 w-4 rounded border-input text-primary focus:ring-ring"
                        />
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs text-foreground font-medium">{r.name}</span>
                          {r.code && (
                            <span className="text-[10px] text-muted-foreground font-mono bg-muted/60 px-1.5 py-0.5 rounded">
                              {r.code}
                            </span>
                          )}
                        </div>
                      </div>
                      {checked && <Check className="h-4 w-4 text-primary" />}
                    </label>
                  );
                })
              )}
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" size="sm" onClick={() => setRolesOpen(false)}>
              {t('ui:org.common.cancel', '取消')}
            </Button>
            <Button size="sm" disabled={savingRoles} onClick={handleSaveRoles}>
              {savingRoles ? t('ui:org.group.btnSavingRoles', '正在保存...') : t('ui:org.group.btnSaveRoles', '保存分配')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
