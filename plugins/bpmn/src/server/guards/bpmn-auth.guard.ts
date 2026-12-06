import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BusinessException } from '@stm/admin-common';
import { REQUIRE_PERMISSIONS_KEY, type RequirePermissionsMetadata } from '@stm/admin-core';

@Injectable()
export class BpmnAuthGuard implements CanActivate {
  constructor(private readonly reflector?: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const rawUrl = req?.originalUrl || req?.url || '';
    // 强制截断 query string，仅基于路由 pathname 判定，杜绝注入 ?redirect=/ops 等查询参数篡改权限分支 (Finding P1 #1)
    const path = rawUrl.split('?')[0];

    // 0. 路由作用域限定：非 BPMN/流程引擎端点直接放行，由宿主原有认证链处理（防止 APP_GUARD 拦截 /auth/login, /auth/refresh 等宿主接口）
    const isEngineRoute =
      path.startsWith('/api/bpmn') ||
      path.startsWith('/bpmn') ||
      path.startsWith('/dmn') ||
      path.startsWith('/api/dmn') ||
      path.startsWith('/api/bpm-engine') ||
      path.startsWith('/bpm-engine') ||
      path.startsWith('/api/form') ||
      path.startsWith('/form');
    if (!isEngineRoute) {
      return true;
    }

    const user = req?.user;

    // 1. 匿名未认证请求拦截
    if (!user || !user.accountId) {
      throw new BusinessException('UNAUTHORIZED', '未携带有效身份认证凭据，禁止访问流程引擎端点', 401);
    }

    // 2. 租户凭据校验：未选租户 Account Token 拦截 (JWT 中无 tnt claim 或 tokenType === 'account')
    if (user.tokenType === 'account' || !user.tenantId) {
      throw new BusinessException('AUTH_TENANT_NOT_SELECTED', '当前认证主体未选择工作租户，禁止执行流程业务操作', 403);
    }

    // 3. 防伪造请求头：若客户端传入 x-tenant-id，强制核验必须与签名 JWT 中的 tenantId 严格一致
    const headerTenant = req.headers?.['x-tenant-id'];
    if (headerTenant && headerTenant !== user.tenantId) {
      // 强制覆盖以 JWT 签名租户为准，确保杜绝通过请求头越权
      req.headers['x-tenant-id'] = user.tenantId;
    }

    // 4. 超管/平台特权放行
    if (user.isPlatformOperator || user.isSuperAdmin || user.permissions?.includes('*')) {
      return true;
    }

    const method = (req.method || 'GET').toUpperCase();
    const userPerms: string[] = user.permissions || [];

    // 5. 细粒度端点路径与动作权限矩阵校验
    // 5.1 流程运维干预与监控（优先判定，防止实例运维动作被普通实例发起分支捕获；放行员工自服务委托规则 /ops/delegation/my-rules）
    if (
      (path.includes('/ops') && !path.includes('/ops/delegation/my-rules')) ||
      path.includes('/deadletters') ||
      path.includes('/orphan-tasks') ||
      (path.includes('/process-instances') &&
        (path.includes('/terminate') || path.includes('/suspend') || path.includes('/activate') || method === 'DELETE'))
    ) {
      if (!userPerms.includes('bpmn:process:monitor')) {
        throw new BusinessException('FORBIDDEN', '缺少流程运维干预权限 (bpmn:process:monitor)', 403);
      }
    }
    // 5.2 流程模型发布/部署（DMN 查询 deployments 允许携带 bpmn:model:manage 的设计人员读取，写入/删除仍要求 deploy 权限）
    else if (
      path.includes('/integrated/publish') ||
      ((path.startsWith('/dmn/') || path.startsWith('/api/dmn/')) &&
        path.includes('/deployments') &&
        method !== 'GET') ||
      (!(path.startsWith('/dmn/') || path.startsWith('/api/dmn/')) && path.includes('/deployments')) ||
      (path.includes('/defs') && path.includes('/publish'))
    ) {
      if (!userPerms.includes('bpmn:deploy:write')) {
        throw new BusinessException('FORBIDDEN', '缺少模型发布权限 (bpmn:deploy:write)', 403);
      }
    }
    // 5.3 任务执行与办理
    else if (
      path.includes('/complete-with-attachments') ||
      (path.includes('/tasks') &&
        (path.includes('/act') ||
          path.includes('/complete') ||
          path.includes('/claim') ||
          path.includes('/unclaim') ||
          path.includes('/delegate') ||
          path.includes('/resolve') ||
          path.includes('/transfer') ||
          path.includes('/rollback') ||
          path.includes('/recall') ||
          path.includes('/turn')))
    ) {
      if (!userPerms.includes('bpmn:task:handle')) {
        throw new BusinessException('FORBIDDEN', '缺少执行审批办理权限 (bpmn:task:handle)', 403);
      }
    }
    // 5.4 流程发起/申请 (包含启动与撤回重交)
    else if (
      (path.includes('/defs') && path.includes('/launch')) ||
      path.includes('/start-with-attachments') ||
      path.includes('/resubmit') ||
      (path.includes('/process-instances') &&
        method === 'POST' &&
        !path.includes('/query') &&
        !path.includes('/list') &&
        !path.includes('/terminate') &&
        !path.includes('/suspend') &&
        !path.includes('/activate'))
    ) {
      if (!userPerms.includes('bpmn:task:apply')) {
        throw new BusinessException('FORBIDDEN', '缺少发起流程申请权限 (bpmn:task:apply)', 403);
      }
    }
    // 5.5 模型设计与维护 (新建/修改/删除模型、定义或 DMN 决策设计)
    else if (
      path.includes('/models') ||
      path.includes('/integrated') ||
      ((path.startsWith('/dmn/') || path.startsWith('/api/dmn/')) &&
        (path.includes('/deployments') || path.includes('/category'))) ||
      (path.includes('/defs') && (method === 'POST' || method === 'PUT' || method === 'DELETE' || method === 'PATCH'))
    ) {
      if (!userPerms.includes('bpmn:model:manage') && !userPerms.includes('bpmn:deploy:write')) {
        throw new BusinessException('FORBIDDEN', '缺少模型设计维护权限 (bpmn:model:manage)', 403);
      }
    }
    // 5.6 待办列表查询
    else if (path.includes('/tasks/todo') || path.includes('/bpm/todo')) {
      if (!userPerms.includes('bpmn:task:todo')) {
        throw new BusinessException('FORBIDDEN', '缺少查看待我审批权限 (bpmn:task:todo)', 403);
      }
    }
    // 5.7 已办与流程历史查询
    else if (path.includes('/tasks/done') || path.includes('/bpm/done')) {
      if (!userPerms.includes('bpmn:task:done')) {
        throw new BusinessException('FORBIDDEN', '缺少查看我已审批权限 (bpmn:task:done)', 403);
      }
    }
    else if (path.includes('/history')) {
      if (!userPerms.includes('bpmn:task:done') && !userPerms.includes('bpmn:process:monitor')) {
        throw new BusinessException('FORBIDDEN', '缺少查看流程历史权限 (bpmn:task:done / bpmn:process:monitor)', 403);
      }
    }

    // 6. 装饰器权限声明兜底
    if (this.reflector) {
      const meta = this.reflector.getAllAndOverride<RequirePermissionsMetadata>(
        REQUIRE_PERMISSIONS_KEY,
        [context.getHandler(), context.getClass()],
      );
      if (meta?.permissions && meta.permissions.length > 0) {
        const hasPerm = meta.permissions.some((p) => userPerms.includes(p));
        if (!hasPerm) {
          throw new BusinessException('FORBIDDEN', `缺少必要权限: ${meta.permissions.join(', ')}`, 403);
        }
      }
    }

    return true;
  }
}
