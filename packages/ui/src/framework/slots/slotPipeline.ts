export interface PipelineSlotItem {
  id: string;
  component: any;
  order?: 'before' | 'after' | 'replace';
  targetId?: string;
  requiresPermission?: string[];
  [key: string]: any;
}

export interface PipelineOptions {
  permissions?: string[];
}

/**
 * 校验权限码是否被允许（统一为任一满足 any 语义，对齐路由与菜单守卫）
 */
export function isPermissionAllowed(
  requiresPermission?: string[],
  userPermissions?: string[],
): boolean {
  if (!requiresPermission || requiresPermission.length === 0) {
    return true; // 未声明权限码，全员公开
  }
  const perms = userPermissions || [];
  if (perms.includes('*')) {
    return true; // 超级通配符
  }
  return requiresPermission.some((p) => perms.includes(p));
}

/**
 * 插槽流水线拓扑排序与降级解析器
 * 严格流水线阶段：
 * 1. RBAC 权限初筛（排除无权项，无权项不参与替换）
 * 2. 替换决胜（同目标后注册胜出，原项移除，后续锚点重定向到胜出项；目标不存在的孤立替换项归入降级标记）
 * 3. 锚点识别与降级子图切分（缺失锚点及其下游相对依赖整体归入降级子图）
 * 4. 分图稳定拓扑排序（主图与子图分别拓扑排序，有环时局部按声明序破环并保持环外有效约束）
 * 5. 降级子图整体保序追加至末尾
 */
export function resolveSlotPipeline<T extends PipelineSlotItem>(
  defaultItems: T[] = [],
  extensionItems: T[] = [],
  options: PipelineOptions = {},
): T[] {
  const permissions = options.permissions ?? [];

  // ==========================================
  // 第一阶段：RBAC 权限初筛
  // ==========================================
  const authorizedDefaults = defaultItems.filter((item) =>
    isPermissionAllowed(item.requiresPermission, permissions),
  );
  const authorizedExtensions = extensionItems.filter((item) =>
    isPermissionAllowed(item.requiresPermission, permissions),
  );

  // ==========================================
  // 第二阶段：替换决胜（Replace Resolution）
  // ==========================================
  // 查找所有候选替换目标（默认项与非 replace 的扩展项）
  const existingTargetIds = new Set<string>([
    ...authorizedDefaults.map((i) => i.id),
    ...authorizedExtensions.filter((i) => i.order !== 'replace').map((i) => i.id),
  ]);

  const replaceMap = new Map<string, T>(); // targetId -> winning T
  const losingReplacements = new Set<string>(); // 记录失败替换项 ID
  const orphanedReplacements = new Set<string>(); // 记录目标不存在的孤立替换项 ID

  for (const ext of authorizedExtensions) {
    if (ext.order === 'replace' && ext.targetId) {
      if (!existingTargetIds.has(ext.targetId)) {
        // 替换目标根本不存在：标记为孤立替换项，后续直接纳入降级子图
        orphanedReplacements.add(ext.id);
        continue;
      }
      if (replaceMap.has(ext.targetId)) {
        // 先前注册的替换项判定为失败项
        const prev = replaceMap.get(ext.targetId)!;
        losingReplacements.add(prev.id);
      }
      replaceMap.set(ext.targetId, ext);
    }
  }

  // 移除非胜出的替换项
  const nonLosingExtensions = authorizedExtensions.filter(
    (item) => !losingReplacements.has(item.id),
  );

  // 映射目标被替换后的最终锚点
  const anchorRedirectMap = new Map<string, string>();
  for (const [targetId, winner] of replaceMap.entries()) {
    anchorRedirectMap.set(targetId, winner.id);
  }

  // 剔除被替换的原默认项
  const survivingDefaults = authorizedDefaults.filter(
    (item) => !replaceMap.has(item.id),
  );

  // 规范化所有候选项的 targetId（应用重定向）
  const candidateItems: T[] = [
    ...survivingDefaults,
    ...nonLosingExtensions,
  ].map((item) => {
    if (item.targetId && anchorRedirectMap.has(item.targetId)) {
      return {
        ...item,
        targetId: anchorRedirectMap.get(item.targetId),
      };
    }
    return item;
  });

  // 确保 ID 唯一（如果胜出替换项与默认项重复）
  const uniqueCandidateMap = new Map<string, T>();
  for (const item of candidateItems) {
    uniqueCandidateMap.set(item.id, item);
  }
  const allCandidates = Array.from(uniqueCandidateMap.values());

  // ==========================================
  // 第三阶段：锚点识别与降级子图切分
  // ==========================================
  const allCandidateIds = new Set(allCandidates.map((i) => i.id));

  // 找出所有直接缺失目标的项：
  // 1. 声明了 before/after 但 targetId 不在集合中；
  // 2. 声明了 replace 但 targetId 不存在（孤立替换项）。
  const missingTargetIds = new Set<string>(orphanedReplacements);
  for (const item of allCandidates) {
    if (
      (item.order === 'before' || item.order === 'after' || item.order === 'replace') &&
      item.targetId &&
      !allCandidateIds.has(item.targetId)
    ) {
      missingTargetIds.add(item.id);
    }
  }

  // 递归收集缺失项的下游依赖（如 B 声明在 A 之后，若 A 降级则 B 也必须随之降级）
  const fallbackItemIds = new Set<string>(missingTargetIds);
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of allCandidates) {
      if (fallbackItemIds.has(item.id)) continue;
      if (item.targetId && fallbackItemIds.has(item.targetId)) {
        fallbackItemIds.add(item.id);
        changed = true;
      }
    }
  }

  // 切分为主图与降级子图
  const mainItems = allCandidates.filter((i) => !fallbackItemIds.has(i.id));
  const fallbackItems = allCandidates.filter((i) => fallbackItemIds.has(i.id));

  // ==========================================
  // 第四阶段：分图拓扑排序
  // ==========================================
  const sortedMain = topologicalSortItems(mainItems);
  const sortedFallback = topologicalSortItems(fallbackItems);

  // ==========================================
  // 第五阶段：降级子图整体保序追加至末尾
  // ==========================================
  return [...sortedMain, ...sortedFallback];
}

