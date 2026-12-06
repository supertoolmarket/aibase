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
