import type { RequirePermissionsMetadata } from './require-permissions.decorator.js';

/** Tenant management capabilities, not employee or instance/platform capabilities.
 * Plugins can add classified capabilities here after reviewing member-dependent writes.
 */
export function isTenantMaintenancePermission(code: string): boolean {
  return /^(sys:member:|sys:user:list$|sys:role:|sys:config:manage$|sys:tenant:manage$|org:|dict:(type|item):|storage:object:|audit:log:|api-key:|ai:(skill|knowledge|mcp|intervention|provider|ops|quota|audit):|op:session:|op:menu-layout:|op:tenant-settings:|op:system-settings:compliance$|menu:menu-layout$|workbench:view$|field:member:|bpmn:(model:manage|deploy:write|process:monitor|jobs:manage)$)/.test(code);
}

export function isTenantMaintenanceControl(path: string, method: string): boolean {
  const get = ['/auth/me','/auth/tenants','/auth/my-permissions','/auth/sudo/status','/auth/mfa/status','/platform-settings','/compliance/status','/sessions/mine'];
  const post = ['/auth/switch-tenant','/auth/select-tenant','/auth/change-password','/auth/sudo/activate','/auth/sudo/deactivate'];
  return (method === 'GET' && (get.includes(path) || /^\/auth\/sudo\/targets\/[^/]+\/status$/.test(path))) ||
    (method === 'POST' && (post.includes(path) || /^\/auth\/sudo\/targets\/[^/]+\/activate$/.test(path)));

}

export function isTenantMaintenanceOperation(path: string, method: string, meta: RequirePermissionsMetadata | null): boolean {
  // Tenant-global APIs can have overlapping permission codes, so scope must
  // be checked independently. Personal operations never borrow admin authority.
  if (/^\/(?:platform(?:-settings)?|task-center|system-tools|dict\/platform|auth|ai-agent\/(?:chat|tasks|sessions)|message|invitations|realtime)(?:\/|$)/.test(path)) return false;
  if (/^\/tenants(?:\/|$)/.test(path) && !/^\/tenants\/current(?:\/|$)/.test(path)) return false;
  if (/^\/audit\/retention(?:\/|$)/.test(path)) return false;
  if (/^\/ai-agent(?:\/|$)/.test(path) && !/^\/ai-agent\/(?:skills|knowledge|mcp|interventions|providers|ops|audit|quotas|marketplace)(?:\/|$)/.test(path)) return false;
  if (/^\/(?:bpmn|bpm|admin|dmn|form)(?:\/|$)/.test(path)) {
    // Only reviewed administration entry points, never ambiguous personal task
    // or instance-start/complete endpoints.
    if (/(?:\/(?:my-todo|my-done|my-applications|my-badges|badges|application-drafts|launchable|withdraw|complete|claim|unclaim|my-rules)(?:\/|$)|\/cc\/mine)/.test(path)) return false;
    if (!/^\/(?:bpmn\/(?:models|integrated|process-definitions|defs|ops|jobs|history|deadletters|orphan-tasks|process-instances|proc-categories)|admin|dmn)(?:\/|$)/.test(path)) return false;
    if (/^\/bpmn\/process-instances(?:\/|$)/.test(path) && method === 'POST' && !/\/(?:terminate|suspend|activate|query|list)$/.test(path)) return false;
    // Personal delegation/handling is not an operator action.
    if (/\/delegation(?:\/|$)/.test(path) || /\/(?:launch|start-with-attachments|resubmit|complete-with-attachments|act|rollback|recall|turn)(?:\/|$)/.test(path)) return false;
  }
  if (meta?.permissions?.length) {
    const match = (code: string) => isTenantMaintenancePermission(code);
    return meta.mode === 'all' ? meta.permissions.every(match) : meta.permissions.some(match);
  }
  // Unannotated helper reads used by reviewed management pages.
  return method === 'GET' && (
    path === '/tenants/current' ||
    /^\/dict\/(?:consume|types\/active)\/[^/]+$/.test(path) ||
    /^\/storage\/objects\/[^/]+\/(?:download|presign)$/.test(path)
  );
}
