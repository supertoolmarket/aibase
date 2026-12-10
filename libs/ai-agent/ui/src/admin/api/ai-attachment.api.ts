import type { AiAdminHttpClient, AttachmentParseResult } from '@supertoolmarket/ai-agent-core';

export function createAiAttachmentApi(http: AiAdminHttpClient) {
  return {
    parseAiAttachment: (file: File): Promise<AttachmentParseResult> => {
      const formData = new FormData();
      formData.append('file', file);
      return http.post<AttachmentParseResult>('/ai-agent/attachments/parse', formData);
    },
  };
}
