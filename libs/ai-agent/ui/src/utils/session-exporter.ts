import type { AiChatMessage } from '../components/AiMessageList';
import { extractArtifactsFromMessages } from './artifacts';

export interface SessionExportOptions {
  title: string;
  sessionId?: string;
  tenantName?: string;
  operatorName?: string;
  exportedAt?: string;
}

function simpleIntegrityFingerprint(payload: string): string {
  let h1 = 0xdeadbeef ^ payload.length;
  let h2 = 0x41c6ce57 ^ payload.length;
  for (let i = 0; i < payload.length; i++) {
    const ch = payload.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

export function buildWatermarkText(opts: SessionExportOptions): string {
  const ts = (opts.exportedAt || new Date().toISOString()).slice(0, 19).replace('T', ' ');
  return `${opts.tenantName || 'Enterprise Tenant'} · ${opts.operatorName || 'Authorized User'} · ${ts}`;
}

export function serializeSessionToMarkdown(
  messages: AiChatMessage[],
  opts: SessionExportOptions,
): { content: string; signature: string; watermark: string } {
  const watermark = buildWatermarkText(opts);
  const artifacts = extractArtifactsFromMessages(messages);
  const lines: string[] = [
    `# ${opts.title || 'AI 会话归档报告'}`,
    '',
    `> **合规水印**：${watermark}`,
    ...(opts.sessionId ? [`> **会话 ID**：\`${opts.sessionId}\``] : []),
    '',
    '---',
    '',
  ];

  for (const msg of messages) {
    const roleLabel = msg.role === 'user' ? '👤 用户' : '🤖 AI 助手';
    lines.push(`### ${roleLabel}`);
    lines.push('');
    if (msg.reasoning) {
      lines.push('<details><summary>深度思考链 (Reasoning)</summary>');
      lines.push('');
      lines.push(msg.reasoning);
      lines.push('');
      lines.push('</details>');
      lines.push('');
    }
    if (Array.isArray(msg.toolInvocations) && msg.toolInvocations.length > 0) {
      lines.push('**工具调用摘要**：');
      for (const t of msg.toolInvocations) {
        lines.push(`- \`${t.toolName}\` (${t.state})`);
      }
      lines.push('');
    }
    lines.push(msg.content || '*(无文本内容)*');
    lines.push('');
  }

  if (artifacts.length > 0) {
    lines.push('---');
    lines.push('');
    lines.push('## 附：任务成果物清单');
    lines.push('');
    for (const art of artifacts) {
      lines.push(`- **${art.fileName}** (${art.kind.toUpperCase()})`);
    }
    lines.push('');
  }

  const body = lines.join('\n');
  const signature = simpleIntegrityFingerprint(`${watermark}\n${body}`);
  const content = `${body}\n---\n\n> **防伪签名指纹**：\`SIG-${signature.toUpperCase()}\`\n`;
  return { content, signature: `SIG-${signature.toUpperCase()}`, watermark };
}

export function serializeSessionToJson(
  messages: AiChatMessage[],
  opts: SessionExportOptions,
): { content: string; signature: string; watermark: string } {
  const watermark = buildWatermarkText(opts);
  const artifacts = extractArtifactsFromMessages(messages);
  const payloadObj = {
    title: opts.title || 'AI 会话归档报告',
    sessionId: opts.sessionId,
    watermark,
    exportedAt: opts.exportedAt || new Date().toISOString(),
    messages: messages.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      reasoning: m.reasoning,
      toolInvocations: m.toolInvocations,
      createdAt: m.createdAt,
    })),
    artifacts: artifacts.map((a) => ({
      id: a.id,
      fileName: a.fileName,
      kind: a.kind,
      content: a.content,
    })),
  };
  const raw = JSON.stringify(payloadObj, null, 2);
  const signature = `SIG-${simpleIntegrityFingerprint(raw).toUpperCase()}`;
  return {
    content: JSON.stringify({ ...payloadObj, signature }, null, 2),
    signature,
    watermark,
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildPrintablePdfHtml(
  messages: AiChatMessage[],
  opts: SessionExportOptions,
): { html: string; signature: string; watermark: string } {
  const md = serializeSessionToMarkdown(messages, opts);
  const msgBlocks = messages
    .map((m) => {
      const role = m.role === 'user' ? '用户提问' : 'AI 助手回复';
      const cls = m.role === 'user' ? 'msg-user' : 'msg-assistant';
      return `<section class="msg ${cls}">
        <div class="msg-role">${escapeHtml(role)}</div>
        <div class="msg-body">${escapeHtml(m.content || '').replace(/\n/g, '<br/>')}</div>
      </section>`;
    })
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(opts.title || 'AI 会话合规归档')}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111827; padding: 32px; line-height: 1.6; position: relative; }
  .watermark { position: fixed; top: 40%; left: 10%; transform: rotate(-28deg); font-size: 22px; color: rgba(100,116,139,0.14); pointer-events: none; z-index: 999; white-space: nowrap; }
  header { border-bottom: 2px solid #e5e7eb; padding-bottom: 12px; margin-bottom: 24px; }
  header h1 { margin: 0 0 6px; font-size: 20px; }
  header .meta { font-size: 12px; color: #6b7280; }
  .msg { margin-bottom: 16px; padding: 12px 16px; border-radius: 10px; border: 1px solid #e5e7eb; page-break-inside: avoid; }
  .msg-user { background: #f8fafc; }
  .msg-assistant { background: #ffffff; }
  .msg-role { font-size: 12px; font-weight: 600; color: #475569; margin-bottom: 6px; }
  .msg-body { font-size: 13px; white-space: pre-wrap; word-break: break-word; }
  footer { margin-top: 28px; padding-top: 12px; border-top: 1px dashed #cbd5e1; font-size: 11px; color: #64748b; }
</style>
</head>
<body>
  <div class="watermark">${escapeHtml(md.watermark)}</div>
  <header>
    <h1>${escapeHtml(opts.title || 'AI 会话合规归档')}</h1>
    <div class="meta">合规水印：${escapeHtml(md.watermark)}</div>
  </header>
  <main>${msgBlocks}</main>
  <footer>防伪签名指纹：${escapeHtml(md.signature)} · 由企业级 AI 助手合规导出引擎生成</footer>
</body>
</html>`;

  return { html, signature: md.signature, watermark: md.watermark };
}

export function triggerTextDownload(fileName: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function triggerPrintablePdfExport(
  messages: AiChatMessage[],
  opts: SessionExportOptions,
): { signature: string; watermark: string } {
  const { html, signature, watermark } = buildPrintablePdfHtml(messages, opts);
  const popup = window.open?.('', '_blank', 'width=900,height=720');
  if (popup && popup.document) {
    popup.document.open();
    popup.document.write(html);
    popup.document.close();
    popup.focus?.();
    popup.print?.();
  } else {
    const safeName = (opts.title || 'ai-session').replace(/[^\w\u4e00-\u9fa5-]+/g, '_');
    triggerTextDownload(`${safeName}-archive.html`, html, 'text/html;charset=utf-8');
  }
  return { signature, watermark };
}
