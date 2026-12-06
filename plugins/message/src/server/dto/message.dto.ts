export interface QueryMyMessagesDto {
  page?: number;
  pageSize?: number;
  category?: string;
  type?: string;
  isRead?: boolean | string;
}

export interface QueryArchivesDto {
  page?: number;
  pageSize?: number;
  category?: string;
  type?: string;
}

export interface SendMessageDto {
  category: 'announcement' | 'notification' | 'todo';
  type: string;
  title: string;
  titleI18n?: Record<string, string>;
  content?: string;
  contentType?: 'text' | 'html' | 'markdown';
  contentParams?: Record<string, any>;
  link?: string;
  priority?: 'urgent' | 'high' | 'normal' | 'low';
  pinned?: boolean;
  expiresAt?: string;
  targetType: 'all' | 'members' | 'roles' | 'departments';
  targetIds?: string[];
}
