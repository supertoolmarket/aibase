import { AsyncLocalStorage } from 'node:async_hooks';
import { CallHandler, ExecutionContext, HttpException, Injectable, NestInterceptor, Optional } from '@nestjs/common';
import { Observable } from 'rxjs';
import type { BpmnUserContext } from '@supertoolmarket/bpmn-engine';
import { BusinessException as EngineBusinessException, engineRlsAls, DatabaseService } from '@supertoolmarket/bpmn-engine';
import { MemberQueryService, TenantContextService } from '@supertoolmarket/admin-core';

function normalizeEngineError(err: unknown): unknown {
  if (err instanceof HttpException) return err;
  if (err instanceof EngineBusinessException || (err && typeof err === 'object' && (err as any).name === 'BusinessException' && typeof (err as any).status === 'number')) {
    const e = err as any;
    const status = typeof e.status === 'number' ? e.status : (typeof e.httpStatus === 'number' ? e.httpStatus : 400);
    return new HttpException(
      {
        statusCode: status,
        errorCode: e.errorCode || e.code || 'BPMN_BUSINESS_ERROR',
        message: e.message || e.errorCode || 'BPMN Business Error',
        params: e.params,
      },
      status,
    );
  }
  return err;
}

export interface EngineTenantStore {
  tenantId?: string;
  userId?: string;
  accountId?: string;
  userName?: string;
  membershipId?: string;
  isPlatformOperator?: boolean;
  isSuperAdmin?: boolean;
  permissions?: readonly string[];
}

const engineTenantAls = new AsyncLocalStorage<EngineTenantStore>();

export function currentEngineTenantId(): string | undefined {
  return engineTenantAls.getStore()?.tenantId;
}

export function currentEngineUser(): BpmnUserContext | undefined {
  const s = engineTenantAls.getStore();
  return s?.userId
    ? Object.freeze({ userId: s.userId, userName: s.userName, isPlatformOperator: s.isPlatformOperator })
    : undefined;
}

export function currentEngineRequestContext(): Readonly<EngineTenantStore> | undefined {
  const s = engineTenantAls.getStore();
  return s ? Object.freeze({ ...s }) : undefined;
}

export function runInEngineTenant<T>(
  ctxOrTenantId: string | {
    tenantId: string;
    userId?: string;
    userName?: string;
    membershipId?: string;
    isPlatformOperator?: boolean;
  },
  fn: () => Promise<T>,
): Promise<T> {
  const current = engineTenantAls.getStore()?.tenantId;
  const target = typeof ctxOrTenantId === 'string' ? ctxOrTenantId : ctxOrTenantId.tenantId;
  if (current && current !== target) {
    throw new Error(`[Security] 租户提权被拒绝: 当前会话已绑定受控租户 "${current}"，严禁跨租户伪造切换为 "${target}"`);
  }
  const rawStore: EngineTenantStore =
    typeof ctxOrTenantId === 'string' ? { tenantId: ctxOrTenantId } : ctxOrTenantId;
  const store = Object.freeze({ ...rawStore });
  return engineTenantAls.run(store, () => {
    return engineRlsAls.run(Object.freeze({ tenantId: store.tenantId! }), fn);
  });
}

export function runInSystemEngineTenant<T>(
  ctx: {
    tenantId: string;
    userId?: string;
    userName?: string;
    membershipId?: string;
    isPlatformOperator?: boolean;
  },
  fn: () => Promise<T>,
): Promise<T> {
  const store = Object.freeze({ ...ctx });
  return engineTenantAls.run(store, () => {
    return engineRlsAls.run(Object.freeze({ tenantId: store.tenantId }), fn);
  });
}

@Injectable()
export class EngineTenantContextInterceptor implements NestInterceptor {
  constructor(
    @Optional() private readonly tenantContextService?: TenantContextService,
    @Optional() private readonly databaseService?: DatabaseService,
    @Optional() private readonly memberQueryService?: MemberQueryService,
  ) {}

  private isRawUserId(value: unknown, userId?: string | null): boolean {
    if (typeof value !== 'string') return true;
    const trimmed = value.trim();
    if (!trimmed) return true;
    if (userId && trimmed === userId) return true;
    return trimmed.startsWith('un_') || trimmed.startsWith('acct_');
  }

