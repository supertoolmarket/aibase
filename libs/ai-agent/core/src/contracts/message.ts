/**
 * Unified Agent conversation message structure
 */
export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

export interface AgentMessage {
  id: string;
  role: MessageRole;
  content: string;
  createdAt?: number;
  toolCallId?: string;
  name?: string;
  metadata?: Record<string, any>;
}

