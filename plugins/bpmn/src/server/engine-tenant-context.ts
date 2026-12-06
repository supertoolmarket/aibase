import { AsyncLocalStorage } from 'node:async_hooks';
import { CallHandler, ExecutionContext, HttpException, Injectable, NestInterceptor, Optional } from '@nestjs/common';
import { Observable } from 'rxjs';
import type { BpmnUserContext } from '@stm/bpmn-engine';
import { BusinessException as EngineBusinessException, engineRlsAls, DatabaseService } from '@stm/bpmn-engine';
import { TenantContextService } from '@stm/admin-core';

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

/**
 * 仅供受控系统流转（如跨租户 Sudo 审批发起 approval_sudo）使用：
 * 允许在已绑定当前请求租户上下文时，显式切换至平台系统租户执行系统级流程发起。
 */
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
  ) {}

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
      isPlatformOperator: Boolean(u?.isPlatformOperator),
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
                });
              });
              // 关键修复 (Finding P1 #1)：物理事务与受控安全上下文 COMMIT 成功后，才向外层 Subscriber 发送数据并完成；
              // 若提交前抛错则直接进入 catch，保证客户端不会提前收到 200 OK 响应。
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
