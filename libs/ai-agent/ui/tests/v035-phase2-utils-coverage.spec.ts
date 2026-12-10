import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  extractArtifactsFromMessage,
  extractArtifactsFromMessages,
  downloadArtifact,
  parseCsvPreview,
} from '../src/utils/artifacts';
import {
  buildWatermarkText,
  serializeSessionToMarkdown,
  serializeSessionToJson,
  buildPrintablePdfHtml,
  triggerTextDownload,
  triggerPrintablePdfExport,
} from '../src/utils/session-exporter';
import { sanitizeUrl, isSafeUrl } from '../src/utils/sanitize-url';
import { extractErrorMessage } from '../src/utils/error';
import type { AiChatMessage } from '../src/components/AiMessageList';

describe('v0.35 Phase 2 Utils 100% Coverage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('artifacts.ts', () => {
    it('returns empty array when message is null or not assistant', () => {
      expect(extractArtifactsFromMessage(null as any)).toEqual([]);
      expect(extractArtifactsFromMessage({ id: '1', role: 'user', content: 'hello' } as any)).toEqual([]);
    });

    it('extracts artifacts from annotation channel with all fallbacks', () => {
      const msg: AiChatMessage = {
        id: 'msg-1',
        role: 'assistant',
        content: 'Here is the report',
        annotations: [
          null as any,
          { type: 'other' } as any,
          {
            type: 'artifact',
            payload: {
              // no id, no title, no fileName, no mimeType, no sizeBytes, no messageId, no createdAt
              content: 'col1,col2\n1,2',
              language: 'csv',
            },
          },
          {
            type: 'artifact',
            payload: {
              id: 'art-md',
              title: 'Summary Doc',
              fileName: 'doc.markdown',
              mimeType: 'text/markdown',
              content: '# Hello',
              sizeBytes: 7,
              messageId: 'msg-custom',
              createdAt: '2026-03-01T00:00:00.000Z',
            },
          },
          {
            type: 'artifact',
            payload: {
              id: 'art-json',
              fileName: 'data.json',
              content: '{"a": 1}',
            },
          },
          {
            type: 'artifact',
            payload: {
              id: 'art-txt',
              language: 'txt',
              content: 'simple text',
            },
          },
          {
            type: 'artifact',
            payload: {
              id: 'art-code',
              language: 'python',
              content: 'print(1)',
            },
          },
          {
            type: 'artifact',
            payload: {
              id: 'art-fallback-text',
              fileName: 'unknown_file',
              content: 'no lang no ext',
            },
          },
          // duplicate id to test pushUnique early return
          {
            type: 'artifact',
            payload: {
              id: 'art-md',
              content: 'duplicate',
            },
          },
          // empty id item to test pushUnique !item.id branch
          {
            type: 'artifact',
            payload: {
              id: '',
              content: 'no id',
            },
          },
        ],
      };

      const artifacts = extractArtifactsFromMessage(msg);
      expect(artifacts.length).toBe(7);
      expect(artifacts[0].kind).toBe('csv');
      expect(artifacts[1].kind).toBe('markdown');
      expect(artifacts[2].kind).toBe('json');
      expect(artifacts[3].kind).toBe('text');
      expect(artifacts[4].kind).toBe('code');
      expect(artifacts[5].kind).toBe('text');
    });

    it('extracts artifacts from markdown code block fences with metadata matching', () => {
      const msg: AiChatMessage = {
        id: 'msg-fence',
        role: 'assistant',
        content: `
\`\`\`csv title="orders.csv"
id,item
1,Widget
\`\`\`

\`\`\`markdown artifact='notes.md'
# Notes
\`\`\`

\`\`\`json filename=config.json
{"enabled": true}
\`\`\`

\`\`\`yaml file=deploy.yaml
apiVersion: v1
\`\`\`

\`\`\`python no-title-match
print("ignore")
\`\`\`
`,
        createdAt: new Date('2026-03-01T12:00:00Z'),
      };

      const artifacts = extractArtifactsFromMessage(msg);
      expect(artifacts.length).toBe(4);
      expect(artifacts[0].fileName).toBe('orders.csv');
      expect(artifacts[1].fileName).toBe('notes.md');
      expect(artifacts[2].fileName).toBe('config.json');
      expect(artifacts[3].fileName).toBe('deploy.yaml');

      // extractArtifactsFromMessages deduplication & undefined safety
      const all = extractArtifactsFromMessages([msg, msg]);
      expect(all.length).toBe(4);
      expect(extractArtifactsFromMessages(undefined as any)).toEqual([]);

      // Code fence without dot extension in title/filename
      const msgNoExt: AiChatMessage = {
        id: 'm-no-ext',
        role: 'assistant',
        content: '```csv filename="sales_data"\na,b\n```',
      };
      const artNoExt = extractArtifactsFromMessage(msgNoExt);
      expect(artNoExt[0].fileName).toBe('sales_data.csv');
    });

    it('downloadArtifact triggers browser anchor download and prepends BOM for CSV', () => {
      vi.useFakeTimers();
      const createObj = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
      const revokeObj = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

      // CSV without BOM
      downloadArtifact({
        id: 'a1',
        title: 'Report',
        fileName: 'report.csv',
        kind: 'csv',
        mimeType: '',
        content: 'a,b',
        sizeBytes: 3,
        messageId: 'm1',
        createdAt: '2026-03-01T00:00:00Z',
      });
      expect(createObj).toHaveBeenCalled();
      expect(clickSpy).toHaveBeenCalled();

      // CSV with BOM
      downloadArtifact({
        id: 'a2',
        title: 'Report with BOM',
        fileName: 'report-bom.csv',
        kind: 'csv',
        mimeType: 'text/csv',
        content: '\uFEFFa,b',
        sizeBytes: 4,
        messageId: 'm1',
        createdAt: '2026-03-01T00:00:00Z',
      });

      // non-csv with fallback filename
      downloadArtifact({
        id: 'a3',
        title: 'Text',
        fileName: '',
        kind: 'text',
        mimeType: 'text/plain',
        content: 'hello',
        sizeBytes: 5,
        messageId: 'm1',
        createdAt: '2026-03-01T00:00:00Z',
      });

      vi.advanceTimersByTime?.(1500);
    });

    it('parseCsvPreview correctly handles escapes, newlines, quotes, and row truncation', () => {
      // Empty input
      expect(parseCsvPreview('')).toEqual({ headers: [], rows: [], truncated: false });
      expect(parseCsvPreview('\uFEFF   ')).toEqual({ headers: [], rows: [], truncated: false });

      // CSV with escaped quotes, empty fields, and newlines
      const csvData = `
"Name","Description","Count"
"Widget ""A""","High quality, durable",10
"Widget B","Normal",20
"","Empty row",0
      `.trim();

      const res = parseCsvPreview(csvData, 2);
      expect(res.headers).toEqual(['Name', 'Description', 'Count']);
      expect(res.rows.length).toBe(2);
      expect(res.rows[0][0]).toBe('Widget "A"');
      expect(res.rows[0][1]).toBe('High quality, durable');
      expect(res.truncated).toBe(true);

      // Single line CSV without trailing newline
      const singleLine = 'Col1,Col2,Col3';
      const singleRes = parseCsvPreview(singleLine);
      expect(singleRes.headers).toEqual(['Col1', 'Col2', 'Col3']);
      expect(singleRes.rows).toEqual([]);
      expect(singleRes.truncated).toBe(false);

      // Trailing newline only
      expect(parseCsvPreview('\n\n\n')).toEqual({ headers: [], rows: [], truncated: false });
    });
  });

  describe('session-exporter.ts', () => {
    it('buildWatermarkText produces customized and fallback texts', () => {
      const custom = buildWatermarkText({
        title: 'My Report',
        tenantName: 'TenantX',
        operatorName: 'UserY',
        exportedAt: '2026-03-01T15:30:00.000Z',
      });
      expect(custom).toBe('TenantX · UserY · 2026-03-01 15:30:00');

      const fallback = buildWatermarkText({ title: '' });
      expect(fallback).toContain('Enterprise Tenant · Authorized User');
    });

    it('serializeSessionToMarkdown handles user/assistant, reasoning, tools, and empty content', () => {
      const messages: AiChatMessage[] = [
        { id: '1', role: 'user', content: '' },
        {
          id: '2',
          role: 'assistant',
          content: '```csv filename=report.csv\ncol1,col2\n1,2\n```',
          reasoning: 'Detailed thinking process',
          toolInvocations: [
            { toolName: 'db_query', state: 'result', result: {} },
          ],
        },
      ];

      const res = serializeSessionToMarkdown(messages, {
        title: '',
        tenantName: 'Corp',
      });
      expect(res.content).toContain('# AI 会话归档报告');
      expect(res.content).toContain('## 附：任务成果物清单');
      expect(res.content).toContain('**report.csv** (CSV)');
      expect(res.content).toContain('深度思考链 (Reasoning)');
      expect(res.content).toContain('`db_query` (result)');
      expect(res.signature.startsWith('SIG-')).toBe(true);
    });

    it('serializeSessionToJson serializes complete payload with signature', () => {
      const messages: AiChatMessage[] = [
        {
          id: '1',
          role: 'assistant',
          content: '```csv filename=report.csv\na,b\n```',
        },
      ];
      const res = serializeSessionToJson(messages, { title: 'Test Export', sessionId: 's1' });
      const parsed = JSON.parse(res.content);
      expect(parsed.title).toBe('Test Export');
      expect(parsed.sessionId).toBe('s1');
      expect(parsed.signature).toBe(res.signature);
      expect(parsed.artifacts.length).toBe(1);

      // Default title fallback
      const resNoTitle = serializeSessionToJson(messages, { title: '', sessionId: 's2' });
      const parsedNoTitle = JSON.parse(resNoTitle.content);
      expect(parsedNoTitle.title).toBe('AI 会话归档报告');
    });

    it('buildPrintablePdfHtml escapes HTML entities and generates styled printable layout', () => {
      const messages: AiChatMessage[] = [
        { id: '1', role: 'user', content: 'Search <tag> & "quotes" > 10\nNext line' },
        { id: '2', role: 'assistant', content: 'Found & verified <safe>' },
      ];
      const { html, signature } = buildPrintablePdfHtml(messages, { title: 'Audit <Print>' });
      expect(html).toContain('Audit &lt;Print&gt;');
      expect(html).toContain('Search &lt;tag&gt; &amp; &quot;quotes&quot; &gt; 10<br/>Next line');
      expect(html).toContain(signature);
    });

    it('triggerPrintablePdfExport opens print popup if available, otherwise triggers html download', () => {
      const mockDoc = {
        open: vi.fn(),
        write: vi.fn(),
        close: vi.fn(),
      };
      const mockPopup = {
        document: mockDoc,
        focus: vi.fn(),
        print: vi.fn(),
      };

      const openSpy = vi.spyOn(window, 'open').mockReturnValue(mockPopup as any);
      triggerPrintablePdfExport([], { title: 'Print Job' });
      expect(openSpy).toHaveBeenCalled();
      expect(mockDoc.open).toHaveBeenCalled();
      expect(mockDoc.write).toHaveBeenCalled();
      expect(mockDoc.close).toHaveBeenCalled();
      expect(mockPopup.print).toHaveBeenCalled();

      // Fallback path when popup is blocked / window.open returns null
      openSpy.mockReturnValue(null);
      const createObj = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:html');
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      triggerPrintablePdfExport([], { title: 'Blocked Popup' });
      triggerPrintablePdfExport([], { title: '' });
      expect(createObj).toHaveBeenCalled();
      expect(clickSpy).toHaveBeenCalled();
    });
  });

  describe('sanitize-url.ts', () => {
    it('validates safe and unsafe URLs', () => {
      expect(isSafeUrl('https://example.com/api')).toBe(true);
      expect(isSafeUrl('http://localhost:3000')).toBe(true);
      expect(isSafeUrl('mailto:test@example.com')).toBe(true);
      expect(isSafeUrl('tel:+1234567890')).toBe(true);
      expect(isSafeUrl('/relative/path')).toBe(true);
      expect(isSafeUrl('./rel')).toBe(true);
      expect(isSafeUrl('../parent')).toBe(true);
      expect(isSafeUrl('?query=1')).toBe(true);
      expect(isSafeUrl('#anchor')).toBe(true);

      expect(isSafeUrl('blob:https://example.com/123')).toBe(false);
      expect(isSafeUrl('file:///etc/passwd')).toBe(false);
      expect(isSafeUrl('javascript:alert(1)')).toBe(false);
      expect(isSafeUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
      expect(isSafeUrl('vbscript:msgbox(1)')).toBe(false);
      expect(isSafeUrl('ftp://example.com')).toBe(false);
      expect(isSafeUrl('')).toBe(false);
      expect(isSafeUrl('   ')).toBe(false);
      expect(isSafeUrl(null as any)).toBe(false);

      expect(sanitizeUrl('https://example.com')).toBe('https://example.com');
      expect(sanitizeUrl('javascript:alert(1)')).toBe('about:blank');
      expect(sanitizeUrl('javascript:alert(1)', '/safe-fallback')).toBe('/safe-fallback');
    });
  });

  describe('error.ts', () => {
    it('extracts error message from error objects or returns fallback', () => {
      expect(extractErrorMessage(new Error('Boom'), 'default')).toBe('Boom');
      expect(extractErrorMessage({ message: 'Custom object error' }, 'default')).toBe('Custom object error');
      expect(extractErrorMessage({ message: '' }, 'default')).toBe('default');
      expect(extractErrorMessage(new Error(''), 'default')).toBe('default');
      expect(extractErrorMessage('string error', 'default')).toBe('default');
      expect(extractErrorMessage(123, 'default')).toBe('default');
      expect(extractErrorMessage(null, 'default')).toBe('default');
      expect(extractErrorMessage(undefined, 'default')).toBe('default');
    });
  });
});
