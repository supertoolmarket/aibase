import { Injectable, Logger, Optional, Inject } from '@nestjs/common';
import type {
  AssignmentContext,
  AssignmentMember,
  HostRuleResolver,
  RuleInstance,
  RuleExecutionResult,
} from '@supertoolmarket/bpmn-engine';
import { ApproverResolverService } from './approver-resolver.service.js';

@Injectable()
export class AssignmentProviderService implements HostRuleResolver {
  private readonly logger = new Logger(AssignmentProviderService.name);

  constructor(
    @Optional() private readonly approverResolver?: ApproverResolverService,
    @Optional() @Inject('BpmnResolverRegistry') private readonly registry?: any,
  ) {
    if (registry) {
      registry.registerAssignmentProvider?.(this) ?? (registry.assignmentProvider = this);
    }
  }

  private static readonly KNOWN_SOURCES = new Set([
    'admin.starter',
    'admin.group',
    'admin.role',
    'admin.starterDeptHeads',
    'admin.users',
    'quickstart.users',
  ]);

  async validateRule(rule: RuleInstance, _ctx: { tenantId?: string }): Promise<void> {
    if (!AssignmentProviderService.KNOWN_SOURCES.has(rule.source)) {
      throw new Error(`未知的审批人来源：${rule.source}`);
    }
  }

  async resolveRule(rule: RuleInstance, ctx: AssignmentContext): Promise<RuleExecutionResult> {
    const tenantId = ctx.tenantId ?? '';
    let candidates: AssignmentMember[] = [];
    let sourceLabel = '';
    const warnings: string[] = [];
    const config = (rule.config ?? {}) as Record<string, unknown>;

    switch (rule.source) {
      case 'admin.starter': {
        const starterId = ctx.starterId;
        if (!starterId) throw new Error('缺少可信的原始发起人上下文');
        candidates = await this.loadValidMembers([starterId], tenantId);
        sourceLabel = '发起人';
        break;
      }
      case 'admin.group': {
        const groupId = (config['groupId'] as string | undefined)?.trim();
        if (!groupId) throw new Error('用户组来源缺少 groupId');
        if (!this.approverResolver) {
          throw new Error('[AssignmentProviderService] ApproverResolverService 未就绪');
        }
        const memberIds = await this.approverResolver.resolveGroupMembers(groupId, tenantId);
        candidates = await this.loadValidMembers(memberIds, tenantId);
        sourceLabel = '用户组';
        break;
      }
      case 'admin.role': {
        const roleId = (config['roleId'] as string | undefined)?.trim();
        if (!roleId) throw new Error('角色来源缺少 roleId');
        if (!this.approverResolver) {
          throw new Error('[AssignmentProviderService] ApproverResolverService 未就绪');
        }
        const memberIds = await this.approverResolver.resolveRoleMembers(roleId, tenantId);
        candidates = await this.loadValidMembers(memberIds, tenantId);
        sourceLabel = '角色';
        break;
      }
      case 'admin.starterDeptHeads': {
        const starterId = ctx.starterId;
        if (!starterId) throw new Error('缺少可信的原始发起人上下文');
        if (!this.approverResolver) {
          throw new Error('[AssignmentProviderService] ApproverResolverService 未就绪');
        }
        const { headMemberIds, warnings: deptWarns } = await this.approverResolver.resolveStarterDeptHeads(
          starterId,
          tenantId,
          { scope: config['scope'] === 'primary' ? 'primary' : 'all' },
        );
        candidates = await this.loadValidMembers(headMemberIds, tenantId);
        warnings.push(...deptWarns);
        sourceLabel = '发起人所在部门负责人';
        break;
      }
      case 'quickstart.users':
      case 'admin.users': {
        const rawIds = (config['userIds'] as string[] | undefined) ?? [];
        const userIds = Array.isArray(rawIds) ? rawIds.map((id) => String(id).trim()).filter(Boolean) : [];
        candidates = await this.loadValidMembers(userIds, tenantId);
        sourceLabel = `指定成员（${candidates.length}人）`;
        break;
      }
      default:
        throw new Error(`未知的审批人规则来源：${rule.source}`);
    }

    return {
      ruleId: rule.ruleId,
      source: rule.source,
      sourceVersion: rule.sourceVersion,
      candidates,
      sourceLabel,
      warnings,
    };
  }

  private async loadValidMembers(memberIds: string[], tenantId: string): Promise<AssignmentMember[]> {
    const uniq = [...new Set(memberIds.filter(Boolean))];
    if (!uniq.length) return [];
    if (!this.approverResolver) {
      throw new Error('[AssignmentProviderService] ApproverResolverService 未就绪');
    }
    return this.approverResolver.filterActiveMembers(uniq, tenantId);
  }
}
