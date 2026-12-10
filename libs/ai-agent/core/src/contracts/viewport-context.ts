import type { PageActionManifest } from '../manifest/page-action.interface';
import type { BusinessContextSnapshot } from './business-bridge';

/**
 * 视口与页面上下文数据载荷契约
 */
export interface ViewportContextPayload {
  /** 页面路径名，如 /approval/todo */
  pathname: string;
  /** 完整 URL 或相对路径包含 query/hash（已白名单脱敏并安全重构） */
  fullUrl?: string;
  /** 查询参数字符串（已过滤为安全参数），如 ?taskId=1001&category=urgent */
  search?: string;
  /** 哈希值（已白名单安全过滤），如 #step-2 */
  hash?: string;
  /** 页面标题，取自 document.title 或菜单标题 */
  title?: string;
  /** 匹配到的路由模式，如 /approval/:category */
  matchedRoute?: string;
  /** 路由参数字典，如 { category: 'todo' } */
  params?: Record<string, string>;
  /** 当前用户所选租户 ID */
  tenantId?: string;
  /** 当前视口页面已挂载激活的页面操作动作清单 */
  pageActions?: PageActionManifest[];
  /** 业务自定义挂载元数据字典（经三重硬约束清洗与截断） */
  metadata?: Record<string, any>;
  /** 局部业务数据上下文快照（M21 REQ-02-02），包含聚焦单据、版本号与字段状态 */
  businessContext?: BusinessContextSnapshot;
  /** 采集时间戳（ISO 字符串或毫秒时间戳） */
  timestamp: string | number;
}

/**
 * 视口上下文配置与清洗选项
 */
export interface ViewportContextOptions {
  /** 单个元数据字段最大字符长度限制，防止超长注入，默认 256 */
  maxMetadataFieldLength?: number;
  /** 元数据最大允许字段数，默认 20 */
  maxMetadataKeysCount?: number;
  /** 元数据总字符串长度硬上限，默认 2048 */
  maxTotalMetadataLength?: number;
  /** 允许保留的安全查询参数白名单（默认包含 taskId, page, category, tab 等） */
  allowedQueryKeys?: string[];
}

/**
 * 默认允许的安全业务查询参数白名单
 */
export const DEFAULT_ALLOWED_QUERY_KEYS: string[] = [
  'taskId',
  'processInstanceId',
  'page',
  'pageSize',
  'tab',
  'category',
  'status',
  'type',
  'view',
  'keyword',
  'sort',
  'filter',
];
