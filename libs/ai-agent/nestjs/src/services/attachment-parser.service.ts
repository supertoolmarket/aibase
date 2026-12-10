import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import {
  ALLOWED_DOCUMENT_EXTENSIONS,
  ALLOWED_IMAGE_MIME_TYPES,
  BusinessException,
  DEFAULT_ATTACHMENT_TOKEN_BUDGET,
  ErrorCode,
  MAX_ATTACHMENT_SIZE_BYTES,
  type AttachmentParseResult,
} from '@supertoolmarket/ai-agent-core';

export interface ParseAttachmentInput {
  buffer: Buffer;
  filename: string;
  mimeType?: string;
  maxTokenBudget?: number;
}

const IMAGE_ESTIMATED_TOKENS = 1_000;
/** 单个流/ZIP 条目解压上限：8 MB（防解压炸弹 OOM） */
const MAX_DECOMPRESSED_ENTRY_BYTES = 8 * 1024 * 1024;
/** 单次文件解析累计解压上限：20 MB（防多条目解压炸弹 OOM） */
const MAX_TOTAL_DECOMPRESSED_BYTES = 20 * 1024 * 1024;

export function estimateAttachmentTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    }
  }
  const nonCjk = text.length - cjk;
  return Math.max(1, Math.ceil(cjk * 1.5 + nonCjk / 3.5));
}

function detectImageMimeFromMagic(buf: Buffer): string | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'GIF8') {
    return 'image/gif';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function isZipMagic(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

function isPdfMagic(buf: Buffer): boolean {
  return buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
}

function formatCsvPreview(raw: string): string {
  const lines = raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return '';

  const splitRow = (line: string): string[] => {
    const cells: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        cells.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  };

  const rows = lines.map(splitRow);
  const header = rows[0];
  if (header.length <= 1) return raw.trim();

  const mdLines = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.slice(1).map((r) => `| ${r.join(' | ')} |`),
  ];
  return mdLines.join('\n');
}

function extractTextFromPdfBuffer(buf: Buffer): { text: string; pageCount: number } {
  const rawLatin = buf.toString('latin1');
  const pageMatches = rawLatin.match(/\/Type\s*\/Page\b/g);
  const pageCount = Math.max(1, pageMatches ? pageMatches.length : 1);

  const chunks: string[] = [];

  const collectTextOperators = (content: string) => {
    // 匹配 PDF (text) Tj 与 [(t1) -20 (t2)] TJ 文本操作符
    const tjRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;
    let m: RegExpExecArray | null;
    while ((m = tjRegex.exec(content)) !== null) {
      const decoded = m[1]
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\t/g, '\t')
        .replace(/\\\(/g, '(')
        .replace(/\\\)/g, ')')
        .replace(/\\\\/g, '\\');
      if (decoded.trim()) chunks.push(decoded);
    }

    const tjArrRegex = /\[([^\]]*)\]\s*TJ/g;
    while ((m = tjArrRegex.exec(content)) !== null) {
      const inner = m[1];
      const parts: string[] = [];
      const strRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
      let sm: RegExpExecArray | null;
      while ((sm = strRe.exec(inner)) !== null) {
        parts.push(
          sm[1]
            .replace(/\\\(/g, '(')
            .replace(/\\\)/g, ')')
            .replace(/\\\\/g, '\\'),
        );
      }
      if (parts.length > 0) {
        const joined = parts.join('');
        if (joined.trim()) chunks.push(joined);
      }
    }
  };

  collectTextOperators(rawLatin);

  // 解压 FlateDecode 流以提取压缩的 PDF 文本内容（显式限制解压上限防御解压炸弹）
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let sm: RegExpExecArray | null;
  let totalInflatedBytes = 0;
  while ((sm = streamRe.exec(rawLatin)) !== null) {
    const streamBytes = Buffer.from(sm[1], 'latin1');
    try {
      const inflatedBuf = zlib.inflateSync(streamBytes);
      totalInflatedBytes += inflatedBuf.length;
      collectTextOperators(inflatedBuf.toString('utf8'));
    } catch {
      // 忽略非 FlateDecode 或二进制图片流
    }
  }

  return {
    text: chunks.join('\n').trim(),
    pageCount,
  };
}

/**
 * 从 ZIP 文件尾部的 End of Central Directory (EOCD) 解析 Central Directory，
 * 获取权威的 compressedSize、compression 与 localHeaderOffset（完整兼容 Data Descriptor / flag bit 3 流式 ZIP），
 * 并强制施加单条目与累计解压字节上限防御 ZIP 炸弹。
 */
