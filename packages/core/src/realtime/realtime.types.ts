import { SetMetadata } from '@nestjs/common';

export const REALTIME_EVENT_BUS = Symbol('REALTIME_EVENT_BUS');

export const BYPASS_TRANSFORM = 'admin2:bypass_transform';
export const BypassTransform = () => SetMetadata(BYPASS_TRANSFORM, true);

export const VALID_TARGET_TYPES = ['all', 'account', 'session'] as const;
export type RealtimeTargetType = (typeof VALID_TARGET_TYPES)[number];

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

export interface IRealtimeEventBus {
  publish(event: RealtimeEvent): Promise<void>;
}

export interface SseTokenClaims {
  sub: string; // accountId
  tid: string; // tenantId
  sid: string; // sessionId
  scope: 'sse';
  exp?: number;
}
