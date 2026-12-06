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

export function isPermissionAllowed(
  requiresPermission?: string[],
  userPermissions?: string[],
): boolean {
  if (!requiresPermission || requiresPermission.length === 0) {
    return true;
  }
  const perms = userPermissions || [];
  if (perms.includes('*')) {
    return true;
  }
  return requiresPermission.some((p) => perms.includes(p));
}

export function resolveSlotPipeline<T extends PipelineSlotItem>(
  defaultItems: T[] = [],
  extensionItems: T[] = [],
  options: PipelineOptions = {},
): T[] {
  const permissions = options.permissions ?? [];

  // ==========================================
  // ==========================================
  const authorizedDefaults = defaultItems.filter((item) =>
    isPermissionAllowed(item.requiresPermission, permissions),
  );
  const authorizedExtensions = extensionItems.filter((item) =>
    isPermissionAllowed(item.requiresPermission, permissions),
  );

  // ==========================================
  // ==========================================
  const existingTargetIds = new Set<string>([
    ...authorizedDefaults.map((i) => i.id),
    ...authorizedExtensions.filter((i) => i.order !== 'replace').map((i) => i.id),
  ]);

  const replaceMap = new Map<string, T>(); // targetId -> winning T
  const losingReplacements = new Set<string>();
  const orphanedReplacements = new Set<string>();

  for (const ext of authorizedExtensions) {
    if (ext.order === 'replace' && ext.targetId) {
      if (!existingTargetIds.has(ext.targetId)) {
        orphanedReplacements.add(ext.id);
        continue;
      }
      if (replaceMap.has(ext.targetId)) {
        const prev = replaceMap.get(ext.targetId)!;
        losingReplacements.add(prev.id);
      }
      replaceMap.set(ext.targetId, ext);
    }
  }

  const nonLosingExtensions = authorizedExtensions.filter(
    (item) => !losingReplacements.has(item.id),
  );

  const anchorRedirectMap = new Map<string, string>();
  for (const [targetId, winner] of replaceMap.entries()) {
    anchorRedirectMap.set(targetId, winner.id);
  }

  const survivingDefaults = authorizedDefaults.filter(
    (item) => !replaceMap.has(item.id),
  );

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

  const uniqueCandidateMap = new Map<string, T>();
  for (const item of candidateItems) {
    uniqueCandidateMap.set(item.id, item);
  }
  const allCandidates = Array.from(uniqueCandidateMap.values());

  // ==========================================
  // ==========================================
  const allCandidateIds = new Set(allCandidates.map((i) => i.id));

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

  const mainItems = allCandidates.filter((i) => !fallbackItemIds.has(i.id));
  const fallbackItems = allCandidates.filter((i) => fallbackItemIds.has(i.id));

  // ==========================================
  // ==========================================
  const sortedMain = topologicalSortItems(mainItems);
  const sortedFallback = topologicalSortItems(fallbackItems);

  // ==========================================
  // ==========================================
  return [...sortedMain, ...sortedFallback];
}

function topologicalSortItems<T extends PipelineSlotItem>(items: T[]): T[] {
  if (items.length <= 1) return items;

  const itemMap = new Map<string, T>();
  const indexMap = new Map<string, number>();
  items.forEach((item, idx) => {
    itemMap.set(item.id, item);
    indexMap.set(item.id, idx);
  });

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

  while (result.length < items.length) {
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
      const unvisitedSet = new Set(items.filter((i) => !visited.has(i.id)).map((i) => i.id));
      const cycle = findCycleInUnvisited(unvisitedSet);

      const breakNodeId = cycle.reduce((earliest, id) => {
        return indexMap.get(id)! < indexMap.get(earliest)! ? id : earliest;
      }, cycle[0]);

      inDegree.set(breakNodeId, 0);
    }
  }

  return result;
}