  private async loadActiveTasksMap(
    safeClient: any,
    procInstIds: string[],
  ): Promise<Map<string, any[]>> {
    const map = new Map<string, any[]>();
    const uniq = Array.from(new Set(procInstIds.filter(Boolean)));
    if (uniq.length === 0 || typeof safeClient?.query !== 'function') return map;
    try {
      const res = await safeClient.query(
        `SELECT
           t.id,
           t.proc_inst_id AS "procInstId",
           t.name,
           t.task_def_key AS "taskDefKey",
           COALESCE(NULLIF(ai.activity_name, ''), NULLIF(ex.activity_name, ''), t.task_def_key) AS "nodeName",
           t.assignee,
           t.owner,
           t.delegation_state AS "delegationState",
           t.create_time AS "createTime"
         FROM bpm_ru_task t
         LEFT JOIN LATERAL (
           SELECT a.activity_name
           FROM bpm_hi_activity_inst a
           WHERE a.task_id = t.id
             AND a.proc_inst_id = t.proc_inst_id
           ORDER BY a.start_time DESC
           LIMIT 1
         ) ai ON true
         LEFT JOIN bpm_ru_execution ex
           ON ex.id = t.execution_id
          AND ex.activity_id = t.task_def_key
         WHERE t.proc_inst_id = ANY($1::text[])
           AND t.status IN ('CREATED', 'ASSIGNED')
         ORDER BY t.create_time ASC`,
        [uniq],
      );
      for (const r of res?.rows ?? []) {
        const list = map.get(r.procInstId) ?? [];
        const nodeName = r.nodeName ? String(r.nodeName) : String(r.taskDefKey || '');
        list.push({
          id: String(r.id),
          procInstId: String(r.procInstId),
          name: r.name ? String(r.name) : nodeName,
          nodeName,
          taskDefKey: String(r.taskDefKey || ''),
          assignee: r.assignee ? String(r.assignee) : null,
          owner: r.owner ? String(r.owner) : null,
          delegationState: r.delegationState ? String(r.delegationState) : null,
          createTime: r.createTime ? new Date(r.createTime).toISOString() : null,
        });
        map.set(r.procInstId, list);
      }
    } catch {
      // Fail gracefully without breaking primary response
    }
    return map;
  }

