import { z } from 'zod';
import { ExecutionMode } from '@supertoolmarket/ai-agent-core';
import type { ServerToolRegistry } from '../../tools/server-tool.registry';
import type { ToolSearchService } from '../../tools/tool-search.service';
import { upgradeAiSdkSchemaWithValidator } from '../../utils/json-schema-validator';

export const LOAD_CAPABILITY_MODULE_TOOL_NAME = 'load_capability_module';
export const MAX_META_LOAD_STEPS = 3;
const MAX_COLLAPSED_CATALOG_THRESHOLD = 25;
const DEFAULT_MAX_MODULES_PER_SESSION = 6;
const DEFAULT_MAX_SESSIONS = 2000;
const DEFAULT_SESSION_TTL_MS = 2 * 60 * 60 * 1000;

export interface McpToolMeta {
  namespacedName: string;
  serverKey: string;
  description?: string;
}

export interface CapabilityModuleDescriptor {
  key: string;
  name: string;
  summary: string;
  keywords?: string[];
  category?: string;
  toolNames: string[];
  source: 'plugin' | 'mcp';
}

export interface SessionLoadedModulesOptions {
  maxSessions?: number;
  ttlMs?: number;
  maxModulesPerSession?: number;
}

/**
 * Lightweight in-memory LRU store remembering loaded capability module keys per session.
 * Only module keys are cached (never permission snapshots); live permissions are always re-checked.
 */
export class SessionLoadedModulesStore {
  private readonly store = new Map<string, { keys: string[]; expiresAt: number }>();
  private readonly maxSessions: number;
  private readonly ttlMs: number;
  private readonly maxModulesPerSession: number;

  constructor(options?: SessionLoadedModulesOptions) {
    this.maxSessions = Math.max(1, options?.maxSessions ?? DEFAULT_MAX_SESSIONS);
    this.ttlMs = Math.max(1000, options?.ttlMs ?? DEFAULT_SESSION_TTL_MS);
    this.maxModulesPerSession = Math.max(
      1,
      options?.maxModulesPerSession ?? DEFAULT_MAX_MODULES_PER_SESSION,
    );
  }

  get(sessionKey: string | undefined): string[] {
    if (!sessionKey) return [];
    const entry = this.store.get(sessionKey);
    if (!entry) return [];
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(sessionKey);
      return [];
    }
    // Refresh LRU position on read
    this.store.delete(sessionKey);
    this.store.set(sessionKey, entry);
    return [...entry.keys];
  }

  record(sessionKey: string | undefined, loadedKeys: readonly string[]): string[] {
    if (!sessionKey || !Array.isArray(loadedKeys) || loadedKeys.length === 0) {
      return this.get(sessionKey);
    }
    const existing = this.get(sessionKey);
    const merged = existing.filter((k) => !loadedKeys.includes(k));
    for (const rawKey of loadedKeys) {
      const key = typeof rawKey === 'string' ? rawKey.trim() : '';
      if (!key) continue;
      if (!merged.includes(key)) {
        merged.push(key);
      }
    }
    const trimmed =
      merged.length > this.maxModulesPerSession
        ? merged.slice(merged.length - this.maxModulesPerSession)
        : merged;

    if (this.store.size >= this.maxSessions && !this.store.has(sessionKey)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.delete(sessionKey);
    this.store.set(sessionKey, {
      keys: trimmed,
      expiresAt: Date.now() + this.ttlMs,
    });
    return [...trimmed];
  }

  clear(): void {
    this.store.clear();
  }
}

function addLoadedFromResult(target: Set<string>, toolName: unknown, result: unknown): void {
  if (toolName !== LOAD_CAPABILITY_MODULE_TOOL_NAME || !result || typeof result !== 'object') {
    return;
  }
  const loaded = (result as Record<string, unknown>).loadedModules;
  if (!Array.isArray(loaded)) return;
  for (const key of loaded) {
    if (typeof key === 'string' && key.trim()) {
      target.add(key.trim());
    }
  }
}

/**
 * Extract previously loaded capability module keys from persisted assistant tool-invocation history
 * so sessions remain warm across process restarts without DB schema changes.
 */
