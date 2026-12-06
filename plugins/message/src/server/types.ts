export type TargetType = 'all' | 'members' | 'roles' | 'departments';

export interface PublishMessageDto {
  category: 'announcement' | 'notification' | 'todo';
  type: string;
  title: string;
  titleI18n?: Record<string, string> | null;
  content?: string;
  contentType?: 'text' | 'html' | 'markdown';
  contentParams?: Record<string, any> | null;
  link?: string;
  priority?: 'urgent' | 'high' | 'normal' | 'low';
  pinned?: boolean;
  expiresAt?: string | Date;
  targetType: TargetType;
  targetIds?: string[];
}

export interface MessageMeta {
  id: string;
  tenantId: string;
  category: string;
  type: string;
  title: string;
  titleI18n?: Record<string, string> | null;
  content?: string;
  contentType: string;
  contentParams?: Record<string, any> | null;
  link?: string;
  priority: string;
  pinned: boolean;
  status: string;
  publishAt?: Date;
  expiresAt?: Date;
  senderMemberId?: string;
  senderAccountId?: string;
  createdAt: Date;
  updatedAt: Date;
  isRead?: boolean;
  readAt?: Date | null;
  deliveredAt?: Date;
}

export interface MessageTypeConfigMeta {
  type: string;
  tenantId: string;
  category: string;
  name: string;
  nameI18n?: Record<string, string> | null;
  description?: string;
  isMandatory: boolean;
  defaultEnabled: boolean;
  allowedChannels: string[];
  sortOrder: number;
}
