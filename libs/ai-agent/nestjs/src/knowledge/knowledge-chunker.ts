import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_CHILD_CHUNK_OVERLAP_TOKENS,
  DEFAULT_CHILD_CHUNK_TOKENS,
  DEFAULT_PARENT_CHUNK_TOKENS,
} from '@supertoolmarket/ai-agent-core';
import { estimateAttachmentTokens } from '../services/attachment-parser.service';

export interface ChunkDocumentInput {
  text: string;
  title?: string;
  parentTargetTokens?: number;
  childTargetTokens?: number;
  childOverlapTokens?: number;
}

export interface GeneratedParentChunk {
  id: string;
  chunkIndex: number;
  sectionTitle: string | null;
  pageNumber: number | null;
  content: string;
  tokenCount: number;
}

export interface GeneratedChildChunk {
  id: string;
  parentChunkId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number;
}

export interface ChunkDocumentResult {
  parentChunks: GeneratedParentChunk[];
  childChunks: GeneratedChildChunk[];
}

interface RawSectionBlock {
  sectionTitle: string | null;
  pageNumber: number | null;
  paragraphs: string[];
}

function cleanDocumentText(raw: string): string {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function detectHeading(line: string): string | null {
  const trimmed = line.trim();
  const md = trimmed.match(/^#{1,4}\s+(.{1,120})$/);
  if (md?.[1]) return md[1].trim();
  const zhSection = trimmed.match(/^(第[一二三四五六七八九十百千0-9]+[章节条款][^\n]{0,80})$/);
  if (zhSection?.[1]) return zhSection[1].trim();
  const numSection = trimmed.match(/^([0-9]+(?:\.[0-9]+){0,2}[\s、.]+[^\n]{2,80})$/);
  if (numSection?.[1] && trimmed.length <= 60 && !/[。！？!?]$/.test(trimmed)) {
    return numSection[1].trim();
  }
  return null;
}

function detectPageMarker(line: string): number | null {
  const trimmed = line.trim();
  const m = trimmed.match(/^(?:---\s*)?(?:Page|P\.?|第)\s*(\d{1,4})\s*(?:页)?(?:\s*---)?$/i);
  if (m?.[1]) {
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

function splitIntoSentences(text: string): string[] {
  const pieces = text
    .split(/(?<=[。！？.!?\n])/)
    .map((s) => s.trim())
    .filter(Boolean);
  return pieces.length > 0 ? pieces : [text.trim()].filter(Boolean);
}

function sliceOversizedUnit(text: string, maxTokens: number): string[] {
  const totalTokens = estimateAttachmentTokens(text);
  if (totalTokens <= maxTokens) return [text];
  const approxCharsPerChunk = Math.max(
    60,
    Math.floor((text.length * maxTokens) / Math.max(1, totalTokens)),
  );
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += approxCharsPerChunk) {
    const slice = text.slice(i, i + approxCharsPerChunk).trim();
    if (slice) parts.push(slice);
  }
  return parts;
}

/**
 * M19 企业知识库父子层级切分器 ([REQ-02-04])
 * - 父块（~1,000 Tokens）：按章节标题与自然段边界聚合，保留完整制度语义与页码/标题元数据；
 * - 子块（~200 Tokens，重叠 ~30 Tokens）：从父块细分，专职承担高灵敏度向量与关键词检索。
 */
@Injectable()
export class KnowledgeChunkerService {
  public chunkDocument(input: ChunkDocumentInput): ChunkDocumentResult {
    const cleaned = cleanDocumentText(input.text);
    if (!cleaned) {
      return { parentChunks: [], childChunks: [] };
    }

    const parentTarget = Math.max(120, input.parentTargetTokens || DEFAULT_PARENT_CHUNK_TOKENS);
    const childTarget = Math.max(40, input.childTargetTokens || DEFAULT_CHILD_CHUNK_TOKENS);
    const childOverlap = Math.max(
      0,
      Math.min(Math.floor(childTarget / 2), input.childOverlapTokens ?? DEFAULT_CHILD_CHUNK_OVERLAP_TOKENS),
    );

    // 1. 解析章节标题、页码标记与自然段
    const blocks: RawSectionBlock[] = [];
    let currentSection: string | null = input.title ? input.title.trim() : null;
    let currentPage: number | null = 1;
    let currentParagraphs: string[] = [];

    const flushBlock = () => {
      if (currentParagraphs.length > 0) {
        blocks.push({
          sectionTitle: currentSection,
          pageNumber: currentPage,
          paragraphs: currentParagraphs,
        });
        currentParagraphs = [];
      }
    };

    const rawLines = cleaned.split('\n');
    let paraBuf: string[] = [];
    const flushPara = () => {
      if (paraBuf.length > 0) {
        const joined = paraBuf.join('\n').trim();
        if (joined) currentParagraphs.push(joined);
        paraBuf = [];
      }
    };

    for (const line of rawLines) {
      const pageNum = detectPageMarker(line);
      if (pageNum !== null) {
        flushPara();
        flushBlock();
        currentPage = pageNum;
        continue;
      }

      const heading = detectHeading(line);
      if (heading) {
        flushPara();
        flushBlock();
        currentSection = heading;
        currentParagraphs.push(line.trim());
        continue;
      }

      if (!line.trim()) {
        flushPara();
      } else {
        paraBuf.push(line);
      }
    }
    flushPara();
    flushBlock();

    // 2. 按父块目标 Token 聚合生成 Parent Chunks
    const parentChunks: GeneratedParentChunk[] = [];
    let parentIdx = 0;

    for (const block of blocks) {
      let accParagraphs: string[] = [];
      let accTokens = 0;

      const emitParent = () => {
        if (accParagraphs.length === 0) return;
        const content = accParagraphs.join('\n\n').trim();
        if (!content) return;
        parentChunks.push({
          id: `aikbp_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
          chunkIndex: parentIdx++,
          sectionTitle: block.sectionTitle,
          pageNumber: block.pageNumber,
          content,
          tokenCount: estimateAttachmentTokens(content),
        });
        accParagraphs = [];
        accTokens = 0;
      };

      for (const para of block.paragraphs) {
        const paraUnits = sliceOversizedUnit(para, parentTarget);
        for (const unit of paraUnits) {
          const unitTokens = estimateAttachmentTokens(unit);
          if (accTokens > 0 && accTokens + unitTokens > parentTarget) {
            emitParent();
          }
          accParagraphs.push(unit);
          accTokens += unitTokens;
        }
      }
      emitParent();
    }

    // 3. 从每个 Parent Chunk 切分带重叠窗口的 Child Chunks
    const childChunks: GeneratedChildChunk[] = [];
    let childIdx = 0;

    for (const parent of parentChunks) {
      const sentences = splitIntoSentences(parent.content).flatMap((s) =>
        sliceOversizedUnit(s, childTarget),
      );

      let buf: string[] = [];
      let bufTokens = 0;

      const emitChild = () => {
        if (buf.length === 0) return;
        const content = buf.join(' ').replace(/\s+\n/g, '\n').trim();
        if (!content) return;
        childChunks.push({
          id: `aikbc_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
          parentChunkId: parent.id,
          chunkIndex: childIdx++,
          content,
          tokenCount: estimateAttachmentTokens(content),
        });
      };

      for (const sentence of sentences) {
        const sTokens = estimateAttachmentTokens(sentence);
        if (bufTokens > 0 && bufTokens + sTokens > childTarget) {
          emitChild();
          // 保留尾部重叠窗口（~childOverlap Tokens）
          const overlapUnits: string[] = [];
          let overlapAcc = 0;
          for (let i = buf.length - 1; i >= 0; i--) {
            const t = estimateAttachmentTokens(buf[i]);
            if (overlapAcc + t > childOverlap && overlapUnits.length > 0) break;
            overlapUnits.unshift(buf[i]);
            overlapAcc += t;
          }
          buf = [...overlapUnits, sentence];
          bufTokens = overlapAcc + sTokens;
        } else {
          buf.push(sentence);
          bufTokens += sTokens;
        }
      }
      emitChild();
    }

    return { parentChunks, childChunks };
  }
}
