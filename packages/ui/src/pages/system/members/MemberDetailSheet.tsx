import React, { useState, useEffect } from 'react';
import {
  Sheet,
  SheetContent,
  SheetFooter,
} from '../../../components/ui/sheet.js';
import { DetailPage } from '../../../components/page/DetailPage.js';
import { Badge } from '../../../components/ui/badge.js';
import { Button } from '../../../components/ui/button.js';
import { apiGet } from '../../../http/client.js';
import { Shield, Copy, Check, Pencil } from 'lucide-react';
import { cn } from '../../../lib/utils.js';

export interface MemberDetailSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  member: any;
  onEdit?: (member: any) => void;
}

export function MemberDetailSheet({
  open,
  onOpenChange,
  member,
  onEdit,
}: MemberDetailSheetProps) {
  const [displayData, setDisplayData] = useState<any>(member);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const fetchFullMember = async (id: string) => {
    try {
      const res = await apiGet<any>(`/members/${id}`);
      if (res) {
        setDisplayData(res);
      }
    } catch {
      // Handled silently
    }
  };

  useEffect(() => {
    if (!open || !member) return;
    setDisplayData(member);
    if (member.id) {
      fetchFullMember(member.id);
    }
  }, [open, member?.id]);

  useEffect(() => {
    const handleInvalidate = (e: any) => {
      if (open && member?.id && (!e.detail?.memberId || e.detail.memberId === member.id)) {
        fetchFullMember(member.id);
      }
    };
    window.addEventListener('admin:org:invalidate', handleInvalidate);
    return () => window.removeEventListener('admin:org:invalidate', handleInvalidate);
  }, [open, member?.id]);

  if (!member) return null;

  const handleCopy = (text: string, field: string) => {
    if (!text || text === '-') return;
    navigator.clipboard.writeText(text);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 1500);
  };

  const statusBadge = (
    <Badge
      variant="outline"
      className={cn(
        'text-xs font-normal whitespace-nowrap',
        displayData?.status === 'active'
          ? 'border-green-500/30 text-green-600 bg-green-500/10'
          : displayData?.status === 'pending'
            ? 'border-amber-500/30 text-amber-600 bg-amber-500/10'
            : 'border-muted text-muted-foreground bg-muted/40',
      )}
    >
      {displayData?.status === 'active' ? '正常' : displayData?.status === 'pending' ? '待接受' : '已禁用'}
    </Badge>
  );

  const titleNode = (
    <div className="flex items-center gap-3">
      <div className="h-10 w-10 rounded-full bg-primary/10 text-primary border border-primary/20 flex items-center justify-center font-bold text-base shrink-0 select-none">
        {(displayData?.name || 'M').slice(0, 1)}
      </div>
      <div className="flex items-center gap-2">
        <span className="text-xl font-bold tracking-tight text-foreground">{displayData?.name}</span>
        {displayData?.isSuperAdmin && (
          <Badge variant="outline" className="border-primary/30 text-primary bg-primary/10 text-xs shrink-0 flex items-center gap-1 font-normal">
            <Shield className="h-3 w-3" /> 超管
          </Badge>
        )}
      </div>
    </div>
  );

  const subtitleNode = (
    <div className="flex items-center gap-2 mt-1">
      <span className="text-xs text-muted-foreground font-mono bg-muted/60 px-2 py-0.5 rounded border border-border/50 select-all">
        {displayData?.id}
      </span>
      <button
        type="button"
        onClick={() => handleCopy(displayData?.id, 'id')}
        className="text-muted-foreground hover:text-foreground transition-colors p-1 rounded-sm hover:bg-muted"
        title="复制成员 ID"
      >
        {copiedField === 'id' ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </div>
  );

  const attributes = [
    {
      label: '手机号 / 账号标识',
      value: (
        <div className="flex items-center justify-between">
          <span className="font-mono text-sm">{displayData?.identifier || '-'}</span>
          {displayData?.identifier && (
            <button
              type="button"
              onClick={() => handleCopy(displayData.identifier, 'phone')}
              className="text-muted-foreground hover:text-foreground transition-colors p-0.5 rounded hover:bg-muted"
              title="复制账号标识"
            >
              {copiedField === 'phone' ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
          )}
        </div>
      ),
    },
    {
      label: '自然人账号 ID',
      value: (
        <div className="flex items-center justify-between">
          <span className="font-mono text-xs text-muted-foreground truncate max-w-[180px]" title={displayData?.accountId}>
            {displayData?.accountId || '-'}
          </span>
          {displayData?.accountId && (
            <button
              type="button"
              onClick={() => handleCopy(displayData.accountId, 'account')}
              className="text-muted-foreground hover:text-foreground transition-colors p-0.5 rounded hover:bg-muted"
              title="复制自然人账号 ID"
            >
              {copiedField === 'account' ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
          )}
        </div>
      ),
    },
    {
      label: '内部用户名',
      value: <span className="text-sm">{displayData?.username || '-'}</span>,
    },
    {
      label: '创建时间',
      value: (
        <span className="text-sm font-mono text-muted-foreground">
          {displayData?.createdAt ? new Date(displayData.createdAt).toLocaleString() : '-'}
        </span>
      ),
    },
    {
      label: '所属角色',
      span: 2,
      value: (
        <div className="flex flex-wrap gap-1.5 items-center">
          {displayData?.roles?.length > 0 ? (
            displayData.roles.map((r: any) => (
              <Badge key={r.id} variant="secondary" className="text-xs px-2 py-0.5 flex items-center gap-1 font-normal">
                <Shield className="h-3 w-3 text-muted-foreground" />
                {r.name}
              </Badge>
            ))
          ) : (
            <span className="text-xs text-muted-foreground">未分配角色</span>
          )}
        </div>
      ),
    },
  ];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="w-full sm:max-w-[620px] p-0 flex flex-col h-full bg-background border-l border-border"
        side="right"
      >
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          <DetailPage
            pageId="member-detail"
            entityId={displayData?.id}
            entityData={displayData}
            title={titleNode}
            subtitle={subtitleNode}
            status={statusBadge}
            columns={2}
            className="p-0 gap-5"
            descriptions={attributes}
            headerActions={
              onEdit && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    onOpenChange(false);
                    onEdit(displayData);
                  }}
                  className="h-8 gap-1.5 text-xs mr-6"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  编辑
                </Button>
              )
            }
          />
        </div>

        <SheetFooter className="p-4 border-t border-border/60 bg-muted/10 mt-auto flex flex-row items-center justify-end gap-2 shrink-0">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          {onEdit && (
            <Button
              size="sm"
              onClick={() => {
                onOpenChange(false);
                onEdit(displayData);
              }}
              className="gap-1.5 text-xs"
            >
              <Pencil className="h-3.5 w-3.5" />
              编辑成员
            </Button>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
