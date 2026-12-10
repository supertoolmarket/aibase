import type {
  AiAdminHttpClient,
  CreateCustomSkillDto,
  CustomSkillRecord,
  CustomSkillStatus,
  ResolvedSkillView,
  SkillGovernancePolicy,
  SkillSessionOverrides,
  SkillVersionRecord,
  UpdateCustomSkillDto,
} from '@supertoolmarket/ai-agent-core';

export interface ListAiSkillsResponse {
  skills: ResolvedSkillView[];
  sessionOverrides: SkillSessionOverrides;
}

export interface UpdateSessionSkillsResponse {
  sessionId: string;
  sessionOverrides: SkillSessionOverrides;
  skills: ResolvedSkillView[];
}

export interface StudioToolMeta {
  name: string;
  label: string;
  description: string;
  executionMode: string;
  requiredPermissions: string[];
  isWriteOperation: boolean;
}

export interface ListStudioSkillsResponse {
  builtinSkills: ResolvedSkillView[];
  customSkills: CustomSkillRecord[];
}

export function createAiSkillApi(http: AiAdminHttpClient) {
  return {
    listAiSkills: (sessionId?: string): Promise<ListAiSkillsResponse> =>
      http.get<ListAiSkillsResponse>('/ai-agent/skills', sessionId ? { sessionId } : undefined),
    updateSessionSkillOverrides: (
      sessionId: string,
      overrides: SkillSessionOverrides,
    ): Promise<UpdateSessionSkillsResponse> =>
      http.patch<UpdateSessionSkillsResponse>(
        `/ai-agent/skills/sessions/${encodeURIComponent(sessionId)}`,
        { overrides },
      ),
    listStudioSkills: (): Promise<ListStudioSkillsResponse> =>
      http.get<ListStudioSkillsResponse>('/ai-agent/skills/studio'),
    listAvailableSkillTools: (): Promise<{ tools: StudioToolMeta[] }> =>
      http.get<{ tools: StudioToolMeta[] }>('/ai-agent/skills/studio/tools'),
    createCustomSkill: (dto: CreateCustomSkillDto): Promise<CustomSkillRecord> =>
      http.post<CustomSkillRecord>('/ai-agent/skills/studio', dto),
    updateCustomSkill: (id: string, dto: UpdateCustomSkillDto): Promise<CustomSkillRecord> =>
      http.put<CustomSkillRecord>(`/ai-agent/skills/studio/${encodeURIComponent(id)}`, dto),
    updateCustomSkillStatus: (
      id: string,
      status: CustomSkillStatus,
    ): Promise<CustomSkillRecord> =>
      http.patch<CustomSkillRecord>(
        `/ai-agent/skills/studio/${encodeURIComponent(id)}/status`,
        { status },
      ),
    deleteCustomSkill: (id: string): Promise<{ deleted: boolean }> =>
      http.delete<{ deleted: boolean }>(`/ai-agent/skills/studio/${encodeURIComponent(id)}`),
    listCustomSkillVersions: (id: string): Promise<{ versions: SkillVersionRecord[] }> =>
      http.get<{ versions: SkillVersionRecord[] }>(
        `/ai-agent/skills/studio/${encodeURIComponent(id)}/versions`,
      ),
    rollbackCustomSkillVersion: (
      id: string,
      targetVersion: number,
      changeNote?: string,
    ): Promise<CustomSkillRecord> =>
      http.post<CustomSkillRecord>(
        `/ai-agent/skills/studio/${encodeURIComponent(id)}/rollback`,
        { targetVersion, changeNote },
      ),
    updateTenantSkillPolicy: (skillId: string, policy: SkillGovernancePolicy): Promise<any> =>
      http.put(`/ai-agent/skills/policies/${encodeURIComponent(skillId)}`, { policy }),
  };
}
