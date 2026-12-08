import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap } from '@nestjs/common';
import type { SkillManifest } from '@supertoolmarket/ai-agent-core';
import { ServerToolRegistry, SkillRegistryService } from '@supertoolmarket/ai-agent-nestjs';

export const BUILTIN_APPROVAL_AUDIT_SKILL: SkillManifest = {
  id: 'approval-audit',
  version: '1.0.0',
  name: '审批合规审查专家',
  description: '自动联动企业财务/审批制度知识库与单据查询工具，对报销、采购及请假单据执行合规核查并输出结构化审查报告。',
  icon: 'ShieldCheck',
  category: 'approval',
  triggerKeywords: [
    '审查单据',
    '合规审查',
    '报销审查',
    '核对发票',
    '审批审查',
    '单据核查',
  ],
  triggerExamples: [
    '帮我审查这张报销单据是否符合公司差旅制度',
    '核查这笔采购申请的金额与审批合规风险',
  ],
  instructionPrompt: [
    '你当前已装载【审批合规审查专家】专业技能。请严格按以下闭环流程处理用户的单据审查请求：',
    '1. 若上下文已注入企业知识库制度条款，先依据制度条款核定标准（如差旅上限、补贴规则、点将/报销要求）；',
    '2. 调用 `approval_get_detail` 或 `todo_query_list` 获取目标单据的真实业务字段、金额与流程上下文；',
    '3. 将单据实情与制度标准逐项比对，明确指出合规项、疑似超标或缺失材料项；',
    '4. 最终以「【审查结论】/【制度依据】/【单据核对明细】/【处置建议】」四段结构输出审查报告，严禁编造未查得的单据数值或制度条款。',
  ].join('\n'),
  requiredTools: ['approval_get_detail', 'todo_query_list'],
  boundKbCategoryIds: ['finance', 'general'],
  defaultEnabled: true,
  defaultPolicy: 'optional',
};

export const BUILTIN_TODO_EFFICIENCY_SKILL: SkillManifest = {
  id: 'todo-efficiency',
  version: '1.0.0',
  name: '待办效能管家',
  description: '聚合查询个人待办审批分布与超期积压情况，生成优先级排序与处理建议。',
  icon: 'ListChecks',
  category: 'productivity',
  triggerKeywords: ['待办统计', '待办概览', '工作量分析', '积压分析', '待办优先级'],
  triggerExamples: [
    '汇总我当前的待办分布与超期审批任务',
    '分析本周待办工作量并给出处理优先级建议',
  ],
  instructionPrompt: [
    '你当前已装载【待办效能管家】专业技能。请优先调用 `todo_get_overview` 与 `todo_query_list` 核查当前用户真实待办数据，按紧急度/停留时长分层汇总，并给出可执行的优先处理建议。',
  ].join('\n'),
  requiredTools: ['todo_get_overview', 'todo_query_list'],
  defaultEnabled: true,
  defaultPolicy: 'optional',
};

@Injectable()
export class BuiltinSkillsRegistrarService implements OnApplicationBootstrap {
  private readonly logger = new Logger(BuiltinSkillsRegistrarService.name);

  constructor(
    @Inject(SkillRegistryService)
    private readonly skillRegistry: SkillRegistryService,
    @Optional()
    @Inject(ServerToolRegistry)
    private readonly serverToolRegistry?: ServerToolRegistry,
  ) {}

  onApplicationBootstrap(): void {
    const registeredToolNames = this.serverToolRegistry
      ? new Set(this.serverToolRegistry.getAllTools().map((t) => t.name))
      : null;

    for (const skill of [BUILTIN_APPROVAL_AUDIT_SKILL, BUILTIN_TODO_EFFICIENCY_SKILL]) {
      if (registeredToolNames) {
        const missingTools = skill.requiredTools.filter((t) => !registeredToolNames.has(t));
        if (missingTools.length > 0) {
          this.logger.warn(
            `[BuiltinSkillsRegistrar] Skip registering skill "${skill.id}" because required tools are not registered: ${missingTools.join(', ')}`,
          );
          continue;
        }
      }
      this.skillRegistry.registerSkill(skill);
    }
  }
}
