import React, { useState, useEffect } from 'react';
import { Button, Input, Badge, ModalAlert, apiGet, useTranslation } from '@stm/admin-ui';
import { Plus, Trash2, RefreshCw } from 'lucide-react';

export interface MemberAffiliationItem {
  deptId: string;
  isPrimary: boolean;
  position?: string;
}

export interface MemberAffiliationPayload {
  primaryDeptId?: string | null;
  affiliations?: MemberAffiliationItem[];
}

export interface MemberAffiliationFieldProps {
  value?: MemberAffiliationPayload;
  onChange?: (val: MemberAffiliationPayload) => void;
  disabled?: boolean;
}

export function MemberAffiliationField({
  value,
  onChange,
  disabled = false,
}: MemberAffiliationFieldProps) {
  const { t } = useTranslation('ui');
  const [departments, setDepartments] = useState<Array<{ id: string; name: string; fullPathName?: string }>>([]);
  const [loadingDepts, setLoadingDepts] = useState(false);

  // 数据字典探活状态
  const [dictStatus, setDictStatus] = useState<'text' | 'dict' | 'disabled' | 'error'>('text');
  const [dictItems, setDictItems] = useState<Array<{ value: string; label: string }>>([]);
  const [dictLoading, setDictLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const affiliations = (value && typeof value === 'object' && Array.isArray(value.affiliations)) ? value.affiliations : [];
  const primaryDeptId = (value && typeof value === 'object') ? value.primaryDeptId : null;

  // 1. 获取部门列表选项
  const fetchDepartments = async () => {
    setLoadingDepts(true);
    try {
      const res = await apiGet<{ items: Array<{ id: string; name: string; fullPathName?: string }> }>(
        '/org/departments/options?pageSize=100',
      );
      if (res?.items) {
        setDepartments(res.items);
      }
    } catch {
      // 容错
    } finally {
      setLoadingDepts(false);
    }
  };

  // 2. 探测职务字典状态（四态判定）
  const probeDictStatus = async () => {
    setDictLoading(true);
    setErrorMsg(null);
    try {
      const typeRes = await apiGet<{ exists?: boolean; isEnabled?: boolean }>(
        '/dict/types/active/org_position',
      );

      if (!typeRes || (typeRes as any).notFound || typeRes.exists === false) {
        setDictStatus('text');
      } else if (typeRes.isEnabled === false) {
        setDictStatus('disabled');
      } else {
        const itemsRes = await apiGet<{ items: Array<{ value: string; label: string }> }>(
          '/dict/consume/org_position',
        );
        setDictItems(itemsRes?.items || []);
        setDictStatus('dict');
      }
    } catch (err: any) {
      if (err?.response?.status === 404 || err?.status === 404 || err?.code === 'NOT_FOUND') {
        setDictStatus('text');
      } else {
        setDictStatus('error');
        setErrorMsg(err?.message || t('ui:org.affiliation.errDictService', '职位字典服务连接异常，请稍后重试'));
      }
    } finally {
      setDictLoading(false);
    }
  };

  useEffect(() => {
    fetchDepartments();
    probeDictStatus();
  }, []);

  const handleAddAffiliation = () => {
    if (departments.length === 0) return;
    const available = departments.find((d) => !affiliations.some((a) => a.deptId === d.id)) || departments[0];
    const isFirst = affiliations.length === 0;

    const nextList: MemberAffiliationItem[] = [
      ...affiliations,
      {
        deptId: available.id,
        isPrimary: isFirst,
        position: '',
      },
    ];

    onChange?.({
      primaryDeptId: isFirst ? available.id : primaryDeptId,
      affiliations: nextList,
    });
  };

  const handleRemoveAffiliation = (index: number) => {
    const item = affiliations[index];
    const nextList = affiliations.filter((_, idx) => idx !== index);

    let nextPrimaryId = primaryDeptId;
    if (item.isPrimary) {
      if (nextList.length > 0) {
        nextPrimaryId = nextList[0].deptId;
        nextList[0].isPrimary = true;
      } else {
        nextPrimaryId = null;
      }
    }

    onChange?.({
      primaryDeptId: nextPrimaryId,
      affiliations: nextList,
    });
  };

  const handleSetPrimary = (deptId: string) => {
    const nextList = affiliations.map((a) => ({
      ...a,
      isPrimary: a.deptId === deptId,
    }));
    onChange?.({
      primaryDeptId: deptId,
      affiliations: nextList,
    });
  };

  const handleDeptChange = (index: number, nextDeptId: string) => {
    const nextList = [...affiliations];
    const wasPrimary = nextList[index].isPrimary;
    nextList[index] = { ...nextList[index], deptId: nextDeptId };

    onChange?.({
      primaryDeptId: wasPrimary ? nextDeptId : primaryDeptId,
      affiliations: nextList,
    });
  };

  const handlePositionChange = (index: number, position: string) => {
    const nextList = [...affiliations];
    nextList[index] = { ...nextList[index], position };
    onChange?.({
      primaryDeptId,
      affiliations: nextList,
    });
  };

  return (
    <div className="space-y-2 pt-0.5">
      {errorMsg && (
        <ModalAlert
          variant="destructive"
          message={errorMsg}
          onClose={() => setErrorMsg(null)}
        />
      )}

      {loadingDepts && affiliations.length === 0 ? (
        <div className="w-full flex items-center justify-center gap-2 py-2.5 px-3 border border-dashed border-border/80 rounded-md bg-muted/20 text-xs text-muted-foreground">
          <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          <span>{t('ui:org.affiliation.loadingDepts', '正在加载组织部门选项...')}</span>
        </div>
      ) : affiliations.length === 0 ? (
        <button
          type="button"
          onClick={handleAddAffiliation}
          disabled={disabled || loadingDepts}
          className="w-full flex items-center justify-center gap-2 py-2.5 px-3 border border-dashed border-border/80 hover:border-primary/60 rounded-md bg-muted/20 hover:bg-muted/40 text-xs text-muted-foreground hover:text-foreground transition-all duration-150 disabled:opacity-50 disabled:pointer-events-none cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>
            {departments.length === 0
              ? t('ui:org.affiliation.noDeptsAvailable', '暂无可分配部门（请先在系统「部门管理」中创建）')
              : t('ui:org.affiliation.clickToAssign', '点击分配所属部门与职务（保存后成员默认为无所属部门状态）')}
          </span>
        </button>
      ) : (
        <div className="space-y-2">
          {affiliations.map((item, index) => {
            const isPrimary = item.isPrimary;
            return (
              <div
                key={index}
                className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 p-2 rounded-md border border-border/60 bg-muted/20 text-card-foreground text-xs"
              >
                {/* 窄屏顶部 / 宽屏左侧：主从标记与设为主操作 */}
                <div className="flex items-center justify-between sm:justify-center sm:w-16 sm:shrink-0">
                  {isPrimary ? (
                    <Badge
                      variant="outline"
                      className="text-[10px] px-1.5 py-0 bg-primary/10 text-primary border-primary/30 font-medium"
                    >
                      {t('ui:org.affiliation.badgePrimary', '★ 主部门')}
                    </Badge>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleSetPrimary(item.deptId)}
                      disabled={disabled}
                      className="text-[11px] text-muted-foreground hover:text-primary hover:underline underline-offset-2 transition-colors cursor-pointer"
                      title={t('ui:org.affiliation.setPrimaryTitle', '设为直属主部门')}
                    >
                      {t('ui:org.affiliation.btnSetPrimary', '设为主')}
                    </button>
                  )}

                  {/* 仅在窄屏顶栏展示的删除按钮 */}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 sm:hidden text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                    onClick={() => handleRemoveAffiliation(index)}
                    disabled={disabled}
                    title={t('ui:org.affiliation.btnRemoveTitle', '移除该条部门记录')}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>

                {/* 部门下拉 */}
                <select
                  value={item.deptId}
                  onChange={(e) => handleDeptChange(index, e.target.value)}
                  disabled={disabled}
                  className="flex-1 min-w-0 h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                >
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {(d as any).label || d.fullPathName || d.name}
                    </option>
                  ))}
                </select>

                {/* 职务输入 / 字典降级 */}
                <div className="w-full sm:w-36 sm:shrink-0 min-w-0">
                  {dictStatus === 'dict' ? (
                    <select
                      value={item.position || ''}
                      onChange={(e) => handlePositionChange(index, e.target.value)}
                      disabled={disabled}
                      className="w-full h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                    >
                      <option value="">{t('ui:org.affiliation.selectPositionOption', '选择职务')}</option>
                      {dictItems.map((di) => (
                        <option key={di.value} value={di.value}>
                          {di.label}
                        </option>
                      ))}
                    </select>
                  ) : dictStatus === 'disabled' ? (
                    <Input
                      value={item.position || ''}
                      disabled
                      placeholder={t('ui:org.affiliation.positionDictDisabled', '职位字典已停用')}
                      className="h-8 text-xs bg-muted"
                    />
                  ) : dictStatus === 'error' ? (
                    <div className="flex items-center gap-1">
                      <Input
                        value={item.position || ''}
                        disabled
                        placeholder={t('ui:org.affiliation.positionDictError', '字典异常')}
                        className="h-8 text-xs flex-1"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        onClick={probeDictStatus}
                        title={t('ui:org.affiliation.retryProbeTitle', '重试探活')}
                      >
                        <RefreshCw className="h-3 w-3" />
                      </Button>
                    </div>
                  ) : (
                    <Input
                      value={item.position || ''}
                      onChange={(e) => handlePositionChange(index, e.target.value)}
                      disabled={disabled}
                      placeholder={t('ui:org.affiliation.positionPlaceholder', '职位名称')}
                      className="h-8 text-xs"
                    />
                  )}
                </div>

                {/* 宽屏右侧独立删除按钮 */}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="hidden sm:inline-flex h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                  onClick={() => handleRemoveAffiliation(index)}
                  disabled={disabled}
                  title={t('ui:org.affiliation.btnRemoveTitle', '移除该条部门记录')}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            );
          })}

          {/* 当已分配主部门时，底部提供轻量“+ 添加兼岗部门”操作 */}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleAddAffiliation}
            disabled={disabled || loadingDepts || departments.length === 0}
            className="w-full h-8 text-xs flex items-center justify-center gap-1.5 border-dashed border-border/80 text-muted-foreground hover:text-foreground hover:bg-muted/30"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t('ui:org.affiliation.btnAddSecondary', '+ 添加兼岗部门')}</span>
          </Button>
        </div>
      )}
    </div>
  );
}
