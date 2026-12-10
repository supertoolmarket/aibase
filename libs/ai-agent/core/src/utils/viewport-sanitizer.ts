import {
  ViewportContextPayload,
  ViewportContextOptions,
  DEFAULT_ALLOWED_QUERY_KEYS,
} from '../contracts/viewport-context';
import type { BusinessContextSnapshot } from '../contracts/business-bridge';

/**
 * 严格基于安全白名单清洗 URL 查询参数与哈希，重新构建纯净安全的 URL
 */
export function sanitizeViewportUrl(
  rawUrl?: string,
  search?: string,
  hash?: string,
  options: ViewportContextOptions = {}
): { fullUrl: string; search: string; hash: string } {
  if (!rawUrl && !search && !hash) {
    return { fullUrl: '', search: '', hash: '' };
  }

  const allowedKeys = new Set(options.allowedQueryKeys || DEFAULT_ALLOWED_QUERY_KEYS);

  // 1. 解析基础 URL 与 Query
  let baseUrl = '';
  let queryStr = search || '';
  let hashStr = hash || '';

  if (rawUrl) {
    try {
      // 兼容绝对 URL 与相对路径
      const isAbsolute = rawUrl.startsWith('http://') || rawUrl.startsWith('https://');
      const dummyOrigin = 'http://localhost';
      const parsed = new URL(rawUrl, dummyOrigin);

      baseUrl = isAbsolute
        ? `${parsed.origin}${parsed.pathname}`
        : parsed.pathname;

      if (!search && parsed.search) {
        queryStr = parsed.search;
      }
      if (!hash && parsed.hash) {
        hashStr = parsed.hash;
      }
    } catch {
      baseUrl = rawUrl.split('?')[0].split('#')[0];
    }
  }

  // 2. 严格按白名单过滤 query
  const cleanSearchParams = new URLSearchParams();
  if (queryStr) {
    const sp = new URLSearchParams(queryStr.startsWith('?') ? queryStr.slice(1) : queryStr);
    for (const [key, value] of sp.entries()) {
      if (allowedKeys.has(key)) {
        cleanSearchParams.append(key, value);
      }
    }
  }

  const finalSearch = cleanSearchParams.toString() ? `?${cleanSearchParams.toString()}` : '';

  // 3. 严格清洗 hash（彻底阻断 OAuth access_token=... 或内联凭据）
  let finalHash = '';
  if (hashStr) {
    const rawHashContent = hashStr.startsWith('#') ? hashStr.slice(1) : hashStr;
    // 若 hash 内部包含 query 格式参数（如 access_token=xxx&state=yyy），坚决过滤
    if (rawHashContent.includes('=') || rawHashContent.includes('&')) {
      const cleanHashParams = new URLSearchParams();
      const hp = new URLSearchParams(rawHashContent);
      for (const [key, value] of hp.entries()) {
        if (allowedKeys.has(key)) {
          cleanHashParams.append(key, value);
        }
      }
      const cleanHashStr = cleanHashParams.toString();
      finalHash = cleanHashStr ? `#${cleanHashStr}` : '';
    } else {
      // 纯锚点（如 #step-1 或 #section-intro），只放行符合安全标识符的锚点，过滤过长字符串
      const safeAnchorRegex = /^[a-zA-Z0-9_-]{1,64}$/;
      if (safeAnchorRegex.test(rawHashContent)) {
        finalHash = `#${rawHashContent}`;
      } else {
        finalHash = '';
      }
    }
  }

  // 4. 重建安全 fullUrl
  const finalFullUrl = `${baseUrl}${finalSearch}${finalHash}`;

  return {
    fullUrl: finalFullUrl,
    search: finalSearch,
    hash: finalHash,
  };
}

/**
 * 递归清洗业务自定义元数据（三重硬约束：单字段限制 <= 256、最大字段数 <= 20、总大小 <= 2048，严格递归深度上限与数组内对象清洗）
 */
