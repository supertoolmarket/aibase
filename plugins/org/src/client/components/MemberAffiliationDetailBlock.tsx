import React, { useState, useEffect } from 'react';
import { Card, CardHeader, CardContent, Badge, apiGet, cn } from '@supertoolmarket/admin-ui';
import { Building2, Briefcase, Loader2 } from 'lucide-react';

interface AffiliationItem {
  deptId: string;
  deptName: string;
  isPrimary: boolean;
  position?: string;
}

export function MemberAffiliationDetailBlock({ context }: { context: { entityId?: string; entityData?: any } }) {
  const memberId = context?.entityId || context?.entityData?.id;
  const [loading, setLoading] = useState(false);
  const [affiliations, setAffiliations] = useState<AffiliationItem[]>(() => {
    return context?.entityData?.extensions?.org_affiliations?.affiliations || [];
  });

  const fetchAffiliations = async () => {
    if (!memberId) return;
    setLoading(true);
    try {
      const res = await apiGet<Record<string, { affiliations: AffiliationItem[] }>>(
        `/org/members/affiliations-batch?memberIds=${memberId}`,
      );
      if (res && res[memberId]) {
        setAffiliations(res[memberId].affiliations || []);
      }
    } catch {
      // Handled silently
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAffiliations();
    const handleInvalidate = (e: any) => {
      if (!e.detail?.memberId || e.detail.memberId === memberId) {
        fetchAffiliations();
      }
    };
    window.addEventListener('admin:org:invalidate', handleInvalidate);
    return () => window.removeEventListener('admin:org:invalidate', handleInvalidate);
  }, [memberId]);

  return (
    <Card className="shadow-xs border border-border/60">
      <CardHeader className="py-3 px-4 border-b border-border/40 bg-muted/20 flex flex-row items-center justify-between">
        <div className="flex items-center gap-2">
          <Building2 className="h-4 w-4 text-primary" />
          <span className="text-sm font-semibold text-foreground">所属部门与兼岗</span>
        </div>
        <Badge variant="outline" className="text-xs font-normal">
          {affiliations.length > 0 ? `${affiliations.length} 个任职部门` : '未加入部门'}
        </Badge>
      </CardHeader>
      <CardContent className="p-4">
        {loading && affiliations.length === 0 ? (
          <div className="flex items-center justify-center py-6 text-muted-foreground text-xs gap-2">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            正在获取部门任职信息...
          </div>
        ) : affiliations.length > 0 ? (
          <div className="space-y-2.5">
            {affiliations.map((aff: AffiliationItem, idx: number) => (
              <div
                key={aff.deptId || idx}
                className={cn(
                  'flex items-center justify-between p-3 rounded-lg border text-sm transition-colors',
                  aff.isPrimary
                    ? 'bg-primary/5 border-primary/20'
                    : 'bg-muted/10 border-border/40',
                )}
              >
                <div className="flex items-center gap-2.5">
                  {aff.isPrimary ? (
                    <Badge className="bg-primary text-primary-foreground text-[10px] px-1.5 py-0.5 font-medium shrink-0">
                      ★ 主部门
                    </Badge>
                  ) : (
                    <Badge variant="secondary" className="text-[10px] px-1.5 py-0.5 font-normal text-muted-foreground shrink-0">
                      兼岗
                    </Badge>
                  )}
                  <span className="font-semibold text-foreground">{aff.deptName}</span>
                </div>
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Briefcase className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="font-medium text-foreground">{aff.position || '未指定职务'}</span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-center py-6 text-xs text-muted-foreground">
            该成员暂未加入任何部门（主部门未设置，可在编辑中分配）
          </div>
        )}
      </CardContent>
    </Card>
  );
}
