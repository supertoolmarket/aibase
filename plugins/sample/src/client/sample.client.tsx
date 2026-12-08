import React, { useEffect, useState } from 'react';
import type { AdminDashboardExtensionConfig } from '@supertoolmarket/admin-common';
import { Tag } from 'lucide-react';

export function SampleHeaderBadge({
  tenantId,
  signal,
  generationToken,
}: {
  tenantId: string | null;
  signal?: AbortSignal;
  generationToken?: number;
}) {
  const [unreadCount, setUnreadCount] = useState<number>(0);

  useEffect(() => {
    if (signal?.aborted) return;

    const onAbort = () => {
      setUnreadCount(0);
    };
    signal?.addEventListener('abort', onAbort);

    if (tenantId === 'tenant_B') {
      setUnreadCount(5);
    } else if (tenantId === 'tenant_overflow') {
      setUnreadCount(120);
    } else if (tenantId === 'tenant_zero') {
      setUnreadCount(0);
    } else {
      setUnreadCount(1);
    }

    return () => {
      signal?.removeEventListener('abort', onAbort);
    };
  }, [tenantId, signal, generationToken]);

  return (
    <button
      type="button"
      data-testid="sample-header-badge-container"
      className="relative flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer"
      title="样板便签"
      aria-label="样板便签"
    >
      <Tag className="size-4" />
      {unreadCount > 0 && (
        <span
          data-testid="sample-unread-count"
          className="absolute top-0 right-0 translate-x-1/2 -translate-y-1/2 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold leading-none text-primary-foreground ring-2 ring-background shadow-xs tabular-nums select-none pointer-events-none"
        >
          {unreadCount > 99 ? '99+' : unreadCount}
        </span>
      )}
    </button>
  );
}

export function SamplePageView() {
  return (
    <div className="p-6 space-y-4" data-testid="sample-page-view">
      <h1 className="text-xl font-bold">样板演示页面</h1>
      <p className="text-sm text-muted-foreground">此页面由 @supertoolmarket/admin-plugin-sample 全栈插件动态挂载。</p>
    </div>
  );
}

export const sampleDashboardExtension: AdminDashboardExtensionConfig = {
  navItems: [
    {
      code: 'sample:menu',
      label: '样板演示',
      labelI18n: { zh: '样板演示', en: 'Sample Demo', ja: 'サンプルデモ' },
      path: '/sample',
      icon: 'Tag',
      parentCode: 'demo_lab',
      requiresPermission: ['sample:record:view'],
      order: 50,
    },
  ],
  routes: [
    {
      path: '/sample',
      component: SamplePageView,
      requiresPermission: ['sample:record:view'],
    },
  ],
  headerItems: [
    {
      id: 'sample-heartbeat-header',
      component: SampleHeaderBadge,
      requiresPermission: ['sample:record:view'],
      order: 10,
    },
  ],
  formFields: [
    {
      entityType: 'member',
      name: 'sampleTag',
      label: '会员样板标签',
      type: 'text',
      placeholder: '请输入会员样板标签 (如 VIP)',
      validate: (value: any) => {
        if (value && String(value).includes('illegal')) {
          return '标签包含非法字符 (触发弹窗 Alert 错误呈现)';
        }
        return undefined;
      },
    },
  ],
};
