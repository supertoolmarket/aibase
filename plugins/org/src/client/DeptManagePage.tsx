import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  DataTable,
  PaginationBar,
  type DataTableColumn,
  Button,
  Input,
  Label,
  Badge,
  ModalAlert,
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
  MemberSelect,
  OrgDeptTree,
  useTranslation,
} from '@stm/admin-ui';
import {
  FolderTree,
  Plus,
  UserPlus,
  Trash2,
  Edit2,
  MoveRight,
  Shield,
  Users,
  Search,
  Check,
  Building2,
  User,
} from 'lucide-react';
import { invalidateMemberDeptCache } from './components/MemberDeptColumn.js';

export interface DepartmentNode {
  id: string;
  name: string;
  code: string;
  path: string;
  parentId?: string | null;
  headMemberId?: string | null;
  headMemberName?: string | null;
  sortOrder: number;
  isActive: boolean;
  children?: DepartmentNode[];
}

interface DeptOriginFields {
  deptId?: string;
  dept_id?: string;
  deptName?: string | null;
  dept_name?: string | null;
  deptCode?: string | null;
  dept_code?: string | null;
  deptPath?: string | null;
  dept_path?: string | null;
}

export interface DepartmentMemberItem extends DeptOriginFields {
  id: string;
  memberId?: string;
  member_id?: string;
  name: string;
  isPrimary?: boolean;
  is_primary?: boolean;
  position?: string | null;
  status: string;
  sortOrder?: number;
}

export interface DepartmentRoleItem extends DeptOriginFields {
  roleId?: string;
  role_id?: string;
  roleName?: string;
  role_name?: string;
  roleCode?: string;
  role_code?: string;
  isSuperAdmin?: boolean;
  is_super_admin?: boolean;
}

/** 构造通用「所属组织 / 关联部门」表格列（成员表与角色表共享） */
function buildDeptOriginColumn<T extends DeptOriginFields>(
  selectedDept: DepartmentNode | null,
  t: (key: string, defaultValue: string) => string,
  headerKey: string,
  headerFallback: string,
): DataTableColumn<T> {
  return {
    id: 'deptName',
    header: t(headerKey, headerFallback),
    width: 180,
    cell: ({ row }) => {
      const rowDeptId = row.deptId || row.dept_id;
      const rowDeptName = row.deptName || row.dept_name || selectedDept?.name || '-';
      const isSubDept = Boolean(rowDeptId && selectedDept?.id && rowDeptId !== selectedDept.id);
      return (
        <Badge
          variant="outline"
          title={row.deptCode || row.dept_code || rowDeptName}
          className={cn(
            'text-xs font-normal max-w-[170px] truncate inline-flex items-center gap-1',
            isSubDept
              ? 'bg-muted/50 text-foreground border-border'
              : 'bg-primary/5 text-primary border-primary/20',
          )}
        >
          <Building2 className="h-3 w-3 shrink-0" />
          <span className="truncate">{rowDeptName}</span>
        </Badge>
      );
    },
  };
}

export function getErrMsg(err: any, fallback: string): string {
  return err?.response?.data?.message || err?.message || fallback;
}

