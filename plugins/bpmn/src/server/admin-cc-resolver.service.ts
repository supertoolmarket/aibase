import { Injectable, Logger, Optional, Inject } from '@nestjs/common';
import type { CcResolver, CcResolveContext, CcRuleConfig } from '@stm/bpmn-engine';
import { ApproverResolverService } from './approver-resolver.service.js';

@Injectable()
export class AdminCcResolverService implements CcResolver {
  private readonly logger = new Logger(AdminCcResolverService.name);

  constructor(
    @Optional() private readonly approverResolver?: ApproverResolverService,
    @Optional() @Inject('BpmnResolverRegistry') private readonly registry?: any,
  ) {
    if (registry) {
      registry.registerAdminCcResolver?.(this) ?? (registry.adminCcResolver = this);
    }
  }

  async validateRule(rule: CcRuleConfig, _ctx: { tenantId?: string }): Promise<void> {
    if (rule.source !== 'admin.cc') {
      throw new Error(`未知的抄送规则来源：${rule.source}`);
    }
  }

  /**
   * 抄送收件人解析（明确区分非组织型与组织型抄送）：
   * - 非组织型（includeStarter、userIds、系统直属角色）：正常解析，无需 Org 插件；
   * - 组织型（includeStarterDeptHeads、dept_role:* 或依赖 Org 的角色展开）：
   *   直接委托 ApproverResolverService -> OrgContextSPI，若 Org 不可用抛出 BPMN_ORG_RESOLVER_UNAVAILABLE (422)，
   *   严禁吞掉异常，由主事务 COMMITTING 阶段阻断回滚。
   */
  async resolveCcRecipients(rule: CcRuleConfig, ctx: CcResolveContext): Promise<string[]> {
    const tenantId = ctx.tenantId;
    if (!tenantId) return [];

    const config = (rule.config ?? {}) as Record<string, unknown>;
    const recipientSet = new Set<string>();

    // 1. 发起人（非组织型）
    const starterId = ctx.starter || (ctx as any).starterId;
    if (config['includeStarter'] && starterId) {
      recipientSet.add(starterId);
    }

    // 2. 指定人员（非组织型）
    if (Array.isArray(config['userIds'])) {
      for (const uid of config['userIds']) {
        if (typeof uid === 'string' && uid.trim()) {
          recipientSet.add(uid.trim());
        }
      }
    }

    // 3. 角色成员展开（系统直属角色无 Org 时回退核查；dept_role:* 或 Org 异常严禁吞错）
    if (Array.isArray(config['roleIds']) && config['roleIds'].length > 0) {
      if (!this.approverResolver) {
        throw new Error('[AdminCcResolverService] ApproverResolverService 未就绪');
      }
      for (const rid of config['roleIds']) {
        if (typeof rid === 'string' && rid.trim()) {
          const members = await this.approverResolver.resolveRoleMembers(rid.trim(), tenantId);
          for (const m of members) recipientSet.add(m);
        }
      }
    }

    // 4. 发起人部门主管（组织型抄送，Org 缺失必抛 BPMN_ORG_RESOLVER_UNAVAILABLE 422 阻断）
    if (config['includeStarterDeptHeads'] && starterId) {
      if (!this.approverResolver) {
        throw new Error('[AdminCcResolverService] ApproverResolverService 未就绪');
      }
      const { headMemberIds } = await this.approverResolver.resolveStarterDeptHeads(
        starterId,
        tenantId,
        { scope: config['scope'] === 'primary' ? 'primary' : 'all' },
      );
      for (const hid of headMemberIds) recipientSet.add(hid);
    }

    // 5. 默认排除当前操作人，勾选 includeSelf 后保留
    if (!config['includeSelf'] && ctx.operator) {
      recipientSet.delete(ctx.operator);
    }

    return Array.from(recipientSet);
  }
}
