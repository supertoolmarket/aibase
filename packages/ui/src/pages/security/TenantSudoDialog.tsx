import React from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from '../../components/ui/dialog.js';
import { Button } from '../../components/ui/button.js';
import { Textarea } from '../../components/ui/textarea.js';
import { useAuthStore } from '../../stores/auth.store.js';
import { apiGet, apiPost } from '../../http/client.js';

type Status = {active:boolean; pending?: {requestId:string} | null; approvalRequired?:boolean};

export function TenantSudoDialog() {
  const target = useAuthStore(s => s.sudoTarget);
  const resolve = useAuthStore(s => s.resolveSudoTarget);
  const [reason,setReason] = React.useState('');
  const [status,setStatus] = React.useState<Status|null>(null);
  const [busy,setBusy] = React.useState(false);
  const [error,setError] = React.useState('');
  const {t} = useTranslation();
  const id = target?.tenantId;
  const base = '/auth/sudo/targets/'+encodeURIComponent(id || '');
  React.useEffect(() => {
    if (!id) return;
    let cancelled=false;
    setReason('');setStatus(null);setError('');setBusy(false);
    apiGet<Status>(base+'/status').then(s => {
      if (cancelled) return;
      setStatus(s);
      if (s.active) resolve(true);
    }).catch(e => {if(!cancelled)setError(e.message);});
    return () => {cancelled=true;};
  },[id,base,resolve]);
  const submit = async () => {
    if(!id || busy) return;
    setBusy(true);setError('');
    try {
      if(!status?.pending) {
        if(reason.trim().length < 8) {setError(t('ui:security.sudoReasonMinLen','提权原因至少需要 8 个字符'));return;}
        await apiPost(base+'/activate',{reason:reason.trim()});
      }
      const next=await apiGet<Status>(base+'/status');
      if(useAuthStore.getState().sudoTarget?.tenantId !== id) return;
      setStatus(next);
      if(next.active) resolve(true);
    } catch(e) {if(useAuthStore.getState().sudoTarget?.tenantId===id)setError((e as Error).message);}
    finally {setBusy(false);}
  };
  return <Dialog open={Boolean(target)} onOpenChange={open => {if(!open&&!busy)resolve(false);}}>
    <DialogContent className="sm:max-w-md" data-testid="tenant-sudo-dialog">
      <DialogHeader><DialogTitle>{t('ui:security.tenantSudoTitle','跨租户运维授权')}</DialogTitle>
        <DialogDescription>{t('ui:security.tenantSudoDescription','进入企业前须显式申请授权。授权期间可以进行租户后台管理，全程记录审计，不会成为企业成员。')}</DialogDescription></DialogHeader>
      <div className="rounded-lg border bg-muted/30 px-3 py-2 text-sm">{t('ui:security.tenantSudoTarget','目标租户')}：<strong>{target?.name}</strong></div>
      {status?.pending ? <div role="status" className="text-sm text-muted-foreground">{t('ui:security.tenantSudoPending','已提交申请，等待其他平台管理员审批。审批成功后检查授权即可进入。')}</div> :
        <div className="space-y-2"><label htmlFor="tenant-sudo-reason" className="text-sm font-medium">{t('ui:security.tenantSudoReason','运维原因')}</label><Textarea id="tenant-sudo-reason" value={reason} onChange={e=>setReason(e.target.value)} maxLength={500} disabled={busy}/></div>}
      {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={()=>resolve(false)}>{t('ui:setup.cancel','取消')}</Button>
        <Button type="button" disabled={busy||(!status?.pending&&reason.trim().length<8)} onClick={()=>void submit()}>{status?.pending?t('ui:security.tenantSudoCheck','检查审批结果'):t('ui:security.tenantSudoEnter','申请授权并进入')}</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