/**
 * 拓扑排序实现（基于稳定声明顺序，精准环识别与迭代破环，严格保持环外有效依赖）
 */
function topologicalSortItems<T extends PipelineSlotItem>(items: T[]): T[] {
  if (items.length <= 1) return items;

  const itemMap = new Map<string, T>();
  const indexMap = new Map<string, number>();
  items.forEach((item, idx) => {
    itemMap.set(item.id, item);
    indexMap.set(item.id, idx);
  });

  // 构建有向边：A -> B 表示 A 必须在 B 之前
  const inDegree = new Map<string, number>();
  const adj = new Map<string, Set<string>>();
  const inEdges = new Map<string, Set<string>>();

  for (const item of items) {
    inDegree.set(item.id, 0);
    adj.set(item.id, new Set());
    inEdges.set(item.id, new Set());
  }

  for (const item of items) {
    if (!item.targetId || !itemMap.has(item.targetId)) {
      continue;
    }
    const target = itemMap.get(item.targetId)!;
    if (item.order === 'before') {
      adj.get(item.id)!.add(target.id);
      inEdges.get(target.id)!.add(item.id);
      inDegree.set(target.id, (inDegree.get(target.id) || 0) + 1);
    } else if (item.order === 'after') {
      adj.get(target.id)!.add(item.id);
      inEdges.get(item.id)!.add(target.id);
      inDegree.set(item.id, (inDegree.get(item.id) || 0) + 1);
    }
  }

  const result: T[] = [];
  const visited = new Set<string>();

  // 辅助函数：仅在未访问的节点集合中寻找一个真实的有向环，杜绝误伤环外下游节点
  function findCycleInUnvisited(unvisitedIds: Set<string>): string[] {
    const visitedOrder: string[] = [];
    const visitedSet = new Set<string>();
    let curr = unvisitedIds.values().next().value!;
    while (!visitedSet.has(curr)) {
      visitedSet.add(curr);
      visitedOrder.push(curr);
      const preds = inEdges.get(curr)!;
      curr = Array.from(preds).find((p) => unvisitedIds.has(p))!;
    }
    return visitedOrder.slice(visitedOrder.indexOf(curr));
  }

  // 迭代 Kahn 算法：标准拓扑遍历；遇到环时精准在环内按声明序破环，并继续释放下游
  while (result.length < items.length) {
    // 收集所有当前入度为 0 且未访问的节点
    const available: string[] = [];
    for (const [id, deg] of inDegree.entries()) {
      if (deg === 0 && !visited.has(id)) {
        available.push(id);
      }
    }
    available.sort((a, b) => indexMap.get(a)! - indexMap.get(b)!);

    if (available.length > 0) {
      while (available.length > 0) {
        const currId = available.shift()!;
        visited.add(currId);
        result.push(itemMap.get(currId)!);

        for (const n of adj.get(currId)!) {
          const nextDeg = (inDegree.get(n) || 1) - 1;
          inDegree.set(n, nextDeg);
          if (nextDeg === 0 && !visited.has(n)) {
            available.push(n);
          }
        }
        available.sort((a, b) => indexMap.get(a)! - indexMap.get(b)!);
      }
    } else {
      // 当前出现循环死锁！在未访问节点中精准寻找真实环
      const unvisitedSet = new Set(items.filter((i) => !visited.has(i.id)).map((i) => i.id));
      const cycle = findCycleInUnvisited(unvisitedSet);

      // 在环内选择初始声明顺序最早的节点作为破环点
      const breakNodeId = cycle.reduce((earliest, id) => {
        return indexMap.get(id)! < indexMap.get(earliest)! ? id : earliest;
      }, cycle[0]);

      // 强行消除破环节点入度，使其入队就绪，并按后续流水线继续驱动其下游约束
      inDegree.set(breakNodeId, 0);
    }
  }

  return result;
}