export function sanitizeViewportMetadata(
  rawMetadata?: Record<string, any> | null,
  options: ViewportContextOptions = {},
  depth: number = 0
): Record<string, any> {
  const maxDepth = 3;
  if (!rawMetadata || typeof rawMetadata !== 'object' || depth >= maxDepth) {
    return {};
  }

  const maxFieldLength = options.maxMetadataFieldLength ?? 256;
  const maxKeysCount = options.maxMetadataKeysCount ?? 20;
  const maxTotalLength = options.maxTotalMetadataLength ?? 2048;

  const result: Record<string, any> = {};
  let currentTotalLength = 0;
  let keyCount = 0;

  // 敏感键黑名单，直接抹除
  const sensitiveRegex = /token|auth|secret|password|credential|ticket|api[-_]?key|private[-_]?key|^key$/i;

  const sanitizeString = (str: string, maxLen: number): string => {
    let sanitized = str
      .replace(/[\x00-\x1F\x7F]/g, '')
      .replace(/<\/?[a-zA-Z_]+>/g, '')
      .trim();
    if (sanitized.length > maxLen) {
      sanitized = `${sanitized.slice(0, maxLen)}...`;
    }
    return sanitized;
  };

  for (const [key, val] of Object.entries(rawMetadata)) {
    if (keyCount >= maxKeysCount) {
      break;
    }

    if (sensitiveRegex.test(key)) {
      continue;
    }

    if (val === undefined || val === null) {
      continue;
    }

    let cleanValue: any;
    if (typeof val === 'string') {
      cleanValue = sanitizeString(val, maxFieldLength);
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      cleanValue = val;
    } else if (Array.isArray(val)) {
      cleanValue = val
        .slice(0, 5)
        .map((item) => {
          if (typeof item === 'string') {
            const stripped = item
              .replace(/[\x00-\x1F\x7F]/g, '')
              .replace(/<\/?[a-zA-Z_]+>/g, '')
              .trim();
            return stripped.length > 64 ? stripped.slice(0, 64) : stripped;
          }
          if (typeof item === 'number' || typeof item === 'boolean') {
            return item;
          }
          if (item && typeof item === 'object') {
            const cleanObj = sanitizeViewportMetadata(
              item,
              {
                maxMetadataFieldLength: 64,
                maxMetadataKeysCount: 5,
                maxTotalMetadataLength: 256,
              },
              depth + 1
            );
            return Object.keys(cleanObj).length > 0 ? cleanObj : null;
          }
          return null;
        })
        .filter((item) => item !== null && item !== undefined);
    } else if (typeof val === 'object') {
      cleanValue = sanitizeViewportMetadata(
        val,
        {
          maxMetadataFieldLength: 64,
          maxMetadataKeysCount: 5,
          maxTotalMetadataLength: 512,
        },
        depth + 1
      );
    } else {
      continue;
    }

    const valueStr = JSON.stringify(cleanValue);
    if (currentTotalLength + key.length + valueStr.length > maxTotalLength) {
      break;
    }

    result[key] = cleanValue;
    currentTotalLength += key.length + valueStr.length;
    keyCount++;
  }

  return result;
}

/**
 * 视口整体上下文白名单清洗与安全规整函数
 */
