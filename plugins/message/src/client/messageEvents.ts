/**
 * 消息中心前端事件枢纽
 * 负责顶栏铃铛 Badge、消息中心内页列表与发信动作之间的即时响应联动
 */
export const MESSAGE_EVENTS = {
  UNREAD_CHANGED: 'admin2:message:unread_changed',
  MESSAGE_INVALIDATE: 'admin2:message:invalidate',
} as const;

export function notifyUnreadChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(MESSAGE_EVENTS.UNREAD_CHANGED));
  }
}

export function notifyMessageInvalidate(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(MESSAGE_EVENTS.MESSAGE_INVALIDATE));
  }
}
