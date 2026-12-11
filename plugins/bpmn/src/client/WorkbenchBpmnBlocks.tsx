import React, { useEffect, useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowRight,
  Bell,
  CheckSquare,
  Clock,
  FileText,
  GitBranch,
  Play,
  Send,
  UserCheck,
  X,
  Eye,
  Check,
  Search,
  RefreshCw,
  Calendar,
  User,
  Briefcase,
  Layers,
  CreditCard,
  Plane,
  FileCheck,
  AlertCircle,
  ExternalLink,
  ChevronRight,
  Laptop,
} from 'lucide-react';
import { apiGet, apiPost, spaNavigate, useAuthStore } from '@supertoolmarket/admin-ui';
import { ApprovalMemberNotice, useMemberlessMaintenance } from './ApprovalMemberBoundary.js';
import { DelegationRules } from './task-governance/components/DelegationRules.js';

interface TodoItem {
  id?: string;
  taskId?: string;
  procInstId?: string;
  instName?: string;
  defName?: string;
  processName?: string;
  name?: string;
  taskName?: string;
  starterName?: string;
  createTime?: string;
  priority?: number;
  category?: string;
}

interface ApplicationItem {
  id?: string;
  procInstId?: string;
  processInstanceId?: string;
  defName?: string;
  processDefinitionName?: string;
  name?: string;
  starterName?: string;
  startTime?: string;
  createTime?: string;
  status?: string;
  currentNodeName?: string;
}

interface CcItem {
  id?: string;
  procInstId?: string;
  processName?: string;
  title?: string;
  starterName?: string;
  createTime?: string;
  read?: boolean;
}

interface ProcessDef {
  id?: string;
  code?: string;
  key?: string;
  name?: string;
  description?: string;
  category?: string;
}

