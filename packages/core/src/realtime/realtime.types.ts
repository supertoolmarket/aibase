import { SetMetadata } from '@nestjs/common';

/**
 * 全平台实时事件总线依赖注入令牌
 */
export const REALTIME_EVENT_BUS = Symbol('REALTIME_EVENT_BUS');

/**
 * 响应包装豁免元数据键与装饰器（用于 SSE 流式传输，防止 TransformInterceptor 破坏流协议）
 */
export const BYPASS_TRANSFORM = 'admin2:bypass_transform';
export const BypassTransform = () => SetMetadata(BYPASS_TRANSFORM, true);

/**
 * 合法受众类型白名单枚举
 */
export const VALID_TARGET_TYPES = ['all', 'account', 'session'] as const;
export type RealtimeTargetType = (typeof VALID_TARGET_TYPES)[number];

/**
 * 实时事件（瘦事件，严格限制总序列化体积不超过 1024 字节）
 */
export interface RealtimeEvent {
  id: string;
  topic: string;
  tenantId: string;
  targetType: RealtimeTargetType;
  targetAccountId?: string;
  targetSessionId?: string;
  resourceId?: string;
  timestamp: number;
}

/**
 * 平台统一事件总线提供者契约 (SPI)
 */
export interface IRealtimeEventBus {
  publish(event: RealtimeEvent): Promise<void>;
}

/**
 * SSE 短效换票 Claims
 */
export interface SseTokenClaims {
  sub: string; // accountId
  tid: string; // tenantId
  sid: string; // sessionId
  scope: 'sse';
  exp?: number;
}