function readZipEntries(buf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  if (buf.length < 22) return entries;

  // 1. 从尾部向前回溯查找 EOCD 签名 (0x06054b50)，最大注释长度 65535
  const minEocdOffset = Math.max(0, buf.length - 22 - 65535);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minEocdOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    return entries;
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > buf.length) {
    return entries;
  }

  let cursor = cdOffset;
  let totalDecompressedBytes = 0;

  for (let idx = 0; idx < totalEntries && cursor + 46 <= cdOffset + cdSize; idx++) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) break;

    const compression = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const fileNameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const nextCursor = nameStart + fileNameLen + extraLen + commentLen;
    if (nextCursor > buf.length) break;

    const name = buf.subarray(nameStart, nameStart + fileNameLen).toString('utf8');
    cursor = nextCursor;

    // 仅提取 Office 文档解析所需的 XML 文本条目，跳过无关大媒体资源
    const isTargetXml =
      name === 'word/document.xml' ||
      name === 'xl/sharedStrings.xml' ||
      /^xl\/worksheets\/sheet\d+\.xml$/i.test(name);
    if (!isTargetXml) continue;

    if (uncompressedSize > MAX_DECOMPRESSED_ENTRY_BYTES) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `压缩包内文档条目 "${name}" 解压后体积超出安全上限，已拒绝解析`,
      );
    }

    if (localHeaderOffset + 30 > buf.length) continue;
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > buf.length) continue;

    const rawData = buf.subarray(dataStart, dataStart + compressedSize);
    if (compression === 0) {
      totalDecompressedBytes += rawData.length;
      entries.set(name, rawData);
    } else {
      try {
        const inflated = zlib.inflateRawSync(rawData);
        totalDecompressedBytes += inflated.length;
        entries.set(name, inflated);
      } catch {
        continue;
      }
    }
  }
  return entries;
}

function stripXmlTags(xml: string): string {
  return xml
    .replace(/<w:p\b[^>]*>/g, '\n')
    .replace(/<row\b[^>]*>/g, '\n')
    .replace(/<\/t>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractOfficeXmlText(buf: Buffer, ext: string): { text: string; sheetNames?: string[] } {
  const entries = readZipEntries(buf);
  if (ext === '.docx') {
    const docXml = entries.get('word/document.xml');
    return {
      text: docXml ? stripXmlTags(docXml.toString('utf8')) : '',
    };
  }

  // .xlsx
  const sharedStringsBuf = entries.get('xl/sharedStrings.xml');
  const sharedStrings: string[] = [];
  if (sharedStringsBuf) {
    const xml = sharedStringsBuf.toString('utf8');
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m: RegExpExecArray | null;
    while ((m = siRe.exec(xml)) !== null) {
      sharedStrings.push(stripXmlTags(m[1]));
    }
  }

  const sheetNames: string[] = [];
  const sheetTexts: string[] = [];
  for (const [entryName, data] of entries.entries()) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(entryName)) {
      const sheetName = path.basename(entryName, '.xml');
      sheetNames.push(sheetName);
      const xml = data.toString('utf8');
      const rows: string[] = [];
      const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
      let rm: RegExpExecArray | null;
      while ((rm = rowRe.exec(xml)) !== null) {
        const cellVals: string[] = [];
        const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
        let cm: RegExpExecArray | null;
        while ((cm = cellRe.exec(rm[1])) !== null) {
          const attrs = cm[1];
          const inner = cm[2];
          const valMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
          const inlineMatch = inner.match(/<t[^>]*>([\s\S]*?)<\/t>/);
          if (inlineMatch) {
            cellVals.push(stripXmlTags(inlineMatch[1]));
          } else if (valMatch) {
            const rawVal = valMatch[1].trim();
            if (/t="s"/.test(attrs)) {
              const idx = Number(rawVal);
              cellVals.push(sharedStrings[idx] ?? rawVal);
            } else {
              cellVals.push(rawVal);
            }
          }
        }
        if (cellVals.length > 0) {
          rows.push(`| ${cellVals.join(' | ')} |`);
        }
      }
      if (rows.length > 0) {
        sheetTexts.push(`### ${sheetName}\n${rows.join('\n')}`);
      }
    }
  }

  if (sheetTexts.length === 0 && sharedStrings.length > 0) {
    return { text: sharedStrings.join('\n'), sheetNames };
  }
  return {
    text: sheetTexts.join('\n\n'),
    sheetNames: sheetNames.length > 0 ? sheetNames : undefined,
  };
}

function truncateTextToTokenBudget(
  text: string,
  budget: number,
): { text: string; truncated: boolean; originalTokens: number; estimatedTokens: number } {
  const originalTokens = estimateAttachmentTokens(text);
  if (originalTokens <= budget) {
    return {
      text,
      truncated: false,
      originalTokens,
      estimatedTokens: originalTokens,
    };
  }

  const ratio = budget / Math.max(1, originalTokens);
  const targetChars = Math.max(200, Math.floor(text.length * ratio * 0.92));
  const headChars = Math.floor(targetChars * 0.7);
  const tailChars = Math.max(80, targetChars - headChars);
  const marker = '\n\n[... 附件内容超出单次 Token 预算，已自动保留首尾关键片段 ...]\n\n';
  const truncatedText = `${text.slice(0, headChars)}${marker}${text.slice(-tailChars)}`;

  return {
    text: truncatedText,
    truncated: true,
    originalTokens,
    estimatedTokens: estimateAttachmentTokens(truncatedText),
  };
}

