import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Input,
  Button,
  Badge,
  toast,
  useTranslation,
} from '@supertoolmarket/admin-ui';
import {
  Search,
  RotateCcw,
  Plus,
  Loader2,
  Trash2,
  PowerOff,
  Power,
  Calendar,
  Edit3,
} from 'lucide-react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui.js';
import {
  taskGovernanceApi,
  type DelegationRuleItem,
} from '../task-governance.api.js';
import { DelegationRuleModal } from './DelegationRuleModal.js';
import { PaginationBar } from './PaginationBar.js';

interface DelegationRulesProps {
  selfOnly?: boolean;
  refreshKey?: number;
  onTotalUpdate?: (total: number) => void;
}

export const DelegationRules: React.FC<DelegationRulesProps> = ({
  selfOnly = false,
  refreshKey,
  onTotalUpdate,
}) => {
  const { t } = useTranslation('ui');
  const [loading, setLoading] = useState(false);
  const [rules, setRules] = useState<DelegationRuleItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<DelegationRuleItem | null>(null);

  const onTotalUpdateRef = useRef(onTotalUpdate);
  onTotalUpdateRef.current = onTotalUpdate;

  const fetchRules = useCallback(async () => {
    setLoading(true);
    try {
      const queryParams = {
        searchKeyword: keyword.trim() || undefined,
        status: statusFilter === 'ALL' ? undefined : (statusFilter as any),
        page,
        pageSize,
      };
      const res = selfOnly
        ? await taskGovernanceApi.listMyDelegationRules(queryParams)
        : await taskGovernanceApi.listDelegationRules(queryParams);

      const items = res?.items ?? [];
      setRules(items);
      const totalCount = res?.total ?? 0;
      setTotal(totalCount);
      onTotalUpdateRef.current?.(totalCount);
    } catch (err) {
      console.error('Failed to load delegation rules:', err);
    } finally {
      setLoading(false);
    }
  }, [keyword, statusFilter, page, pageSize, selfOnly]);

  useEffect(() => {
    fetchRules();
  }, [fetchRules, refreshKey]);

  const handleToggleStatus = async (rule: DelegationRuleItem) => {
    const nextStatus = rule.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    try {
      if (selfOnly) {
        await taskGovernanceApi.updateMyDelegationRuleStatus(rule.id, nextStatus);
      } else {
        await taskGovernanceApi.updateDelegationRuleStatus(rule.id, nextStatus);
      }
      toast.success(
        nextStatus === 'ACTIVE'
          ? t('taskGov.delegation.ruleEnabled', '规则已重新启用')
          : t('taskGov.delegation.ruleDisabled', '规则已停用'),
      );
      fetchRules();
    } catch (err: any) {
      toast.error(err.message || '状态更新失败');
    }
  };

  const handleDeleteRule = async (rule: DelegationRuleItem) => {
    if (!confirm(t('taskGov.delegation.confirmDelete', '确定要彻底删除该委托规则吗？'))) return;
    try {
      if (selfOnly) {
        await taskGovernanceApi.deleteMyDelegationRule(rule.id);
      } else {
        await taskGovernanceApi.deleteDelegationRule(rule.id);
      }
      toast.success(t('taskGov.delegation.ruleDeleted', '委托规则已删除'));
      fetchRules();
    } catch (err: any) {
      toast.error(err.message || '删除失败');
    }
  };

  const handleEditRule = (rule: DelegationRuleItem) => {
    setEditingRule(rule);
    setModalOpen(true);
  };

  const handleCreateRule = () => {
    setEditingRule(null);
    setModalOpen(true);
  };

  const renderStatusBadge = (rule: DelegationRuleItem) => {
    const status = rule.dynamicStatus || rule.status;
    switch (status) {
      case 'ACTIVE':
        return (
          <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-300 dark:border-emerald-800 text-[11px] font-normal">
            {t('taskGov.delegation.statusActive', '生效中')}
          </Badge>
        );
      case 'PENDING':
        return (
          <Badge className="bg-blue-500/15 text-blue-700 dark:text-blue-400 border border-blue-300 dark:border-blue-800 text-[11px] font-normal">
            {t('taskGov.delegation.statusPending', '待生效')}
          </Badge>
        );
      case 'EXPIRED':
        return (
          <Badge variant="outline" className="text-muted-foreground/70 text-[11px] font-normal">
            {t('taskGov.delegation.statusExpired', '已过期')}
          </Badge>
        );
      case 'DISABLED':
      default:
        return (
          <Badge variant="secondary" className="text-muted-foreground text-[11px] font-normal">
            {t('taskGov.delegation.statusDisabled', '已停用')}
          </Badge>
        );
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-3 shadow-xs">
        <div className="flex flex-1 items-center gap-2.5">
          <div className="relative min-w-[240px] max-w-sm">
            <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && fetchRules()}
              placeholder={
                selfOnly
                  ? t('taskGov.delegation.searchSelfPlaceholder', '搜索受托代批人、事由...')
                  : t('taskGov.delegation.searchPlaceholder', '搜索委托人 / 受托代批人 / 事由...')
              }
              className="h-8 pl-8 text-xs"
            />
          </div>

          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-8 w-[140px] text-xs">
              <SelectValue placeholder={t('taskGov.delegation.statusAll', '规则状态')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">{t('taskGov.delegation.statusAll', '全部状态')}</SelectItem>
              <SelectItem value="ACTIVE">{t('taskGov.delegation.statusActive', '生效中')}</SelectItem>
              <SelectItem value="PENDING">{t('taskGov.delegation.statusPending', '待生效')}</SelectItem>
              <SelectItem value="EXPIRED">{t('taskGov.delegation.statusExpired', '已过期')}</SelectItem>
              <SelectItem value="DISABLED">{t('taskGov.delegation.statusDisabled', '已停用')}</SelectItem>
            </SelectContent>
          </Select>

          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs gap-1.5"
            onClick={fetchRules}
            disabled={loading}
          >
            <RotateCcw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('taskGov.tasks.refresh', '刷新')}
          </Button>
        </div>

        <div>
          <Button
            size="sm"
            className="h-8 text-xs gap-1.5 bg-primary text-primary-foreground shadow-xs"
            onClick={handleCreateRule}
          >
            <Plus className="h-3.5 w-3.5" />
            {selfOnly
              ? t('taskGov.delegation.addSelfRule', '新增个人委托')
              : t('taskGov.delegation.addRule', '新增代理委托规则')}
          </Button>
        </div>
      </div>

      <div className="rounded-lg border bg-card shadow-xs overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/30">
              {!selfOnly && <TableHead className="text-xs">{t('taskGov.delegation.colDelegator', '委托人 (原审批人)')}</TableHead>}
              <TableHead className="text-xs">{t('taskGov.delegation.colDelegatee', '受托人 (代批人)')}</TableHead>
              <TableHead className="text-xs">{t('taskGov.delegation.colValidity', '有效期范围')}</TableHead>
              <TableHead className="text-xs">{t('taskGov.delegation.colScope', '适用流程范围')}</TableHead>
              <TableHead className="text-xs">{t('taskGov.delegation.colReason', '设立事由')}</TableHead>
              <TableHead className="text-xs">{t('taskGov.delegation.colStatus', '状态')}</TableHead>
              <TableHead className="text-xs text-right w-32">{t('taskGov.delegation.colActions', '操作')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={selfOnly ? 6 : 7} className="h-32 text-center text-xs text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin text-primary mx-auto mb-1" />
                  {t('taskGov.delegation.loading', '正在加载委托规则...')}
                </TableCell>
              </TableRow>
            ) : rules.length === 0 ? (
              <TableRow>
                <TableCell colSpan={selfOnly ? 6 : 7} className="h-32 text-center text-xs text-muted-foreground">
                  {t('taskGov.delegation.noRules', '暂未配置流程委托规则')}
                </TableCell>
              </TableRow>
            ) : (
              rules.map((rule) => (
                <TableRow key={rule.id} className="text-xs">
                  {!selfOnly && (
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="font-medium text-foreground">
                          {rule.delegatorName || t('taskGov.tasks.unknownUser', '未知人员')}
                        </span>
                      </div>
                    </TableCell>
                  )}
                  <TableCell>
                    <div className="flex flex-col">
                      <span className="font-medium text-primary">
                        {rule.delegateeName || t('taskGov.tasks.unknownUser', '未知人员')}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    <div className="flex items-center gap-1 text-[11px]">
                      <Calendar className="h-3 w-3" />
                      {new Date(rule.startTime).toLocaleDateString()} ~{' '}
                      {new Date(rule.endTime).toLocaleDateString()}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-1">
                        <Badge variant="outline" className="text-[10px]">
                          {rule.scopeType === 'ALL'
                            ? t('taskGov.delegation.scopeAll', '全部流程')
                            : rule.scopeType === 'CATEGORY'
                            ? t('taskGov.delegation.scopeCategory', '指定分类')
                            : t('taskGov.delegation.scopeProcess', '指定流程')}
                        </Badge>
                        {rule.scopeValues && rule.scopeValues.length > 0 && (
                          <span className="text-[11px] text-muted-foreground truncate max-w-[120px]">
                            ({rule.scopeValues.join(', ')})
                          </span>
                        )}
                      </div>
                      {rule.excludedProcessKeys && rule.excludedProcessKeys.length > 0 && (
                        <div className="text-[10px] text-amber-600 truncate max-w-[180px]" title={rule.excludedProcessKeys.join(', ')}>
                          {t('taskGov.delegation.excluded', '排除: {{keys}}', { keys: rule.excludedProcessKeys.join(', ') })}
                        </div>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground text-[11px] max-w-[180px] truncate" title={rule.reason || ''}>
                    {rule.reason || '-'}
                  </TableCell>
                  <TableCell>{renderStatusBadge(rule)}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 text-xs px-1.5 gap-1 text-muted-foreground hover:text-foreground"
                        onClick={() => handleEditRule(rule)}
                        title={t('taskGov.delegation.editRule', '编辑规则')}
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 text-xs px-1.5 gap-1 text-muted-foreground hover:text-foreground"
                        onClick={() => handleToggleStatus(rule)}
                        title={
                          rule.status === 'ACTIVE'
                            ? t('taskGov.delegation.disableRule', '停用此规则')
                            : t('taskGov.delegation.enableRule', '重新启用')
                        }
                      >
                        {rule.status === 'ACTIVE' ? (
                          <PowerOff className="h-3.5 w-3.5 text-amber-600" />
                        ) : (
                          <Power className="h-3.5 w-3.5 text-emerald-600" />
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 text-xs px-1.5 gap-1 text-destructive hover:bg-destructive/10"
                        onClick={() => handleDeleteRule(rule)}
                        title={t('taskGov.delegation.deleteRule', '删除规则')}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <PaginationBar
        page={page}
        pageSize={pageSize}
        total={total}
        onPageChange={setPage}
        onPageSizeChange={(newSize) => {
          setPageSize(newSize);
          setPage(1);
        }}
      />

      <DelegationRuleModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        onSuccess={fetchRules}
        editingRule={editingRule}
        selfOnly={selfOnly}
      />
    </div>
  );
};