export function extractLoadedModulesFromMessages(messages: any[] | undefined): string[] {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  const loaded = new Set<string>();
  for (const msg of messages) {
    if (msg?.role !== 'assistant') continue;
    if (Array.isArray(msg.toolInvocations)) {
      for (const inv of msg.toolInvocations) {
        if (inv?.state === 'result') {
          addLoadedFromResult(loaded, inv.toolName, inv.result);
        }
      }
    }
    if (Array.isArray(msg.parts)) {
      for (const part of msg.parts) {
        if (part?.type === 'tool-invocation' && part.toolInvocation?.state === 'result') {
          addLoadedFromResult(loaded, part.toolInvocation.toolName, part.toolInvocation.result);
        }
      }
    }
  }
  return Array.from(loaded);
}

/**
 * Derive a deferred capability module key for a tool name given registry metadata and MCP metadata.
 */
function resolveMcpServerKey(toolName: string, mcpMap: Map<string, McpToolMeta>): string | undefined {
  const meta = mcpMap.get(toolName);
  if (meta?.serverKey) {
    return meta.serverKey;
  }
  return undefined;
}

/**
 * Build the list of deferred capability modules visible to the current user after
 * permission, viewport, and marketplace filtering. Modules with zero accessible tools are omitted.
 */
export function collectAccessibleDeferredModules(params: {
  tools: Record<string, any> | undefined;
  serverToolRegistry?: ServerToolRegistry;
  mcpToolsMeta?: readonly McpToolMeta[];
}): {
  modules: CapabilityModuleDescriptor[];
  toolToDeferredModule: Map<string, string>;
} {
  const tools = params.tools;
  const toolToDeferredModule = new Map<string, string>();
  if (!tools || Object.keys(tools).length === 0) {
    return { modules: [], toolToDeferredModule };
  }

  const modules: CapabilityModuleDescriptor[] = [];
  const toolNames = Object.keys(tools);

  // 1. Deferred business plugin modules registered on ServerToolRegistry
  if (params.serverToolRegistry) {
    for (const mod of params.serverToolRegistry.getAllModules()) {
      if (mod.loadMode !== 'deferred') continue;
      const memberTools: string[] = [];
      for (const name of toolNames) {
        if (params.serverToolRegistry.getToolModuleKey(name) === mod.key) {
          memberTools.push(name);
          toolToDeferredModule.set(name, mod.key);
        }
      }
      if (memberTools.length > 0) {
        modules.push({
          key: mod.key,
          name: mod.name,
          summary: mod.summary,
          keywords: mod.keywords,
          category: mod.category,
          toolNames: memberTools,
          source: 'plugin',
        });
      }
    }
  }

  // 2. Discovered MCP servers grouped as deferred modules when a registry is active
  if (params.serverToolRegistry && Array.isArray(params.mcpToolsMeta) && params.mcpToolsMeta.length > 0) {
    const mcpMetaMap = new Map<string, McpToolMeta>();
    for (const item of params.mcpToolsMeta) {
      if (item?.namespacedName) {
        mcpMetaMap.set(item.namespacedName, item);
      }
    }
    const groupedMcp = new Map<string, string[]>();
    for (const name of toolNames) {
      if (toolToDeferredModule.has(name)) continue;
      const serverKey = resolveMcpServerKey(name, mcpMetaMap);
      if (!serverKey) continue;
      const modKey = serverKey.startsWith('mcp:') ? serverKey : `mcp:${serverKey}`;
      toolToDeferredModule.set(name, modKey);
      const list = groupedMcp.get(modKey) ?? [];
      list.push(name);
      groupedMcp.set(modKey, list);
    }
    for (const [modKey, memberTools] of groupedMcp.entries()) {
      const serverName = modKey.replace(/^mcp:/, '');
      modules.push({
        key: modKey,
        name: `MCP: ${serverName}`,
        summary: `${memberTools.length} external MCP tool(s) from ${serverName}`,
        category: 'mcp',
        toolNames: memberTools,
        source: 'mcp',
      });
    }
  }

  return { modules, toolToDeferredModule };
}

/**
 * Format a compact, cache-friendly capability module catalog block for the system prompt.
 */