export function DeptManagePage() {
  const { t } = useTranslation('ui');
  const [treeData, setTreeData] = useState<DepartmentNode[]>([]);
  const [flatDepts, setFlatDepts] = useState<DepartmentNode[]>([]);
  const [selectedDept, setSelectedDept] = useState<DepartmentNode | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<'members' | 'roles'>('members');

  // 弹窗状态与错误提示
  const [createOpen, setCreateOpen] = useState(false);
  const [createParentId, setCreateParentId] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [roleAssignOpen, setRoleAssignOpen] = useState(false);
  const [memberAddOpen, setMemberAddOpen] = useState(false);

  const [modalAlert, setModalAlert] = useState<{ variant: 'destructive' | 'warning'; message: string } | null>(null);
  const [pageAlert, setPageAlert] = useState<{ variant: 'destructive' | 'warning'; message: string } | null>(null);

  // 添加部门成员表单状态
  const [addMemberIds, setAddMemberIds] = useState<string[]>([]);
  const [addMemberPosition, setAddMemberPosition] = useState('');
  const [addMemberPrimary, setAddMemberPrimary] = useState(false);
  const [addingMember, setAddingMember] = useState(false);

  // 表单字段
  const [formData, setFormData] = useState<{
    name: string;
    code: string;
    sortOrder: number;
    headMemberId?: string | null;
  }>({ name: '', code: '', sortOrder: 0, headMemberId: null });
  const [moveParentId, setMoveParentId] = useState<string>('');

  // 成员与角色列表
  const [members, setMembers] = useState<any[]>([]);
  const [deptRoles, setDeptRoles] = useState<any[]>([]);
  const [allRoles, setAllRoles] = useState<any[]>([]);
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([]);
  const [roleSearch, setRoleSearch] = useState('');

  // 部门成员分页与检索状态
  const [memberPage, setMemberPage] = useState(1);
  const [memberPageSize] = useState(10);
  const [memberKeyword, setMemberKeyword] = useState('');
  const [memberTypeFilter, setMemberTypeFilter] = useState<'all' | 'primary' | 'secondary'>('all');
  const [onlyCurrentLevel, setOnlyCurrentLevel] = useState(false);

  // 部门继承角色分页与检索状态
  const [deptRoleKeyword, setDeptRoleKeyword] = useState('');
  const [rolePage, setRolePage] = useState(1);
  const [rolePageSize] = useState(10);
  const [onlyCurrentRoleLevel, setOnlyCurrentRoleLevel] = useState(false);

  // 1. 构建部门树
  const buildTree = (nodes: DepartmentNode[]): DepartmentNode[] => {
    const map = new Map<string, DepartmentNode>();
    nodes.forEach((n) => map.set(n.id, { ...n, children: [] }));

    const roots: DepartmentNode[] = [];
    nodes.forEach((n) => {
      const node = map.get(n.id)!;
      if (n.parentId && map.has(n.parentId)) {
        map.get(n.parentId)!.children!.push(node);
      } else {
        roots.push(node);
      }
    });

    return roots;
  };

  const fetchDepartments = useCallback(async (preferredDeptId?: string) => {
    setLoading(true);
    try {
      const res = await apiGet<DepartmentNode[]>('/org/departments');
      if (Array.isArray(res)) {
        setFlatDepts(res);
        const roots = buildTree(res);
        setTreeData(roots);
        setSelectedDept((prev) => {
          const targetId = preferredDeptId || prev?.id;
          if (!targetId) return res.length > 0 ? res[0] : null;
          const updated = res.find((d) => d.id === targetId);
          return updated || (res.length > 0 ? res[0] : null);
        });
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchDeptMembers = useCallback(async (deptId: string, onlyCurrent: boolean) => {
    try {
      const query = onlyCurrent ? '?onlyCurrent=true' : '';
      const mRes = await apiGet<any[]>(`/org/departments/${deptId}/members${query}`);
      setMembers(mRes || []);
    } catch {
      // ignore
    }
  }, []);

  const fetchDeptRoles = useCallback(async (deptId: string, onlyCurrent: boolean) => {
    try {
      const query = onlyCurrent ? '?onlyCurrent=true' : '';
      const [rRes, allRRes] = await Promise.all([
        apiGet<any[]>(`/org/departments/${deptId}/roles${query}`),
        apiGet<any[]>('/roles'),
      ]);
      const roleList = Array.isArray(rRes) ? rRes : [];
      setDeptRoles(roleList);
      setSelectedRoleIds(
        roleList
          .filter((r: any) => {
            const rDeptId = r.deptId || r.dept_id;
            return !rDeptId || rDeptId === deptId;
          })
          .map((r: any) => r.roleId || r.role_id)
          .filter(Boolean),
      );
      setAllRoles(allRRes || []);
    } catch {
      // ignore
    }
  }, []);

  const filteredRoles = useMemo(() => {
    if (!roleSearch.trim()) return allRoles;
    const term = roleSearch.trim().toLowerCase();
    return allRoles.filter(
      (r) => r.name.toLowerCase().includes(term) || (r.code && r.code.toLowerCase().includes(term)),
    );
  }, [allRoles, roleSearch]);

  useEffect(() => {
    fetchDepartments();
  }, [fetchDepartments]);

  useEffect(() => {
    if (selectedDept?.id) {
      setMemberPage(1);
      setMemberKeyword('');
      setMemberTypeFilter('all');
      setRolePage(1);
      setDeptRoleKeyword('');
      setPageAlert(null);
    }
  }, [selectedDept?.id]);

  useEffect(() => {
    if (selectedDept?.id) {
      fetchDeptRoles(selectedDept.id, onlyCurrentRoleLevel);
    }
  }, [selectedDept?.id, onlyCurrentRoleLevel, fetchDeptRoles]);

  useEffect(() => {
    if (selectedDept?.id) {
      fetchDeptMembers(selectedDept.id, onlyCurrentLevel);
    }
  }, [selectedDept?.id, onlyCurrentLevel, fetchDeptMembers]);

  const filteredMembers = useMemo(() => {
    return members.filter((m) => {
      const isPri = m.isPrimary ?? m.is_primary;
      if (memberTypeFilter === 'primary' && !isPri) return false;
      if (memberTypeFilter === 'secondary' && isPri) return false;
      if (memberKeyword.trim()) {
        const kw = memberKeyword.trim().toLowerCase();
        const matchName = m.name && m.name.toLowerCase().includes(kw);
        const matchPos = m.position && m.position.toLowerCase().includes(kw);
        const dName = m.deptName || m.dept_name || '';
        const matchDept = dName.toLowerCase().includes(kw);
        if (!matchName && !matchPos && !matchDept) return false;
      }
      return true;
    });
  }, [members, memberKeyword, memberTypeFilter]);

  const pagedMembers = useMemo(() => {
    const start = (memberPage - 1) * memberPageSize;
    return filteredMembers.slice(start, start + memberPageSize);
  }, [filteredMembers, memberPage, memberPageSize]);

  const filteredDeptRoles = useMemo(() => {
    if (!deptRoleKeyword.trim()) return deptRoles;
    const kw = deptRoleKeyword.trim().toLowerCase();
    return deptRoles.filter((r) => {
      const rName = (r.roleName || r.role_name || '').toLowerCase();
      const rCode = (r.roleCode || r.role_code || '').toLowerCase();
      const dName = (r.deptName || r.dept_name || '').toLowerCase();
      return rName.includes(kw) || rCode.includes(kw) || dName.includes(kw);
    });
  }, [deptRoles, deptRoleKeyword]);

  const pagedDeptRoles = useMemo(() => {
    const start = (rolePage - 1) * rolePageSize;
    return filteredDeptRoles.slice(start, start + rolePageSize);
  }, [filteredDeptRoles, rolePage, rolePageSize]);

  const handleRemoveMember = useCallback(
    async (row: DepartmentMemberItem) => {
      if (!selectedDept?.id) return;
      const targetMemberId = row.memberId || row.member_id || row.id;
      if (!targetMemberId) return;
      const targetDeptId = row.deptId || row.dept_id || selectedDept.id;
      const targetDeptLabel =
        row.deptName || row.dept_name || selectedDept.name || t('ui:org.dept.currentDeptFallback', '当前部门');
      if (
        !window.confirm(
          t('ui:org.dept.confirmRemoveMember', '确定要将「{{member}}」移出「{{dept}}」吗？', {
            member: row.name || targetMemberId,
            dept: targetDeptLabel,
          }),
        )
      ) {
        return;
      }
      setPageAlert(null);
      try {
        await apiDelete(`/org/departments/${targetDeptId}/members/${targetMemberId}`);
        invalidateMemberDeptCache();
        fetchDeptMembers(selectedDept.id, onlyCurrentLevel);
      } catch (err: any) {
        setPageAlert({
          variant: 'destructive',
          message: getErrMsg(err, t('ui:org.dept.errRemoveMember', '移出部门成员失败')),
        });
      }
    },
    [selectedDept?.id, selectedDept?.name, onlyCurrentLevel, fetchDeptMembers, t],
  );

  const handleRemoveDeptRole = useCallback(
    async (row: DepartmentRoleItem) => {
      if (!selectedDept?.id) return;
      const targetRoleId = row.roleId || row.role_id;
      if (!targetRoleId) return;
      const targetDeptId = row.deptId || row.dept_id || selectedDept.id;
      const targetDeptLabel =
        row.deptName || row.dept_name || selectedDept.name || t('ui:org.dept.currentDeptFallback', '当前部门');
      const rName = row.roleName || row.role_name || targetRoleId;
      if (
        !window.confirm(
          t('ui:org.dept.confirmRemoveRole', '确定取消「{{dept}}」与角色「{{role}}」的关联吗？', {
            dept: targetDeptLabel,
            role: rName,
          }),
        )
      ) {
        return;
      }
      setPageAlert(null);
      try {
        const nextRoleIds = deptRoles
          .filter((r) => (r.deptId || r.dept_id || selectedDept.id) === targetDeptId)
          .map((r) => r.roleId || r.role_id)
          .filter((id): id is string => Boolean(id) && id !== targetRoleId);
        await apiPut(`/org/departments/${targetDeptId}/roles`, { roleIds: nextRoleIds });
        invalidateMemberDeptCache();
        fetchDeptRoles(selectedDept.id, onlyCurrentRoleLevel);
      } catch (err: any) {
        setPageAlert({
          variant: 'destructive',
          message: getErrMsg(err, t('ui:org.dept.errRemoveRole', '移除关联角色失败')),
        });
      }
    },
    [selectedDept?.id, selectedDept?.name, deptRoles, onlyCurrentRoleLevel, fetchDeptRoles, t],
  );

  const memberColumns: DataTableColumn<DepartmentMemberItem>[] = useMemo(
    () => [
      {
        id: 'name',
        header: t('ui:org.dept.colMemberName', '成员姓名'),
        width: 170,
        cell: ({ row }) => (
          <div className="flex items-center gap-2">
            <div className="h-6 w-6 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-xs shrink-0 select-none">
              {(row.name || 'M').slice(0, 1)}
            </div>
            <span className="font-medium text-foreground text-xs">{row.name}</span>
          </div>
        ),
      },
      buildDeptOriginColumn<DepartmentMemberItem>(selectedDept, t, 'ui:org.dept.colOriginOrg', '所属组织'),
      {
        id: 'isPrimary',
        header: t('ui:org.dept.colAppointmentType', '任职类型'),
        width: 120,
        cell: ({ row }) => {
          const primary = row.isPrimary ?? row.is_primary;
          return primary ? (
            <Badge variant="outline" className="text-xs bg-primary/10 text-primary border-primary/30 font-normal">
              {t('ui:org.dept.badgePrimaryDept', '★ 主部门')}
            </Badge>
          ) : (
            <Badge variant="outline" className="text-xs bg-muted/40 text-muted-foreground font-normal">
              {t('ui:org.dept.badgeSecondaryDept', '兼任')}
            </Badge>
          );
        },
      },
      {
        id: 'position',
        header: t('ui:org.dept.colPosition', '职位 / 职级'),
        width: 180,
        cell: ({ row }) => (
          <span className="text-xs text-muted-foreground truncate block" title={row.position || ''}>
            {row.position || '-'}
          </span>
        ),
      },
      {
        id: 'status',
        header: t('ui:org.dept.colStatus', '状态'),
        align: 'center',
        width: 100,
        cell: ({ row }) => (
          <Badge
            variant="outline"
            className={cn(
              'text-xs font-normal whitespace-nowrap',
              row.status === 'active'
                ? 'border-green-500/30 text-green-600 bg-green-500/10'
                : 'border-muted text-muted-foreground bg-muted/40',
            )}
          >
            {row.status === 'active'
              ? t('ui:org.dept.statusActive', '正常')
              : row.status === 'disabled'
                ? t('ui:org.dept.statusDisabled', '已停用')
                : row.status}
          </Badge>
        ),
      },
      {
        id: 'actions',
        header: t('ui:org.dept.colActions', '操作'),
        align: 'right',
        width: 90,
        cell: ({ row }) => (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void handleRemoveMember(row)}
            className="h-7 px-2 text-xs text-destructive hover:text-destructive hover:bg-destructive/10 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5 mr-1" />
            {t('ui:org.dept.btnRemove', '移出')}
          </Button>
        ),
      },
    ],
    [handleRemoveMember, selectedDept, t],
  );

  const roleColumns: DataTableColumn<DepartmentRoleItem>[] = useMemo(
    () => [
      {
        id: 'roleName',
        header: t('ui:org.dept.colRoleName', '角色名称'),
        width: 210,
        cell: ({ row }) => {
          const rName = row.roleName || row.role_name || '-';
          const isSuper = Boolean(row.isSuperAdmin || row.is_super_admin);
          return (
            <div className="flex items-center gap-2">
              <Shield className="h-3.5 w-3.5 text-primary shrink-0" />
              <span className="font-medium text-foreground text-xs">{rName}</span>
              {isSuper && (
                <Badge variant="outline" className="text-[10px] text-destructive border-destructive/30">
                  {t('ui:org.dept.badgeSuperAdmin', '超管特权')}
                </Badge>
              )}
            </div>
          );
        },
      },
      buildDeptOriginColumn<DepartmentRoleItem>(selectedDept, t, 'ui:org.dept.colRelatedDept', '关联部门'),
      {
        id: 'roleCode',
        header: t('ui:org.dept.colRoleCode', '角色编码'),
        width: 160,
        cell: ({ row }) => {
          const rCode = row.roleCode || row.role_code;
          return rCode ? (
            <span className="text-[11px] text-muted-foreground font-mono bg-muted/60 px-1.5 py-0.5 rounded">
              {rCode}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">-</span>
          );
        },
      },
      {
        id: 'inheritHint',
        header: t('ui:org.dept.colInheritHint', '权限继承说明'),
        cell: ({ row }) => {
          const rowDeptId = row.deptId || row.dept_id;
          const rowDeptName =
            row.deptName || row.dept_name || selectedDept?.name || t('ui:org.dept.currentDeptFallback', '当前部门');
          const isSubDept = Boolean(rowDeptId && selectedDept?.id && rowDeptId !== selectedDept.id);
          return (
            <span className="text-xs text-muted-foreground">
              {isSubDept
                ? t('ui:org.dept.inheritHintSub', '「{{dept}}」及其下级子部门直属成员自动继承', {
                    dept: rowDeptName,
                  })
                : t('ui:org.dept.inheritHintCurrent', '当前部门及下级子部门直属成员自动继承')}
            </span>
          );
        },
      },
      {
        id: 'actions',
        header: t('ui:org.dept.colActions', '操作'),
        align: 'right',
        width: 90,
        cell: ({ row }) => (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void handleRemoveDeptRole(row)}
            className="h-7 px-2 text-xs text-destructive hover:text-destructive hover:bg-destructive/10 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5 mr-1" />
            {t('ui:org.dept.btnUnbind', '移除')}
          </Button>
        ),
      },
    ],
    [handleRemoveDeptRole, selectedDept, t],
  );

  // 打开创建顶级部门弹窗
  const handleOpenCreateRoot = () => {
    setFormData({ name: '', code: '', sortOrder: 0, headMemberId: null });
    setCreateParentId(null);
    setModalAlert(null);
    setCreateOpen(true);
  };

  // 打开创建子部门弹窗
  const handleOpenCreateSub = () => {
    setFormData({ name: '', code: '', sortOrder: 0, headMemberId: null });
    setCreateParentId(selectedDept!.id);
    setModalAlert(null);
    setCreateOpen(true);
  };

  // 新建部门
  const handleCreate = async () => {
    setModalAlert(null);
    try {
      const created = await apiPost<DepartmentNode>('/org/departments', {
        name: formData.name,
        code: formData.code,
        parentId: createParentId,
        sortOrder: formData.sortOrder,
        headMemberId: formData.headMemberId || null,
      });
      setCreateOpen(false);
      setFormData({ name: '', code: '', sortOrder: 0, headMemberId: null });
      invalidateMemberDeptCache();
      fetchDepartments(created?.id);
    } catch (err: any) {
      setModalAlert({
        variant: 'destructive',
        message: getErrMsg(err, t('ui:org.dept.errCreate', '创建部门失败')),
      });
    }
  };

  // 修改部门
  const handleUpdate = async () => {
    setModalAlert(null);
    try {
      await apiPut(`/org/departments/${selectedDept!.id}`, {
        name: formData.name,
        code: formData.code,
        sortOrder: formData.sortOrder,
        headMemberId: formData.headMemberId || null,
      });
      setEditOpen(false);
      invalidateMemberDeptCache();
      fetchDepartments(selectedDept!.id);
    } catch (err: any) {
      setModalAlert({
        variant: 'destructive',
        message: getErrMsg(err, t('ui:org.dept.errUpdate', '更新部门失败')),
      });
    }
  };

  // 移动部门
  const handleMove = async () => {
    setModalAlert(null);
    try {
      await apiPut(`/org/departments/${selectedDept!.id}/move`, {
        newParentId: moveParentId === 'root' ? null : moveParentId,
      });
      setMoveOpen(false);
      invalidateMemberDeptCache();
      fetchDepartments(selectedDept!.id);
    } catch (err: any) {
      setModalAlert({
        variant: 'destructive',
        message: getErrMsg(err, t('ui:org.dept.errMove', '移动部门失败')),
      });
    }
  };

  // 删除部门
  const handleDelete = async () => {
    if (!window.confirm(t('ui:org.dept.confirmDelete', '确定要删除部门「{{name}}」吗？', { name: selectedDept!.name }))) return;
    try {
      await apiDelete(`/org/departments/${selectedDept!.id}`);
      setSelectedDept(null);
      invalidateMemberDeptCache();
      fetchDepartments();
    } catch (err: any) {
      alert(getErrMsg(err, t('ui:org.dept.errDelete', '删除失败')));
    }
  };

  // 角色分配保存
  const handleSaveRoles = async () => {
    setModalAlert(null);
    try {
      const cleanRoleIds = selectedRoleIds.filter(
        (id): id is string => typeof id === 'string' && id.trim().length > 0,
      );
      await apiPut(`/org/departments/${selectedDept!.id}/roles`, {
        roleIds: cleanRoleIds,
      });
      setRoleAssignOpen(false);
      invalidateMemberDeptCache();
      fetchDeptRoles(selectedDept!.id, onlyCurrentRoleLevel);
    } catch (err: any) {
      setModalAlert({
        variant: 'destructive',
        message: getErrMsg(err, t('ui:org.dept.errAssignRoles', '分配角色失败')),
      });
    }
  };

  // 添加部门成员
  const handleAddMembers = async () => {
    if (!selectedDept?.id || addMemberIds.length === 0) return;
    setModalAlert(null);
    setAddingMember(true);
    try {
      const pos = addMemberPosition.trim() || undefined;
      for (const mId of addMemberIds) {
        await apiPost(`/org/departments/${selectedDept.id}/members`, {
          memberId: mId,
          position: pos,
          isPrimary: addMemberIds.length === 1 ? addMemberPrimary : false,
        });
      }
      setMemberAddOpen(false);
      setAddMemberIds([]);
      setAddMemberPosition('');
      setAddMemberPrimary(false);
      invalidateMemberDeptCache();
      fetchDeptMembers(selectedDept.id, onlyCurrentLevel);
    } catch (err: any) {
      setModalAlert({
        variant: 'destructive',
        message: getErrMsg(err, t('ui:org.dept.errAddMembers', '添加部门成员失败')),
      });
    } finally {
      setAddingMember(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 w-full flex-1 flex flex-col gap-4 min-h-0 lg:h-full">
      {/* 头部标题（操作按钮下沉归位到对应工作区，避免页面右上角孤立按钮） */}
      <div className="flex items-center justify-between gap-3 shrink-0">
        <div>
          <div className="flex items-center gap-2.5">
            <FolderTree className="h-5 w-5 text-primary shrink-0" />
            <h1 className="text-2xl font-bold tracking-tight text-foreground">{t('ui:org.dept.title', '部门管理')}</h1>
          </div>
          <p className="text-sm text-muted-foreground mt-1 leading-normal">
            {t('ui:org.dept.subtitle', '维护企业多级部门组织树，管理直属成员任职与部门继承角色')}
          </p>
        </div>
      </div>

      {/* 左右响应式满高双栏容器 (全宽自适应 + 消除底部留白) */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-4 xl:gap-5 items-stretch">
        {/* 左侧：部门层级树 */}
        <div className="w-full lg:w-72 xl:w-80 2xl:w-96 shrink-0 rounded-xl border bg-card shadow-xs p-4 flex flex-col gap-3 min-h-[360px] lg:min-h-0 lg:h-full">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider whitespace-nowrap">
                {t('ui:org.dept.treeTitle', '组织架构树')}
              </span>
              <span className="text-[11px] text-muted-foreground font-mono">({flatDepts.length})</span>
            </div>
            <Button
              size="sm"
              onClick={handleOpenCreateRoot}
              className="h-7 px-2.5 text-xs flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t('ui:org.dept.btnCreateRoot', '新建顶级部门')}</span>
            </Button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto pr-1">
            {treeData.length === 0 ? (
              <div className="text-xs text-muted-foreground p-6 text-center">{t('ui:org.dept.emptyTree', '暂无部门数据')}</div>
            ) : (
              <OrgDeptTree
                nodes={treeData}
                selectedId={selectedDept?.id}
                onSelect={(node) => setSelectedDept(node)}
              />
            )}
          </div>
        </div>

        {/* 右侧：部门详情与标准列表 Tab */}
        <div className="flex-1 min-w-0 w-full rounded-xl border bg-card shadow-xs p-4 sm:p-5 flex flex-col gap-4 min-h-[460px] lg:min-h-0 lg:h-full">
          {selectedDept ? (
            <>
              {pageAlert && (
                <ModalAlert
                  variant={pageAlert.variant}
                  message={pageAlert.message}
                  onClose={() => setPageAlert(null)}
                />
              )}

              {/* 部门头部信息与按钮 (自适应折行防溢出) */}
              <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 pb-4 border-b shrink-0">
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="text-xs font-mono shrink-0 bg-muted/40 font-semibold">
                      {selectedDept.code}
                    </Badge>
                    <h3 className="text-base font-semibold truncate">{selectedDept.name}</h3>
                    {!selectedDept.isActive && (
                      <Badge variant="secondary" className="text-xs bg-muted text-muted-foreground shrink-0">
                        {t('ui:org.dept.statusDisabled', '已停用')}
                      </Badge>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground pt-0.5">
                    <div className="flex items-center gap-1.5 font-mono">
                      <span className="shrink-0 text-muted-foreground">{t('ui:org.dept.pathLabel', '物化路径:')}</span>
                      <code
                        className="px-1.5 py-0.5 rounded bg-muted/60 text-[11px] text-muted-foreground truncate max-w-xs sm:max-w-md xl:max-w-xl 2xl:max-w-2xl select-all"
                        title={selectedDept.path}
                      >
                        {selectedDept.path}
                      </code>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span className="shrink-0 text-muted-foreground">{t('ui:org.dept.headLabel', '部门主管:')}</span>
                      {selectedDept.headMemberName || selectedDept.headMemberId ? (
                        <Badge
                          variant="outline"
                          className="text-xs bg-primary/5 text-primary border-primary/20 font-medium px-2 py-0.5 gap-1 shrink-0"
                        >
                          <User className="h-3 w-3" />
                          <span>{selectedDept.headMemberName || selectedDept.headMemberId}</span>
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground/70 text-xs italic">{t('ui:org.dept.headUnset', '暂未设置')}</span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border bg-muted/30 p-1 shrink-0">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2.5 text-xs hover:bg-background cursor-pointer"
                    onClick={() => handleOpenCreateSub()}
                  >
                    <Plus className="h-3 w-3 mr-1" /> {t('ui:org.dept.btnAddSub', '添加子部门')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2.5 text-xs hover:bg-background cursor-pointer"
                    onClick={() => {
                      setFormData({
                        name: selectedDept.name,
                        code: selectedDept.code,
                        sortOrder: selectedDept.sortOrder,
                        headMemberId: selectedDept.headMemberId || null,
                      });
                      setModalAlert(null);
                      setEditOpen(true);
                    }}
                  >
                    <Edit2 className="h-3 w-3 mr-1" /> {t('ui:org.dept.btnEdit', '编辑')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2.5 text-xs hover:bg-background cursor-pointer"
                    onClick={() => {
                      setMoveParentId(selectedDept.parentId || 'root');
                      setModalAlert(null);
                      setMoveOpen(true);
                    }}
                  >
                    <MoveRight className="h-3 w-3 mr-1" /> {t('ui:org.dept.btnMove', '移动')}
                  </Button>
                  <div className="h-4 w-px bg-border mx-0.5" />
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2.5 text-xs text-destructive hover:text-destructive hover:bg-destructive/10 cursor-pointer"
                    onClick={handleDelete}
                  >
                    <Trash2 className="h-3 w-3 mr-1" /> {t('ui:org.dept.btnDelete', '删除')}
                  </Button>
                </div>
              </div>

              {/* Tab 切换 */}
              <div className="flex items-center gap-1 border-b pb-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setActiveTab('members')}
                  className={`text-xs font-medium px-3 py-1.5 rounded-md transition-all flex items-center gap-1.5 cursor-pointer ${
                    activeTab === 'members'
                      ? 'bg-primary/10 text-primary font-semibold'
                      : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
                  }`}
                >
                  <Users className="h-3.5 w-3.5" />
                  <span>{t('ui:org.dept.tabMembers', '部门成员 ({{count}})', { count: members.length })}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('roles')}
                  className={`text-xs font-medium px-3 py-1.5 rounded-md transition-all flex items-center gap-1.5 cursor-pointer ${
                    activeTab === 'roles'
                      ? 'bg-primary/10 text-primary font-semibold'
                      : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
                  }`}
                >
                  <Shield className="h-3.5 w-3.5" />
                  <span>{t('ui:org.dept.tabRoles', '部门继承角色 ({{count}})', { count: deptRoles.length })}</span>
                </button>
              </div>

              {/* Tab 内容区 (对齐 ListPage 标准: 检索栏 + DataTable + 分页条) */}
              {activeTab === 'members' ? (
                <div className="flex-1 min-h-0 flex flex-col gap-3">
                  {/* 搜索、筛选与添加成员工具栏 */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5 shrink-0">
                    <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
                      <div className="relative w-full max-w-xs">
                        <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                        <Input
                          value={memberKeyword}
                          onChange={(e) => {
                            setMemberKeyword(e.target.value);
                            setMemberPage(1);
                          }}
                          placeholder={t('ui:org.dept.searchMembersPlaceholder', '搜索成员姓名、组织或职务...')}
                          className="pl-8 h-8 text-xs"
                        />
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs text-muted-foreground whitespace-nowrap">{t('ui:org.dept.filterAppointmentLabel', '任职:')}</span>
                        <select
                          value={memberTypeFilter}
                          onChange={(e) => {
                            setMemberTypeFilter(e.target.value as any);
                            setMemberPage(1);
                          }}
                          className="h-8 rounded-md border border-input bg-background px-2 text-xs shadow-xs focus:outline-none focus:ring-1 focus:ring-ring"
                        >
                          <option value="all">{t('ui:org.dept.filterAppointmentAll', '全部任职')}</option>
                          <option value="primary">{t('ui:org.dept.filterAppointmentPrimary', '仅主部门')}</option>
                          <option value="secondary">{t('ui:org.dept.filterAppointmentSecondary', '仅兼任')}</option>
                        </select>
                      </div>
                      <label className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground cursor-pointer select-none whitespace-nowrap pl-1">
                        <input
                          type="checkbox"
                          data-testid="dept-only-current-checkbox"
                          checked={onlyCurrentLevel}
                          onChange={(e) => {
                            setOnlyCurrentLevel(e.target.checked);
                            setMemberPage(1);
                          }}
                          className="h-3.5 w-3.5 rounded border-input accent-primary cursor-pointer"
                        />
                        <span>{t('ui:org.dept.onlyCurrentLevel', '只看本级')}</span>
                      </label>
                    </div>

                    <Button
                      size="sm"
                      variant="outline"
                      data-testid="dept-add-member-btn"
                      onClick={() => {
                        setModalAlert(null);
                        setAddMemberIds([]);
                        setAddMemberPosition('');
                        setAddMemberPrimary(false);
                        setMemberAddOpen(true);
                      }}
                      className="h-8 px-3 text-xs flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <UserPlus className="h-3.5 w-3.5" /> {t('ui:org.dept.btnAddMember', '添加成员')}
                    </Button>
                  </div>

                  {/* 标准数据表格 */}
                  <div className="flex-1 min-h-0 overflow-auto">
                    <DataTable<DepartmentMemberItem>
                      columns={memberColumns}
                      data={pagedMembers}
                      rowKey={(r) =>
                        `${r.memberId || r.member_id || r.id || r.name}:${r.deptId || r.dept_id || selectedDept.id}`
                      }
                      emptyText={
                        onlyCurrentLevel
                          ? t('ui:org.dept.emptyMembersCurrent', '该部门下暂无符合条件的直属成员')
                          : t('ui:org.dept.emptyMembersAll', '该部门及其下级组织下暂无符合条件的成员')
                      }
                    />
                  </div>

                  {/* 标准底部分页控制栏 */}
                  <PaginationBar
                    current={memberPage}
                    pageSize={memberPageSize}
                    total={filteredMembers.length}
                    onChange={(p) => setMemberPage(p)}
                    className="shrink-0"
                  />
                </div>
              ) : (
                <div className="flex-1 min-h-0 flex flex-col gap-3">
                  {/* 搜索与分配角色工具栏 */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5 shrink-0">
                    <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
                      <div className="relative w-full max-w-xs">
                        <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                        <Input
                          value={deptRoleKeyword}
                          onChange={(e) => {
                            setDeptRoleKeyword(e.target.value);
                            setRolePage(1);
                          }}
                          placeholder={t('ui:org.dept.searchRolesPlaceholder', '搜索关联角色名称、组织或编码...')}
                          className="pl-8 h-8 text-xs"
                        />
                      </div>
                      <label className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground cursor-pointer select-none whitespace-nowrap pl-1">
                        <input
                          type="checkbox"
                          data-testid="dept-roles-only-current-checkbox"
                          checked={onlyCurrentRoleLevel}
                          onChange={(e) => {
                            setOnlyCurrentRoleLevel(e.target.checked);
                            setRolePage(1);
                          }}
                          className="h-3.5 w-3.5 rounded border-input accent-primary cursor-pointer"
                        />
                        <span>{t('ui:org.dept.onlyCurrentLevel', '只看本级')}</span>
                      </label>
                      <span className="hidden xl:inline text-xs text-muted-foreground">
                        {t('ui:org.dept.roleToolbarHint', '该部门及下级组织成员自动继承对应业务角色')}
                      </span>
                    </div>

                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setModalAlert(null);
                        setRoleSearch('');
                        setSelectedRoleIds(
                          deptRoles
                            .filter((r: any) => {
                              const rDeptId = r.deptId || r.dept_id;
                              return !rDeptId || rDeptId === selectedDept.id;
                            })
                            .map((r: any) => r.roleId || r.role_id)
                            .filter(Boolean),
                        );
                        setRoleAssignOpen(true);
                      }}
                      className="h-8 px-3 text-xs flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Plus className="h-3.5 w-3.5" /> {t('ui:org.dept.btnAssignRole', '分配角色')}
                    </Button>
                  </div>

                  {/* 标准角色数据表格 */}
                  <div className="flex-1 min-h-0 overflow-auto">
                    <DataTable<DepartmentRoleItem>
                      columns={roleColumns}
                      data={pagedDeptRoles}
                      rowKey={(r) =>
                        `${r.roleId || r.role_id || r.roleCode || r.roleName || ''}:${r.deptId || r.dept_id || selectedDept.id}`
                      }
                      emptyText={
                        onlyCurrentRoleLevel
                          ? t('ui:org.dept.emptyRolesCurrent', '该部门暂未绑定任何继承角色')
                          : t('ui:org.dept.emptyRolesAll', '该部门及其下级组织暂未绑定任何继承角色')
                      }
                    />
                  </div>

                  {/* 标准底部分页控制栏 */}
                  <PaginationBar
                    current={rolePage}
                    pageSize={rolePageSize}
                    total={filteredDeptRoles.length}
                    onChange={(p) => setRolePage(p)}
                    className="shrink-0"
                  />
                </div>
              )}
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-sm text-muted-foreground p-12 text-center">
              {t('ui:org.dept.selectPrompt', '请在左侧选择一个部门')}
            </div>
          )}
        </div>
      </div>

      {/* 新建/编辑部门弹窗 (统一微内核标准 Dialog) */}
      <Dialog
        open={createOpen || editOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          setEditOpen(open);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {createOpen
                ? createParentId
                  ? t('ui:org.dept.dialogTitleCreateSub', '新增子部门')
                  : t('ui:org.dept.dialogTitleCreateRoot', '新增顶级部门')
                : t('ui:org.dept.dialogTitleEdit', '编辑部门')}
            </DialogTitle>
          </DialogHeader>

          {modalAlert && (
            <ModalAlert
              variant={modalAlert.variant}
              message={modalAlert.message}
              onClose={() => setModalAlert(null)}
            />
          )}

          {createOpen && (
            <div className="p-2.5 rounded-md bg-muted/50 border text-xs flex items-center justify-between">
              <span className="text-muted-foreground">{t('ui:org.dept.parentLabel', '上级归属：')}</span>
              {createParentId ? (
                <span className="font-medium text-foreground flex items-center gap-1">
                  <Building2 className="h-3.5 w-3.5 text-primary" />
                  {flatDepts.find((d) => d.id === createParentId)?.name || t('ui:org.dept.specifiedDeptFallback', '指定部门')}
                  <span className="text-[11px] text-muted-foreground font-mono">
                    ({flatDepts.find((d) => d.id === createParentId)?.code || createParentId})
                  </span>
                </span>
              ) : (
                <Badge variant="outline" className="text-[11px] font-medium bg-background text-primary border-primary/30">
                  {t('ui:org.dept.rootDeptBadge', '顶级部门（无上级）')}
                </Badge>
              )}
            </div>
          )}

          <div className="space-y-3.5 py-1">
            <div className="space-y-1">
              <Label htmlFor="dept-code">{t('ui:org.dept.fieldCodeLabel', '部门编码 *')}</Label>
              <Input
                id="dept-code"
                value={formData.code}
                onChange={(e) => setFormData({ ...formData, code: e.target.value })}
                placeholder={t('ui:org.dept.fieldCodePlaceholder', '如：dept_rd')}
                className="h-8 text-xs font-mono"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="dept-name">{t('ui:org.dept.fieldNameLabel', '部门名称 *')}</Label>
              <Input
                id="dept-name"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                placeholder={t('ui:org.dept.fieldNamePlaceholder', '如：研发中心')}
                className="h-8 text-xs"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="dept-head">{t('ui:org.dept.fieldHeadLabel', '部门负责人 (主管)')}</Label>
              <MemberSelect
                value={formData.headMemberId || ''}
                onChange={(val) => setFormData({ ...formData, headMemberId: (val as string) || null })}
                placeholder={t('ui:org.dept.fieldHeadPlaceholder', '选择部门主管 (支持输入姓名/手机号或从架构树找人)...')}
                multiple={false}
                initialOptions={
                  formData.headMemberId
                    ? [
                        {
                          id: formData.headMemberId,
                          name:
                            editOpen && selectedDept?.headMemberId === formData.headMemberId
                              ? selectedDept.headMemberName || formData.headMemberId
                              : formData.headMemberId,
                        },
                      ]
                    : []
                }
              />
              <p className="text-[11px] text-muted-foreground">
                {t('ui:org.dept.fieldHeadHint', '若主管员工注销或离职，数据库外键将自动受控置空 (ON DELETE SET NULL)。')}
              </p>
            </div>

            <div className="space-y-1">
              <Label htmlFor="dept-sort">{t('ui:org.dept.fieldSortLabel', '同级排序序号')}</Label>
              <Input
                id="dept-sort"
                type="number"
                value={formData.sortOrder}
                onChange={(e) => setFormData({ ...formData, sortOrder: parseInt(e.target.value, 10) || 0 })}
                className="h-8 text-xs"
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setCreateOpen(false);
                setEditOpen(false);
              }}
            >
              {t('ui:org.common.cancel', '取消')}
            </Button>
            <Button size="sm" onClick={createOpen ? handleCreate : handleUpdate}>
              {t('ui:org.dept.btnSave', '确定保存')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 移动部门弹窗 (统一微内核标准 Dialog) */}
      <Dialog open={moveOpen} onOpenChange={setMoveOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('ui:org.dept.dialogTitleMove', '移动部门')}</DialogTitle>
          </DialogHeader>

          {modalAlert && (
            <ModalAlert
              variant={modalAlert.variant}
              message={modalAlert.message}
              onClose={() => setModalAlert(null)}
            />
          )}

          <div className="space-y-2 py-1">
            <Label>{t('ui:org.dept.moveParentLabel', '选择新的上级部门')}</Label>
            <select
              value={moveParentId}
              onChange={(e) => setMoveParentId(e.target.value)}
              className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs"
            >
              <option value="root">{t('ui:org.dept.moveRootOption', '作为根部门（顶级）')}</option>
              {flatDepts
                .filter((d) => d.id !== selectedDept?.id)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.code})
                  </option>
                ))}
            </select>
            <p className="text-[11px] text-muted-foreground">
              {t('ui:org.dept.moveHint', '移动将原子重算整棵子树的物化路径，并进行间接赋权反提权闭包审计。')}
            </p>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setMoveOpen(false)}>
              {t('ui:org.common.cancel', '取消')}
            </Button>
            <Button size="sm" onClick={handleMove}>
              {t('ui:org.dept.btnConfirmMove', '确认移动')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 分配角色弹窗 (统一微内核标准 Dialog + 角色检索) */}
      <Dialog open={roleAssignOpen} onOpenChange={setRoleAssignOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5 text-primary" />
              <span>{t('ui:org.dept.dialogTitleRoles', '为部门绑定继承角色')}</span>
              {selectedDept && (
                <Badge variant="outline" className="font-mono text-xs font-normal ml-1">
                  {selectedDept.code} · {selectedDept.name}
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
              {t('ui:org.dept.rolesModalDesc', '部门绑定的角色将由该部门及其子部门下的所有直属成员自动继承（支持正向角色派生）')}
            </p>

            {/* 角色搜索 */}
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                placeholder={t('ui:org.dept.searchRoleModalPlaceholder', '搜索角色名称或编码...')}
                value={roleSearch}
                onChange={(e) => setRoleSearch(e.target.value)}
                className="pl-8 h-8 text-xs"
              />
            </div>

            {/* 角色选项列表 */}
            <div className="max-h-64 overflow-y-auto space-y-1.5 border border-border/60 rounded-lg p-2.5 bg-muted/10">
              {filteredRoles.length === 0 ? (
                <div className="text-xs text-muted-foreground text-center py-6">{t('ui:org.dept.noMatchingRoles', '无匹配角色')}</div>
              ) : (
                filteredRoles.map((role) => {
                  const checked = selectedRoleIds.includes(role.id);
                  return (
                    <label
                      key={role.id}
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
                              setSelectedRoleIds((prev) => [...prev.filter((id) => id !== role.id), role.id]);
                            } else {
                              setSelectedRoleIds((prev) => prev.filter((id) => id !== role.id));
                            }
                          }}
                          className="h-4 w-4 rounded border-input text-primary focus:ring-ring"
                        />
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs text-foreground font-medium">{role.name}</span>
                          {role.code && (
                            <span className="text-[10px] text-muted-foreground font-mono bg-muted/60 px-1.5 py-0.5 rounded">
                              {role.code}
                            </span>
                          )}
                          {role.isSuperAdmin && (
                            <Badge variant="outline" className="text-[10px] text-destructive border-destructive/30">
                              {t('ui:org.dept.badgeSuperAdmin', '超管特权')}
                            </Badge>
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
            <Button variant="outline" size="sm" onClick={() => setRoleAssignOpen(false)}>
              {t('ui:org.common.cancel', '取消')}
            </Button>
            <Button size="sm" onClick={handleSaveRoles}>
              {t('ui:org.dept.btnSaveRoles', '保存绑定')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 添加部门成员弹窗 (支持多选候选员工与职位/主部门设定) */}
      <Dialog open={memberAddOpen} onOpenChange={setMemberAddOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserPlus className="h-5 w-5 text-primary" />
              <span>{t('ui:org.dept.dialogTitleAddMember', '添加部门直属成员')}</span>
              {selectedDept && (
                <Badge variant="outline" className="font-mono text-xs font-normal ml-1">
                  {selectedDept.code} · {selectedDept.name}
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
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">
                {t('ui:org.dept.addMemberSelectLabel', '选择成员')} <span className="text-destructive">*</span>
              </Label>
              <MemberSelect
                multiple
                value={addMemberIds}
                onChange={(ids) => setAddMemberIds(ids)}
                excludeIds={members
                  .map((m) => m.memberId || m.member_id || m.id)
                  .filter((id): id is string => Boolean(id))}
                placeholder={t('ui:org.dept.addMemberSelectPlaceholder', '输入姓名或手机号搜索员工（支持多选或从架构树选择）...')}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="dept-member-position" className="text-xs font-medium">
                {t('ui:org.dept.addMemberPositionLabel', '担任职位 / 职级（可选）')}
              </Label>
              <Input
                id="dept-member-position"
                value={addMemberPosition}
                onChange={(e) => setAddMemberPosition(e.target.value)}
                placeholder={t('ui:org.dept.addMemberPositionPlaceholder', '如：高级研发工程师 / 部门副经理')}
                className="h-8 text-xs"
              />
            </div>

            {addMemberIds.length <= 1 && (
              <label
                htmlFor="dept-member-primary"
                className="flex items-center gap-2 text-xs text-foreground cursor-pointer select-none"
              >
                <input
                  id="dept-member-primary"
                  type="checkbox"
                  checked={addMemberPrimary}
                  onChange={(e) => setAddMemberPrimary(e.target.checked)}
                  className="h-4 w-4 rounded border-input text-primary focus:ring-ring"
                />
                <span>{t('ui:org.dept.addMemberPrimaryLabel', '设为该成员的主部门（成员首次加入部门将自动设为主部门）')}</span>
              </label>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" size="sm" onClick={() => setMemberAddOpen(false)}>
              {t('ui:org.common.cancel', '取消')}
            </Button>
            <Button
              size="sm"
              disabled={addMemberIds.length === 0 || addingMember}
              onClick={handleAddMembers}
              data-testid="dept-add-member-confirm-btn"
            >
              {addingMember
                ? t('ui:org.dept.btnAddingMember', '添加中…')
                : addMemberIds.length > 0
                  ? t('ui:org.dept.btnConfirmAddMembersCount', '确定添加 ({{count}})', {
                      count: addMemberIds.length,
                    })
                  : t('ui:org.dept.btnConfirmAddMembers', '确定添加')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