export function sanitizeViewportContext(
  viewport?: ViewportContextPayload | null,
  options: ViewportContextOptions = {}
): ViewportContextPayload {
  if (!viewport || typeof viewport !== 'object') {
    return {
      pathname: '',
      timestamp: Date.now(),
    };
  }

  const rawUrl = viewport.fullUrl || viewport.pathname || '';
  const { fullUrl, search, hash } = sanitizeViewportUrl(
    rawUrl,
    viewport.search,
    viewport.hash,
    options
  );

  const cleanMetadata = sanitizeViewportMetadata(viewport.metadata, options);

  const cleanTitle = viewport.title
    ? viewport.title
        .replace(/[\x00-\x1F\x7F]/g, '')
        .replace(/<\/?[a-zA-Z_]+>/g, '')
        .trim()
        .slice(0, 128)
    : undefined;

  const cleanMatchedRoute = viewport.matchedRoute
    ? viewport.matchedRoute
        .replace(/[\x00-\x1F\x7F]/g, '')
        .trim()
        .slice(0, 128)
    : undefined;

  const purePathname = viewport.pathname
    ? viewport.pathname.split('?')[0].split('#')[0].trim()
    : '';

  // 严格时间戳清洗与合法化，杜绝注入定界符逃逸
  let validTimestamp: string | number = Date.now();
  if (typeof viewport.timestamp === 'number' && !isNaN(viewport.timestamp) && viewport.timestamp > 0) {
    validTimestamp = viewport.timestamp;
  } else if (typeof viewport.timestamp === 'string') {
    const parsed = Date.parse(viewport.timestamp);
    if (!isNaN(parsed) && parsed > 0) {
      validTimestamp = new Date(parsed).toISOString();
    }
  }

  let cleanBusinessContext: BusinessContextSnapshot | undefined = undefined;
  if (viewport.businessContext && typeof viewport.businessContext === 'object') {
    const rawBc = viewport.businessContext;
    if (typeof rawBc.entityType === 'string' && typeof rawBc.entityId === 'string') {
      const cleanFields = sanitizeViewportMetadata(rawBc.fields, options);
      const cleanFilters = rawBc.filters ? sanitizeViewportMetadata(rawBc.filters, options) : undefined;
      cleanBusinessContext = {
        entityType: rawBc.entityType.replace(/[\x00-\x1F\x7F]/g, '').slice(0, 64).trim(),
        entityId: rawBc.entityId.replace(/[\x00-\x1F\x7F]/g, '').slice(0, 128).trim(),
        title: rawBc.title ? rawBc.title.replace(/[\x00-\x1F\x7F]/g, '').slice(0, 128).trim() : undefined,
        version: typeof rawBc.version === 'number' && !isNaN(rawBc.version) ? rawBc.version : 1,
        status: rawBc.status ? rawBc.status.replace(/[\x00-\x1F\x7F]/g, '').slice(0, 64).trim() : undefined,
        fields: cleanFields,
        filters: cleanFilters && Object.keys(cleanFilters).length > 0 ? cleanFilters : undefined,
        updatedAt: typeof rawBc.updatedAt === 'string' ? rawBc.updatedAt : undefined,
      };
    }
  }

  return {
    pathname: purePathname,
    fullUrl,
    search: search || undefined,
    hash: hash || undefined,
    title: cleanTitle,
    matchedRoute: cleanMatchedRoute,
    params: viewport.params,
    tenantId: viewport.tenantId,
    metadata: Object.keys(cleanMetadata).length > 0 ? cleanMetadata : undefined,
    businessContext: cleanBusinessContext,
    pageActions: viewport.pageActions,
    timestamp: validTimestamp,
  };
}

/**
 * 将视口上下文安全格式化为封闭的 System Prompt 上下文文本块
 */
export function formatViewportSystemPrompt(
  viewport?: ViewportContextPayload | null,
  locale?: string,
  options: ViewportContextOptions = {}
): string {
  if (!viewport || !viewport.pathname) {
    return '';
  }

  // 统一清洗入口：若调用方显式传入未清洗视口，强制执行白名单与安全清洗
  const safeViewport = sanitizeViewportContext(viewport, options);
  if (!safeViewport.pathname) {
    return '';
  }

  // 转义/过滤定界符，杜绝注入逃逸
  const escapeDelimiters = (str: string) =>
    str.replace(/<\/?user_current_viewport>/gi, '').replace(/<\/?system>/gi, '');

  const cleanPath = escapeDelimiters(safeViewport.pathname.trim());
  const title = safeViewport.title ? escapeDelimiters(safeViewport.title.trim().replace(/[\r\n]/g, ' ')) : '';
  const search = safeViewport.search ? escapeDelimiters(safeViewport.search.trim()) : '';
  const matchedRoute = safeViewport.matchedRoute ? escapeDelimiters(safeViewport.matchedRoute.trim()) : '';
  const meta = safeViewport.metadata && Object.keys(safeViewport.metadata).length > 0
    ? escapeDelimiters(JSON.stringify(safeViewport.metadata))
    : '';
  const businessCtx = safeViewport.businessContext
    ? escapeDelimiters(JSON.stringify(safeViewport.businessContext))
    : '';

  const isZh = !locale || locale.startsWith('zh');
  const instruction = isZh
    ? '用户当前正处于上述视口页面中。回答用户问题或推演任务时，请优先结合当前页面的单据与上下文信息。'
    : 'The user is currently viewing the page specified above. When responding or executing tasks, please prioritize the context and business data of this current view.';

  const lines = [
    '<user_current_viewport>',
    `Path: ${cleanPath}`,
  ];

  if (title) {
    lines.push(`Title: ${title}`);
  }
  if (search) {
    lines.push(`Query: ${search}`);
  }
  if (matchedRoute) {
    lines.push(`MatchedRoute: ${matchedRoute}`);
  }
  if (businessCtx) {
    lines.push(`BusinessContext: ${businessCtx}`);
  }
  if (meta) {
    lines.push(`Metadata: ${meta}`);
  }
  if (safeViewport.timestamp) {
    lines.push(`CapturedAt: ${safeViewport.timestamp}`);
  }
  lines.push(`Instruction: ${instruction}`);
  lines.push('</user_current_viewport>');

  return lines.join('\n');
}
