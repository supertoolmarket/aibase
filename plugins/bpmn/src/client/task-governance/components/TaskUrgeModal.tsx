import React, { useState, useEffect } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  Button,
  Label,
  Alert,
  AlertDescription,
  AlertTitle,
  MemberSelect,
  toast,
  useTranslation,
} from '@supertoolmarket/admin-ui';
import { Bell, AlertCircle, Clock, ShieldAlert, Loader2 } from 'lucide-react';
import { Checkbox, Textarea } from '../ui.js';
import { taskGovernanceApi, type PendingTaskItem } from '../task-governance.api.js';

interface TaskUrgeModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tasks: PendingTaskItem[];
  onSuccess: () => void;
  initialContent?: string;
}

export const TaskUrgeModal: React.FC<TaskUrgeModalProps> = ({
  open,
  onOpenChange,
  tasks,
  onSuccess,
  initialContent,
}) => {
  const { t } = useTranslation('ui');
  const channel = 'IN_APP';
  const [content, setContent] = useState<string>(initialContent ?? '');
  const [escalateToManager, setEscalateToManager] = useState<boolean>(false);
  const [managerId, setManagerId] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pendingTasks, setPendingTasks] = useState<PendingTaskItem[]>(tasks);
  const [cumulativeSuccessCount, setCumulativeSuccessCount] = useState<number>(0);

  const isBatch = pendingTasks.length > 1;
  const singleTask = pendingTasks.length === 1 ? pendingTasks[0] : null;

  useEffect(() => {
    if (open && tasks.length > 0) {
      setPendingTasks(tasks);
      setCumulativeSuccessCount(0);
      const isSingle = tasks.length === 1;
      const single = isSingle ? tasks[0] : null;
      if (single) {
        setContent(
          `【催办提醒】您有一项待办审批「${single.name}」已停留 ${single.stayDurationDesc}，请及时登录系统查阅并办理。`,
        );
        setEscalateToManager(single.stalenessLevel === 'CRITICAL_72H');
      } else {
        setContent(
          `【批量催办提醒】您负责的审批待办事项已出现滞留超时，请尽快登录系统查阅并办理。`,
        );
        setEscalateToManager(tasks.some((taskItem) => taskItem.stalenessLevel === 'CRITICAL_72H'));
      }
      setManagerId('');
      setErrorMessage(null);
    }
  }, [open, tasks]);

  const resetAndClose = () => {
    setManagerId('');
    setContent('');
    setErrorMessage(null);
    setCumulativeSuccessCount(0);
    onOpenChange(false);
  };

  const handleClose = resetAndClose;

  const isSingleCoolingDown = singleTask ? (singleTask.urgingCooldownRemainingSeconds ?? 0) > 0 : false;
  const cooldownMin = singleTask ? Math.ceil((singleTask.urgingCooldownRemainingSeconds ?? 0) / 60) : 0;

  const handleSubmit = async () => {
    setErrorMessage(null);
    if (pendingTasks.length === 0) return;

    if (singleTask && isSingleCoolingDown) {
      setErrorMessage(
        t('taskGov.urgeModal.coolingError', '该任务处于催办防骚扰保护期中，请在 {{min}} 分钟后再试。', {
          min: cooldownMin,
        }),
      );
      return;
    }

    setLoading(true);
    let successCount = 0;
    let skippedCount = 0;
    const errors: string[] = [];
    const failedTasks: PendingTaskItem[] = [];

    for (const taskItem of pendingTasks) {
      const cooling = Number(taskItem.urgingCooldownRemainingSeconds) > 0;
      if (cooling && isBatch) {
        skippedCount++;
        continue;
      }

      const canEscalate = Number(taskItem.stayDurationHours) >= 72;
      const taskEscalate = escalateToManager && canEscalate;

      try {
        await taskGovernanceApi.urgeTask({
          taskId: taskItem.id,
          channel,
          content: content.trim(),
          escalateToManager: taskEscalate,
          managerId: taskEscalate ? (managerId || undefined) : undefined,
          escalateToManagerId: taskEscalate ? (managerId || undefined) : undefined,
        });
        successCount++;
      } catch (itemErr: any) {
        failedTasks.push(taskItem);
        errors.push(`任务「${taskItem.name}」: ${itemErr.message || '催办失败'}`);
      }
    }

    const totalSuccess = cumulativeSuccessCount + successCount;
    if (successCount > 0) {
      setCumulativeSuccessCount(totalSuccess);
      onSuccess();
    }

    if (errors.length > 0) {
      setPendingTasks(failedTasks);
      let summary = `催办处理完成：本次成功 ${successCount} 项（累计成功 ${totalSuccess} 项）`;
      if (skippedCount > 0) summary += `，冷却跳过 ${skippedCount} 项`;
      summary += `，剩余失败 ${errors.length} 项（点击重试按钮仅处理失败项）：\n${errors.join('；\n')}`;
      setErrorMessage(summary);
    } else if (totalSuccess > 0) {
      let msg = t('taskGov.urgeModal.allSuccess', '催办申请已全部受理（共 {{count}} 项）', { count: totalSuccess });
      if (skippedCount > 0) {
        msg += t('taskGov.urgeModal.skippedCooling', '，跳过冷却中任务 {{count}} 项', { count: skippedCount });
      }
      toast.success(msg);
      resetAndClose();
    } else {
      setErrorMessage(t('taskGov.urgeModal.noUrgeable', '所选任务均处于冷却期或无法催办'));
    }
    setLoading(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <Bell className="h-5 w-5 text-amber-500" />
            {isBatch
              ? t('taskGov.urgeModal.titleBatch', '批量督办与催办 (待处理 {{count}} 项)', { count: pendingTasks.length })
              : t('taskGov.urgeModal.titleSingle', '待办审批督办与催办')}
          </DialogTitle>
        </DialogHeader>

        {errorMessage && (
          <Alert variant="destructive" className="py-2.5">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle className="text-xs font-semibold">{t('taskGov.urgeModal.blocked', '催办受阻')}</AlertTitle>
            <AlertDescription className="text-xs">{errorMessage}</AlertDescription>
          </Alert>
        )}

        {isSingleCoolingDown && !errorMessage && (
          <Alert className="py-2.5 bg-amber-50 dark:bg-amber-950/30 border-amber-200 text-amber-800 dark:text-amber-300">
            <Clock className="h-4 w-4 text-amber-600" />
            <AlertTitle className="text-xs font-semibold">
              {t('taskGov.urgeModal.coolingTitle', '频控防骚扰保护中')}
            </AlertTitle>
            <AlertDescription className="text-xs">
              {t(
                'taskGov.urgeModal.coolingDesc',
                '该任务最近已催办过，冷却倒计时还剩约 {{min}} 分钟。单日催办上限为 3 次。',
                { min: cooldownMin },
              )}
            </AlertDescription>
          </Alert>
        )}

        <div className="space-y-4 py-2 text-xs">
          <div className="rounded-md border bg-muted/40 p-3 space-y-1.5">
            {singleTask ? (
              <>
                <div className="flex justify-between items-center">
                  <span className="text-muted-foreground">{t('taskGov.urgeModal.node', '待办节点：')}</span>
                  <span className="font-semibold text-foreground">{singleTask.name}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-muted-foreground">{t('taskGov.urgeModal.assignee', '当前经办人：')}</span>
                  <span className="font-medium text-foreground">
                    {singleTask.assigneeName || singleTask.assignee || t('taskGov.urgeModal.unclaimed', '未认领')}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-muted-foreground">{t('taskGov.urgeModal.stayDuration', '停留时长：')}</span>
                  <span className="font-semibold text-amber-600 dark:text-amber-400">
                    {singleTask.stayDurationDesc}
                  </span>
                </div>
              </>
            ) : (
              <div>
                <div className="text-muted-foreground mb-1">
                  {cumulativeSuccessCount > 0
                    ? t('taskGov.urgeModal.taskListProgress', '本次处理清单（剩余 {{remain}} 项，已成功 {{success}} 项）：', {
                        remain: pendingTasks.length,
                        success: cumulativeSuccessCount,
                      })
                    : t('taskGov.urgeModal.taskList', '本次处理清单：')}
                </div>
                <div className="max-h-24 overflow-y-auto space-y-1">
                  {pendingTasks.map((taskItem) => (
                    <div key={taskItem.id} className="flex justify-between items-center py-0.5">
                      <span className="truncate max-w-[280px] font-medium">{taskItem.name}</span>
                      <span className="text-muted-foreground shrink-0 text-[11px]">
                        {taskItem.assigneeName || taskItem.assignee || '候选组'} ({taskItem.stayDurationDesc})
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-medium">{t('taskGov.urgeModal.channels', '推送渠道')}</Label>
              <span className="text-[11px] text-muted-foreground">
                {t('taskGov.urgeModal.channelsNote', '当前仅支持站内消息，外部渠道需配置网关插件')}
              </span>
            </div>
            <div className="flex flex-wrap gap-3">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="urge_channel"
                  checked={true}
                  readOnly
                  className="accent-primary"
                />
                <span className="font-medium text-foreground">
                  {t('taskGov.urgeModal.channelInApp', '站内信消息')}
                </span>
              </label>
              <label className="flex items-center gap-1.5 opacity-50 cursor-not-allowed" title="暂未接入外部网关适配器">
                <input type="radio" name="urge_channel" disabled readOnly checked={false} className="accent-primary cursor-not-allowed" />
                <span>{t('taskGov.urgeModal.channelWeCom', '企业微信')}</span>
                <span className="text-[10px] text-muted-foreground">{t('taskGov.urgeModal.notConnected', '(未接入)')}</span>
              </label>
              <label className="flex items-center gap-1.5 opacity-50 cursor-not-allowed" title="暂未接入外部网关适配器">
                <input type="radio" name="urge_channel" disabled readOnly checked={false} className="accent-primary cursor-not-allowed" />
                <span>{t('taskGov.urgeModal.channelDingTalk', '钉钉通知')}</span>
                <span className="text-[10px] text-muted-foreground">{t('taskGov.urgeModal.notConnected', '(未接入)')}</span>
              </label>
              <label className="flex items-center gap-1.5 opacity-50 cursor-not-allowed" title="暂未接入外部网关适配器">
                <input type="radio" name="urge_channel" disabled readOnly checked={false} className="accent-primary cursor-not-allowed" />
                <span>{t('taskGov.urgeModal.channelEmail', '邮件提醒')}</span>
                <span className="text-[10px] text-muted-foreground">{t('taskGov.urgeModal.notConnected', '(未接入)')}</span>
              </label>
              <label className="flex items-center gap-1.5 opacity-50 cursor-not-allowed" title="暂未接入外部网关适配器">
                <input type="radio" name="urge_channel" disabled readOnly checked={false} className="accent-primary cursor-not-allowed" />
                <span>{t('taskGov.urgeModal.channelSms', '短信通知')}</span>
                <span className="text-[10px] text-muted-foreground">{t('taskGov.urgeModal.notConnected', '(未接入)')}</span>
              </label>
              <label className="flex items-center gap-1.5 opacity-50 cursor-not-allowed" title="暂未接入外部网关适配器">
                <input type="radio" name="urge_channel" disabled readOnly checked={false} className="accent-primary cursor-not-allowed" />
                <span>{t('taskGov.urgeModal.channelAll', '全渠道推送')}</span>
                <span className="text-[10px] text-muted-foreground">{t('taskGov.urgeModal.notConnected', '(未接入)')}</span>
              </label>
            </div>
          </div>

          <div className="rounded-md border p-3 space-y-2 bg-background">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 cursor-pointer font-medium">
                <Checkbox
                  checked={escalateToManager}
                  onCheckedChange={(checked) => setEscalateToManager(!!checked)}
                />
                <span className="flex items-center gap-1 text-xs">
                  <ShieldAlert className="h-3.5 w-3.5 text-destructive" />
                  {t('taskGov.urgeModal.escalate', '严重滞留越级升级（同步抄送直属部门主管）')}
                </span>
              </label>
            </div>
            {escalateToManager && (
              <div className="pt-1.5 pl-6 space-y-1">
                <div className="flex justify-between items-center">
                  <Label className="text-[11px] text-muted-foreground">
                    {t('taskGov.urgeModal.escalateManagerLabel', '指定接收抄送的主管：')}
                  </Label>
                  <span className="text-[10px] text-muted-foreground">
                    {t('taskGov.urgeModal.escalateManagerOptional', '（可选，留空将由系统自动解析其直属主管）')}
                  </span>
                </div>
                {!isBatch && (
                  <MemberSelect
                    value={managerId}
                    onChange={setManagerId}
                    placeholder="可选，留空将自动查找经办人的直属主管..."
                    className="w-full text-xs"
                  />
                )}
                {isBatch && (
                  <div className="text-[11px] text-muted-foreground bg-muted/40 p-2 rounded">
                    {t(
                      'taskGov.urgeModal.escalateManagerBatchNote',
                      '批量模式下，系统将自动依次解析各个经办人的直属部门主管并分别抄送。',
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs font-medium">{t('taskGov.urgeModal.contentLabel', '催办附言备注')}</Label>
            <Textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={3}
              className="text-xs resize-none"
              placeholder={t('taskGov.urgeModal.contentPlaceholder', '请输入催办提醒内容...')}
            />
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" size="sm" onClick={handleClose} disabled={loading}>
            {t('taskGov.urgeModal.cancel', '取消')}
          </Button>
          <Button
            size="sm"
            onClick={handleSubmit}
            disabled={loading}
            className="bg-amber-600 hover:bg-amber-700 text-white"
          >
            {loading && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            {cumulativeSuccessCount > 0 && pendingTasks.length > 0
              ? t('taskGov.urgeModal.retryRemaining', '重试推送剩余 ({{count}} 项)', { count: pendingTasks.length })
              : isBatch
              ? t('taskGov.urgeModal.batchPush', '批量推送 ({{count}} 项)', { count: pendingTasks.length })
              : t('taskGov.urgeModal.sendNow', '立即推送催办')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
