import React, { useState, useCallback, useEffect } from 'react';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  Button,
  Label,
  Badge,
  Alert,
  AlertDescription,
  AlertTitle,
  MemberSelect,
  toast,
  useTranslation,
} from '@supertoolmarket/admin-ui';
import {
  UserMinus,
  AlertCircle,
  ShieldAlert,
  ArrowRight,
  ArrowLeft,
  CheckCircle2,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Checkbox,
  Textarea,
} from '../ui.js';
import {
  taskGovernanceApi,
  type HandoffAssetSummary,
} from '../task-governance.api.js';
import { safeRandomUuid } from '../utils/random-uuid.js';

interface HandoffWizardSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
  initialSourceUserId?: string;
  initialTargetUserId?: string;
  initialReason?: string;
  initialStep?: 1 | 2 | 3 | 4;
  initialAssetSummary?: HandoffAssetSummary | null;
  initialHandoffScope?: 'ALL' | 'CUSTOM';
  initialItemTargetUserMap?: Record<string, string>;
  onTestHandlers?: (handlers: any) => void;
}

export const HandoffWizardSheet: React.FC<HandoffWizardSheetProps> = ({
  open,
  onOpenChange,
  onSuccess,
  initialSourceUserId,
  initialTargetUserId,
  initialReason,
  initialStep = 1,
  initialAssetSummary = null,
  initialHandoffScope = 'ALL',
  initialItemTargetUserMap,
  onTestHandlers,
}) => {
  const { t } = useTranslation('ui');
  const [step, setStep] = useState<1 | 2 | 3 | 4>(initialStep);
  const [requestId, setRequestId] = useState<string>(() => safeRandomUuid());

  const [sourceUserId, setSourceUserId] = useState<string>(initialSourceUserId ?? '');
  const sourceExcludeIds = sourceUserId ? [sourceUserId] : [];
  const [targetUserId, setTargetUserId] = useState<string>(initialTargetUserId ?? '');
  const [sourceUserOption, setSourceUserOption] = useState<any>(null);
  const [targetUserOption, setTargetUserOption] = useState<any>(null);
  const [reason, setReason] = useState<string>(initialReason ?? '');

  const [autoJoinCandidateGroups, setAutoJoinCandidateGroups] = useState<boolean>(true);
  const [transferStartedInstances, setTransferStartedInstances] = useState<boolean>(true);

  const [handoffScope, setHandoffScope] = useState<'ALL' | 'CUSTOM'>(initialHandoffScope);
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>(() => (initialAssetSummary?.directTasks || []).map((t) => t.id));
  const [selectedInstanceIds, setSelectedInstanceIds] = useState<string[]>(() => (initialAssetSummary?.startedInstances || []).map((i) => i.id));
  const [selectedCandidateTaskIds, setSelectedCandidateTaskIds] = useState<string[]>(() => (initialAssetSummary?.candidateTasks || []).map((c) => c.id));
  const [itemTargetUserMap, setItemTargetUserMap] = useState<Record<string, string>>(initialItemTargetUserMap ?? {});

  const handleSplitTargetChange = (key: string, val: unknown) => {
    setItemTargetUserMap((prev) => {
      const next = { ...prev };
      if (val) next[key] = val as string;
      else delete next[key];
      return next;
    });
  };

  const removeSplitTarget = (id: string) => {
    setItemTargetUserMap((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const removeSplitTargets = (items: Array<{ id: string }>) => {
    setItemTargetUserMap((prev) => {
      const next = { ...prev };
      for (const item of items) delete next[item.id];
      return next;
    });
  };

  const [scanning, setScanning] = useState(false);
  const [assetSummary, setAssetSummary] = useState<HandoffAssetSummary | null>(initialAssetSummary);

  const hasSoloRisk = Boolean(
    (assetSummary?.counts?.soleCandidateIslandCount ?? 0) > 0 ||
    assetSummary?.candidateTasks?.some((c) => c.isSoleCandidate),
  );
  const effectiveAutoJoin = hasSoloRisk || autoJoinCandidateGroups;

  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSourceUserSelect = (val: unknown, options?: any[]) => {
    setSourceUserId((val as string) || '');
    setSourceUserOption(options?.[0] || null);
    setAssetSummary(null);
    setItemTargetUserMap({});
  };

  const handleTargetUserSelect = (val: unknown, options?: any[]) => {
    setTargetUserId((val as string) || '');
    setTargetUserOption(options?.[0] || null);
  };

  const createSplitChangeHandler = (id: string) => (val: unknown) => {
    handleSplitTargetChange(id, val);
  };

  const handleCandidateCheck = (c: any, checked: boolean) => {
    if (c.isSoleCandidate) return;
    if (checked) {
      setSelectedCandidateTaskIds([...selectedCandidateTaskIds, c.id]);
    } else {
      setSelectedCandidateTaskIds(selectedCandidateTaskIds.filter((id) => id !== c.id));
      removeSplitTarget(c.id);
    }
  };

  const handleAutoJoinChange = (c: boolean | 'indeterminate') => {
    setAutoJoinCandidateGroups(Boolean(c));
  };

  useEffect(() => {
    onTestHandlers?.({
      handleSourceUserSelect,
      handleTargetUserSelect,
      handleSplitTargetChange,
      removeSplitTarget,
      handleGoStep3,
      setAutoJoinCandidateGroups,
      setTransferStartedInstances,
      setSelectedCandidateTaskIds,
      setSelectedTaskIds,
      setSelectedInstanceIds,
      setHandoffScope,
      getEffectiveItemTargetUserMap,
      handleExecuteHandoff,
      handleScanAssets,
      handleCandidateCheck,
      handleAutoJoinChange,
      createSplitChangeHandler,
      setAssetSummary,
      setStep,
      setSourceUserId,
      setTargetUserId,
      setItemTargetUserMap,
      setReason,
    });
  });

  const resetState = () => {
    setStep(1);
    setRequestId(safeRandomUuid());
    setSourceUserId('');
    setTargetUserId('');
    setSourceUserOption(null);
    setTargetUserOption(null);
    setReason('');
    setAssetSummary(null);
    setHandoffScope('ALL');
    setSelectedTaskIds([]);
    setSelectedInstanceIds([]);
    setSelectedCandidateTaskIds([]);
    setItemTargetUserMap({});
    setAutoJoinCandidateGroups(true);
    setTransferStartedInstances(true);
    setErrorMessage(null);
  };

  const handleClose = () => {
    resetState();
    onOpenChange(false);
  };

  const handleScanAssets = async () => {
    setErrorMessage(null);
    if (!sourceUserId) {
      setErrorMessage('请选择离职或调岗移交员工');
      return;
    }

    setScanning(true);
    setItemTargetUserMap({});
    try {
      const summary = await taskGovernanceApi.scanUserAssets(sourceUserId);
      setAssetSummary(summary);
      setSelectedTaskIds((summary.directTasks || []).map((item) => item.id));
      const runningInsts = summary.startedInstances || [];
      setSelectedInstanceIds(runningInsts.map((i: any) => i.id));
      setSelectedCandidateTaskIds((summary.candidateTasks || []).map((c: any) => c.id));
      setStep(2);
    } catch (err: any) {
      setErrorMessage(err.message || '扫描员工在途资产失败，请重试');
    } finally {
      setScanning(false);
    }
  };

  const handleGoStep3 = () => {
    setErrorMessage(null);
    const candidateTasks = assetSummary?.candidateTasks || [];
    const soloCandidateTasks = candidateTasks.filter((c) => c.isSoleCandidate);
    if (soloCandidateTasks.length > 0) {
      const missingSolo = soloCandidateTasks.filter((c) => !selectedCandidateTaskIds.includes(c.id));
      if (missingSolo.length > 0) {
        setSelectedCandidateTaskIds((prev) => Array.from(new Set([...prev, ...soloCandidateTasks.map((c) => c.id)])));
      }
    }

    if (
      handoffScope === 'CUSTOM' &&
      selectedTaskIds.length === 0 &&
      selectedInstanceIds.length === 0 &&
      selectedCandidateTaskIds.length === 0
    ) {
      setErrorMessage('自定义交接模式下，请至少勾选 1 项待办任务、发起单据或候选任务');
      return;
    }
    setStep(3);
  };

  const handleGoConfirm = () => {
    setErrorMessage(null);
    if (!targetUserId) {
      setErrorMessage('请选择资产接收承接人');
      return;
    }
    if (targetUserId === sourceUserId) {
      setErrorMessage('接收承接人不能与离职移交人为同一人');
      return;
    }
    if (!reason || reason.trim().length < 5) {
      setErrorMessage('请输入离职交接凭据或事由说明（不少于 5 个字符）');
      return;
    }
    setStep(4);
  };

  const getEffectiveItemTargetUserMap = useCallback(() => {
    const activeTaskIds =
      handoffScope === 'CUSTOM'
        ? selectedTaskIds
        : (assetSummary?.directTasks || []).map((item) => item.id);
    const activeInstanceIds = transferStartedInstances
      ? handoffScope === 'CUSTOM'
        ? selectedInstanceIds
        : (assetSummary?.startedInstances || []).map((i) => i.id)
      : [];
    const activeCandidateIds = effectiveAutoJoin
      ? handoffScope === 'CUSTOM'
        ? selectedCandidateTaskIds
        : (assetSummary?.candidateTasks || []).map((c) => c.id)
      : [];
    const validAssetKeys = new Set([
      ...activeTaskIds,
      ...activeInstanceIds,
      ...activeCandidateIds,
    ]);

    const sanitized: Record<string, string> = {};
    for (const [key, uid] of Object.entries(itemTargetUserMap)) {
      if (validAssetKeys.has(key) && uid && uid.trim()) {
        sanitized[key] = uid.trim();
      }
    }
    return sanitized;
  }, [
    handoffScope,
    selectedTaskIds,
    selectedInstanceIds,
    selectedCandidateTaskIds,
    assetSummary,
    transferStartedInstances,
    effectiveAutoJoin,
    itemTargetUserMap,
  ]);

  const handleExecuteHandoff = async () => {
    setErrorMessage(null);
    setSubmitting(true);
    try {
      const effectiveMap = getEffectiveItemTargetUserMap();
      const res = await taskGovernanceApi.executeHandoff({
        requestId,
        sourceUserId,
        targetUserId,
        policy: {
          autoJoinCandidateGroups: effectiveAutoJoin,
          transferStartedInstances,
          handoffScope,
          selectedTaskIds: handoffScope === 'CUSTOM' ? selectedTaskIds : undefined,
          selectedInstanceIds: handoffScope === 'CUSTOM' ? selectedInstanceIds : undefined,
          selectedCandidateTaskIds: handoffScope === 'CUSTOM' ? selectedCandidateTaskIds : undefined,
          itemTargetUserMap: Object.keys(effectiveMap).length > 0 ? effectiveMap : undefined,
        },
        reason: reason.trim(),
      });

      toast.success(`离职交接执行成功，批次单号：${res.batchNo}`);
      onSuccess();
      resetState();
      onOpenChange(false);
    } catch (err: any) {
      setErrorMessage(err.message || '交接事务执行失败，已全量回滚');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={handleClose}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-[720px] p-0 flex flex-col h-full bg-background"
      >
        <SheetHeader className="p-4 border-b">
          <SheetTitle className="flex items-center gap-2 text-base font-semibold">
            <UserMinus className="h-5 w-5 text-primary" />
            {t('taskGov.handoff.wizardTitle', '离职人员在途待办与资产一键交接')}
          </SheetTitle>

          <div className="grid grid-cols-4 gap-2 pt-2 text-xs">
            {[
              { num: 1, title: t('taskGov.handoff.step1', '选离职人员') },
              { num: 2, title: t('taskGov.handoff.step2', '扫在途资产') },
              { num: 3, title: t('taskGov.handoff.step3', '配接收策略') },
              { num: 4, title: t('taskGov.handoff.step4', '确认执行') },
            ].map((s) => (
              <div
                key={s.num}
                className={`flex items-center gap-1.5 py-1 px-2 rounded-md transition-colors ${
                  step === s.num
                    ? 'bg-primary text-primary-foreground font-semibold'
                    : step > s.num
                    ? 'bg-muted text-foreground font-medium'
                    : 'text-muted-foreground'
                }`}
              >
                <span className="h-4 w-4 rounded-full border flex items-center justify-center text-[10px]">
                  {step > s.num ? '✓' : s.num}
                </span>
                <span className="truncate">{s.title}</span>
              </div>
            ))}
          </div>
        </SheetHeader>

        {errorMessage && (
          <div className="p-4 pb-0">
            <Alert variant="destructive" className="py-2.5">
              <AlertCircle className="h-4 w-4" />
              <AlertTitle className="text-xs font-semibold">交接操作受阻</AlertTitle>
              <AlertDescription className="text-xs">{errorMessage}</AlertDescription>
            </Alert>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {step === 1 && (
            <div className="space-y-4 py-2">
              <div className="rounded-md border bg-muted/30 p-3 space-y-1">
                <div className="font-semibold text-foreground">选择调岗或离职员工</div>
                <div className="text-muted-foreground text-[11px]">
                  系统将穿透扫描该员工名下所有直接在途待办、参与的候选角色组以及其作为发起人的在途审批单据。
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-medium">离职 / 调岗员工</Label>
                <MemberSelect
                  value={sourceUserId}
                  onChange={handleSourceUserSelect}
                  placeholder="搜索并选择离职移交人（支持已停用人员）..."
                  includeDisabled={true}
                  className="w-full"
                />
              </div>
            </div>
          )}

          {step === 2 && assetSummary && (() => {
            const directTasks = assetSummary.directTasks || [];
            const candidateTasks = assetSummary.candidateTasks || [];
            const startedInstances = assetSummary.startedInstances || [];
            const counts = assetSummary.counts || {
              directTasksCount: directTasks.length,
              candidateTasksCount: candidateTasks.length,
              startedInstancesCount: startedInstances.length,
              soleCandidateIslandCount: candidateTasks.filter((c) => c.isSoleCandidate).length,
            };

            return (
              <div className="space-y-4">
                {counts.soleCandidateIslandCount > 0 && (
                  <Alert variant="destructive" className="py-3 bg-red-950/20 border-red-500/50">
                    <ShieldAlert className="h-4 w-4 text-red-500" />
                    <AlertTitle className="text-xs font-bold text-red-600 dark:text-red-400">
                      🚨 探测到唯一候选人组孤岛风险！
                    </AlertTitle>
                    <AlertDescription className="text-xs text-red-600/90 dark:text-red-400/90">
                      该员工是 {counts.soleCandidateIslandCount} 个候选组的唯一有效成员。
                      其离职将导致后续节点无人可认领而彻底死锁！请务必在下一步勾选“自动将接收人加入候选组”。
                    </AlertDescription>
                  </Alert>
                )}

                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-lg border bg-card p-3">
                    <div className="text-muted-foreground text-[11px]">直接在途待办</div>
                    <div className="text-lg font-bold text-primary mt-1">
                      {counts.directTasksCount} <span className="text-xs font-normal text-muted-foreground">项</span>
                    </div>
                  </div>
                  <div className="rounded-lg border bg-card p-3">
                    <div className="text-muted-foreground text-[11px]">候选组关联任务</div>
                    <div className="text-lg font-bold text-amber-600 mt-1">
                      {counts.candidateTasksCount} <span className="text-xs font-normal text-muted-foreground">项</span>
                    </div>
                  </div>
                  <div className="rounded-lg border bg-card p-3">
                    <div className="text-muted-foreground text-[11px]">名下发起在途单据</div>
                    <div className="text-lg font-bold text-foreground mt-1">
                      {counts.startedInstancesCount} <span className="text-xs font-normal text-muted-foreground">笔</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between p-2.5 rounded-lg border bg-muted/40">
                  <div className="space-y-0.5">
                    <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                      交接范围模式
                      <Badge variant={handoffScope === 'ALL' ? 'default' : 'secondary'} className="text-[10px]">
                        {handoffScope === 'ALL' ? '全量交接' : '自定义勾选'}
                      </Badge>
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {handoffScope === 'ALL'
                        ? '默认将移交人名下所有直接待办与在途单据全量交接'
                        : '按需自由勾选待交接的具体在途待办与发起单据'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 bg-background p-1 rounded-md border shadow-sm">
                    <Button
                      type="button"
                      size="sm"
                      variant={handoffScope === 'ALL' ? 'default' : 'ghost'}
                      className="h-7 text-xs px-2.5"
                      onClick={() => {
                        setHandoffScope('ALL');
                        setSelectedTaskIds(directTasks.map((item) => item.id));
                        setSelectedInstanceIds(startedInstances.map((i) => i.id));
                      }}
                    >
                      全量交接
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={handoffScope === 'CUSTOM' ? 'default' : 'ghost'}
                      className="h-7 text-xs px-2.5"
                      onClick={() => setHandoffScope('CUSTOM')}
                    >
                      自定义勾选
                    </Button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="font-semibold text-foreground flex items-center justify-between">
                    <span>
                      直接在途待办清单 (
                      {handoffScope === 'CUSTOM'
                        ? `${selectedTaskIds.length} / ${directTasks.length} 已选`
                        : `${directTasks.length} 项`}
                      )
                    </span>
                    {handoffScope === 'CUSTOM' && directTasks.length > 0 && (
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 text-[11px] px-2"
                          onClick={() => setSelectedTaskIds(directTasks.map((item) => item.id))}
                        >
                          全选待办
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 text-[11px] px-2 text-muted-foreground"
                          onClick={() => {
                            setSelectedTaskIds([]);
                            removeSplitTargets(directTasks);
                          }}
                        >
                          清空待办
                        </Button>
                      </div>
                    )}
                  </div>
                  <div className="rounded-md border overflow-hidden max-h-48 overflow-y-auto">
                    <Table>
                      <TableHeader>
                        <TableRow className="bg-muted/30">
                          {handoffScope === 'CUSTOM' && (
                            <TableHead className="w-8">
                              <Checkbox
                                checked={
                                  directTasks.length > 0 &&
                                  directTasks.every((item) => selectedTaskIds.includes(item.id))
                                }
                                onCheckedChange={(checked) => {
                                  if (checked) {
                                    const allIds = Array.from(new Set([...selectedTaskIds, ...directTasks.map((item) => item.id)]));
                                    setSelectedTaskIds(allIds);
                                  } else {
                                    const set = new Set(directTasks.map((item) => item.id));
                                    setSelectedTaskIds(selectedTaskIds.filter((id) => !set.has(id)));
                                    removeSplitTargets(directTasks);
                                  }
                                }}
                              />
                            </TableHead>
                          )}
                          <TableHead className="text-[11px]">流程 / 任务</TableHead>
                          <TableHead className="text-[11px]">停留时长</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {directTasks.length === 0 ? (
                          <TableRow>
                            <TableCell
                              colSpan={handoffScope === 'CUSTOM' ? 3 : 2}
                              className="text-center text-muted-foreground py-4"
                            >
                              暂无直接待办
                            </TableCell>
                          </TableRow>
                        ) : (
                          directTasks.map((item) => (
                            <TableRow key={item.id}>
                              {handoffScope === 'CUSTOM' && (
                                <TableCell className="w-8">
                                  <Checkbox
                                    checked={selectedTaskIds.includes(item.id)}
                                    onCheckedChange={(checked) => {
                                      if (checked) {
                                        setSelectedTaskIds([...selectedTaskIds, item.id]);
                                      } else {
                                        setSelectedTaskIds(selectedTaskIds.filter((id) => id !== item.id));
                                        removeSplitTarget(item.id);
                                      }
                                    }}
                                  />
                                </TableCell>
                              )}
                              <TableCell className="text-xs">
                                <div className="font-medium">{item.name}</div>
                                <div className="text-[10px] text-muted-foreground font-mono">{item.processDefinitionKey}</div>
                              </TableCell>
                              <TableCell className="text-xs text-muted-foreground">
                                {item.stayDurationDesc || (item.stayDurationHours != null ? `${item.stayDurationHours} 小时` : '-')}
                              </TableCell>
                            </TableRow>
                          ))
                        )}
                      </TableBody>
                    </Table>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="font-semibold text-foreground flex items-center justify-between">
                    <span>
                      名下发起在途单据 (
                      {handoffScope === 'CUSTOM'
                        ? `${selectedInstanceIds.length} / ${startedInstances.length} 已选`
                        : `${startedInstances.length} 笔`}
                      )
                    </span>
                    {handoffScope === 'CUSTOM' && startedInstances.length > 0 && (
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 text-[11px] px-2"
                          onClick={() => setSelectedInstanceIds(startedInstances.map((i) => i.id))}
                        >
                          全选单据
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 text-[11px] px-2 text-muted-foreground"
                          onClick={() => {
                            setSelectedInstanceIds([]);
                            removeSplitTargets(startedInstances);
                          }}
                        >
                          清空单据
                        </Button>
                      </div>
                    )}
                  </div>
                  <div className="rounded-md border overflow-hidden max-h-48 overflow-y-auto">
                    <Table>
                      <TableHeader>
                        <TableRow className="bg-muted/30">
                          {handoffScope === 'CUSTOM' && (
                            <TableHead className="w-8">
                              <Checkbox
                                checked={
                                  startedInstances.length > 0 &&
                                  startedInstances.every((i) => selectedInstanceIds.includes(i.id))
                                }
                                onCheckedChange={(checked) => {
                                  if (checked) {
                                    const allIds = Array.from(new Set([...selectedInstanceIds, ...startedInstances.map((i) => i.id)]));
                                    setSelectedInstanceIds(allIds);
                                  } else {
                                    const set = new Set(startedInstances.map((i) => i.id));
                                    setSelectedInstanceIds(selectedInstanceIds.filter((id) => !set.has(id)));
                                    removeSplitTargets(startedInstances);
                                  }
                                }}
                              />
                            </TableHead>
                          )}
                          <TableHead className="text-[11px]">流程定义 / 业务单号</TableHead>
                          <TableHead className="text-[11px]">发起时间</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {startedInstances.length === 0 ? (
                          <TableRow>
                            <TableCell
                              colSpan={handoffScope === 'CUSTOM' ? 3 : 2}
                              className="text-center text-muted-foreground py-4"
                            >
                              暂无名下发起的在途单据
                            </TableCell>
                          </TableRow>
                        ) : (
                          startedInstances.map((inst) => (
                            <TableRow key={inst.id}>
                              {handoffScope === 'CUSTOM' && (
                                <TableCell className="w-8">
                                  <Checkbox
                                    checked={selectedInstanceIds.includes(inst.id)}
                                    onCheckedChange={(checked) => {
                                      if (checked) {
                                        setSelectedInstanceIds([...selectedInstanceIds, inst.id]);
                                      } else {
                                        setSelectedInstanceIds(selectedInstanceIds.filter((id) => id !== inst.id));
                                        removeSplitTarget(inst.id);
                                      }
                                    }}
                                  />
                                </TableCell>
                              )}
                              <TableCell className="text-xs">
                                <div className="font-medium">{inst.businessKey || inst.id}</div>
                                <div className="text-[10px] text-muted-foreground font-mono">{inst.processDefinitionKey}</div>
                              </TableCell>
                              <TableCell className="text-xs text-muted-foreground">
                                {inst.startTime ? new Date(inst.startTime).toLocaleString('zh-CN', { hour12: false }) : '-'}
                              </TableCell>
                            </TableRow>
                          ))
                        )}
                      </TableBody>
                    </Table>
                  </div>
                </div>

                {candidateTasks.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <div className="font-semibold text-foreground">
                        候选任务关联与孤岛扫描 ({candidateTasks.length})
                      </div>
                      {handoffScope === 'CUSTOM' && candidateTasks.length > 0 && (
                        <label className="flex items-center gap-1.5 text-xs cursor-pointer select-none">
                          <Checkbox
                            checked={
                              candidateTasks.length > 0 &&
                              candidateTasks.every((c) => selectedCandidateTaskIds.includes(c.id))
                            }
                            onCheckedChange={(checked) => {
                              if (checked) {
                                const allCandIds = Array.from(new Set([...selectedCandidateTaskIds, ...candidateTasks.map((c) => c.id)]));
                                setSelectedCandidateTaskIds(allCandIds);
                              } else {
                                const candSet = new Set(candidateTasks.map((c) => c.id));
                                setSelectedCandidateTaskIds(selectedCandidateTaskIds.filter((id) => !candSet.has(id)));
                                setItemTargetUserMap((prev) => {
                                  const next = { ...prev };
                                  for (const c of candidateTasks) delete next[c.id];
                                  return next;
                                });
                              }
                            }}
                          />
                          <span>全选候选任务</span>
                        </label>
                      )}
                    </div>
                    <div className="space-y-1">
                      {candidateTasks.map((c) => {
                        const isSole = Boolean(c.isSoleCandidate || (c as any).isSoloRisk);
                        const isSelected = isSole || selectedCandidateTaskIds.includes(c.id);
                        return (
                          <div
                            key={c.id}
                            className={`rounded-md border p-2 flex items-center justify-between ${
                              isSole ? 'bg-red-500/10 border-red-500/30' : 'bg-muted/20'
                            }`}
                          >
                            <div className="flex items-center gap-2">
                              {handoffScope === 'CUSTOM' && (
                                <Checkbox
                                  checked={isSelected}
                                  disabled={isSole}
                                  title={isSole ? '唯一候选人孤岛必须承接，不可取消勾选' : undefined}
                                  onCheckedChange={(checked) => handleCandidateCheck(c, Boolean(checked))}
                                />
                              )}
                              <div>
                                <div className="font-medium">{c.name}</div>
                                <div className="text-[10px] text-muted-foreground">候选组: {(c.groupIds || []).join(', ')}</div>
                              </div>
                            </div>
                            {c.isSoleCandidate ? (
                              <Badge variant="destructive" className="text-[10px] gap-1">
                                <AlertTriangle className="h-3 w-3" />
                                唯一成员孤岛
                              </Badge>
                            ) : (
                              <Badge variant="outline" className="text-[10px]">组内有多人</Badge>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {step === 3 && (() => {
            const allDirectTasks = assetSummary?.directTasks || [];
            const allCandidateTasks = assetSummary?.candidateTasks || [];
            const allStartedInstances = assetSummary?.startedInstances || [];

            const activeTasksForSplit = handoffScope === 'CUSTOM'
              ? allDirectTasks.filter((item) => selectedTaskIds.includes(item.id))
              : allDirectTasks;

            const activeCandidatesForSplit = effectiveAutoJoin
              ? (handoffScope === 'CUSTOM'
                  ? allCandidateTasks.filter((item) => selectedCandidateTaskIds.includes(item.id))
                  : allCandidateTasks)
              : [];

            const activeInstancesForSplit = transferStartedInstances
              ? (handoffScope === 'CUSTOM'
                  ? allStartedInstances.filter((i) => selectedInstanceIds.includes(i.id))
                  : allStartedInstances)
              : [];

            const hasAnySplitAssets = activeTasksForSplit.length > 0 || activeCandidatesForSplit.length > 0 || activeInstancesForSplit.length > 0;

            return (
              <div className="space-y-4 py-2">
                <div className="space-y-1.5">
                  <Label className="text-xs font-medium">资产接收承接人 <span className="text-destructive">*</span></Label>
                  <MemberSelect
                    value={targetUserId}
                    onChange={handleTargetUserSelect}
                    excludeIds={sourceExcludeIds}
                    placeholder="搜索并选择承接资产的在职员工..."
                    className="w-full"
                  />
                </div>

                {hasAnySplitAssets && (
                  <div className="rounded-md border p-3 space-y-3 bg-muted/20">
                    <div className="flex items-center justify-between">
                      <div className="font-semibold text-xs text-foreground">
                        按资产独立指定接收人（选填）
                      </div>
                      <span className="text-[11px] text-muted-foreground">
                        未单独指定项默认全交接给上方主接收人
                      </span>
                    </div>

                    {activeTasksForSplit.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-foreground flex items-center gap-1.5">
                          <span>直接在途待办</span>
                          <Badge variant="outline" className="text-[10px] py-0 px-1">{activeTasksForSplit.length}</Badge>
                        </div>
                        <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                          {activeTasksForSplit.map((task) => (
                            <div
                              key={task.id}
                              className="flex items-center justify-between gap-2 p-1.5 rounded border bg-background text-xs"
                            >
                              <div className="truncate flex-1">
                                <span className="font-medium text-foreground">{task.name}</span>
                                <span className="text-[10px] text-muted-foreground ml-1 font-mono">
                                  ({task.processDefinitionKey})
                                </span>
                              </div>
                              <div className="w-48 shrink-0">
                                <MemberSelect
                                  value={itemTargetUserMap[task.id] || ''}
                                  onChange={createSplitChangeHandler(task.id)}
                                  excludeIds={sourceExcludeIds}
                                  placeholder="跟随主接收人"
                                  allowClear={true}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {activeCandidatesForSplit.length > 0 && (
                      <div className="space-y-1.5 pt-2 border-t border-border/40">
                        <div className="text-[11px] font-medium text-foreground flex items-center gap-1.5">
                          <span>候选角色组关联任务</span>
                          <Badge variant="outline" className="text-[10px] py-0 px-1">{activeCandidatesForSplit.length}</Badge>
                        </div>
                        <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                          {activeCandidatesForSplit.map((cTask) => (
                            <div
                              key={cTask.id}
                              className="flex items-center justify-between gap-2 p-1.5 rounded border bg-background text-xs"
                            >
                              <div className="truncate flex-1">
                                <span className="font-medium text-foreground">{cTask.name || '候选任务'}</span>
                                <span className="text-[10px] text-muted-foreground ml-1 font-mono">
                                  ({cTask.processInstanceId})
                                </span>
                              </div>
                              <div className="w-48 shrink-0">
                                <MemberSelect
                                  value={itemTargetUserMap[cTask.id] || ''}
                                  onChange={createSplitChangeHandler(cTask.id)}
                                  excludeIds={sourceExcludeIds}
                                  placeholder="跟随主接收人"
                                  allowClear={true}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {activeInstancesForSplit.length > 0 && (
                      <div className="space-y-1.5 pt-2 border-t border-border/40">
                        <div className="text-[11px] font-medium text-foreground flex items-center gap-1.5">
                          <span>名下发起在途单据</span>
                          <Badge variant="outline" className="text-[10px] py-0 px-1">{activeInstancesForSplit.length}</Badge>
                        </div>
                        <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                          {activeInstancesForSplit.map((inst) => (
                            <div
                              key={inst.id}
                              className="flex items-center justify-between gap-2 p-1.5 rounded border bg-background text-xs"
                            >
                              <div className="truncate flex-1">
                                <span className="font-medium text-foreground">{inst.businessKey || inst.id}</span>
                                <span className="text-[10px] text-muted-foreground ml-1 font-mono">
                                  ({inst.processDefinitionKey})
                                </span>
                              </div>
                              <div className="w-48 shrink-0">
                                <MemberSelect
                                  value={itemTargetUserMap[inst.id] || ''}
                                  onChange={createSplitChangeHandler(inst.id)}
                                  excludeIds={sourceExcludeIds}
                                  placeholder="跟随主接收人"
                                  allowClear={true}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="rounded-md border p-3 space-y-1.5 bg-muted/20">
                  <div className="flex items-center justify-between">
                    <div className="font-semibold text-xs text-foreground">已选交接模式</div>
                    <Badge variant={handoffScope === 'ALL' ? 'default' : 'secondary'} className="text-[10px]">
                      {handoffScope === 'ALL' ? '全量交接' : '自定义勾选交接'}
                    </Badge>
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {handoffScope === 'ALL' ? (
                      `将全量移交全部待办 (${assetSummary?.directTasks?.length ?? 0} 项)、单据 (${assetSummary?.startedInstances?.length ?? 0} 笔) 与候选任务 (${assetSummary?.candidateTasks?.length ?? 0} 项)`
                    ) : (
                      <span>
                        已勾选待办 <span className="font-semibold text-foreground">{selectedTaskIds.length}</span> 项，在途单据 <span className="font-semibold text-foreground">{selectedInstanceIds.length}</span> 笔，候选任务 <span className="font-semibold text-foreground">{selectedCandidateTaskIds.length}</span> 项
                      </span>
                    )}
                  </div>
                  {handoffScope === 'CUSTOM' && (
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-auto p-0 text-[11px] text-primary"
                      onClick={() => setStep(2)}
                    >
                      ◄ 返回上一步调整勾选清单
                    </Button>
                  )}
                </div>

                <div className="rounded-md border p-3 space-y-3 bg-muted/20">
                  <div className="font-semibold">交接承接策略选项</div>
                  <label className="flex items-start gap-2 cursor-pointer">
                    <Checkbox
                      checked={effectiveAutoJoin}
                      disabled={hasSoloRisk}
                      onCheckedChange={handleAutoJoinChange}
                      className="mt-0.5"
                    />
                    <div>
                      <div className="font-medium text-foreground flex items-center gap-1.5">
                        自动将接收人加入对应的候选角色组 (强烈推荐)
                        {hasSoloRisk && (
                          <Badge variant="destructive" className="text-[10px] py-0 px-1.5">强制生效</Badge>
                        )}
                      </div>
                      <div className="text-muted-foreground text-[11px]">
                        解除因离职导致的“唯一候选人孤岛”死锁，保证后续审批流程顺畅流转。
                      </div>
                      {hasSoloRisk && (
                        <div className="text-[11px] text-destructive font-medium mt-1">
                          ⚠️ 探测到该员工存在唯一孤岛候选资产，系统强制要求将承接人自动加入候选组，防止任务彻底死锁失联。
                        </div>
                      )}
                    </div>
                  </label>

                  <label className="flex items-start gap-2 cursor-pointer">
                    <Checkbox
                      checked={transferStartedInstances}
                      onCheckedChange={(c) => setTransferStartedInstances(!!c)}
                      className="mt-0.5"
                    />
                    <div>
                      <div className="font-medium text-foreground">发起人在途单据管理权代管继承</div>
                      <div className="text-muted-foreground text-[11px]">
                        遵守法律合规不篡改原始发起人，在身份链路中授予接收人代管与驳回重填权限。
                      </div>
                    </div>
                  </label>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs font-medium">离职交接凭据与原因说明 <span className="text-destructive">*</span></Label>
                  <Textarea
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="请输入人事调令单号、离职工单号或交接批复说明（不少于 5 个字符）..."
                    rows={3}
                    className="text-xs resize-none"
                  />
                </div>
              </div>
            );
          })()}

          {step === 4 && assetSummary && (
            <div className="space-y-4 py-2">
              <div className="rounded-md border bg-muted/30 p-4 space-y-3">
                <div className="font-semibold text-sm text-foreground flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                  交接核对清单与原子事务快照
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs pt-1">
                  <div>
                    <span className="text-muted-foreground">离职移交人：</span>
                    <span className="font-semibold text-foreground ml-1">
                      {sourceUserOption?.name || '未知人员'}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">资产承接人：</span>
                    <span className="font-semibold text-primary ml-1">
                      {targetUserOption?.name || '未知人员'}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">交接范围模式：</span>
                    <Badge variant={handoffScope === 'ALL' ? 'default' : 'secondary'} className="text-[10px] ml-1">
                      {handoffScope === 'ALL' ? '全量一键交接' : '自定义勾选交接'}
                    </Badge>
                  </div>
                  <div>
                    <span className="text-muted-foreground">核销直接待办：</span>
                    <span className="font-semibold text-foreground ml-1">
                      {handoffScope === 'CUSTOM'
                        ? `${selectedTaskIds.length} 项`
                        : `${assetSummary?.directTasks?.length ?? 0} 项`}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">在途单据代管：</span>
                    <span className="font-semibold text-foreground ml-1">
                      {!transferStartedInstances
                        ? '不继承'
                        : handoffScope === 'CUSTOM'
                        ? `${selectedInstanceIds.length} 笔`
                        : `${assetSummary?.startedInstances?.length ?? 0} 笔`}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">候选任务承接：</span>
                    <span className="font-semibold text-foreground ml-1">
                      {handoffScope === 'CUSTOM'
                        ? `${selectedCandidateTaskIds.length} 项`
                        : `${assetSummary?.candidateTasks?.length ?? 0} 项`}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">自动加入候选组：</span>
                    <span className="font-semibold text-foreground ml-1">
                      {effectiveAutoJoin ? '已启用 (解除死锁)' : '未启用'}
                    </span>
                  </div>
                  {Object.keys(getEffectiveItemTargetUserMap()).length > 0 && (
                    <div>
                      <span className="text-muted-foreground">独立分流指派：</span>
                      <span className="font-semibold text-primary ml-1">
                        {Object.keys(getEffectiveItemTargetUserMap()).length} 项资产
                      </span>
                    </div>
                  )}
                </div>

                <div className="border-t pt-2 text-[11px] text-muted-foreground">
                  交接原因：{reason}
                </div>
              </div>

              <Alert className="py-2.5 bg-amber-50 dark:bg-amber-950/20 border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300">
                <AlertCircle className="h-4 w-4 text-amber-600" />
                <AlertTitle className="text-xs font-semibold">不可逆操作提示</AlertTitle>
                <AlertDescription className="text-xs">
                  交接将在单一数据库事务中原子执行，写入主批次台账与资产明细表，并即时生效。
                </AlertDescription>
              </Alert>
            </div>
          )}
        </div>

        <div className="p-4 border-t flex items-center justify-between bg-muted/10">
          <Button
            variant="outline"
            size="sm"
            onClick={step === 1 ? handleClose : () => setStep((s) => (s - 1) as any)}
            disabled={scanning || submitting}
          >
            {step === 1 ? (
              '取消'
            ) : (
              <>
                <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
                上一步
              </>
            )}
          </Button>

          {step === 1 && (
            <Button size="sm" onClick={handleScanAssets} disabled={scanning}>
              {scanning && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              下一步：智能扫描在途资产
              <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
            </Button>
          )}

          {step === 2 && (
            <Button size="sm" onClick={handleGoStep3}>
              下一步：指定接收策略
              <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
            </Button>
          )}

          {step === 3 && (
            <Button size="sm" onClick={handleGoConfirm}>
              下一步：确认清单
              <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
            </Button>
          )}

          {step === 4 && (
            <Button
              size="sm"
              onClick={handleExecuteHandoff}
              disabled={submitting}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              {submitting && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              ⚡ 立即执行原子交接
            </Button>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
};
