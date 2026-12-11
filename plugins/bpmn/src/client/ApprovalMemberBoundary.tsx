import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@supertoolmarket/admin-ui';

export function useMemberlessMaintenance(): boolean {
  return useAuthStore(s => Boolean(s.currentTenant && s.isPlatformOperator && !s.member));
}

export function ApprovalMemberNotice({ titleKey }: { titleKey?: string }) {
  const { t } = useTranslation();
  return (
    <div data-testid="approval-member-notice" className="flex flex-col flex-1 min-h-0 bg-background">
      {titleKey && <div className="border-b border-border px-6 py-4 text-lg font-semibold">{t(titleKey)}</div>}
      <div className="flex flex-1 items-center justify-center p-6">
        <div role="status" className="flex w-full max-w-md flex-col items-center gap-3 rounded-xl border border-dashed border-border bg-card px-6 py-10 text-center">
          <div className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground"><ShieldCheck className="size-6" /></div>
          <h3 className="text-sm font-semibold">{t('ui:approvalMemberBoundary.title', '当前为平台运维身份')}</h3>
          <p className="text-sm leading-relaxed text-muted-foreground">{t('ui:approvalMemberBoundary.description', '审批中心仅面向企业成员。平台运维身份不具备当前企业的成员身份，无法发起申请、办理任务或查看个人审批记录。')}</p>
        </div>
      </div>
    </div>
  );
}
