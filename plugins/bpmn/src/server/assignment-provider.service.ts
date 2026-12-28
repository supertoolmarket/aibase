import { Injectable, Logger, Optional, Inject } from '@nestjs/common';
import type {
  AssignmentContext,
  AssignmentMember,
  HostRuleResolver,
  RuleInstance,
  RuleExecutionResult,
} from '@supertoolmarket/bpmn-engine';
import { ApproverResolverService } from './approver-resolver.service.js';

function createRuleError(reasonCode: string, message: string): Error {
  const err = new Error(message);
  (err as Error & { reasonCode?: string }).reasonCode = reasonCode;
  return err;
}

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

  private static hasBinding(rule: RuleInstance, key: string): boolean {
    const bindings = rule.bindings;
    if (!bindings || typeof bindings !== 'object') return false;
    return Boolean(bindings[key] || bindings[`/${key}`]);
  }

  async validateRule(rule: RuleInstance, _ctx: { tenantId?: string }): Promise<void> {
    if (!AssignmentProviderService.KNOWN_SOURCES.has(rule.source)) {
      throw createRuleError('UNKNOWN_SOURCE', `未知的审批人来源：${rule.source}`);
    }
    const config = (rule.config ?? {}) as Record<string, unknown>;
    switch (rule.source) {
      case 'admin.group': {
        const groupId = typeof config['groupId'] === 'string' ? config['groupId'].trim() : '';
        if (!AssignmentProviderService.hasBinding(rule, 'groupId') && !groupId) {
          throw createRuleError('MISSING_GROUP_ID', '用户组审批规则未选择用户组（缺少 groupId）');
        }
        break;
      }
      case 'admin.role': {
        const roleId = typeof config['roleId'] === 'string' ? config['roleId'].trim() : '';
        if (!AssignmentProviderService.hasBinding(rule, 'roleId') && !roleId) {
          throw createRuleError('MISSING_ROLE_ID', '角色审批规则未选择角色（缺少 roleId）');
        }
        break;
      }
      case 'admin.users':
      case 'quickstart.users': {
        if (!AssignmentProviderService.hasBinding(rule, 'userIds')) {
          const rawIds = config['userIds'];
          const validIds = Array.isArray(rawIds)
            ? rawIds.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean)
            : [];
          if (validIds.length === 0) {
            throw createRuleError('MISSING_USER_IDS', '指定成员审批规则未选择任何成员（缺少 userIds）');
          }
        }
        break;
      }
      case 'admin.starterDeptHeads': {
        const scope = config['scope'];
        if (scope !== undefined && scope !== '' && scope !== 'primary' && scope !== 'all') {
          throw createRuleError('INVALID_DEPT_HEAD_SCOPE', '部门负责人规则 scope 必须为 primary 或 all');
        }
        break;
      }
      default:
        break;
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
