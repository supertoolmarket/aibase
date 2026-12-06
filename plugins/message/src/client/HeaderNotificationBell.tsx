import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Button,
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  cn,
  apiGet,
  apiPost,
  useAuthStore,
  useRealtimeTopic,
  useLanguageSwitch,
  useTranslation,
  spaNavigate,
} from '@stm/admin-ui';
import {
  ArrowUpRight,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  ChevronRight,
  FileCheck2,
  Flame,
  Loader2,
  Megaphone,
  Pin,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { MESSAGE_EVENTS, notifyUnreadChanged } from './messageEvents.js';
import type { MessageMeta } from '../server/types.js';

export { spaNavigate, formatRelativeTime, getMessageVisualMeta };

const DRAWER_COPY = {
  zh: {
    triggerTitle: '未读通知',
    drawerTitle: '未读消息',
    drawerDesc: '查看并处理当前所有未读审批提醒、系统公告与站内通知',
    markAllRead: '全部已读',
    searchPlaceholder: '搜索未读消息标题或内容...',
    clearSearch: '清除搜索',
    refresh: '刷新',
    close: '关闭通知栏',
    emptyTitle: '没有新的未读通知',
    emptySub: '所有消息均已处理完毕，最新提醒会实时推送至此',
    noMatchTitle: '未找到匹配的未读消息',
    noMatchSub: '请尝试更换关键词，或清空搜索条件',
    viewAll: '查看全部消息与历史记录',
    markRead: '标为已读',
    viewDetail: '前往处理',
    pinned: '置顶',
    urgent: '紧急',
    high: '高优',
    catAnnouncement: '系统公告',
    catTodo: '审批待办',
    catNotification: '系统通知',
    justNow: '刚刚',
    minsAgo: (m: number) => `${m} 分钟前`,
    hoursAgo: (h: number) => `${h} 小时前`,
    daysAgo: (d: number) => `${d} 天前`,
  },
  en: {
    triggerTitle: 'Unread Notifications',
    drawerTitle: 'Notifications',
    drawerDesc: 'Review and clear all unread approval alerts, announcements, and notices',
    markAllRead: 'Mark all read',
    searchPlaceholder: 'Search unread notifications...',
    clearSearch: 'Clear search',
    refresh: 'Refresh',
    close: 'Close notifications',
    emptyTitle: 'No new notifications',
    emptySub: 'You are all caught up. New alerts will appear here in real time.',
    noMatchTitle: 'No matching unread notifications',
    noMatchSub: 'Try another keyword or clear the search filter.',
    viewAll: 'View all messages & history',
    markRead: 'Mark as read',
    viewDetail: 'Open',
    pinned: 'Pinned',
    urgent: 'Urgent',
    high: 'High',
    catAnnouncement: 'Announcement',
    catTodo: 'Approval',
    catNotification: 'Notice',
    justNow: 'Just now',
    minsAgo: (m: number) => `${m}m ago`,
    hoursAgo: (h: number) => `${h}h ago`,
    daysAgo: (d: number) => `${d}d ago`,
  },
  ja: {
    triggerTitle: '未読通知',
    drawerTitle: '未読のお知らせ',
    drawerDesc: '未読の承認通知・システム案内・受信メッセージを確認します',
    markAllRead: 'すべて既読',
    searchPlaceholder: '未読メッセージを検索...',
    clearSearch: '検索をクリア',
    refresh: '更新',
    close: '通知パネルを閉じる',
    emptyTitle: '新しい通知はありません',
    emptySub: '未読メッセージはすべて確認済みです',
    noMatchTitle: '一致する未読通知がありません',
    noMatchSub: 'キーワードを変更するか検索をクリアしてください',
    viewAll: 'すべてのメッセージと履歴を見る',
    markRead: '既読にする',
    viewDetail: '開く',
    pinned: '固定',
    urgent: '緊急',
    high: '重要',
    catAnnouncement: 'お知らせ',
    catTodo: '承認タスク',
    catNotification: 'システム通知',
    justNow: 'たった今',
    minsAgo: (m: number) => `${m} 分前`,
    hoursAgo: (h: number) => `${h} 時間前`,
    daysAgo: (d: number) => `${d} 日前`,
  },
} as const;

type CopyLang = keyof typeof DRAWER_COPY;
type TranslateFn = (key: string, defaultValue: string, options?: Record<string, any>) => unknown;

function formatRelativeTime(input: Date | string | undefined, lang: CopyLang, t?: TranslateFn): string {
  if (!input) return '';
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '';
  const copy = DRAWER_COPY[lang];
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return t ? String(t('ui:messagePlugin.bellJustNow', '刚刚')) : copy.justNow;
  if (diffMin < 60) return t ? String(t('ui:messagePlugin.bellMinsAgo', '{{count}} 分钟前', { count: diffMin })) : copy.minsAgo(diffMin);
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t ? String(t('ui:messagePlugin.bellHoursAgo', '{{count}} 小时前', { count: diffHr })) : copy.hoursAgo(diffHr);
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return t ? String(t('ui:messagePlugin.bellDaysAgo', '{{count}} 天前', { count: diffDay })) : copy.daysAgo(diffDay);
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${mi}`;
}

function getMessageVisualMeta(msg: MessageMeta, lang: CopyLang, t?: TranslateFn) {
  const copy = DRAWER_COPY[lang];
  const catAnn = t ? String(t('ui:messagePlugin.bellCatAnnouncement', '系统公告')) : copy.catAnnouncement;
  const catTodo = t ? String(t('ui:messagePlugin.bellCatTodo', '审批待办')) : copy.catTodo;
  const catNotif = t ? String(t('ui:messagePlugin.bellCatNotification', '系统通知')) : copy.catNotification;
  const typeLower = (msg.type || '').toLowerCase();
  const isWorkflow =
    msg.category === 'todo' ||
    typeLower.includes('bpmn') ||
    typeLower.includes('approval') ||
    typeLower.includes('task');

  if (msg.priority === 'urgent') {
    return {
      Icon: Flame,
      iconClass: 'text-rose-600 dark:text-rose-400',
      badgeBg: 'bg-rose-500/10',
      categoryLabel:
        msg.category === 'announcement'
          ? catAnn
          : isWorkflow
            ? catTodo
            : catNotif,
    };
  }
  if (msg.category === 'announcement') {
    return {
      Icon: Megaphone,
      iconClass: 'text-amber-600 dark:text-amber-400',
      badgeBg: 'bg-amber-500/10',
      categoryLabel: catAnn,
    };
  }
  if (isWorkflow) {
    return {
      Icon: FileCheck2,
      iconClass: 'text-blue-600 dark:text-blue-400',
      badgeBg: 'bg-blue-500/10',
      categoryLabel: catTodo,
    };
  }
  return {
    Icon: Bell,
    iconClass: 'text-primary',
    badgeBg: 'bg-primary/10',
    categoryLabel: catNotif,
  };
}

export const HeaderNotificationBell: React.FC = () => {
  const { t } = useTranslation();
  const ready = useAuthStore((s) => s.ready);
  const account = useAuthStore((s) => s.account);
  const { current: currentLang } = useLanguageSwitch();
  const lang = currentLang as CopyLang;

  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [unreadMessages, setUnreadMessages] = useState<MessageMeta[]>([]);

  const openRef = useRef<boolean>(false);
  const debounceTimerRef = useRef<any>(null);

  openRef.current = open;

  const fetchUnreadMessages = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await apiGet('/message/my', { page: 1, pageSize: 50, isRead: false });
      setUnreadMessages(res?.items ?? []);
    } catch {
      setUnreadMessages([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const executeReconcile = useCallback(async () => {
    clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = null;
    try {
      const res: any = await apiGet('/message/unread-count');
      setUnreadCount(Number(res?.count ?? 0));
    } catch {
      // 静默容错
    }
    if (openRef.current) {
      fetchUnreadMessages();
    }
  }, [fetchUnreadMessages]);

  const triggerReconcile = useCallback(() => {
    clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      executeReconcile();
    }, 50);
  }, [executeReconcile]);

  // 1. 订阅平台微内核实时通信主题
  useRealtimeTopic('message:new', triggerReconcile);
  useRealtimeTopic('message:read', triggerReconcile);
  useRealtimeTopic('realtime:ready', triggerReconcile);
  useRealtimeTopic('realtime:resync', triggerReconcile);
  useRealtimeTopic('realtime:heartbeat-reconcile', triggerReconcile);
  useRealtimeTopic('realtime:visibility-reconcile', triggerReconcile);

  // 2. 监听前端跨组件本地事件与首屏对账（彻底回收私有 setInterval 轮询）
  useEffect(() => {
    triggerReconcile();

    const handleLocalEvent = () => {
      triggerReconcile();
    };
    window.addEventListener(MESSAGE_EVENTS.UNREAD_CHANGED, handleLocalEvent);
    return () => {
      window.removeEventListener(MESSAGE_EVENTS.UNREAD_CHANGED, handleLocalEvent);
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [triggerReconcile]);

  const filteredMessages = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return unreadMessages;
    return unreadMessages.filter((msg) => {
      const title = (msg.titleI18n?.[lang] ?? msg.title ?? '').toLowerCase();
      const content = (msg.content ?? '').toLowerCase();
      const { categoryLabel } = getMessageVisualMeta(msg, lang, t);
      return (
        title.includes(kw) ||
        content.includes(kw) ||
        categoryLabel.toLowerCase().includes(kw)
      );
    });
  }, [unreadMessages, keyword, lang, t]);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    openRef.current = nextOpen;
    if (nextOpen) {
      fetchUnreadMessages();
    } else {
      setKeyword('');
    }
  };

  const handleMarkRead = async (messageId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    // 乐观移除，模拟 Windows 通知中心单条清除体验
    setUnreadMessages((prev) => prev.filter((m) => m.id !== messageId));
    setUnreadCount((prev) => Math.max(0, prev - 1));
    try {
      await apiPost(`/message/my/${messageId}/read`, {});
      notifyUnreadChanged();
      triggerReconcile();
    } catch {
      triggerReconcile();
    }
  };

  const handleItemClick = async (msg: MessageMeta) => {
    setUnreadMessages((prev) => prev.filter((m) => m.id !== msg.id));
    setUnreadCount((prev) => Math.max(0, prev - 1));
    try {
      await apiPost(`/message/my/${msg.id}/read`, {});
      notifyUnreadChanged();
      triggerReconcile();
    } catch {
      // 容错
    }
    setOpen(false);
    openRef.current = false;
    const targetUrl = msg.link ? msg.link : `/system/messages?id=${msg.id}`;
    spaNavigate(targetUrl);
  };

  const handleMarkAllRead = async () => {
    setMarkingAll(true);
    try {
      await apiPost('/message/my/read-all', {});
      setUnreadCount(0);
      setUnreadMessages([]);
      notifyUnreadChanged();
      triggerReconcile();
    } catch {
      // 容错
    } finally {
      setMarkingAll(false);
    }
  };

  const handleNavigateToCenter = () => {
    setOpen(false);
    openRef.current = false;
    spaNavigate('/system/messages');
  };

  if (ready && !account) return null;

  const hasUnread = unreadCount > 0 || unreadMessages.length > 0;

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative size-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 cursor-pointer"
          title={t('ui:messagePlugin.bellTriggerTitle', '未读通知')}
          aria-label={t('ui:messagePlugin.bellTriggerTitle', '未读通知')}
          data-testid="notification-bell-trigger"
        >
          <Bell className="size-4" />
          {unreadCount > 0 && (
            <span className="absolute top-0 right-0 translate-x-1/2 -translate-y-1/2 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold leading-none text-destructive-foreground ring-2 ring-background shadow-xs tabular-nums animate-in fade-in zoom-in-75 duration-150 select-none pointer-events-none">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </Button>
      </SheetTrigger>

      <SheetContent
        side="right"
        showCloseButton={false}
        className="w-full sm:max-w-[400px] p-0 flex flex-col gap-0 border-l border-border/80 bg-background"
        data-testid="notification-drawer"
      >
        {/* 顶栏：标题 + 未读数 + 全部已读 + 关闭 */}
        <SheetHeader className="px-4 py-3.5 border-b border-border/60 shrink-0 space-y-0 text-left bg-background">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <SheetTitle className="text-[15px] font-semibold tracking-tight text-foreground truncate">
                {t('ui:messagePlugin.bellDrawerTitle', '未读消息')}
              </SheetTitle>
              {unreadCount > 0 && (
                <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-primary/10 px-1.5 text-[11px] font-semibold text-primary tabular-nums">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <Button
                variant="ghost"
                size="sm"
                onClick={handleMarkAllRead}
                disabled={markingAll || !hasUnread}
                className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground disabled:opacity-40 cursor-pointer"
              >
                {markingAll ? (
                  <Loader2 className="size-3.5 mr-1 animate-spin" />
                ) : (
                  <CheckCheck className="size-3.5 mr-1" />
                )}
                {t('ui:messagePlugin.bellMarkAllRead', '全部已读')}
              </Button>
              <SheetClose asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 cursor-pointer"
                  aria-label={t('ui:messagePlugin.bellClose', '关闭通知栏')}
                >
                  <X className="size-4" />
                </Button>
              </SheetClose>
            </div>
          </div>
          <SheetDescription className="sr-only">{t('ui:messagePlugin.bellDrawerDesc', '查看并处理当前所有未读审批提醒、系统公告与站内通知')}</SheetDescription>
        </SheetHeader>

        {/* 搜索栏 + 刷新 */}
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border/50 bg-background shrink-0">
          <div className="relative flex-1 flex items-center">
            <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground/70" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={t('ui:messagePlugin.bellSearchPlaceholder', '搜索未读消息标题或内容...')}
              className="h-8 w-full rounded-lg border border-border/70 bg-muted/35 pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground/70 outline-none transition-colors focus:border-primary/40 focus:bg-background focus:ring-2 focus:ring-primary/15"
            />
            {keyword && (
              <button
                type="button"
                onClick={() => setKeyword('')}
                className="absolute right-2 rounded p-0.5 text-muted-foreground/70 hover:text-foreground cursor-pointer"
                aria-label={t('ui:messagePlugin.bellClearSearch', '清除搜索')}
              >
                <X className="size-3" />
              </button>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={fetchUnreadMessages}
            disabled={loading}
            className="size-8 shrink-0 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 cursor-pointer"
            title={t('ui:messagePlugin.bellRefresh', '刷新')}
            aria-label={t('ui:messagePlugin.bellRefresh', '刷新')}
          >
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
          </Button>
        </div>

        {/* Windows 风格未读消息卡片流 */}
        <div className="flex-1 overflow-y-auto admin-sidebar-scroll bg-muted/25 dark:bg-muted/10 p-3.5">
          {loading && unreadMessages.length === 0 ? (
            <div className="space-y-2.5">
              {Array.from({ length: 4 }).map((_, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-border/60 bg-card p-3.5 space-y-2.5 animate-pulse"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div className="size-5 rounded-md bg-muted" />
                      <div className="h-3 w-16 rounded bg-muted" />
                    </div>
                    <div className="h-3 w-10 rounded bg-muted" />
                  </div>
                  <div className="h-3.5 w-3/4 rounded bg-muted" />
                  <div className="h-3 w-full rounded bg-muted/70" />
                </div>
              ))}
            </div>
          ) : filteredMessages.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full min-h-[300px] px-6 text-center">
              <div className="flex size-12 items-center justify-center rounded-xl border border-border/60 bg-card text-muted-foreground/60 shadow-2xs mb-3.5">
                {keyword ? <Search className="size-5" /> : <BellOff className="size-5" />}
              </div>
              <p className="text-sm font-medium text-foreground">
                {keyword
                  ? t('ui:messagePlugin.bellNoMatchTitle', '未找到匹配的未读消息')
                  : t('ui:messagePlugin.bellEmptyTitle', '没有新的未读通知')}
              </p>
              <p className="mt-1 text-xs text-muted-foreground leading-relaxed max-w-[240px]">
                {keyword
                  ? t('ui:messagePlugin.bellNoMatchSub', '请尝试更换关键词，或清空搜索条件')
                  : t('ui:messagePlugin.bellEmptySub', '所有消息均已处理完毕，最新提醒会实时推送至此')}
              </p>
              {keyword && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setKeyword('')}
                  className="mt-4 h-7 rounded-lg text-xs cursor-pointer"
                >
                  {t('ui:messagePlugin.bellClearSearch', '清除搜索')}
                </Button>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredMessages.map((msg) => {
                const { Icon, iconClass, badgeBg, categoryLabel } = getMessageVisualMeta(msg, lang, t);
                const displayTitle = msg.titleI18n?.[lang] || msg.title;
                const isUrgent = msg.priority === 'urgent';

                return (
                  <div
                    key={msg.id}
                    onClick={() => handleItemClick(msg)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleItemClick(msg);
                      }
                    }}
                    className={cn(
                      'relative rounded-xl border bg-card p-3.5 shadow-2xs transition-all cursor-pointer group outline-none',
                      'hover:border-border hover:shadow-sm focus-visible:ring-2 focus-visible:ring-primary/30',
                      isUrgent
                        ? 'border-rose-500/30 border-l-[3px] border-l-rose-500'
                        : 'border-border/70',
                    )}
                  >
                    {/* 卡片首行：来源类别 + 优先级 + 时间 / 快捷标为已读 */}
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={cn(
                            'inline-flex size-5 shrink-0 items-center justify-center rounded-md',
                            badgeBg,
                            iconClass,
                          )}
                        >
                          <Icon className="size-3" />
                        </span>
                        <span className="text-[11px] font-medium text-muted-foreground truncate">
                          {categoryLabel}
                        </span>
                        {msg.pinned && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                            <Pin className="size-2.5" />
                            {t('ui:messagePlugin.bellPinned', '置顶')}
                          </span>
                        )}
                        {isUrgent && (
                          <span className="inline-flex items-center rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                            {t('ui:messagePlugin.bellUrgent', '紧急')}
                          </span>
                        )}
                        {msg.priority === 'high' && (
                          <span className="inline-flex items-center rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                            {t('ui:messagePlugin.bellHigh', '高优')}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <span className="text-[11px] text-muted-foreground/75 tabular-nums group-hover:hidden">
                          {formatRelativeTime(msg.createdAt, lang, t)}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => handleMarkRead(msg.id, e)}
                          className="hidden group-hover:inline-flex focus-visible:inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-primary transition-colors cursor-pointer"
                          title={t('ui:messagePlugin.bellMarkRead', '标为已读')}
                        >
                          <Check className="size-3" />
                          <span>{t('ui:messagePlugin.bellMarkRead', '标为已读')}</span>
                        </button>
                      </div>
                    </div>

                    {/* 标题与内容 */}
                    <div className="space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <h4 className="text-[13px] font-semibold text-foreground leading-snug line-clamp-1">
                          {displayTitle}
                        </h4>
                        {msg.link && (
                          <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground/40 group-hover:text-primary transition-colors mt-0.5" />
                        )}
                      </div>
                      {msg.content && (
                        <p className="text-xs text-muted-foreground leading-relaxed line-clamp-2">
                          {msg.content}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 底部固定入口：查看历史与全部消息 */}
        <div className="px-4 py-3 border-t border-border/60 bg-background shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={handleNavigateToCenter}
            className="w-full h-9 rounded-lg text-xs font-medium justify-between px-3.5 hover:bg-muted/60 cursor-pointer"
          >
            <span>{t('ui:messagePlugin.bellViewAll', '查看全部消息与历史记录')}</span>
            <ChevronRight className="size-4 text-muted-foreground" />
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
};
