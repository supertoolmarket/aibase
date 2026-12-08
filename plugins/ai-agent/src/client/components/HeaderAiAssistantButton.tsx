import React from 'react';
import { Sparkles } from 'lucide-react';
import { Button, cn, useAuthStore } from '@supertoolmarket/admin-ui';
import { useOptionalAiAssistant } from '../context/AiAssistantProvider.js';

export function HeaderAiAssistantButton() {
  const ready = useAuthStore((s) => s.ready);
  const account = useAuthStore((s) => s.account);
  const ctx = useOptionalAiAssistant();

  if (!ctx || (ready && !account)) {
    return null;
  }

  const { isOpen, toggleOpen, unreadCount, isLoading } = ctx;

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={toggleOpen}
      aria-pressed={isOpen}
      aria-label="AI 智能助手 (Ctrl+J / ⌘J)"
      title="AI 智能助手 (Ctrl+J / ⌘J)"
      data-testid="ai-assistant-header-trigger"
      className={cn(
        'relative size-8 rounded-lg cursor-pointer transition-colors',
        isOpen
          ? 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary'
          : 'text-muted-foreground hover:text-foreground hover:bg-muted/60',
      )}
    >
      <Sparkles className={cn('size-4', isLoading && 'animate-pulse text-primary')} />
      {!isOpen && unreadCount > 0 && (
        <span
          data-testid="ai-assistant-unread-badge"
          className="absolute top-0 right-0 translate-x-1/2 -translate-y-1/2 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold leading-none text-primary-foreground ring-2 ring-background shadow-xs tabular-nums select-none pointer-events-none"
        >
          {unreadCount > 99 ? '99+' : unreadCount}
        </span>
      )}
    </Button>
  );
}
