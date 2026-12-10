import { Inject, Injectable } from '@nestjs/common';
import type {
  AiStorageRequestContext,
  ResolvedSkillView,
  SkillSessionOverrides,
} from '@supertoolmarket/ai-agent-core';
import { computeSparseScore } from '../knowledge/hybrid-search.service';
import { SkillRegistryService } from './skill-registry.service';

export interface ActivatedSkillSummary {
  id: string;
  name: string;
  version: string;
  reason: 'mandatory' | 'explicit' | 'keyword' | 'semantic';
  score: number;
}

export interface SkillExecutionPlan {
  /** 本轮激活的技能列表 */
  activatedSkills: ActivatedSkillSummary[];
  /** 拼装后动态注入本轮上下文的专属指导指令 */
  instructionBlock: string;
  /** 被停用技能独占、且未被任何启用技能引用的工具名集合（供网关 JIT 过滤） */
  excludedToolNames: string[];
  /** 激活技能绑定的 M19 知识库分类白名单并集 */
  boundKbCategoryIds: string[];
  /** 当前会话全部已解析技能视图 */
  resolvedSkills: ResolvedSkillView[];
}

export interface RouteSkillTurnParams {
  ctx: AiStorageRequestContext;
  userText: string;
  sessionId?: string;
  sessionOverrides?: SkillSessionOverrides;
  explicitSkillIds?: string[];
  maxActiveSkills?: number;
  roleCodes?: string[];
  isSuperAdmin?: boolean;
}

/**
 * M20 技能语义发现与按需动态装载路由器
 */
@Injectable()
export class SkillRouterService {
  constructor(
    @Inject(SkillRegistryService)
    private readonly skillRegistry: SkillRegistryService,
  ) {}

  /**
   * 为单轮对话生成隔离的技能动态装载计划（绝不污染全局工具表或跨会话状态）
   */
  public async routeForTurn(params: RouteSkillTurnParams): Promise<SkillExecutionPlan> {
    let effectiveOverrides = params.sessionOverrides;
    if (!effectiveOverrides && params.sessionId && params.ctx?.tenantId) {
      effectiveOverrides = await this.skillRegistry.getSessionSkillOverrides(
        params.ctx,
        params.sessionId,
      );
    }

    const resolvedSkills = await this.skillRegistry.resolveEffectiveSkills(
      params.ctx,
      effectiveOverrides,
      {
        roleCodes: params.roleCodes,
        isSuperAdmin: params.isSuperAdmin,
      },
    );

    const enabledSkills = resolvedSkills.filter((s) => s.effectiveEnabled);
    const disabledSkills = resolvedSkills.filter((s) => !s.effectiveEnabled);

    const enabledToolNames = new Set<string>();
    for (const s of enabledSkills) {
      for (const t of s.requiredTools) enabledToolNames.add(t);
      for (const t of s.optionalTools || []) enabledToolNames.add(t);
    }

    const excludedToolSet = new Set<string>();
    for (const s of disabledSkills) {
      for (const t of [...s.requiredTools, ...(s.optionalTools || [])]) {
        if (!enabledToolNames.has(t)) {
          excludedToolSet.add(t);
        }
      }
    }

    const explicitSet = new Set(params.explicitSkillIds || []);
    const normalizedQuery = String(params.userText || '').trim();
    const lowerQuery = normalizedQuery.toLowerCase();

    const mandatoryOrExplicit: Array<{ skill: ResolvedSkillView; summary: ActivatedSkillSummary }> = [];
    const scoredCandidates: Array<{ skill: ResolvedSkillView; summary: ActivatedSkillSummary }> = [];

    for (const skill of enabledSkills) {
      if (skill.policy === 'mandatory') {
        mandatoryOrExplicit.push({
          skill,
          summary: {
            id: skill.id,
            name: skill.name,
            version: skill.version,
            reason: 'mandatory',
            score: 100,
          },
        });
        continue;
      }

      if (explicitSet.has(skill.id)) {
        mandatoryOrExplicit.push({
          skill,
          summary: {
            id: skill.id,
            name: skill.name,
            version: skill.version,
            reason: 'explicit',
            score: 100,
          },
        });
        continue;
      }

      if (!normalizedQuery) continue;

      let keywordHits = 0;
      for (const kw of skill.triggerKeywords) {
        const trimmedKw = kw.trim().toLowerCase();
        if (trimmedKw && lowerQuery.includes(trimmedKw)) {
          keywordHits += 1;
        }
      }

      const corpus = [
        skill.name,
        skill.description,
        ...(skill.triggerExamples || []),
      ].join('\n');
      const sparseScore = computeSparseScore(normalizedQuery, corpus);
      const totalScore = keywordHits * 10 + sparseScore * 5;

      if (keywordHits > 0 || sparseScore >= 0.15) {
        scoredCandidates.push({
          skill,
          summary: {
            id: skill.id,
            name: skill.name,
            version: skill.version,
            reason: keywordHits > 0 ? 'keyword' : 'semantic',
            score: Number(totalScore.toFixed(3)),
          },
        });
      }
    }

    scoredCandidates.sort((a, b) => b.summary.score - a.summary.score);
    const maxDynamic = params.maxActiveSkills ?? 2;
    const selected = [
      ...mandatoryOrExplicit,
      ...scoredCandidates.slice(0, Math.max(0, maxDynamic)),
    ];

    const kbCategorySet = new Set<string>();
    const instructionSections: string[] = [];
    for (const item of selected) {
      for (const catId of item.skill.boundKbCategoryIds || []) {
        if (catId && catId.trim()) kbCategorySet.add(catId.trim());
      }
      instructionSections.push(
        `### [已装载技能: ${item.skill.name} (${item.skill.id}@${item.skill.version})]\n${item.skill.instructionPrompt.trim()}`,
      );
    }

    const instructionBlock =
      instructionSections.length > 0
        ? [
            '## 本轮按需装载的专业技能指令（仅当前轮次有效）',
            ...instructionSections,
          ].join('\n\n')
        : '';

    return {
      activatedSkills: selected.map((s) => s.summary),
      instructionBlock,
      excludedToolNames: Array.from(excludedToolSet),
      boundKbCategoryIds: Array.from(kbCategorySet),
      resolvedSkills,
    };
  }
}
