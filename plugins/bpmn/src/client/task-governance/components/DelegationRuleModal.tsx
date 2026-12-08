import React, { useState, useEffect } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  Button,
  Input,
  Label,
  Alert,
  AlertDescription,
  AlertTitle,
  MemberSelect,
  toast,
  useTranslation,
} from '@supertoolmarket/admin-ui';
import { UserCheck, AlertCircle, ShieldAlert, Loader2, Edit3 } from 'lucide-react';
import { Checkbox, Textarea } from '../ui.js';
import {
  taskGovernanceApi,
  listAllDefs,
  type DelegationRuleItem,
  type ApprovalDef,
} from '../task-governance.api.js';

export interface DelegationRuleModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
  editingRule?: DelegationRuleItem | null;
  selfOnly?: boolean;
  initialDelegatorId?: string;
  initialDelegateeId?: string;
  initialScopeType?: 'ALL' | 'CATEGORY' | 'PROCESS';
  initialReason?: string;
  onTestHandlers?: (handlers: any) => void;
}

function toLocalDatetimeString(isoString?: string): string {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  } catch {
    return '';
  }
}

export const DelegationRuleModal: React.FC<DelegationRuleModalProps> = ({
  open,
  onOpenChange,
  onSuccess,
  editingRule,
  selfOnly = false,
  initialDelegatorId,
  initialDelegateeId,
  initialScopeType,
  initialReason,
  onTestHandlers,
}) => {
  const { t } = useTranslation('ui');
  const [delegatorId, setDelegatorId] = useState<string>(initialDelegatorId ?? '');
  const [delegateeId, setDelegateeId] = useState<string>(initialDelegateeId ?? '');
  const [startTime, setStartTime] = useState<string>('');
  const [endTime, setEndTime] = useState<string>('');
  const [scopeType, setScopeType] = useState<'ALL' | 'CATEGORY' | 'PROCESS'>(initialScopeType ?? 'ALL');
  const [categoryOptions, setCategoryOptions] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [categoryInput, setCategoryInput] = useState<string>('');
  const [availableDefs, setAvailableDefs] = useState<ApprovalDef[]>([]);
  const [processKeysInput, setProcessKeysInput] = useState<string>('');
  const [excludeConfidential, setExcludeConfidential] = useState<boolean>(true);
  const [excludedProcessKeys, setExcludedProcessKeys] = useState<string[]>([]);
  const [excludedProcessKeysInput, setExcludedProcessKeysInput] = useState<string>('');
  const [reason, setReason] = useState<string>(initialReason ?? '');

  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      taskGovernanceApi.listCategories()
        .then((cats) => setCategoryOptions(cats || []))
        .catch(() => {});
      listAllDefs({ status: 'published' })
        .then((defs) => setAvailableDefs(defs || []))
        .catch(() => {});

      if (editingRule) {
        setDelegatorId(editingRule.delegatorId);
        setDelegateeId(editingRule.delegateeId);
        setStartTime(toLocalDatetimeString(editingRule.startTime));
        setEndTime(toLocalDatetimeString(editingRule.endTime));
        setScopeType(editingRule.scopeType);
        if (editingRule.scopeType === 'CATEGORY') {
          setSelectedCategories(editingRule.scopeValues || []);
          setCategoryInput('');
        } else if (editingRule.scopeType === 'PROCESS') {
          setProcessKeysInput((editingRule.scopeValues || []).join(', '));
        } else {
          setSelectedCategories([]);
          setCategoryInput('');
          setProcessKeysInput('');
        }
        const excluded = editingRule.excludedProcessKeys || [];
        setExcludedProcessKeys(excluded);
        setExcludedProcessKeysInput(excluded.join(', '));
        setExcludeConfidential(excluded.length > 0);
        setReason(editingRule.reason || '');
      } else {
        const now = new Date();
        setStartTime(new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16));
        const end = new Date(Date.now() + 7 * 86400000);
        setEndTime(new Date(end.getTime() - end.getTimezoneOffset() * 60000).toISOString().slice(0, 16));
        setDelegatorId(initialDelegatorId ?? '');
        setDelegateeId(initialDelegateeId ?? '');
        setScopeType(initialScopeType ?? 'ALL');
        setSelectedCategories([]);
        setCategoryInput('');
        setProcessKeysInput('');
        setExcludedProcessKeys([]);
        setExcludedProcessKeysInput('');
        setExcludeConfidential(false);
        setReason(initialReason ?? '');
      }
      setErrorMessage(null);
    }
  }, [open, editingRule]);

  const handleToggleConfidential = (checked: boolean) => {
    setExcludeConfidential(checked);
    if (checked && excludedProcessKeys.length === 0) {
      const sensitiveKeys = availableDefs
        .filter((d) => /薪酬|人事|薪资|任命|工资|处分|保密|敏感|salary|personnel|confidential/i.test(d.name + (d.procDefKey || '') + (d.code || '')))
        .map((d) => d.procDefKey || d.code)
        .filter(Boolean) as string[];
      setExcludedProcessKeys(sensitiveKeys);
      setExcludedProcessKeysInput(sensitiveKeys.join(', '));
    }
  };

  useEffect(() => {
    onTestHandlers?.({
      handleToggleConfidential,
      toggleExcludedKey,
      handleExcludedKeysInputChange,
      setAvailableDefs,
      setExcludedProcessKeys,
    });
  }, [availableDefs, excludedProcessKeys]);

  const toggleExcludedKey = (key: string) => {
    setExcludedProcessKeys((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      setExcludedProcessKeysInput(next.join(', '));
      return next;
    });
  };

  const handleExcludedKeysInputChange = (text: string) => {
    setExcludedProcessKeysInput(text);
    const parsed = Array.from(new Set(text.split(/[,，\s]+/).map((k) => k.trim()).filter(Boolean)));
    setExcludedProcessKeys(parsed);
  };

  const toggleProcessKey = (key: string) => {
    const currentKeys = processKeysInput.split(/[,，\s]+/).filter(Boolean);
    let nextKeys: string[];
    if (currentKeys.includes(key)) {
      nextKeys = currentKeys.filter((k) => k !== key);
    } else {
      nextKeys = [...currentKeys, key];
    }
    setProcessKeysInput(nextKeys.join(', '));
  };

  const resetAndClose = () => {
    setDelegatorId('');
    setDelegateeId('');
    setScopeType('ALL');
    setSelectedCategories([]);
    setCategoryInput('');
    setProcessKeysInput('');
    setExcludedProcessKeys([]);
    setReason('');
    setErrorMessage(null);
    onOpenChange(false);
  };

  const handleClose = resetAndClose;

  const handleSubmit = async () => {
    setErrorMessage(null);
    if (!selfOnly && !editingRule && !delegatorId) {
      setErrorMessage('请选择委托人（原审批人）');
      return;
    }
    if (!delegateeId) {
      setErrorMessage('请选择受托人（代批人）');
      return;
    }
    if (!selfOnly && delegatorId && delegatorId === delegateeId) {
      setErrorMessage('委托人与受托人不能为同一人');
      return;
    }
    if (!startTime || !endTime) {
      setErrorMessage('请完整填写委托生效与截止时间');
      return;
    }
    if (new Date(startTime).getTime() >= new Date(endTime).getTime()) {
      setErrorMessage('生效起始时间必须早于失效截止时间');
      return;
    }

    let scopeValues: string[] | undefined = undefined;
    if (scopeType === 'CATEGORY') {
      const manualCodes = categoryInput.split(/[,，\s]+/).filter(Boolean);
      const merged = Array.from(new Set([...selectedCategories, ...manualCodes]));
      if (merged.length === 0) {
        setErrorMessage('请至少选择或指定一个审批分类（如 finance, hr）');
        return;
      }
      scopeValues = merged;
    } else if (scopeType === 'PROCESS') {
      const procKeys = processKeysInput.split(/[,，\s]+/).filter(Boolean);
      if (procKeys.length === 0) {
        setErrorMessage('请至少指定一项适用流程标识（如 leave_request）');
        return;
      }
      scopeValues = procKeys;
    }

    setLoading(true);
    try {
      const payload = {
        delegateeId,
        startTime: new Date(startTime).toISOString(),
        endTime: new Date(endTime).toISOString(),
        scopeType,
        scopeValues,
        excludedProcessKeys: excludeConfidential ? excludedProcessKeys : [],
        reason: reason.trim() || undefined,
      };

      if (editingRule) {
        if (selfOnly) {
          await taskGovernanceApi.updateMyDelegationRule(editingRule.id, payload);
        } else {
          await taskGovernanceApi.updateDelegationRule(editingRule.id, payload);
        }
        toast.success(t('taskGov.delegation.modalSaveSuccess', '委托规则保存成功'));
      } else {
        if (selfOnly) {
          await taskGovernanceApi.createMyDelegationRule(payload);
        } else {
          await taskGovernanceApi.createDelegationRule({
            ...payload,
            delegatorId,
          });
        }
        toast.success(t('taskGov.delegation.modalSaveSuccess', '委托规则保存成功'));
      }

      onSuccess();
      resetAndClose();
    } catch (err: any) {
      setErrorMessage(err.message || '委托规则保存失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-[580px] max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            {editingRule ? (
              <>
                <Edit3 className="h-5 w-5 text-primary" />
                {t('taskGov.delegation.modalTitleEdit', '编辑审批代理与委托规则')}
              </>
            ) : (
              <>
                <UserCheck className="h-5 w-5 text-primary" />
                {selfOnly
                  ? t('taskGov.delegation.addSelfRule', '新增个人委托')
                  : t('taskGov.delegation.modalTitleAdd', '新增审批代理与委托规则')}
              </>
            )}
          </DialogTitle>
        </DialogHeader>

        {errorMessage && (
          <Alert variant="destructive" className="py-2.5">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle className="text-xs font-semibold">{t('taskGov.reassignModal.blocked', '操作受阻')}</AlertTitle>
            <AlertDescription className="text-xs">{errorMessage}</AlertDescription>
          </Alert>
        )}

        <div className="space-y-4 py-2 text-xs">
          <div className="grid grid-cols-2 gap-3">
            {!selfOnly && (
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">
                  {t('taskGov.delegation.modalDelegator', '委托人 (原经办人)')} <span className="text-destructive">*</span>
                </Label>
                <MemberSelect
                  value={delegatorId}
                  onChange={setDelegatorId}
                  placeholder="选择委托人..."
                  disabled={Boolean(editingRule)}
                  className="w-full text-xs"
                />
              </div>
            )}
            <div className={`space-y-1.5 ${selfOnly ? 'col-span-2' : ''}`}>
              <Label className="text-xs font-medium">
                {t('taskGov.delegation.modalDelegatee', '受托人 (代批经办人)')} <span className="text-destructive">*</span>
              </Label>
              <MemberSelect
                value={delegateeId}
                onChange={setDelegateeId}
                excludeIds={delegatorId ? [delegatorId] : []}
                placeholder="选择代批人..."
                className="w-full text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">
                {t('taskGov.delegation.modalStartTime', '生效起始时间')} <span className="text-destructive">*</span>
              </Label>
              <Input
                type="datetime-local"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="h-8 text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">
                {t('taskGov.delegation.modalEndTime', '失效截止时间')} <span className="text-destructive">*</span>
              </Label>
              <Input
                type="datetime-local"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="h-8 text-xs"
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label className="text-xs font-medium">{t('taskGov.delegation.modalScope', '适用流程范围')}</Label>
            <div className="flex gap-4">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="scope_type"
                  checked={scopeType === 'ALL'}
                  onChange={() => setScopeType('ALL')}
                  className="accent-primary"
                />
                <span>{t('taskGov.delegation.modalScopeAll', '全量业务流程 (全部审批)')}</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="scope_type"
                  checked={scopeType === 'CATEGORY'}
                  onChange={() => setScopeType('CATEGORY')}
                  className="accent-primary"
                />
                <span>{t('taskGov.delegation.modalScopeCategory', '按流程业务分类匹配')}</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="scope_type"
                  checked={scopeType === 'PROCESS'}
                  onChange={() => setScopeType('PROCESS')}
                  className="accent-primary"
                />
                <span>{t('taskGov.delegation.modalScopeProcess', '按指定流程模型 Key 匹配')}</span>
              </label>
            </div>
            {scopeType === 'CATEGORY' && (
              <div className="space-y-2 pt-1 rounded-md border p-2.5 bg-muted/10">
                {categoryOptions.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-[11px] text-muted-foreground">快捷勾选已有审批分类：</span>
                    <div className="flex flex-wrap gap-1.5">
                      {categoryOptions.map((cat) => {
                        const isChecked = selectedCategories.includes(cat.code);
                        return (
                          <button
                            key={cat.code}
                            type="button"
                            onClick={() => {
                              setSelectedCategories((prev) =>
                                isChecked ? prev.filter((c) => c !== cat.code) : [...prev, cat.code],
                              );
                            }}
                            className={`px-2 py-0.5 rounded text-[11px] border transition-colors ${
                              isChecked
                                ? 'bg-primary text-primary-foreground border-primary font-medium'
                                : 'bg-background hover:bg-muted text-muted-foreground border-border'
                            }`}
                          >
                            {cat.name} ({cat.code})
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="space-y-1">
                  <Input
                    value={categoryInput}
                    onChange={(e) => setCategoryInput(e.target.value)}
                    placeholder="或手动输入分类编码（如 finance, hr，多个以逗号隔开）"
                    className="h-8 text-xs"
                  />
                  <p className="text-[10px] text-muted-foreground">
                    仅对指定审批分类目录下的流程生效，提交时绑定分类 groupCode。
                  </p>
                </div>
              </div>
            )}
            {scopeType === 'PROCESS' && (
              <div className="space-y-2 pt-1 rounded-md border p-2.5 bg-muted/10">
                {availableDefs.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-[11px] text-muted-foreground">点击快捷选入租户可用流程：</span>
                    <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto pr-1">
                      {availableDefs.map((def) => {
                        const key = def.procDefKey || def.code;
                        const currentKeys = processKeysInput.split(/[,，\s]+/).filter(Boolean);
                        const isChecked = currentKeys.includes(key);
                        return (
                          <button
                            key={def.id}
                            type="button"
                            onClick={() => toggleProcessKey(key)}
                            className={`px-2 py-0.5 rounded text-[11px] border transition-colors ${
                              isChecked
                                ? 'bg-primary text-primary-foreground border-primary font-medium'
                                : 'bg-background hover:bg-muted text-muted-foreground border-border'
                            }`}
                          >
                            {def.name} ({key})
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="space-y-1">
                  <Input
                    value={processKeysInput}
                    onChange={(e) => setProcessKeysInput(e.target.value)}
                    placeholder="请输入适用流程 Key（如 leave_request, reimbursement，多个以逗号隔开）"
                    className="h-8 text-xs"
                  />
                  <p className="text-[10px] text-muted-foreground">多个流程以逗号隔开，仅匹配清单中的审批任务方可代批。</p>
                </div>
              </div>
            )}
          </div>

          <div className="rounded-md border p-3 bg-muted/20 space-y-2">
            <label className="flex items-start gap-2 cursor-pointer">
              <Checkbox
                checked={excludeConfidential}
                onCheckedChange={(c) => handleToggleConfidential(!!c)}
                className="mt-0.5"
              />
              <div>
                <div className="font-medium text-foreground flex items-center gap-1">
                  <ShieldAlert className="h-3.5 w-3.5 text-amber-600" />
                  {t('taskGov.delegation.modalConfidential', '排除保密与敏感流程（如薪酬、人事任免等）')}
                </div>
                <div className="text-muted-foreground text-[11px]">
                  高管薪酬核定、人事免职任命等涉密敏感审批将排除在委托之外，仍需本人亲批。
                </div>
              </div>
            </label>

            {excludeConfidential && (
              <div className="pt-1 border-t space-y-2">
                <span className="text-[11px] text-muted-foreground">真实流程目录快捷选择（点击切换排除状态）：</span>
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto pr-1">
                  {availableDefs.length > 0 ? (
                    availableDefs.map((def) => {
                      const key = def.procDefKey || def.code;
                      const isExcluded = excludedProcessKeys.includes(key);
                      return (
                        <button
                          key={def.id}
                          type="button"
                          onClick={() => toggleExcludedKey(key)}
                          className={`px-2 py-0.5 rounded text-[11px] border transition-colors ${
                            isExcluded
                              ? 'bg-amber-600 text-white border-amber-600 font-medium'
                              : 'bg-background hover:bg-muted text-muted-foreground border-border'
                          }`}
                        >
                          {isExcluded ? '⛔ ' : ''}{def.name} ({key})
                        </button>
                      );
                    })
                  ) : (
                    <span className="text-[11px] text-muted-foreground">暂无已发布流程定义</span>
                  )}
                </div>
                <div className="space-y-1">
                  <Input
                    value={excludedProcessKeysInput}
                    onChange={(e) => handleExcludedKeysInputChange(e.target.value)}
                    placeholder="或手动录入排除的流程 Key（如 executive_salary, personnel_order，多个以逗号隔开）"
                    className="h-8 text-xs"
                  />
                  <p className="text-[10px] text-muted-foreground">
                    已排除 {excludedProcessKeys.length} 项流程。支持从上方目录点选，也可手动输入自定义或隐藏流程 Key。
                  </p>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs font-medium">{t('taskGov.delegation.modalReason', '委托事由备注')}</Label>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="请输入出差、休假、借调事由说明..."
              rows={2}
              className="text-xs resize-none"
            />
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" size="sm" onClick={handleClose} disabled={loading}>
            {t('taskGov.reassignModal.cancel', '取消')}
          </Button>
          <Button size="sm" onClick={handleSubmit} disabled={loading}>
            {loading && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            {t('taskGov.delegation.modalSave', '保存委托规则')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
