import { Injectable, Logger, Optional, Inject } from '@nestjs/common';
import type { CcResolver, CcResolveContext, CcRuleConfig } from '@supertoolmarket/bpmn-engine';
import { ApproverResolverService } from './approver-resolver.service.js';

function createRuleError(reasonCode: string, message: string): Error {
  const err = new Error(message);
  (err as Error & { reasonCode?: string }).reasonCode = reasonCode;
  return err;
}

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
      throw createRuleError('UNKNOWN_CC_SOURCE', `未知的抄送规则来源：${rule.source}`);
    }
    const config = (rule.config ?? {}) as Record<string, unknown>;
    const hasStarter = config['includeStarter'] === true;
    const hasDeptHeads = config['includeStarterDeptHeads'] === true;
    const hasUsers =
      Array.isArray(config['userIds']) &&
      config['userIds'].some((id) => typeof id === 'string' && id.trim().length > 0);
    const hasRoles =
      Array.isArray(config['roleIds']) &&
      config['roleIds'].some((id) => typeof id === 'string' && id.trim().length > 0);
    if (!hasStarter && !hasDeptHeads && !hasUsers && !hasRoles) {
      throw createRuleError(
        'CC_NO_RECIPIENTS',
        '抄送规则至少需要配置一项抄送对象（发起人、部门负责人、指定成员或指定角色）',
      );
    }
  }

  async resolveCcRecipients(rule: CcRuleConfig, ctx: CcResolveContext): Promise<string[]> {
    const tenantId = ctx.tenantId;
    if (!tenantId) return [];

    const config = (rule.config ?? {}) as Record<string, unknown>;
    const recipientSet = new Set<string>();

    const starterId = ctx.starter || (ctx as any).starterId;
    if (config['includeStarter'] && starterId) {
      recipientSet.add(starterId);
    }

    if (Array.isArray(config['userIds'])) {
      for (const uid of config['userIds']) {
        if (typeof uid === 'string' && uid.trim()) {
          recipientSet.add(uid.trim());
        }
      }
    }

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

    if (!config['includeSelf'] && ctx.operator) {
      recipientSet.delete(ctx.operator);
    }

    return Array.from(recipientSet);
  }
}
