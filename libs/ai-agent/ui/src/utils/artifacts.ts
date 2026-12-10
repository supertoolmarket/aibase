import type { AiArtifactItem, AiArtifactKind } from '@supertoolmarket/ai-agent-core';
import type { AiChatMessage } from '../components/AiMessageList';

const MIME_MAP: Record<AiArtifactKind, string> = {
  markdown: 'text/markdown;charset=utf-8',
  csv: 'text/csv;charset=utf-8',
  json: 'application/json;charset=utf-8',
  code: 'text/plain;charset=utf-8',
  text: 'text/plain;charset=utf-8',
};

const EXT_MAP: Record<AiArtifactKind, string> = {
  markdown: 'md',
  csv: 'csv',
  json: 'json',
  code: 'txt',
  text: 'txt',
};

function inferKind(lang?: string, fileName?: string): AiArtifactKind {
  const l = (lang || '').trim().toLowerCase();
  const ext = (fileName?.split('.').pop() || '').trim().toLowerCase();
  if (l === 'csv' || ext === 'csv') return 'csv';
  if (l === 'markdown' || l === 'md' || ext === 'md' || ext === 'markdown') return 'markdown';
  if (l === 'json' || ext === 'json') return 'json';
  if (l === 'text' || l === 'txt' || ext === 'txt') return 'text';
  if (l) return 'code';
  return 'text';
}

function stableHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/**
 * 从单条消息的 annotations（type === 'artifact'）与带文件元信息的围栏代码块中提取成果物
 */
export function extractArtifactsFromMessage(msg: AiChatMessage): AiArtifactItem[] {
  if (!msg || msg.role !== 'assistant') return [];
  const items: AiArtifactItem[] = [];
  const seenIds = new Set<string>();

  const pushUnique = (item: AiArtifactItem) => {
    if (!item.id || seenIds.has(item.id)) return;
    seenIds.add(item.id);
    items.push(item);
  };

  // 1. 协议注解通道 (8: artifact)
  if (Array.isArray(msg.annotations)) {
    for (const ann of msg.annotations) {
      if (ann?.type === 'artifact' && ann?.payload) {
        const p = ann.payload as Partial<AiArtifactItem>;
        const kind: AiArtifactKind = p.kind || inferKind(p.language, p.fileName);
        const content = typeof p.content === 'string' ? p.content : '';
        const fileName = p.fileName || `artifact-${items.length + 1}.${EXT_MAP[kind]}`;
        const id = p.id || `art_${msg.id}_${stableHash(`${fileName}:${content}`)}`;
        pushUnique({
          id,
          title: p.title || fileName,
          fileName,
          kind,
          mimeType: p.mimeType || MIME_MAP[kind],
          language: p.language,
          content,
          sizeBytes: p.sizeBytes ?? new TextEncoder().encode(content).length,
          messageId: p.messageId || msg.id,
          taskId: p.taskId,
          createdAt: p.createdAt || new Date().toISOString(),
        });
      }
    }
  }

  // 2. Markdown 围栏代码块元信息兜底识别：```csv title="report.csv" / artifact="x.md" / filename="a.json"
  if (typeof msg.content === 'string' && msg.content.includes('```')) {
    const fenceRegex = /```([a-zA-Z0-9_-]*)[ \t]+([^\n]*)\n([\s\S]*?)```/g;
    let match: RegExpExecArray | null;
    while ((match = fenceRegex.exec(msg.content)) !== null) {
      const lang = match[1] || '';
      const metaRaw = match[2];
      const body = match[3];
      const titleMatch = metaRaw.match(/(?:title|artifact|filename|file)\s*=\s*["']?([^"'\s>]+)["']?/i);
      const rawName = titleMatch ? titleMatch[1].trim() : '';
      if (!rawName) continue;

      const kind = inferKind(lang, rawName);
      const fileName = rawName.includes('.') ? rawName : `${rawName}.${EXT_MAP[kind]}`;
      const id = `fence_${msg.id}_${stableHash(`${fileName}:${body}`)}`;
      pushUnique({
        id,
        title: rawName,
        fileName,
        kind,
        mimeType: MIME_MAP[kind],
        language: lang || undefined,
        content: body.replace(/\n$/, ''),
        sizeBytes: new TextEncoder().encode(body).length,
        messageId: msg.id,
        createdAt: msg.createdAt ? new Date(msg.createdAt).toISOString() : new Date().toISOString(),
      });
    }
  }

  return items;
}

/**
 * 从会话全部消息中汇总去重后的成果物列表（按出现顺序）
 */
export function extractArtifactsFromMessages(messages: AiChatMessage[]): AiArtifactItem[] {
  const all: AiArtifactItem[] = [];
  const seen = new Set<string>();
  for (const msg of messages || []) {
    for (const item of extractArtifactsFromMessage(msg)) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        all.push(item);
      }
    }
  }
  return all;
}

/**
 * 触发浏览器下载成果物文件（CSV 自动附加 UTF-8 BOM 防止 Excel 中文乱码）
 */
export function downloadArtifact(artifact: AiArtifactItem): void {
  const payload =
    artifact.kind === 'csv' && !artifact.content.startsWith('\uFEFF')
      ? `\uFEFF${artifact.content}`
      : artifact.content;
  const blob = new Blob([payload], { type: artifact.mimeType || MIME_MAP[artifact.kind] });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = artifact.fileName || 'artifact.txt';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 安全解析 CSV 内容为二维表格（支持双引号包裹逗号与转义引号）
 */
export function parseCsvPreview(
  content: string,
  maxRows = 50,
): { headers: string[]; rows: string[][]; truncated: boolean } {
  const normalized = (content || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();

  const parsedRows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    const next = normalized[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c !== '')) parsedRows.push(row);
      row = [];
      field = '';
      if (parsedRows.length > maxRows + 1) break;
    } else {
      field += ch;
    }
  }
  if ((field !== '' || row.length > 0) && parsedRows.length <= maxRows + 1) {
    row.push(field.trim());
    if (row.some((c) => c !== '')) parsedRows.push(row);
  }

  if (parsedRows.length === 0) return { headers: [], rows: [], truncated: false };
  const headers = parsedRows[0];
  const bodyRows = parsedRows.slice(1, maxRows + 1);
  return {
    headers,
    rows: bodyRows,
    truncated: parsedRows.length > maxRows + 1,
  };
}