  private async enrichApprovalPayload(
    path: string,
    payload: any,
    tenantId: string | undefined,
    safeClient?: any,
  ): Promise<void> {
    if (!this.memberQueryService || !tenantId || !payload || typeof payload !== 'object') {
      return;
    }
    const body = payload.data && typeof payload.data === 'object' ? payload.data : payload;
    const isOpsDetail = /\/bpmn\/ops\/instances\/[^/]+\/detail$/.test(path);
    const appDetailMatch = /\/bpmn\/process-instances\/([^/]+)\/detail$/.exec(path);
    const isMyApps = /\/bpmn\/my-applications$/.test(path);

    if (!isOpsDetail && !appDetailMatch && !isMyApps) return;

    try {
      const ids = new Set<string>();
      const activeTasksByInst = new Map<string, any[]>();

      if (isOpsDetail) {
        const inst = body.instance;
        const tasks: any[] = Array.isArray(body.tasks) ? body.tasks : [];
        const historyTasks: any[] = Array.isArray(body.historyTasks) ? body.historyTasks : [];
        if (inst?.startUserId && this.isRawUserId(inst.startUserName, inst.startUserId)) ids.add(String(inst.startUserId));
        for (const t of tasks) {
          if (t?.assignee && this.isRawUserId(t.assigneeName, t.assignee)) ids.add(String(t.assignee));
          if (t?.owner && this.isRawUserId(t.ownerName, t.owner)) ids.add(String(t.owner));
        }
        for (const t of historyTasks) {
          if (t?.assignee && this.isRawUserId(t.assigneeName, t.assignee)) ids.add(String(t.assignee));
          if (t?.owner && this.isRawUserId(t.ownerName, t.owner)) ids.add(String(t.owner));
        }
        if (ids.size === 0) return;
        const nameMap = await this.memberQueryService.resolveHistoricalUserNames(
          Array.from(ids),
          tenantId,
          safeClient ? { tx: safeClient } : undefined,
        );
        if (inst?.startUserId && this.isRawUserId(inst.startUserName, inst.startUserId) && nameMap[inst.startUserId]) {
          inst.startUserName = nameMap[inst.startUserId];
        }
        for (const t of tasks) {
          if (t?.assignee && this.isRawUserId(t.assigneeName, t.assignee) && nameMap[t.assignee]) {
            t.assigneeName = nameMap[t.assignee];
          }
          if (t?.owner && this.isRawUserId(t.ownerName, t.owner) && nameMap[t.owner]) {
            t.ownerName = nameMap[t.owner];
          }
        }
        for (const t of historyTasks) {
          if (t?.assignee && this.isRawUserId(t.assigneeName, t.assignee) && nameMap[t.assignee]) {
            t.assigneeName = nameMap[t.assignee];
          }
          if (t?.owner && this.isRawUserId(t.ownerName, t.owner) && nameMap[t.owner]) {
            t.ownerName = nameMap[t.owner];
          }
        }
        return;
      }

      if (appDetailMatch) {
        const instId = decodeURIComponent(appDetailMatch[1]);
        const inst = body.instance;
        const comments: any[] = Array.isArray(body.comments) ? body.comments : [];
        const loaded = await this.loadActiveTasksMap(safeClient, [instId]);
        const activeTasks = loaded.get(instId) ?? [];
        body.activeTasks = activeTasks;
        if (inst?.startUserId) ids.add(String(inst.startUserId));
        for (const c of comments) {
          if (c?.approverId && this.isRawUserId(c.approverName, c.approverId)) {
            ids.add(String(c.approverId));
          }
        }
        for (const t of activeTasks) {
          if (t.assignee) ids.add(t.assignee);
          if (t.owner) ids.add(t.owner);
        }
        if (ids.size > 0) {
          const nameMap = await this.memberQueryService.resolveHistoricalUserNames(
            Array.from(ids),
            tenantId,
            safeClient ? { tx: safeClient } : undefined,
          );
          if (inst?.startUserId && this.isRawUserId(inst.startUserName, inst.startUserId) && nameMap[inst.startUserId]) {
            inst.startUserName = nameMap[inst.startUserId];
          }
          for (const c of comments) {
            if (c?.approverId && this.isRawUserId(c.approverName, c.approverId) && nameMap[c.approverId]) {
              c.approverName = nameMap[c.approverId];
            }
          }
          for (const t of activeTasks) {
            t.assigneeName = t.assignee ? (nameMap[t.assignee] ?? t.assignee) : null;
            t.ownerName = t.owner ? (nameMap[t.owner] ?? t.owner) : null;
          }
          // Populate convenience fields on instance when active tasks exist
          if (inst && activeTasks.length > 0 && !inst.needsResubmit) {
            inst.assignee = activeTasks[0].assignee;
            inst.assigneeName = activeTasks[0].assigneeName;
            inst.currentNode = activeTasks[0].nodeName || inst.currentNode || activeTasks[0].taskDefKey;
          }
        }
        return;
      }

      if (isMyApps) {
        const items: any[] = Array.isArray(body.items) ? body.items : [];
        const runningIds = items
          .filter((it) => it?.id && it.businessStatus === 'RUNNING' && !it.needsResubmit)
          .map((it) => String(it.id));
        const loaded = await this.loadActiveTasksMap(safeClient, runningIds);
        for (const [k, v] of loaded.entries()) activeTasksByInst.set(k, v);

        for (const it of items) {
          if (it?.startUserId && this.isRawUserId(it.startUserName, it.startUserId)) {
            ids.add(String(it.startUserId));
          }
          if (it?.assignee && this.isRawUserId(it.assigneeName, it.assignee)) {
            ids.add(String(it.assignee));
          }
          const tList = activeTasksByInst.get(String(it?.id)) ?? [];
          for (const t of tList) {
            if (t.assignee) ids.add(t.assignee);
            if (t.owner) ids.add(t.owner);
          }
        }
        const nameMap =
          ids.size > 0
            ? await this.memberQueryService.resolveHistoricalUserNames(
                Array.from(ids),
                tenantId,
                safeClient ? { tx: safeClient } : undefined,
              )
            : {};
        for (const it of items) {
          if (it?.startUserId && this.isRawUserId(it.startUserName, it.startUserId) && nameMap[it.startUserId]) {
            it.startUserName = nameMap[it.startUserId];
          }
          if (it?.assignee && this.isRawUserId(it.assigneeName, it.assignee) && nameMap[it.assignee]) {
            it.assigneeName = nameMap[it.assignee];
          }
          const tList = activeTasksByInst.get(String(it?.id)) ?? [];
          if (tList.length > 0) {
            for (const t of tList) {
              t.assigneeName = t.assignee ? (nameMap[t.assignee] ?? t.assignee) : null;
              t.ownerName = t.owner ? (nameMap[t.owner] ?? t.owner) : null;
            }
            it.activeTasks = tList;
            if (tList[0].nodeName) {
              it.currentNode = tList[0].nodeName;
            }
            if (!it.assigneeName && tList[0].assigneeName) {
              it.assigneeName = tList[0].assigneeName;
            }
            if (this.isRawUserId(it.personName, it.assignee) && tList[0].assigneeName) {
              it.personName = tList[0].assigneeName;
            }
          }
        }
      }
    } catch {
      // Keep original payload when enrichment fails
    }
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest();
    const u = req?.user;
    const rawUrl = req?.originalUrl || req?.url || '';
    const path = rawUrl.split('?')[0];

    const effectiveMemberId =
      typeof u?.membershipId === 'string'
        ? u.membershipId
        : typeof u?.memberId === 'string'
          ? u.memberId
          : typeof u?.userId === 'string'
            ? u.userId
            : undefined;

    const store: Readonly<EngineTenantStore> = Object.freeze({
      tenantId: typeof u?.tenantId === 'string' ? u.tenantId : undefined,
      userId: effectiveMemberId,
      accountId: typeof u?.accountId === 'string' ? u.accountId : undefined,
      userName: typeof u?.name === 'string' ? u.name : (u?.displayName || u?.username),
      membershipId: effectiveMemberId,
      isPlatformOperator: !u?.platformMaintenance && Boolean(u?.isPlatformOperator),
      isSuperAdmin: Boolean(u?.isSuperAdmin),
      permissions: Array.isArray(u?.permissions) ? Object.freeze([...u.permissions]) : undefined,
    });

    const isEngineRoute =
      path.startsWith('/api/bpmn') ||
      path.startsWith('/bpmn') ||
      path.startsWith('/dmn') ||
      path.startsWith('/api/dmn') ||
      path.startsWith('/api/bpm-engine') ||
      path.startsWith('/bpm-engine') ||
      path.startsWith('/api/form') ||
      path.startsWith('/form') ||
      path.startsWith('/api/admin/jobs') ||
      path.startsWith('/admin/jobs') ||
      path.startsWith('/api/admin/timers') ||
      path.startsWith('/admin/timers') ||
      path.startsWith('/api/admin/job-categories') ||
      path.startsWith('/admin/job-categories');

    if (
      isEngineRoute &&
      process.env.BPMN_READONLY_MODE === 'true' &&
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes((req?.method || '').toUpperCase())
    ) {
      throw new HttpException(
        {
          statusCode: 503,
          errorCode: 'BPMN_READONLY_MODE',
          message: 'BPMN 处于只读验证模式，写入口已暂停',
        },
        503,
      );
    }

    const shouldWrapSecurity =
      isEngineRoute &&
      !path.includes('-with-attachments') &&
      Boolean(store.tenantId) &&
      Boolean(u?.sessionId) &&
      Boolean(this.tenantContextService) &&
      Boolean(this.databaseService) &&
      !this.databaseService?.currentTransaction();

    const shouldEnrichApproval =
      (req?.method || '').toUpperCase() === 'GET' &&
      (
        /\/bpmn\/ops\/instances\/[^/]+\/detail$/.test(path) ||
        /\/bpmn\/process-instances\/[^/]+\/detail$/.test(path) ||
        /\/bpmn\/my-applications$/.test(path)
      ) &&
      Boolean(this.memberQueryService) &&
      Boolean(store.tenantId);

    if (shouldWrapSecurity) {
      return new Observable((subscriber) => {
        engineTenantAls.run(store, () => {
          engineRlsAls.run({ tenantId: store.tenantId! }, async () => {
            let hasResult = false;
            let resultVal: any = undefined;
            try {
              await this.tenantContextService!.withPluginSecurityContext(store.tenantId!, async (safeClient) => {
                await this.databaseService!.runWithExternalTransaction(safeClient, async () => {
                  await new Promise<void>((resolve, reject) => {
                    next.handle().subscribe({
                      next: (v) => {
                        hasResult = true;
                        resultVal = v;
                      },
                      error: (err) => {
                        reject(err);
                      },
                      complete: () => {
                        resolve();
                      },
                    });
                  });
                  if (shouldEnrichApproval && hasResult) {
                    await this.enrichApprovalPayload(path, resultVal, store.tenantId, safeClient);
                  }
                });
              });
              if (hasResult) {
                subscriber.next(resultVal);
              }
              subscriber.complete();
            } catch (err) {
              subscriber.error(normalizeEngineError(err));
            }
          });
        });
      });
    }

    return new Observable((subscriber) => {
      engineTenantAls.run(store, () => {
        const runNext = () => {
          next.handle().subscribe({
            next: (v) => subscriber.next(v),
            error: (e) => subscriber.error(isEngineRoute ? normalizeEngineError(e) : e),
            complete: () => subscriber.complete(),
          });
        };
        if (store.tenantId) {
          engineRlsAls.run({ tenantId: store.tenantId }, runNext);
        } else {
          runNext();
        }
      });
    });
  }
}