export function formatRelativeTime(dateStr?: string): string {
  if (!dateStr) return '-';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  if (diffMs < 0) return '刚刚';
  const diffSec = Math.floor(diffMs / 1000);
  const lang = (typeof document !== 'undefined' ? document.documentElement.lang : '') || 'zh';
  const isEn = lang.toLowerCase().startsWith('en');
  const isJa = lang.toLowerCase().startsWith('ja');
  if (diffSec < 60) return isEn ? 'Just now' : isJa ? 'たった今' : '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return isEn ? `${diffMin}m ago` : isJa ? `${diffMin} 分前` : `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return isEn ? `${diffHour}h ago` : isJa ? `${diffHour} 時間前` : `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return isEn ? `${diffDay}d ago` : isJa ? `${diffDay} 日前` : `${diffDay} 天前`;
  return isEn ? `${d.getMonth() + 1}/${d.getDate()}` : isJa ? `${d.getMonth() + 1}月${d.getDate()}日` : `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function getProcessCategoryIcon(name: string = '') {
  if (/报销|费|财|款|expense|reimburs|経費|精算/i.test(name)) {
    return { icon: CreditCard, color: 'text-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200/60' };
  }
  if (/假|差|出差|leave|travel|休暇|出張/i.test(name)) {
    return { icon: Plane, color: 'text-sky-600 bg-sky-50 dark:bg-sky-950/40 border-sky-200/60' };
  }
  if (name.includes('采') || name.includes('设') || name.includes('物') || name.includes('机')) {
    return { icon: Laptop, color: 'text-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200/60' };
  }
  if (name.includes('合') || name.includes('章') || name.includes('法')) {
    return { icon: FileCheck, color: 'text-violet-600 bg-violet-50 dark:bg-violet-950/40 border-violet-200/60' };
  }
  return { icon: FileText, color: 'text-amber-600 bg-amber-50 dark:bg-amber-950/40 border-amber-200/60' };
}

export const DelegationRulesDialog: React.FC<{
  open: boolean;
  onClose: () => void;
  onTotalUpdate?: (total: number) => void;
}> = ({ open, onClose, onTotalUpdate }) => {
  const { i18n } = useTranslation();
  const langKey = (i18n.language || 'zh').slice(0, 2);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[85vh] flex flex-col rounded-xl border bg-card shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b">
          <div className="flex items-center gap-2 font-semibold text-sm text-foreground">
            <UserCheck className="size-4.5 text-primary" />
            <span>{langKey === 'en' ? 'Personal Approval Delegation Rules' : langKey === 'ja' ? '個人承認代理ルール' : '个人审批委托规则'}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground cursor-pointer rounded-md p-1 hover:bg-muted transition-colors"
          >
            <X className="size-4.5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-6">
          <DelegationRules selfOnly onTotalUpdate={onTotalUpdate} />
        </div>
      </div>
    </div>
  );
};

export const WorkbenchBpmnActionBar: React.FC = () => {
  const maintenance = useMemberlessMaintenance();
  return maintenance ? null : <MemberWorkbenchBpmnActionBar/>;
};

const MemberWorkbenchBpmnActionBar: React.FC = () => {
  const { i18n } = useTranslation();
  const langKey = (i18n.language || 'zh').slice(0, 2);
  const [delegationOpen, setDelegationOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setDelegationOpen(true)}
        data-testid="workbench-delegation-btn"
        className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-border bg-background hover:bg-muted text-xs font-medium cursor-pointer transition-colors"
      >
        <UserCheck className="size-3.5 text-primary" />
        <span>{langKey === 'en' ? 'Delegation' : langKey === 'ja' ? '代理設定' : '审批委托'}</span>
      </button>
      <button
        type="button"
        onClick={() => spaNavigate('/bpm/launch')}
        data-testid="workbench-launch-btn"
        className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg border border-border bg-background hover:bg-muted text-xs font-medium cursor-pointer transition-colors"
      >
        <Send className="size-3.5 text-primary" />
        <span>{langKey === 'en' ? 'Launch Request' : langKey === 'ja' ? '新規申請' : '发起申请'}</span>
      </button>
      <button
        type="button"
        onClick={() => spaNavigate('/bpm/todo')}
        data-testid="workbench-todo-btn"
        className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium cursor-pointer shadow-xs transition-colors"
      >
        <CheckSquare className="size-3.5" />
        <span>{langKey === 'en' ? 'To-Do Center' : langKey === 'ja' ? '承認センター' : '待办中心'}</span>
      </button>

      <DelegationRulesDialog open={delegationOpen} onClose={() => setDelegationOpen(false)} />
    </>
  );
};

export const QuickTaskViewModal: React.FC<{
  task: TodoItem | null;
  onClose: () => void;
  onActionComplete: () => void;
}> = ({ task, onClose, onActionComplete }) => {
  const [loading, setLoading] = useState(true);
  const [taskContext, setTaskContext] = useState<any>(null);
  const [comment, setComment] = useState('同意');
  const [submitting, setSubmitting] = useState(false);
  const [actionMsg, setActionMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const taskId = task?.id || task?.taskId || '';

  useEffect(() => {
    if (!taskId) return;
    setLoading(true);
    setActionMsg(null);
    apiGet<any>(`/bpmn/tasks/${encodeURIComponent(taskId)}/context`)
      .then((res) => {
        setTaskContext(res?.data || res);
      })
      .catch((err) => {
        setTaskContext(null);
      })
      .finally(() => {
        setLoading(false);
      });
  }, [taskId]);

  const handleAct = async (action: 'agree' | 'reject') => {
    if (!taskId) return;
    setSubmitting(true);
    setActionMsg(null);
    try {
      await apiPost(`/bpmn/tasks/${encodeURIComponent(taskId)}/act`, {
        action,
        comment: comment.trim() || (action === 'agree' ? '同意' : '驳回'),
      });
      setActionMsg({
        type: 'success',
        text: action === 'agree' ? '✅ 审批已通过！' : '⚠️ 已完成驳回处理',
      });
      setTimeout(() => {
        onActionComplete();
        onClose();
      }, 700);
    } catch (err: any) {
      setActionMsg({
        type: 'error',
        text: err?.message || '操作失败，请前往全屏办理页处理',
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (!task) return null;

  const title = task.instName || task.name || '待办审批单据';
  const nodeName = task.name || '当前审批节点';
  const starter = task.starterName || '系统发起人';
  const variables = taskContext?.variables || {};
  const variableEntries = Object.entries(variables).filter(
    ([k]) => !k.startsWith('_') && typeof variables[k] !== 'object',
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-xl border bg-card text-card-foreground shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 弹窗顶栏 */}
        <div className="flex items-center justify-between px-6 py-4 border-b bg-muted/20">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <CheckSquare className="size-4.5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold truncate text-foreground">{title}</div>
              <div className="text-xs text-muted-foreground">任务流水号：{taskId}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground cursor-pointer rounded-md p-1.5 hover:bg-muted transition-colors"
          >
            <X className="size-4.5" />
          </button>
        </div>

        {/* 弹窗内容流 */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {actionMsg && (
            <div
              className={`p-3 rounded-lg text-xs font-medium ${
                actionMsg.type === 'success'
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                  : 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
              }`}
            >
              {actionMsg.text}
            </div>
          )}

          {/* 基本要素卡片 */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3.5 rounded-xl border bg-muted/15 text-xs">
            <div>
              <span className="text-muted-foreground block text-[11px]">发起人员</span>
              <span className="font-medium text-foreground truncate mt-0.5 flex items-center gap-1">
                <User className="size-3 text-muted-foreground" />
                {starter}
              </span>
            </div>
            <div>
              <span className="text-muted-foreground block text-[11px]">当前审批环节</span>
              <span className="font-semibold text-primary truncate mt-0.5 block">{nodeName}</span>
            </div>
            <div>
              <span className="text-muted-foreground block text-[11px]">到达时间</span>
              <span className="font-medium text-foreground mt-0.5 block">
                {formatRelativeTime(task.createTime)}
              </span>
            </div>
            <div>
              <span className="text-muted-foreground block text-[11px]">紧急程度</span>
              <span className="inline-block mt-0.5 px-2 py-0.5 rounded text-[10px] font-medium bg-amber-500/10 text-amber-600 dark:text-amber-400">
                正常流转
              </span>
            </div>
          </div>

          {/* 表单数据预览 */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
              <FileText className="size-3.5 text-primary" />
              <span>业务单据核心内容</span>
            </div>
            {variableEntries.length > 0 ? (
              <div className="rounded-xl border divide-y text-xs">
                {variableEntries.map(([k, v]) => (
                  <div key={k} className="flex justify-between p-2.5 px-3.5">
                    <span className="text-muted-foreground font-medium">{k}</span>
                    <span className="font-mono text-foreground font-medium">{String(v)}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed p-4 text-center text-xs text-muted-foreground bg-muted/10">
                暂无额外结构化表单字段，可直接查阅下方流转动态或审批处理
              </div>
            )}
          </div>

          {/* 流转动态节点 */}
          <div className="space-y-2.5">
            <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
              <Clock className="size-3.5 text-primary" />
              <span>审批流转轨迹</span>
            </div>
            <div className="relative pl-6 space-y-3 before:absolute before:left-2 before:top-2 before:bottom-2 before:w-0.5 before:bg-border">
              <div className="relative flex items-start gap-2">
                <span className="absolute -left-6 top-1 flex size-4 items-center justify-center rounded-full bg-emerald-500 text-white text-[9px]">
                  ✓
                </span>
                <div>
                  <div className="text-xs font-medium text-foreground">提交发起申请</div>
                  <div className="text-[11px] text-muted-foreground">发起人：{starter}</div>
                </div>
              </div>
              <div className="relative flex items-start gap-2">
                <span className="absolute -left-6 top-1 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground text-[9px] animate-pulse">
                  ●
                </span>
                <div>
                  <div className="text-xs font-semibold text-primary">{nodeName}（当前节点）</div>
                  <div className="text-[11px] text-muted-foreground">待您审阅核批</div>
                </div>
              </div>
              <div className="relative flex items-start gap-2 opacity-60">
                <span className="absolute -left-6 top-1 flex size-4 items-center justify-center rounded-full border border-muted-foreground/60 bg-background text-[9px]">
                  ○
                </span>
                <div>
                  <div className="text-xs text-muted-foreground">流转办结归档</div>
                </div>
              </div>
            </div>
          </div>

          {/* 快捷审批意见输入 */}
          <div className="space-y-2 pt-2 border-t">
            <label className="text-xs font-medium text-foreground block">快捷审批意见</label>
            <input
              type="text"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="请填写审批签署意见（如：同意）..."
              className="w-full h-9 px-3 rounded-lg border bg-background text-xs focus:outline-hidden focus:ring-1 focus:ring-primary"
            />
          </div>
        </div>

        {/* 弹窗底栏操作 */}
        <div className="flex items-center justify-between px-6 py-3.5 border-t bg-muted/20">
          <button
            type="button"
            onClick={() => {
              onClose();
              spaNavigate(`/bpm/handle?taskId=${encodeURIComponent(taskId)}`);
            }}
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
          >
            <ExternalLink className="size-3.5" />
            <span>进入全屏深入办理</span>
          </button>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleAct('reject')}
              className="h-8 px-3.5 rounded-lg border border-destructive/40 text-destructive hover:bg-destructive/10 text-xs font-medium cursor-pointer transition-colors disabled:opacity-50"
            >
              驳回
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleAct('agree')}
              className="h-8 px-4 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium cursor-pointer shadow-xs transition-colors disabled:opacity-50 flex items-center gap-1.5"
            >
              <Check className="size-3.5" />
              <span>同意通过</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const BPMN_WORKBENCH_COPY = {
  zh: {
    kpiTodo: '待我审批',
    kpiTodoSubSome: (n: number) => `含 ${n} 项待办事项`,
    kpiTodoSubEmpty: '当前待办已清空',
    kpiMy: '我发起的',
    kpiMySubSome: (n: number) => `累计流转 ${n} 项单据`,
    kpiMySubEmpty: '暂无申请单据',
    kpiDefs: '可用业务流程',
    kpiDefsSub: (n: number) => `${n} 类常用表单模板`,
    kpiMsg: '未读知会与消息',
    kpiMsgSub: '流转知会与重要消息',
    quickLaunchFallbackDesc: '一键快速发起审批单据',
    tabTodo: '待我审批',
    tabMy: '我发起的',
    tabCc: '抄送知会',
    searchPlaceholder: '搜索单据、流程或发起人...',
    refreshTitle: '刷新列表',
    loadingTodos: '正在加载待办...',
    emptyTodoTitle: '当前暂无待处理审批事项',
    emptyTodoDesc: '所有待办任务已全部办结，请享受轻松的工作时光',
    systemStarter: '系统发起',
    pendingBadge: '待处理',
    nodePrefix: '节点：',
    viewDetail: '查看详情',
    handleNow: '立即办理',
    emptyMy: '您暂未发起任何流程申请',
    defaultAppTitle: '流程申请',
    startedAt: '发起于 ',
    currentNode: '当前：',
    inReview: '审批中',
    viewProgress: '查看进度',
    emptyCc: '暂无抄送或知会记录',
    defaultNodeName: '审批节点',
    ccDefaultTitle: '抄送知会单据',
    ccStarterPrefix: '发起人：',
    ccEmployeeFallback: '员工',
    ccBadge: '知会单',
    footerTip: '提示：在待办列表右侧点击【查看详情】可免跳页就地审阅办理',
    goTodo: '前往待办中心',
    goMy: '前往我的申请',
    goCc: '前往抄送中心',
    quickLaunchTitle: '常用业务发起',
    quickLaunchDesc: '一键快速提报办公单据',
    quickLaunchAll: (n: number) => `全部 (${n})`,
    quickLaunchEmpty: '当前租户尚未发布业务流程模板',
    quickLaunchCreate: '前往流程管理创建',
    delegationTitle: '个人审批委托助手',
    delegationDesc: '保障出差休假时单据时效',
    delegationStatusLabel: '当前委托状态',
    delegationActive: '委托代理中',
    delegationNormal: '在岗正常审批',
    delegationHint: '休假或出差前可指定同事代批，审批权限在授权周期内自动委派，避免全公司流程停滞。',
    delegationBtn: '设置审批委托规则',
  },
  en: {
    kpiTodo: 'Pending My Approval',
    kpiTodoSubSome: (n: number) => `${n} pending items`,
    kpiTodoSubEmpty: 'All caught up',
    kpiMy: 'My Applications',
    kpiMySubSome: (n: number) => `${n} total requests`,
    kpiMySubEmpty: 'No applications yet',
    kpiDefs: 'Available Workflows',
    kpiDefsSub: (n: number) => `${n} published templates`,
    kpiMsg: 'Unread CC & Notices',
    kpiMsgSub: 'CC notices and important updates',
    quickLaunchFallbackDesc: 'Quickly submit an approval request',
    tabTodo: 'To-Do',
    tabMy: 'My Requests',
    tabCc: 'CC to Me',
    searchPlaceholder: 'Search requests, workflows, or starters...',
    refreshTitle: 'Refresh list',
    loadingTodos: 'Loading tasks...',
    emptyTodoTitle: 'No pending approval tasks',
    emptyTodoDesc: 'All pending tasks are completed. Enjoy your day!',
    systemStarter: 'System',
    pendingBadge: 'Pending',
    nodePrefix: 'Node: ',
    viewDetail: 'Details',
    handleNow: 'Handle',
    emptyMy: 'You have not submitted any workflow requests yet',
    defaultAppTitle: 'Workflow Request',
    startedAt: 'Started ',
    currentNode: 'Current: ',
    inReview: 'In Review',
    viewProgress: 'Progress',
    emptyCc: 'No CC or notification records',
    defaultNodeName: 'Approval Node',
    ccDefaultTitle: 'CC Notice',
    ccStarterPrefix: 'Starter: ',
    ccEmployeeFallback: 'Member',
    ccBadge: 'CC',
    footerTip: 'Tip: Click "Details" on the right to review and approve inline without leaving this page',
    goTodo: 'Go to To-Do Center',
    goMy: 'Go to My Requests',
    goCc: 'Go to CC Center',
    quickLaunchTitle: 'Quick Launch',
    quickLaunchDesc: 'Submit common business requests',
    quickLaunchAll: (n: number) => `All (${n})`,
    quickLaunchEmpty: 'No workflow templates published for this tenant yet',
    quickLaunchCreate: 'Create in Process Management',
    delegationTitle: 'Approval Delegation',
    delegationDesc: 'Keep approvals moving while away',
    delegationStatusLabel: 'Delegation Status',
    delegationActive: 'Delegating',
    delegationNormal: 'Active (Normal)',
    delegationHint: 'Assign a colleague to approve on your behalf during leave or travel so workflows never stall.',
    delegationBtn: 'Configure Delegation Rules',
  },
  ja: {
    kpiTodo: '承認待ち',
    kpiTodoSubSome: (n: number) => `${n} 件のタスク`,
    kpiTodoSubEmpty: '未処理タスクなし',
    kpiMy: '自分の申請',
    kpiMySubSome: (n: number) => `合計 ${n} 件の申請`,
    kpiMySubEmpty: '申請データなし',
    kpiDefs: '利用可能なワークフロー',
    kpiDefsSub: (n: number) => `${n} 種類のテンプレート`,
    kpiMsg: '未読の共有・通知',
    kpiMsgSub: '共有通知と重要なお知らせ',
    quickLaunchFallbackDesc: 'ワンクリックで申請を作成',
    tabTodo: '承認待ち',
    tabMy: '自分の申請',
    tabCc: '共有 (CC)',
    searchPlaceholder: '申請、フロー、または申請者を検索...',
    refreshTitle: 'リストを更新',
    loadingTodos: 'タスクを読み込み中...',
    emptyTodoTitle: '現在承認待ちのタスクはありません',
    emptyTodoDesc: 'すべての承認タスクが完了しています',
    systemStarter: 'システム',
    pendingBadge: '未処理',
    nodePrefix: 'ノード：',
    viewDetail: '詳細',
    handleNow: '処理する',
    emptyMy: 'まだワークフロー申請がありません',
    defaultAppTitle: 'ワークフロー申請',
    startedAt: '申請日時 ',
    currentNode: '現在：',
    inReview: '承認中',
    viewProgress: '進捗を見る',
    emptyCc: '共有・通知履歴はありません',
    defaultNodeName: '承認ノード',
    ccDefaultTitle: '共有通知',
    ccStarterPrefix: '申請者：',
    ccEmployeeFallback: 'メンバー',
    ccBadge: '共有',
    footerTip: 'ヒント：右側の「詳細」をクリックすると、ページを移動せずその場で承認処理ができます',
    goTodo: '承認センターへ',
    goMy: '自分の申請へ',
    goCc: '共有センターへ',
    quickLaunchTitle: 'クイック申請',
    quickLaunchDesc: 'よく使う業務申請を素早く起票',
    quickLaunchAll: (n: number) => `すべて (${n})`,
    quickLaunchEmpty: 'このテナントにはまだワークフローテンプレートが公開されていません',
    quickLaunchCreate: 'プロセス管理で作成',
    delegationTitle: '承認代理アシスタント',
    delegationDesc: '休暇・出張時も承認遅延を防止',
    delegationStatusLabel: '現在の代理設定',
    delegationActive: '代理承認中',
    delegationNormal: '通常承認中',
    delegationHint: '休暇や出張前に代理承認者を指定することで、承認フローの停滞を防げます。',
    delegationBtn: '代理ルールを設定',
  },
} as const;

interface WorkbenchBpmnDashboardProps {
  context?: { tenant?: { id?: string } | null };
  onTestHandlers?: (handlers: any) => void;
}

export const WorkbenchBpmnDashboard: React.FC<WorkbenchBpmnDashboardProps> = props => {
  const maintenance = useMemberlessMaintenance();
  return maintenance ? <ApprovalMemberNotice/> : <MemberWorkbenchBpmnDashboard {...props}/>;
};

const MemberWorkbenchBpmnDashboard: React.FC<WorkbenchBpmnDashboardProps> = ({
  context,
  onTestHandlers,
}) => {
  const { i18n } = useTranslation();
  const langKey = (i18n.language || 'zh').slice(0, 2) as 'zh' | 'en' | 'ja';
  const c = BPMN_WORKBENCH_COPY[langKey] || BPMN_WORKBENCH_COPY.zh;

  const storeTenantId = useAuthStore((s) => s.currentTenant?.id);
  const storeAccountId = useAuthStore((s) => s.account?.id);
  const hadSessionRef = React.useRef(Boolean(storeAccountId));
  if (storeAccountId) {
    hadSessionRef.current = true;
  }
  const tenantId = context?.tenant?.id ?? storeTenantId;

  const [activeTab, setActiveTab] = useState<'todo' | 'my' | 'cc'>('todo');
  const [todoList, setTodoList] = useState<TodoItem[]>([]);
  const [todoTotal, setTodoTotal] = useState<number>(0);
  const [myList, setMyList] = useState<ApplicationItem[]>([]);
  const [myTotal, setMyTotal] = useState<number>(0);
  const [ccList, setCcList] = useState<CcItem[]>([]);
  const [ccTotal, setCcTotal] = useState<number>(0);
  const [defs, setDefs] = useState<ProcessDef[]>([]);
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const [hasDelegation, setHasDelegation] = useState<boolean>(false);
  const [loading, setLoading] = useState(true);
  const [searchKeyword, setSearchKeyword] = useState('');

  const [previewTask, setPreviewTask] = useState<TodoItem | null>(null);
  const [delegationOpen, setDelegationOpen] = useState(false);

  const loadData = () => {
    // Do not refetch workbench data when a previously active session just logged out
    if (hadSessionRef.current && !useAuthStore.getState().account && !context?.tenant?.id) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);

    const safeGet = (url: string) => apiGet<any>(url).catch(() => null);

    Promise.all([
      safeGet('/bpmn/my-todo?page=1&pageSize=15'),
      safeGet('/bpmn/my-applications?page=1&pageSize=15'),
      safeGet('/bpmn/cc/mine?page=1&pageSize=10'),
      safeGet('/bpmn/defs/launchable'),
      safeGet('/message/unread-count'),
      safeGet('/bpmn/ops/delegation/my-rules'),
    ])
      .then(([todoRes, myRes, ccRes, defsRes, msgRes, delRes]) => {
        if (cancelled) return;
        const todos = Array.isArray(todoRes?.items) ? todoRes.items : [];
        setTodoList(todos);
        setTodoTotal(todoRes?.total ?? todos.length);

        const myItems = Array.isArray(myRes?.items) ? myRes.items : [];
        setMyList(myItems);
        setMyTotal(myRes?.total ?? myItems.length);

        const ccItems = Array.isArray(ccRes?.items) ? ccRes.items : [];
        setCcList(ccItems);
        setCcTotal(ccRes?.total ?? ccItems.length);

        const defItems = Array.isArray(defsRes?.items) ? defsRes.items : [];
        setDefs(defItems);

        setUnreadCount(typeof msgRes?.count === 'number' ? msgRes.count : null);

        const rules = Array.isArray(delRes?.items) ? delRes.items : [];
        setHasDelegation(rules.some((r: any) => r.status === 'ACTIVE'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  };

  useEffect(() => {
    return loadData();
  }, [tenantId]);

  useEffect(() => {
    onTestHandlers?.({
      setActiveTab,
      setTodoList,
      setTodoTotal,
      setMyList,
      setMyTotal,
      setCcList,
      setCcTotal,
      setDefs,
      setUnreadCount,
      setHasDelegation,
      setSearchKeyword,
      setPreviewTask,
      setDelegationOpen,
      handleKpiClick,
      loadData,
      kpis,
    });
  });

  const kpis = [
    {
      id: 'todo',
      label: c.kpiTodo,
      value: loading ? '—' : todoTotal,
      subText: todoTotal > 0 ? c.kpiTodoSubSome(todoTotal) : c.kpiTodoSubEmpty,
      icon: CheckSquare,
      color: 'text-amber-600 bg-amber-500/10 border-amber-500/20',
      activeTab: 'todo' as const,
    },
    {
      id: 'my',
      label: c.kpiMy,
      value: loading ? '—' : myTotal,
      subText: myTotal > 0 ? c.kpiMySubSome(myTotal) : c.kpiMySubEmpty,
      icon: Send,
      color: 'text-sky-600 bg-sky-500/10 border-sky-500/20',
      activeTab: 'my' as const,
    },
    {
      id: 'defs',
      label: c.kpiDefs,
      value: loading ? '—' : defs.length,
      subText: c.kpiDefsSub(defs.length),
      icon: GitBranch,
      color: 'text-emerald-600 bg-emerald-500/10 border-emerald-500/20',
      action: () => spaNavigate('/bpm/launch'),
    },
    {
      id: 'msg',
      label: c.kpiMsg,
      value: unreadCount !== null ? unreadCount : loading ? '—' : 0,
      subText: c.kpiMsgSub,
      icon: Bell,
      color: 'text-violet-600 bg-violet-500/10 border-violet-500/20',
      activeTab: 'cc' as const,
    },
  ];

  const filteredTodos = useMemo(() => {
    const kw = searchKeyword.trim().toLowerCase();
    if (!kw) return todoList;
    return todoList.filter((item) => {
      const title = (item.instName || item.name || '').toLowerCase();
      const starter = (item.starterName || '').toLowerCase();
      return title.includes(kw) || starter.includes(kw);
    });
  }, [todoList, searchKeyword]);

  const quickLaunchItems = useMemo(() => {
    if (defs.length > 0) {
      return defs.slice(0, 6).map((d) => ({
        id: d.id,
        name: d.name,
        desc: d.description || c.quickLaunchFallbackDesc,
        code: d.code || '',
      }));
    }
    return [];
  }, [defs, c.quickLaunchFallbackDesc]);

  const handleKpiClick = (k: typeof kpis[number]) => {
    if (k.activeTab) {
      setActiveTab(k.activeTab);
    } else {
      k.action?.();
    }
  };

  return (
    <div className="space-y-5 @container" data-testid="workbench-bpmn-dashboard">
      {/* 1. 顶层 4 维业务效能 KPI（容器自适应，与快捷入口列宽对齐） */}
      <div className="grid grid-cols-1 sm:grid-cols-2 @3xl:grid-cols-4 gap-4">
        {kpis.map((k) => {
          const Icon = k.icon;
          return (
            <div
              key={k.id}
              data-kpi-id={k.id}
              onClick={() => handleKpiClick(k)}
              className="flex items-center justify-between rounded-xl border border-border bg-card p-5 text-left shadow-xs hover:border-primary/40 hover:shadow-sm transition-all cursor-pointer group"
            >
              <div className="space-y-1 min-w-0">
                <div className="text-xs font-medium text-muted-foreground">{k.label}</div>
                <div className="text-2xl font-bold tracking-tight tabular-nums text-foreground">{k.value}</div>
                <div className="text-[11px] text-muted-foreground/80 truncate">{k.subText}</div>
              </div>
              <div className={`p-3 rounded-xl border ${k.color} shrink-0 transition-transform group-hover:scale-105`}>
                <Icon className="size-5" />
              </div>
            </div>
          );
        })}
      </div>

      {/* 2. 主区域（容器宽屏等高双栏：左侧 8 列待办 + 右侧 4 列流程与委托，底边齐平对称） */}
      <div className="grid grid-cols-1 @3xl:grid-cols-12 gap-5 items-stretch">
        {/* ── 左侧 8 列：工作流转与待办中心（等高填充，底边对齐右侧栏） ── */}
        <div className="@3xl:col-span-8 flex flex-col min-w-0">
          <div className="flex-1 flex flex-col rounded-xl border border-border bg-card p-5 shadow-xs">
            {/* 顶栏控制：Tab 切换 + 搜索 + 刷新 */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3.5 border-b border-border/70">
              {/* Tab 切换 */}
              <div className="flex items-center gap-1.5 p-1 rounded-xl bg-muted/40 border border-border/50 text-xs font-medium">
                <button
                  type="button"
                  onClick={() => setActiveTab('todo')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                    activeTab === 'todo'
                      ? 'bg-background text-foreground shadow-xs font-semibold'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <CheckSquare className="size-3.5" />
                  <span>{c.tabTodo}</span>
                  {todoTotal > 0 && (
                    <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-amber-500 text-white text-[10px] font-bold">
                      {todoTotal}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('my')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                    activeTab === 'my'
                      ? 'bg-background text-foreground shadow-xs font-semibold'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Send className="size-3.5" />
                  <span>{c.tabMy}</span>
                  {myTotal > 0 && (
                    <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-sky-500/15 text-sky-700 dark:text-sky-300 text-[10px] font-semibold">
                      {myTotal}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('cc')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                    activeTab === 'cc'
                      ? 'bg-background text-foreground shadow-xs font-semibold'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Bell className="size-3.5" />
                  <span>{c.tabCc}</span>
                  {ccTotal > 0 && (
                    <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-muted text-muted-foreground text-[10px] font-medium">
                      {ccTotal}
                    </span>
                  )}
                </button>
              </div>

              {/* 搜索过滤与刷新 */}
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="size-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchKeyword}
                    onChange={(e) => setSearchKeyword(e.target.value)}
                    placeholder={c.searchPlaceholder}
                    className="h-8 pl-8 pr-3 w-36 sm:w-48 rounded-lg border bg-background text-xs focus:outline-hidden focus:ring-1 focus:ring-primary placeholder:text-muted-foreground/70"
                  />
                </div>
                <button
                  type="button"
                  onClick={loadData}
                  disabled={loading}
                  title={c.refreshTitle}
                  className="size-8 flex items-center justify-center rounded-lg border border-border bg-background hover:bg-muted text-muted-foreground cursor-pointer transition-colors"
                >
                  <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {/* 列表主体区（自动撑满剩余高度，空态垂直居中） */}
            <div className="flex-1 flex flex-col pt-4">
              {/* Tab 1: 待我审批 列表内容 */}
              {activeTab === 'todo' && (
                <div className="flex-1 flex flex-col gap-2.5">
                  {loading ? (
                    <div className="flex-1 py-12 text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
                      <RefreshCw className="size-4 animate-spin text-primary" />
                      <span>{c.loadingTodos}</span>
                    </div>
                  ) : filteredTodos.length === 0 ? (
                    <div className="flex-1 py-10 flex flex-col items-center justify-center text-center space-y-2.5">
                      <div className="flex size-11 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                        <Check className="size-5" />
                      </div>
                      <div className="space-y-1">
                        <div className="text-sm font-semibold text-foreground">{c.emptyTodoTitle}</div>
                        <div className="text-xs text-muted-foreground">
                          {c.emptyTodoDesc}
                        </div>
                      </div>
                    </div>
                  ) : (
                  filteredTodos.map((item) => {
                    const taskId = item.id || '';
                    const title = item.instName || item.name || c.defaultAppTitle;
                    const nodeName = item.name || c.defaultNodeName;
                    const starter = item.starterName || c.systemStarter;
                    const { icon: CatIcon, color: catColor } = getProcessCategoryIcon(title);

                    return (
                      <div
                        key={taskId}
                        className="group flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl border border-border/80 bg-background hover:border-primary/50 hover:bg-accent/20 transition-all"
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <div className={`p-2.5 rounded-xl border ${catColor} shrink-0 mt-0.5`}>
                            <CatIcon className="size-4" />
                          </div>
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span
                                onClick={() => setPreviewTask(item)}
                                className="font-semibold text-xs text-foreground truncate hover:text-primary cursor-pointer transition-colors"
                              >
                                {title}
                              </span>
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/10 text-amber-700 dark:text-amber-300">
                                {c.pendingBadge}
                              </span>
                            </div>
                            <div className="flex items-center gap-3 text-[11px] text-muted-foreground flex-wrap">
                              <span className="flex items-center gap-1 font-medium text-foreground/80">
                                <User className="size-3 text-muted-foreground" />
                                {starter}
                              </span>
                              <span>{c.nodePrefix}<strong className="text-foreground/90 font-medium">{nodeName}</strong></span>
                              <span className="flex items-center gap-1">
                                <Clock className="size-3 text-muted-foreground" />
                                {formatRelativeTime(item.createTime)}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* 右侧就地操作区：核心支持就地免跳页查看！ */}
                        <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                          <button
                            type="button"
                            onClick={() => setPreviewTask(item)}
                            className="inline-flex items-center gap-1 h-7.5 px-3 rounded-lg border border-border bg-card hover:bg-muted text-xs font-medium text-foreground cursor-pointer transition-colors shadow-2xs"
                          >
                            <Eye className="size-3.5 text-muted-foreground" />
                            <span>{c.viewDetail}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => spaNavigate(`/bpm/handle?taskId=${encodeURIComponent(taskId)}`)}
                            className="inline-flex items-center gap-1 h-7.5 px-3 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium cursor-pointer shadow-xs transition-colors"
                          >
                            <CheckSquare className="size-3.5" />
                            <span>{c.handleNow}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}

              {/* Tab 2: 我发起的 列表内容 */}
              {activeTab === 'my' && (
                <div className="flex-1 flex flex-col gap-2.5">
                  {myList.length === 0 ? (
                    <div className="flex-1 py-10 flex flex-col items-center justify-center text-center space-y-2.5">
                      <div className="flex size-11 items-center justify-center rounded-full bg-muted/60 text-muted-foreground border border-border">
                        <Send className="size-4.5" />
                      </div>
                      <div className="text-xs text-muted-foreground">{c.emptyMy}</div>
                    </div>
                  ) : (
                  myList.map((app) => {
                    const instId = app.id;
                    const title = app.name || c.defaultAppTitle;
                    const { icon: CatIcon, color: catColor } = getProcessCategoryIcon(title);

                    return (
                      <div
                        key={instId}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl border border-border/80 bg-background hover:border-primary/40 transition-colors"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className={`p-2 rounded-lg border ${catColor} shrink-0`}>
                            <CatIcon className="size-3.5" />
                          </div>
                          <div className="min-w-0 space-y-0.5">
                            <div className="font-semibold text-xs text-foreground truncate">{title}</div>
                            <div className="text-[11px] text-muted-foreground flex items-center gap-2">
                              <span>{c.startedAt}{formatRelativeTime(app.startTime || app.createTime)}</span>
                              <span>·</span>
                              <span className="text-primary font-medium">
                                {c.currentNode}{app.currentNodeName || c.inReview}
                              </span>
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => spaNavigate(`/bpm/my`)}
                          className="inline-flex items-center gap-1 text-xs text-primary hover:underline cursor-pointer shrink-0 self-end sm:self-center"
                        >
                          <span>{c.viewProgress}</span>
                          <ChevronRight className="size-3" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            )}

              {/* Tab 3: 抄送知会 列表内容 */}
              {activeTab === 'cc' && (
                <div className="flex-1 flex flex-col gap-2.5">
                  {ccList.length === 0 ? (
                    <div className="flex-1 py-10 flex flex-col items-center justify-center text-center space-y-2.5">
                      <div className="flex size-11 items-center justify-center rounded-full bg-muted/60 text-muted-foreground border border-border">
                        <Bell className="size-4.5" />
                      </div>
                      <div className="text-xs text-muted-foreground">{c.emptyCc}</div>
                    </div>
                  ) : (
                  ccList.map((cc) => (
                    <div
                      key={cc.id}
                      className="flex items-center justify-between p-3.5 rounded-xl border border-border/80 bg-background text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="font-semibold text-foreground truncate">
                          {cc.title || c.ccDefaultTitle}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {c.ccStarterPrefix}{cc.starterName || c.ccEmployeeFallback} · {formatRelativeTime(cc.createTime)}
                        </div>
                      </div>
                      <span className="text-[10px] px-2 py-0.5 rounded bg-muted text-muted-foreground font-medium">
                        {c.ccBadge}
                      </span>
                    </div>
                  ))
                )}
              </div>
            )}

            </div>

            {/* 底部快速通道 */}
            <div className="mt-4 pt-3.5 flex items-center justify-between text-xs text-muted-foreground border-t border-border/70 gap-2">
              <span className="text-[11px]">{c.footerTip}</span>
              <button
                type="button"
                onClick={() => spaNavigate(activeTab === 'todo' ? '/bpm/todo' : activeTab === 'my' ? '/bpm/my' : '/bpm/cc')}
                className="inline-flex items-center gap-1 text-primary hover:underline cursor-pointer font-medium shrink-0"
              >
                <span>{activeTab === 'todo' ? c.goTodo : activeTab === 'my' ? c.goMy : c.goCc}</span>
                <ArrowRight className="size-3" />
              </button>
            </div>
          </div>
        </div>

        {/* ── 右侧 4 列：常用业务快捷发起 & 高管/员工审批委托助手 ── */}
        <div className="@3xl:col-span-4 flex flex-col gap-5 min-w-0">
          {/* 1. 常用业务快捷发起 */}
          <div className="rounded-xl border border-border bg-card p-5 shadow-xs space-y-3.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="flex size-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Play className="size-3.5" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-foreground">{c.quickLaunchTitle}</h2>
                  <p className="text-[11px] text-muted-foreground">{c.quickLaunchDesc}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => spaNavigate('/bpm/launch')}
                className="text-xs text-primary hover:underline cursor-pointer flex items-center gap-0.5 shrink-0"
              >
                <span>{c.quickLaunchAll(defs.length)}</span>
                <ChevronRight className="size-3" />
              </button>
            </div>

            {quickLaunchItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border/80 bg-muted/20 p-5 text-center space-y-2.5">
                <p className="text-xs text-muted-foreground">
                  {c.quickLaunchEmpty}
                </p>
                <button
                  type="button"
                  onClick={() => spaNavigate('/bpm/models')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:border-primary/50 hover:text-primary transition-colors cursor-pointer"
                >
                  <span>{c.quickLaunchCreate}</span>
                  <ArrowRight className="size-3.5" />
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2.5">
                {quickLaunchItems.map((item) => {
                  const { icon: CatIcon, color: catColor } = getProcessCategoryIcon(item.name);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() =>
                        spaNavigate(
                          item.code ? `/bpm/launch?defKey=${encodeURIComponent(item.code)}` : '/bpm/launch',
                        )
                      }
                      className="flex items-center justify-between p-3 rounded-xl border border-border/80 bg-background hover:border-primary/50 hover:bg-primary/5 text-left transition-all cursor-pointer group"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className={`p-2 rounded-lg border ${catColor} shrink-0`}>
                          <CatIcon className="size-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-foreground truncate group-hover:text-primary transition-colors">
                            {item.name}
                          </div>
                          <div className="text-[10px] text-muted-foreground truncate">{item.desc}</div>
                        </div>
                      </div>
                      <ArrowRight className="size-3.5 text-muted-foreground/60 group-hover:text-primary group-hover:translate-x-0.5 transition-all shrink-0" />
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 2. 高管/员工 审批委托小助手（flex-1 对齐左侧待办卡片底边） */}
          <div className="flex-1 flex flex-col justify-between rounded-xl border border-border bg-card p-5 shadow-xs gap-4">
            <div className="space-y-3.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="flex size-7 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                    <UserCheck className="size-3.5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-foreground">{c.delegationTitle}</h3>
                    <p className="text-[11px] text-muted-foreground">{c.delegationDesc}</p>
                  </div>
                </div>
              </div>

              <div className="p-3.5 rounded-xl border border-border/80 bg-muted/20 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">{c.delegationStatusLabel}</span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                      hasDelegation
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    <span
                      className={`size-1.5 rounded-full ${
                        hasDelegation ? 'bg-emerald-500' : 'bg-muted-foreground'
                      }`}
                    />
                    {hasDelegation ? c.delegationActive : c.delegationNormal}
                  </span>
                </div>
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  {c.delegationHint}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setDelegationOpen(true)}
              className="w-full h-9 rounded-lg border border-border bg-background hover:bg-muted text-xs font-medium text-foreground cursor-pointer transition-colors flex items-center justify-center gap-1.5"
            >
              <UserCheck className="size-3.5 text-primary" />
              <span>{c.delegationBtn}</span>
            </button>
          </div>
        </div>
      </div>

      {/* 3. 免跳页就地详情与流转查看弹窗 */}
      {previewTask && (
        <QuickTaskViewModal
          task={previewTask}
          onClose={() => setPreviewTask(null)}
          onActionComplete={loadData}
        />
      )}

      {/* 4. 审批委托规则弹窗 */}
      <DelegationRulesDialog
        open={delegationOpen}
        onClose={() => setDelegationOpen(false)}
        onTotalUpdate={(total) => setHasDelegation(total > 0)}
      />
    </div>
  );
};