export function formatCapabilityCatalogPrompt(
  deferredModules: readonly CapabilityModuleDescriptor[],
  loadedModules: ReadonlySet<string>,
  locale: string = 'zh-CN',
): string {
  if (deferredModules.length === 0) return '';
  const isZh = locale.toLowerCase().startsWith('zh');

  if (deferredModules.length > MAX_COLLAPSED_CATALOG_THRESHOLD) {
    const byCategory = new Map<string, { count: number; tools: number; keys: string[] }>();
    for (const mod of deferredModules) {
      const cat = mod.category || 'general';
      const entry = byCategory.get(cat) ?? { count: 0, tools: 0, keys: [] };
      entry.count += 1;
      entry.tools += mod.toolNames.length;
      if (entry.keys.length < 5) entry.keys.push(mod.key);
      byCategory.set(cat, entry);
    }
    const lines = Array.from(byCategory.entries()).map(([cat, info]) => {
      const sample = info.keys.join(', ');
      return isZh
        ? `- ${cat}（${info.count}个模块 / ${info.tools}个工具，示例: ${sample}）`
        : `- ${cat} (${info.count} modules / ${info.tools} tools, e.g. ${sample})`;
    });
    const loadedList = Array.from(loadedModules).filter((k) =>
      deferredModules.some((m) => m.key === k),
    );
    const loadedNote =
      loadedList.length > 0
        ? isZh
          ? `\n当前已装载模块：${loadedList.join(', ')}`
          : `\nCurrently loaded modules: ${loadedList.join(', ')}`
        : '';
    return isZh
      ? [
          '【可用业务能力目录（按需装载）】',
          `系统当前共有 ${deferredModules.length} 个按需业务模块。涉及具体业务操作前，请先调用 \`${LOAD_CAPABILITY_MODULE_TOOL_NAME}\`（传入 \`query\` 关键词或 \`modules\` 模块键）装载对应工具，再在下一步直接调用。`,
          ...lines,
        ].join('\n') + loadedNote
      : [
          '[Available Business Capability Catalog (On-Demand)]',
          `There are ${deferredModules.length} deferred capability modules. Before invoking domain tools, call \`${LOAD_CAPABILITY_MODULE_TOOL_NAME}\` with \`query\` or \`modules\` keys, then invoke the activated tools on the next step.`,
          ...lines,
        ].join('\n') + loadedNote;
  }

  const lines = deferredModules.map((mod) => {
    const isLoaded = loadedModules.has(mod.key);
    const statusTag = isZh
      ? isLoaded
        ? '[已装载]'
        : '[未装载]'
      : isLoaded
        ? '[loaded]'
        : '[not loaded]';
    const kw =
      mod.keywords && mod.keywords.length > 0
        ? isZh
          ? `［${mod.keywords.join(', ')}］`
          : ` [${mod.keywords.join(', ')}]`
        : '';
    const countLabel = isZh ? `${mod.toolNames.length}个工具` : `${mod.toolNames.length} tools`;
    const summaryText = mod.summary ? (isZh ? `：${mod.summary}` : `: ${mod.summary}`) : '';
    return `- ${mod.key}（${mod.name}｜${statusTag}｜${countLabel}）${summaryText}${kw}`;
  });

  return isZh
    ? [
        '【可用业务能力目录（按需装载）】',
        `当用户需求涉及标记为 [未装载] 的模块时，必须先调用 \`${LOAD_CAPABILITY_MODULE_TOOL_NAME}\`（传 \`modules: ["<模块键>"]\`，不确定模块时传 \`query\`），装载后在下一步直接调用该模块工具；标记为 [已装载] 的模块工具已就绪，请直接调用。`,
        ...lines,
      ].join('\n')
    : [
        '[Available Business Capability Catalog (On-Demand)]',
        `When a request involves a module marked [not loaded], call \`${LOAD_CAPABILITY_MODULE_TOOL_NAME}\` first (pass \`modules: ["<module-key>"]\` or a search \`query\`), then invoke the activated tools on the next step. Modules marked [loaded] are already active; call their tools directly.`,
        ...lines,
      ].join('\n');
}

function scoreModuleByQuery(
  mod: CapabilityModuleDescriptor,
  tools: Record<string, any>,
  query: string,
): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const parts = q.split(/[\s,，。、;/]+/).filter(Boolean);
  const haystack = [
    mod.key,
    mod.name,
    mod.summary,
    mod.category || '',
    ...(mod.keywords || []),
    ...mod.toolNames.map((n) => `${n} ${tools[n]?.label || ''} ${tools[n]?.description || ''}`),
  ]
    .join(' ')
    .toLowerCase();

  let score = 0;
  if (haystack.includes(q)) score += 6;
  for (const part of parts) {
    if (part.length === 0) continue;
    if (mod.key.toLowerCase() === part) score += 10;
    else if (mod.name.toLowerCase().includes(part)) score += 4;
    else if ((mod.keywords || []).some((k) => k.toLowerCase().includes(part) || part.includes(k.toLowerCase()))) {
      score += 4;
    } else if (haystack.includes(part)) {
      score += 2;
    }
  }
  // Chinese 2-gram fallback when query has no whitespace separation
  const zhRuns = q.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const run of zhRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      const gram = run.slice(i, i + 2);
      if (haystack.includes(gram)) score += 1.5;
    }
  }
  return score;
}

