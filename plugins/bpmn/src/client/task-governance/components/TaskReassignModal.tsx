import React, { useState } from 'react';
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
import { AlertCircle, UserCheck, Loader2 } from 'lucide-react';
import { Textarea } from '../ui.js';
import { taskGovernanceApi, type PendingTaskItem } from '../task-governance.api.js';
import { safeRandomUuid } from '../utils/random-uuid.js';

interface TaskReassignModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tasks: PendingTaskItem[];
  onSuccess: () => void;
  initialTargetUserId?: string;
  initialReason?: string;
}

export const TaskReassignModal: React.FC<TaskReassignModalProps> = ({
  open,
  onOpenChange,
  tasks,
  onSuccess,
  initialTargetUserId,
  initialReason,
}) => {
  const { t } = useTranslation('ui');
  const [targetUserId, setTargetUserId] = useState<string>(initialTargetUserId ?? '');
  const [reason, setReason] = useState<string>(initialReason ?? '');
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string>(() => safeRandomUuid());

  const resetAndClose = () => {
    setTargetUserId('');
    setReason('');
    setErrorMessage(null);
    setRequestId(safeRandomUuid());
    onOpenChange(false);
  };

  const handleClose = () => {
    resetAndClose();
  };

  const handleSubmit = async () => {
    setErrorMessage(null);
    if (!targetUserId) {
      setErrorMessage(t('taskGov.reassignModal.errorSelectUser', '请选择改派接收人'));
      return;
    }
    if (!reason || reason.trim().length < 5) {
      setErrorMessage(t('taskGov.reassignModal.errorReason', '请输入改派原因（至少 5 个字符）'));
      return;
    }

    setLoading(true);
    try {
      const taskIds = tasks.map((item) => item.id);
      await taskGovernanceApi.reassignTasks({
        requestId,
        taskIds,
        targetUserId,
        targetAssigneeId: targetUserId,
        reason: reason.trim(),
      });

      toast.success(
        t('taskGov.reassignModal.success', '成功改派 {{count}} 项待办任务', { count: taskIds.length }),
      );
      onSuccess();
      resetAndClose();
    } catch (err: any) {
      setErrorMessage(err.message || t('taskGov.reassignModal.errorFailed', '改派操作执行失败，请稍后重试'));
    } finally {
      setLoading(false);
    }
  };

  const isBatch = tasks.length > 1;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <UserCheck className="h-5 w-5 text-primary" />
            {isBatch
              ? t('taskGov.reassignModal.titleBatch', '批量改派在途待办 ({{count}} 项)', { count: tasks.length })
              : t('taskGov.reassignModal.titleSingle', '改派待办任务')}
          </DialogTitle>
        </DialogHeader>

        {errorMessage && (
          <Alert variant="destructive" className="py-2.5">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle className="text-xs font-semibold">{t('taskGov.reassignModal.blocked', '操作受阻')}</AlertTitle>
            <AlertDescription className="text-xs">{errorMessage}</AlertDescription>
          </Alert>
        )}

        <div className="space-y-4 py-2">
          <div className="rounded-md border bg-muted/40 p-3 text-xs space-y-1">
            <div className="text-muted-foreground">{t('taskGov.reassignModal.taskSummary', '本次改派任务：')}</div>
            <div className="font-medium max-h-24 overflow-y-auto space-y-1">
              {tasks.map((taskItem) => (
                <div key={taskItem.id} className="flex justify-between items-center py-0.5">
                  <span className="truncate max-w-[280px]">
                    {taskItem.businessKey ? `[${taskItem.businessKey}] ` : ''}{taskItem.name}
                  </span>
                  <span className="text-muted-foreground shrink-0 text-[11px]">
                    {taskItem.assigneeName || taskItem.assignee
                      ? t('taskGov.reassignModal.originalAssignee', '原经办人: {{name}}', { name: taskItem.assigneeName || taskItem.assignee })
                      : t('taskGov.reassignModal.candidatePool', '候选组待认领')}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs font-medium">
              {t('taskGov.reassignModal.newAssignee', '新接收人')} <span className="text-destructive">*</span>
            </Label>
            <MemberSelect
              value={targetUserId}
              onChange={setTargetUserId}
              placeholder={t('taskGov.reassignModal.newAssigneePlaceholder', '搜索选择租户内启用态成员...')}
              className="w-full"
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs font-medium">
              {t('taskGov.reassignModal.reason', '改派凭据与原因')} <span className="text-destructive">*</span>
            </Label>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t('taskGov.reassignModal.reasonPlaceholder', '请输入调岗/离职/应急改派原因说明（不少于 5 个字符，将计入合规审计日志）...')}
              rows={3}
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
            {t('taskGov.reassignModal.confirm', '确认改派')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
