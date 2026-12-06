import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ListPage,
  type DataTableColumn,
  Button,
  Input,
  Badge,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  ModalAlert,
  apiGet,
  apiPost,
  useAuthStore,
  useRealtimeTopic,
  useTranslation,
  spaNavigate,
} from '@stm/admin-ui';
import {
  CheckCheck,
  Send,
  Eye,
  Clock,
  Archive,
  MailOpen,
  Mail,
  Loader2,
  ExternalLink,
} from 'lucide-react';
import { notifyUnreadChanged, MESSAGE_EVENTS } from './messageEvents.js';
import type { MessageMeta } from '../server/types.js';

export const MessageCenterPage: React.FC = () => {
  const { t } = useTranslation();

  const account = useAuthStore((s) => s.account);
  const member = useAuthStore((s) => s.member);
  const canSend = useAuthStore((s) => s.hasPermission('message:message:send'));

  const [activeTab, setActiveTab] = useState<'all' | 'unread' | 'read' | 'archive'>('all');
  const [items, setItems] = useState<MessageMeta[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  // 详情查看抽屉
  const [detailMessage, setDetailMessage] = useState<MessageMeta | null>(null);

  // 发送消息弹窗
  const [sendModalOpen, setSendModalOpen] = useState(false);
  const [sendCategory, setSendCategory] = useState<'announcement' | 'notification' | 'todo'>('notification');
  const [sendType, setSendType] = useState('system_notice');
  const [sendTitle, setSendTitle] = useState('');
  const [sendContent, setSendContent] = useState('');
  const [sendPriority, setSendPriority] = useState<'urgent' | 'high' | 'normal' | 'low'>('normal');
  const [sendTargetType, setSendTargetType] = useState<'all' | 'members'>('all');
  const [sendLoading, setSendLoading] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sendSuccess, setSendSuccess] = useState<string | null>(null);

  const fetchMessages = useCallback(async (silent = false) => {
    if (!account) return;
    if (!silent) setLoading(true);
    setPageError(null);
    try {
      if (activeTab === 'archive') {
        const res: any = await apiGet('/message/my/archives', { page, pageSize });
        setItems(res?.items ?? []);
        setTotal(res?.total ?? 0);
      } else {
        const params: any = { page, pageSize };
        if (activeTab === 'unread') params.isRead = false;
        if (activeTab === 'read') params.isRead = true;
        const res: any = await apiGet('/message/my', params);
        setItems(res?.items ?? []);
        setTotal(res?.total ?? 0);
      }
    } catch (err: any) {
      setPageError(err?.message ?? t('ui:messagePlugin.errLoad', '加载消息通知失败'));
      setItems([]);
      setTotal(0);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [account, activeTab, page, pageSize, t]);

  useEffect(() => {
    setPage(1);
  }, [activeTab]);

  useEffect(() => {
    fetchMessages();
  }, [fetchMessages]);

  // 监听跨组件未读变更广播（如顶栏 NotificationBell 触发），静默对账
  useEffect(() => {
    const handleLocalUnreadChanged = () => {
      fetchMessages(true);
    };
    window.addEventListener(MESSAGE_EVENTS.UNREAD_CHANGED, handleLocalUnreadChanged);
    return () => {
      window.removeEventListener(MESSAGE_EVENTS.UNREAD_CHANGED, handleLocalUnreadChanged);
    };
  }, [fetchMessages]);

  // 订阅平台微内核实时通信事件与全状态对账生命周期（实时刷新列表）
  useRealtimeTopic('message:new', () => {
    fetchMessages(true);
  });
  useRealtimeTopic('message:read', () => {
    fetchMessages(true);
  });
  useRealtimeTopic('realtime:ready', () => {
    fetchMessages(true);
  });
  useRealtimeTopic('realtime:resync', () => {
    fetchMessages(true);
  });
  useRealtimeTopic('realtime:heartbeat-reconcile', () => {
    fetchMessages(true);
  });
  useRealtimeTopic('realtime:visibility-reconcile', () => {
    fetchMessages(true);
  });

  // 单条标记为已读（乐观更新当前列表 + 顶栏 Badge 即时联动）
  const handleMarkRead = useCallback(async (msg: MessageMeta, e?: React.MouseEvent) => {
    e?.stopPropagation();

    // 1. 前端立即乐观更新状态
    setItems((prev) =>
      prev.map((item) => (item.id === msg.id ? { ...item, isRead: true } : item))
    );
    setDetailMessage((prev) => (prev?.id === msg.id ? { ...prev, isRead: true } : prev));

    // 2. 触发全局事件广播（顶栏铃铛实时 -1）
    notifyUnreadChanged();

    // 3. 异步请求服务端
    try {
      await apiPost(`/message/my/${msg.id}/read`, {});
      // 静默重新同步对账
      fetchMessages(true);
    } catch (err: any) {
      setPageError(err?.message ?? t('ui:messagePlugin.errMarkRead', '标记已读失败'));
      fetchMessages(false);
    }
  }, [fetchMessages, t]);

  // 打开详情抽屉（若未读则自动触发标记为已读）
  const openDetail = useCallback(async (msg: MessageMeta) => {
    const isUnread = !msg.isRead && activeTab !== 'archive';
    const updatedMsg = isUnread ? { ...msg, isRead: true } : msg;
    setDetailMessage(updatedMsg);

    if (isUnread) {
      // 1. 立即乐观更新列表中的状态与抽屉状态
      setItems((prev) =>
        prev.map((item) => (item.id === msg.id ? { ...item, isRead: true } : item))
      );
      // 2. 触发全局事件通知顶栏铃铛即时减计数
      notifyUnreadChanged();
      // 3. 异步向远端提交已读标记
      try {
        await apiPost(`/message/my/${msg.id}/read`, {});
      } catch (err: any) {
        console.warn('标记已读异步对账异常:', err);
      }
    }
  }, [activeTab]);

  // 全部标为已读（乐观清空未读）
  const handleMarkAllRead = useCallback(async () => {
    setItems((prev) => prev.map((item) => ({ ...item, isRead: true })));
    setDetailMessage((prev) => (prev ? { ...prev, isRead: true } : null));
    notifyUnreadChanged();

    try {
      await apiPost('/message/my/read-all', {});
      fetchMessages(true);
    } catch (err: any) {
      setPageError(err?.message ?? t('ui:messagePlugin.errMarkAllRead', '全部标为已读失败'));
      fetchMessages(false);
    }
  }, [fetchMessages, t]);

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sendTitle.trim()) {
      setSendError(t('ui:messagePlugin.errTitleRequired', '消息标题不能为空'));
      return;
    }
    setSendLoading(true);
    setSendError(null);
    try {
      const payload: any = {
        category: sendCategory,
        type: sendType,
        title: sendTitle.trim(),
        content: sendContent.trim(),
        priority: sendPriority,
        targetType: sendTargetType,
      };
      if (sendTargetType === 'members') {
        payload.targetIds = member?.id ? [member.id] : [];
      }
      await apiPost('/message/publish', payload);
      setSendSuccess(t('ui:messagePlugin.sendSuccessMsg', '消息已成功发出并实时推送到全端！'));
      notifyUnreadChanged();
      fetchMessages();
      setTimeout(() => {
        setSendModalOpen(false);
        setSendTitle('');
        setSendContent('');
        setSendSuccess(null);
      }, 800);
    } catch (err: any) {
      setSendError(err?.message ?? t('ui:messagePlugin.errSend', '消息发送失败'));
    } finally {
      setSendLoading(false);
    }
  };

  // 若 URL 中携带 ?id=xxx 参数，自动弹出详情并标记为已读
  useEffect(() => {
    if (typeof window === 'undefined' || detailMessage) return;
    const urlParams = new URLSearchParams(window.location.search);
    const targetId = urlParams.get('id');
    if (targetId && items.length > 0) {
      const found = items.find((m) => m.id === targetId);
      if (found) {
        openDetail(found);
      }
    }
  }, [items, detailMessage, openDetail]);

  const columns: DataTableColumn<MessageMeta>[] = useMemo(
    () => [
      {
        id: 'status',
        header: t('ui:messagePlugin.colStatus', '状态'),
        width: 92,
        cell: ({ row }) => (
          row.isRead ? (
            <span className="flex items-center text-xs text-muted-foreground" title={t('ui:messagePlugin.statusRead', '已读')}>
              <MailOpen className="w-3.5 h-3.5 mr-1 shrink-0" />
              {t('ui:messagePlugin.statusRead', '已读')}
            </span>
          ) : (
            <button
              type="button"
              onClick={(e) => handleMarkRead(row, e)}
              className="inline-flex items-center text-xs font-semibold text-primary hover:text-primary/80 transition-colors cursor-pointer group"
              title={t('ui:messagePlugin.clickToMarkRead', '点击立即标为已读')}
            >
              <Mail className="w-3.5 h-3.5 mr-1 text-primary shrink-0 group-hover:scale-110 transition-transform" />
              {t('ui:messagePlugin.statusUnread', '未读')}
            </button>
          )
        ),
      },
      {
        id: 'category',
        header: t('ui:messagePlugin.colType', '类型'),
        width: 104,
        cell: ({ row }) => {
          const map: Record<string, { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' }> = {
            announcement: { label: t('ui:messagePlugin.catAnnouncement', '公告'), variant: 'destructive' },
            todo: { label: t('ui:messagePlugin.catTodo', '待办'), variant: 'default' },
            notification: { label: t('ui:messagePlugin.catNotification', '通知'), variant: 'secondary' },
          };
          const item = map[row.category] ?? { label: row.category, variant: 'outline' };
          return <Badge variant={item.variant} className="text-xs">{item.label}</Badge>;
        },
      },
      {
        id: 'title',
        header: t('ui:messagePlugin.colTitle', '标题'),
        width: 240,
        className: 'whitespace-normal overflow-hidden',
        cell: ({ row }) => (
          <div
            className="flex items-center gap-2 min-w-0 w-full cursor-pointer group"
            onClick={() => openDetail(row)}
            title={row.title}
          >
            {!row.isRead && activeTab !== 'archive' && (
              <span className="size-1.5 rounded-full bg-primary shrink-0" aria-hidden="true" />
            )}
            <span
              className={`block min-w-0 flex-1 truncate text-sm group-hover:text-primary group-hover:underline transition-colors ${
                row.isRead
                  ? 'text-foreground/80 font-normal'
                  : 'text-foreground font-semibold tracking-tight'
              }`}
            >
              {row.title}
            </span>
          </div>
        ),
      },
      {
        id: 'content',
        header: t('ui:messagePlugin.colContent', '内容'),
        className: 'whitespace-normal overflow-hidden',
        cell: ({ row }) => (
          <div
            className="min-w-0 w-full cursor-pointer group pr-2"
            onClick={() => openDetail(row)}
            title={row.content || undefined}
          >
            <span className="block w-full truncate text-xs text-muted-foreground group-hover:text-foreground transition-colors">
              {row.content || '—'}
            </span>
          </div>
        ),
      },
      {
        id: 'priority',
        header: t('ui:messagePlugin.colPriority', '优先级'),
        width: 88,
        cell: ({ row }) => {
          if (row.priority === 'urgent') return <Badge variant="destructive">{t('ui:messagePlugin.priorityUrgent', '紧急')}</Badge>;
          if (row.priority === 'high') return <Badge className="bg-amber-500">{t('ui:messagePlugin.priorityHigh', '高')}</Badge>;
          return <span className="text-xs text-muted-foreground">{t('ui:messagePlugin.priorityNormal', '普通')}</span>;
        },
      },
      {
        id: 'createdAt',
        header: t('ui:messagePlugin.colTime', '发送时间'),
        width: 172,
        cell: ({ row }) => (
          <span className="text-xs text-muted-foreground whitespace-nowrap tabular-nums">
            {new Date(row.createdAt).toLocaleString()}
          </span>
        ),
      },
      {
        id: 'actions',
        header: t('ui:messagePlugin.colActions', '操作'),
        width: 164,
        align: 'right',
        cell: ({ row }) => (
          <div className="flex items-center justify-end gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => openDetail(row)}
              className="h-7 px-2 text-xs"
              title={t('ui:messagePlugin.actionDetailTitle', '查看详情并自动标为已读')}
            >
              <Eye className="w-3.5 h-3.5 mr-1" />
              {t('ui:messagePlugin.actionDetail', '详情')}
            </Button>
            {!row.isRead && activeTab !== 'archive' && (
              <Button
                variant="outline"
                size="sm"
                onClick={(e) => handleMarkRead(row, e)}
                className="h-7 px-2 text-xs text-primary border-primary/30 hover:bg-primary/10 transition-colors"
                title={t('ui:messagePlugin.actionMarkReadTitle', '立即标为已读')}
              >
                <CheckCheck className="w-3.5 h-3.5 mr-1" />
                {t('ui:messagePlugin.actionMarkRead', '已读')}
              </Button>
            )}
          </div>
        ),
      },
    ],
    [activeTab, handleMarkRead, openDetail, t],
  );

  return (
    <>
      <ListPage
        pageId="system:messages"
        className="[&_table]:table-fixed [&_table]:min-w-[1060px]"
        title={t('ui:messagePlugin.pageTitle', '消息通知中心')}
        description={t('ui:messagePlugin.pageDesc', '管理站内通知、系统公告、审批流转提醒与长周期历史归档记录')}
        headerActions={
          <div className="flex items-center gap-2">
            {activeTab !== 'archive' && (
              <Button variant="outline" size="sm" onClick={handleMarkAllRead}>
                <CheckCheck className="w-4 h-4 mr-1.5" />
                {t('ui:messagePlugin.markAllRead', '全部标为已读')}
              </Button>
            )}
            {canSend && (
              <Button size="sm" onClick={() => { setSendModalOpen(true); setSendError(null); }}>
                <Send className="w-4 h-4 mr-1.5" />
                {t('ui:messagePlugin.sendNotice', '发送通知')}
              </Button>
            )}
          </div>
        }
        filterBar={
          <div className="flex flex-col gap-3 w-full">
            {pageError && <ModalAlert error={pageError} onClose={() => setPageError(null)} />}

            {/* 顶部 Tab 导航 */}
            <div className="inline-flex w-fit flex-wrap items-center gap-1 rounded-lg border border-border/60 bg-muted/50 p-1">
              {(
                [
                  { id: 'all', label: t('ui:messagePlugin.tabAll', '全部通知') },
                  { id: 'unread', label: t('ui:messagePlugin.tabUnread', '未读消息') },
                  { id: 'read', label: t('ui:messagePlugin.tabRead', '已读通知') },
                  { id: 'archive', label: t('ui:messagePlugin.tabArchive', '历史归档'), icon: Archive },
                ] as const
              ).map((tab) => {
                const isActive = activeTab === tab.id;
                const Icon = 'icon' in tab ? tab.icon : null;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all cursor-pointer ${
                      isActive
                        ? 'bg-background text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {Icon && <Icon className="w-3.5 h-3.5" />}
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        }
        columns={columns}
        data={items}
        loading={loading}
        pagination={{
          current: page,
          pageSize,
          total,
          onChange: (nextPage, nextPageSize) => {
            if (nextPageSize !== pageSize) {
              setPageSize(nextPageSize);
              setPage(1);
            } else {
              setPage(nextPage);
            }
          },
        }}
      />

      {/* 消息详情抽屉 */}
      {detailMessage && (
        <Sheet open={true} onOpenChange={() => setDetailMessage(null)}>
          <SheetContent side="right" className="w-[480px] sm:max-w-md p-6">
            <SheetHeader className="border-b pb-4">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <div className="flex items-center gap-2">
                  <Badge variant="outline">{detailMessage.category}</Badge>
                  {detailMessage.priority === 'urgent' && <Badge variant="destructive">{t('ui:messagePlugin.priorityUrgent', '紧急')}</Badge>}
                </div>
                <Badge
                  variant={detailMessage.isRead ? 'secondary' : 'default'}
                  className="text-xs"
                >
                  {detailMessage.isRead ? t('ui:messagePlugin.statusRead', '已读') : t('ui:messagePlugin.statusUnread', '未读')}
                </Badge>
              </div>
              <SheetTitle className="text-lg font-bold leading-snug">{detailMessage.title}</SheetTitle>
              <div className="flex items-center gap-3 text-xs text-muted-foreground mt-1">
                <span className="flex items-center">
                  <Clock className="w-3.5 h-3.5 mr-1" />
                  {new Date(detailMessage.createdAt).toLocaleString()}
                </span>
                <span className="flex items-center text-emerald-600 dark:text-emerald-400 font-medium">
                  <CheckCheck className="w-3.5 h-3.5 mr-1" />
                  {t('ui:messagePlugin.markedReadTag', '已标记阅读')}
                </span>
              </div>
            </SheetHeader>

            <div className="py-6 space-y-4">
              <div className="text-sm text-foreground whitespace-pre-wrap leading-relaxed bg-muted/30 p-4 rounded-md border">
                {detailMessage.content ?? t('ui:messagePlugin.emptyContent', '无正文内容')}
              </div>

              {detailMessage.link && (
                <div className="space-y-2 pt-2">
                  <Button
                    variant="default"
                    className="w-full text-xs flex items-center justify-center gap-1.5"
                    onClick={() => {
                      setDetailMessage(null);
                      spaNavigate(detailMessage.link!);
                    }}
                  >
                    {t('ui:messagePlugin.jumpToLink', '跳转到相关业务页面')}
                    <ExternalLink className="w-3.5 h-3.5" />
                  </Button>
                </div>
              )}
            </div>
          </SheetContent>
        </Sheet>
      )}

      {/* 发送消息弹窗 */}
      <Dialog
        open={sendModalOpen}
        onOpenChange={(v) => {
          setSendModalOpen(v);
          setSendError(null);
          setSendSuccess(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('ui:messagePlugin.dialogTitle', '发送系统通知/公告')}</DialogTitle>
          </DialogHeader>

          {sendError && (
            <div className="mb-2">
              <ModalAlert error={sendError} onClose={() => setSendError(null)} />
            </div>
          )}

          {sendSuccess && (
            <div className="mb-2 p-3 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 text-xs rounded-md border border-emerald-200 dark:border-emerald-800 flex items-center">
              <CheckCheck className="w-4 h-4 mr-2 text-emerald-600 flex-shrink-0" />
              <span>{sendSuccess}</span>
            </div>
          )}

          <form onSubmit={handleSendMessage} className="space-y-4 py-2">
            <div className="space-y-1">
              <label className="text-xs font-medium">{t('ui:messagePlugin.labelCategory', '消息大类')}</label>
              <select
                value={sendCategory}
                onChange={(e) => setSendCategory(e.target.value as any)}
                className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm"
              >
                <option value="notification">{t('ui:messagePlugin.optNotification', '业务通知 (notification)')}</option>
                <option value="announcement">{t('ui:messagePlugin.optAnnouncement', '系统公告 (announcement)')}</option>
                <option value="todo">{t('ui:messagePlugin.optTodo', '待办提醒 (todo)')}</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium">{t('ui:messagePlugin.labelTitle', '消息标题')}</label>
              <Input
                value={sendTitle}
                onChange={(e) => setSendTitle(e.target.value)}
                placeholder={t('ui:messagePlugin.placeholderTitle', '请输入通知标题')}
                required
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium">{t('ui:messagePlugin.labelContent', '消息正文')}</label>
              <textarea
                value={sendContent}
                onChange={(e) => setSendContent(e.target.value)}
                placeholder={t('ui:messagePlugin.placeholderContent', '请输入通知详细内容')}
                rows={4}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium">{t('ui:messagePlugin.labelPriority', '优先级')}</label>
                <select
                  value={sendPriority}
                  onChange={(e) => setSendPriority(e.target.value as any)}
                  className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm"
                >
                  <option value="normal">{t('ui:messagePlugin.optPrioNormal', '普通 (normal)')}</option>
                  <option value="high">{t('ui:messagePlugin.optPrioHigh', '高 (high)')}</option>
                  <option value="urgent">{t('ui:messagePlugin.optPrioUrgent', '紧急 (urgent)')}</option>
                  <option value="low">{t('ui:messagePlugin.optPrioLow', '低 (low)')}</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium">{t('ui:messagePlugin.labelTarget', '接收目标')}</label>
                <select
                  value={sendTargetType}
                  onChange={(e) => setSendTargetType(e.target.value as any)}
                  className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm"
                >
                  <option value="all">{t('ui:messagePlugin.optTargetAll', '全员广播 (全租户活跃成员)')}</option>
                  <option value="members">{t('ui:messagePlugin.optTargetSelf', '指定成员 (当前本人)')}</option>
                </select>
              </div>
            </div>

            <DialogFooter className="pt-4 border-t">
              <Button type="button" variant="outline" onClick={() => setSendModalOpen(false)}>
                {t('ui:messagePlugin.btnCancel', '取消')}
              </Button>
              <Button type="submit" disabled={sendLoading}>
                {sendLoading ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-1.5" />}
                {t('ui:messagePlugin.btnSendNow', '立即发送')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
};