const loadCapabilityModuleParamsSchema = z.object({
  modules: z
    .array(z.string())
    .optional()
    .describe('Explicit capability module keys from the catalog to load, e.g. ["bpmn"].'),
  query: z
    .string()
    .optional()
    .describe('Natural-language keywords describing the user task when unsure which module key matches.'),
});

export interface ApplyDeferredCapabilityLoadingParams {
  tools: Record<string, any> | undefined;
  serverToolRegistry?: ServerToolRegistry;
  loadedModules: Set<string>;
  onModulesLoaded?: (keys: string[]) => void;
  toolSearchService?: ToolSearchService;
  resolveLivePermissions?: () => Promise<string[] | undefined>;
  mcpToolsMeta?: readonly McpToolMeta[];
  locale?: string;
  allowMetaTool?: boolean;
}

export interface ApplyDeferredCapabilityLoadingResult {
  tools: Record<string, any> | undefined;
  catalogPrompt: string;
  hasDeferredModules: boolean;
  deferredModuleKeys: string[];
}

/**
 * Filter out tools belonging to unloaded deferred modules and inject the compact
 * `load_capability_module` meta-tool so the model can dynamically activate modules on demand.
 */
export function applyDeferredCapabilityLoading(
  params: ApplyDeferredCapabilityLoadingParams,
): ApplyDeferredCapabilityLoadingResult {
  const {
    tools,
    serverToolRegistry,
    loadedModules,
    onModulesLoaded,
    toolSearchService,
    resolveLivePermissions,
    mcpToolsMeta,
    locale = 'zh-CN',
    allowMetaTool = true,
  } = params;

  const { modules: deferredModules, toolToDeferredModule } = collectAccessibleDeferredModules({
    tools,
    serverToolRegistry,
    mcpToolsMeta,
  });

  if (!tools || deferredModules.length === 0) {
    return {
      tools,
      catalogPrompt: '',
      hasDeferredModules: false,
      deferredModuleKeys: [],
    };
  }

  const activeTools: Record<string, any> = {};
  for (const [name, def] of Object.entries(tools)) {
    const modKey = toolToDeferredModule.get(name);
    if (!modKey || loadedModules.has(modKey)) {
      activeTools[name] = def;
    }
  }

  const catalogPrompt = formatCapabilityCatalogPrompt(deferredModules, loadedModules, locale);
  const deferredModuleKeys = deferredModules.map((m) => m.key);
  const isZh = locale.toLowerCase().startsWith('zh');

  if (allowMetaTool && !activeTools[LOAD_CAPABILITY_MODULE_TOOL_NAME]) {
    const upgradedParameters = upgradeAiSdkSchemaWithValidator(loadCapabilityModuleParamsSchema);
    activeTools[LOAD_CAPABILITY_MODULE_TOOL_NAME] = {
      label: isZh ? '按需装载业务能力模块' : 'Load Capability Module',
      description: isZh
        ? '按需装载业务能力目录中尚未装载的模块工具与业务指引。装载后，对应工具会在下一步自动生效供你直接调用。'
        : 'Dynamically load deferred business capability modules and their guidelines from the catalog. Activated tools become available on the very next step.',
      inputSchema: upgradedParameters,
      parameters: upgradedParameters,
      executor: 'server',
      executionMode: ExecutionMode.AUTONOMOUS,
      isWriteOperation: false,
      alwaysInclude: true,
      execute: async (rawArgs: { modules?: string[]; query?: string }) => {
        const livePermissions = resolveLivePermissions
          ? await resolveLivePermissions()
          : undefined;

        // Re-evaluate accessible tools against live permissions to prevent stale closure leakage
        const allowedToolNames = new Set<string>(Object.keys(tools));
        if (livePermissions && serverToolRegistry) {
          const permSet = new Set(livePermissions);
          const hasWildcard = permSet.has('*');
          for (const name of Array.from(allowedToolNames)) {
            const regTool = serverToolRegistry.getTool(name);
            if (regTool?.requiredOpCode && !hasWildcard && !permSet.has(regTool.requiredOpCode)) {
              allowedToolNames.delete(name);
            }
          }
        }

        const accessibleModules = deferredModules
          .map((m) => ({
            ...m,
            toolNames: m.toolNames.filter((n) => allowedToolNames.has(n)),
          }))
          .filter((m) => m.toolNames.length > 0);
        const accessibleByKey = new Map(accessibleModules.map((m) => [m.key, m]));

        const requestedKeys = Array.isArray(rawArgs?.modules)
          ? Array.from(
              new Set(
                rawArgs.modules
                  .map((k) => (typeof k === 'string' ? k.trim() : ''))
                  .filter(Boolean),
              ),
            )
          : [];
        const query = typeof rawArgs?.query === 'string' ? rawArgs.query.trim() : '';

        const matchedKeys: string[] = [];
        const unavailableModules: string[] = [];

        for (const reqKey of requestedKeys) {
          if (accessibleByKey.has(reqKey)) {
            if (!matchedKeys.includes(reqKey)) {
              matchedKeys.push(reqKey);
            }
          } else {
            unavailableModules.push(reqKey);
          }
        }

        if (matchedKeys.length === 0 && query) {
          let rankedKeys: string[] = [];
          if (toolSearchService && accessibleModules.length > 0) {
            try {
              const candidates = accessibleModules.map((m) => ({
                name: m.key,
                label: m.name,
                description: `${m.summary} ${(m.keywords || []).join(' ')}`,
                tags: m.keywords,
                parameterNames: m.toolNames,
              }));
              const searchRes = await toolSearchService.searchCandidates(query, candidates, {
                topK: 2,
                forceActivate: true,
              });
              const positives = searchRes.scores
                .filter((s) => s.score > 0)
                .slice(0, 2)
                .map((s) => s.name);
              rankedKeys = positives;
            } catch {
              rankedKeys = [];
            }
          }
          if (rankedKeys.length === 0) {
            rankedKeys = accessibleModules
              .map((m) => ({ key: m.key, score: scoreModuleByQuery(m, tools, query) }))
              .filter((item) => item.score > 0)
              .sort((a, b) => b.score - a.score)
              .slice(0, 2)
              .map((item) => item.key);
          }
          for (const k of rankedKeys) {
            if (!matchedKeys.includes(k)) {
              matchedKeys.push(k);
            }
          }
        }

        const newlyLoaded: string[] = [];
        const alreadyLoaded: string[] = [];
        for (const key of matchedKeys) {
          if (loadedModules.has(key)) {
            alreadyLoaded.push(key);
          } else {
            loadedModules.add(key);
            newlyLoaded.push(key);
          }
        }

        if (matchedKeys.length > 0) {
          onModulesLoaded?.(matchedKeys);
        }

        const activatedTools = matchedKeys.flatMap((key) => {
          const mod = accessibleByKey.get(key);
          if (!mod) return [];
          return mod.toolNames.map((name) => ({
            module: key,
            name,
            label: tools[name]?.label || name,
            description: String(tools[name]?.description || '').slice(0, 160),
          }));
        });

        // Return domain guidelines inside the tool result to avoid mutating systemPrompt and breaking Prompt Cache
        const guidelines =
          newlyLoaded.length > 0 && serverToolRegistry
            ? serverToolRegistry
                .getPromptFragmentsForPermissions(livePermissions, {
                  onlyModuleKeys: new Set(newlyLoaded),
                })
                .map((f) => f.content)
            : [];

        let message: string;
        if (matchedKeys.length === 0) {
          message = isZh
            ? '未找到匹配且当前账号有权访问的业务能力模块。'
            : 'No matching accessible capability modules were found.';
        } else if (newlyLoaded.length === 0) {
          message = isZh
            ? `模块 [${alreadyLoaded.join(', ')}] 已装载就绪，请勿重复装载，直接调用其工具。`
            : `Module(s) [${alreadyLoaded.join(', ')}] are already loaded. Invoke their tools directly.`;
        } else {
          message = isZh
            ? `已装载模块 [${newlyLoaded.join(', ')}]，共激活 ${activatedTools.length} 个工具，下一步可直接调用。`
            : `Loaded module(s) [${newlyLoaded.join(', ')}] (${activatedTools.length} tools activated). Invoke them on the next step.`;
        }

        return {
          loadedModules: matchedKeys,
          newlyLoaded,
          alreadyLoaded,
          ...(unavailableModules.length > 0 ? { unavailableModules } : {}),
          activatedTools,
          ...(guidelines.length > 0 ? { guidelines } : {}),
          message,
        };
      },
    };
  }

  return {
    tools: Object.keys(activeTools).length > 0 ? activeTools : undefined,
    catalogPrompt,
    hasDeferredModules: true,
    deferredModuleKeys,
  };
}