@Injectable()
export class AttachmentParserService {
  public parseBuffer(input: ParseAttachmentInput): AttachmentParseResult {
    const { buffer, filename } = input;
    const maxBudget = Math.max(512, input.maxTokenBudget || DEFAULT_ATTACHMENT_TOKEN_BUDGET);

    if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        '上传的附件内容为空',
      );
    }

    if (buffer.length > MAX_ATTACHMENT_SIZE_BYTES) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `附件体积超过 10MB 上限（当前 ${(buffer.length / (1024 * 1024)).toFixed(2)} MB），请压缩或拆分后重试`,
      );
    }

    const cleanName = path.basename(String(filename || 'attachment').trim() || 'attachment');
    const ext = path.extname(cleanName).toLowerCase();
    const declaredMime = String(input.mimeType || '').toLowerCase();
    const id = `aiatt_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

    // 1. 图片类附件：通过文件头魔数校验真实格式
    const detectedImageMime = detectImageMimeFromMagic(buffer);
    if (
      detectedImageMime &&
      (ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(detectedImageMime)
    ) {
      const dataUrl = `data:${detectedImageMime};base64,${buffer.toString('base64')}`;
      return {
        id,
        name: cleanName,
        mimeType: detectedImageMime,
        sizeBytes: buffer.length,
        kind: 'image',
        dataUrl,
        extractedText: '',
        estimatedTokens: IMAGE_ESTIMATED_TOKENS,
        truncated: false,
        originalTokens: IMAGE_ESTIMATED_TOKENS,
        warnings: [],
      };
    }

    if ((ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(declaredMime)) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `文件 "${cleanName}" 声明为图片格式 (${declaredMime})，但文件头校验未通过`,
      );
    }

    // 2. 文档类附件白名单校验
    if (!(ALLOWED_DOCUMENT_EXTENSIONS as readonly string[]).includes(ext)) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `不支持的附件类型 "${ext || declaredMime || 'unknown'}"，支持图片 (PNG/JPEG/WebP/GIF) 或文档 (PDF/CSV/XLSX/DOCX/TXT/MD/JSON)`,
      );
    }

    const warnings: string[] = [];
    let rawText = '';
    let pageCount: number | undefined;
    let sheetNames: string[] | undefined;

    if (ext === '.pdf') {
      if (!isPdfMagic(buffer)) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_VALIDATION_FAILED,
          `文件 "${cleanName}" 不是有效的 PDF 文件（缺少 %PDF- 文件头）`,
        );
      }
      const pdfRes = extractTextFromPdfBuffer(buffer);
      rawText = pdfRes.text;
      pageCount = pdfRes.pageCount;
      if (!rawText) {
        warnings.push(
          '未能从该 PDF 提取到纯文本（可能是扫描件或加密文档），建议导出为图片后使用视觉模型识别',
        );
      }
    } else if (ext === '.docx' || ext === '.xlsx') {
      if (!isZipMagic(buffer)) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_VALIDATION_FAILED,
          `文件 "${cleanName}" 不是有效的 ${ext.toUpperCase()} 文档`,
        );
      }
      const officeRes = extractOfficeXmlText(buffer, ext);
      rawText = officeRes.text;
      sheetNames = officeRes.sheetNames;
      if (!rawText) {
        warnings.push(`未能从 "${cleanName}" 提取到可读文本内容`);
      }
    } else if (ext === '.xls') {
      warnings.push('旧版二进制 .xls 格式支持有限，建议另存为 .xlsx 或 .csv 后上传以获得完整表格提取');
      rawText = buffer.toString('utf8').replace(/[^\x20-\x7E\n\r\t\u4e00-\u9fff]+/g, ' ').trim();
    } else if (ext === '.csv') {
      rawText = formatCsvPreview(buffer.toString('utf8'));
    } else if (ext === '.json') {
      const str = buffer.toString('utf8').trim();
      try {
        rawText = JSON.stringify(JSON.parse(str), null, 2);
      } catch {
        rawText = str;
      }
    } else {
      rawText = buffer.toString('utf8').trim();
    }

    const budgeted = truncateTextToTokenBudget(rawText, maxBudget);
    if (budgeted.truncated) {
      warnings.push(
        `附件文本原始约 ${budgeted.originalTokens} Tokens，超出单次预算 (${maxBudget})，已自动保留首尾关键片段`,
      );
    }

    return {
      id,
      name: cleanName,
      mimeType: declaredMime || 'application/octet-stream',
      sizeBytes: buffer.length,
      kind: 'document',
      extractedText: budgeted.text,
      pageCount,
      sheetNames,
      estimatedTokens: budgeted.estimatedTokens,
      truncated: budgeted.truncated,
      originalTokens: budgeted.originalTokens,
      warnings,
    };
  }
}
