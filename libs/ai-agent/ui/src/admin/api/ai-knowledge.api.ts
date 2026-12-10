import type {
  AiAdminHttpClient,
  AiKnowledgeDocument,
  HybridSearchQuery,
  HybridSearchResult,
} from '@supertoolmarket/ai-agent-core';

export function createAiKnowledgeApi(http: AiAdminHttpClient) {
  return {
    listAiKnowledgeDocuments: (params?: {
      categoryId?: string;
      keyword?: string;
    }): Promise<AiKnowledgeDocument[]> =>
      http.get<AiKnowledgeDocument[]>('/ai-agent/knowledge/documents', params),
    ingestAiKnowledgeDocument: (input: {
      documentId?: string;
      categoryId?: string;
      title?: string;
      fileName?: string;
      text?: string;
      file?: File;
    }): Promise<AiKnowledgeDocument> => {
      if (input.file) {
        const formData = new FormData();
        formData.append('file', input.file);
        if (input.documentId) formData.append('documentId', input.documentId);
        if (input.categoryId) formData.append('categoryId', input.categoryId);
        if (input.title) formData.append('title', input.title);
        return http.post<AiKnowledgeDocument>('/ai-agent/knowledge/documents', formData);
      }
      return http.post<AiKnowledgeDocument>('/ai-agent/knowledge/documents', {
        documentId: input.documentId,
        categoryId: input.categoryId,
        title: input.title,
        fileName: input.fileName,
        text: input.text,
      });
    },
    deleteAiKnowledgeDocument: (id: string): Promise<{ deleted: boolean; id: string }> =>
      http.delete<{ deleted: boolean; id: string }>(
        `/ai-agent/knowledge/documents/${encodeURIComponent(id)}`,
      ),
    searchAiKnowledge: (query: HybridSearchQuery): Promise<HybridSearchResult> =>
      http.post<HybridSearchResult>('/ai-agent/knowledge/search', query),
  };
}
