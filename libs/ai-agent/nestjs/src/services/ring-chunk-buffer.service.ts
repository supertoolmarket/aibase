import { Injectable, Optional, Inject } from '@nestjs/common';
import { ErrorCode, BusinessException } from '@supertoolmarket/ai-agent-core';

export const RING_BUFFER_CAPACITY_TOKEN = 'RING_BUFFER_CAPACITY_TOKEN';

export interface ChunkItem {
  seq: number;
  raw: string;
}

interface TaskRingBuffer {
  buffer: ChunkItem[];
  nextSeq: number;
}

@Injectable()
export class RingChunkBufferService {
  public capacity: number = 50;
  private readonly taskBuffers = new Map<string, TaskRingBuffer>();
  private readonly subscribers = new Map<string, Set<(item: ChunkItem) => void>>();
  private readonly endSubscribers = new Map<string, Set<() => void>>();

  constructor(
    @Optional()
    @Inject(RING_BUFFER_CAPACITY_TOKEN)
    capacity?: number
  ) {
    if (capacity && capacity > 0) {
      this.capacity = capacity;
    }
  }

  private getOrCreateTaskBuffer(taskId: string): TaskRingBuffer {
    let tb = this.taskBuffers.get(taskId);
    if (!tb) {
      tb = { buffer: [], nextSeq: 1 };
      this.taskBuffers.set(taskId, tb);
    }
    return tb;
  }

  public getMinSeq(taskId = 'default'): number {
    const tb = this.taskBuffers.get(taskId);
    return tb && tb.buffer.length > 0 ? tb.buffer[0].seq : 1;
  }

  public getMaxSeq(taskId = 'default'): number {
    const tb = this.taskBuffers.get(taskId);
    return tb && tb.buffer.length > 0 ? tb.buffer[tb.buffer.length - 1].seq : 0;
  }

  public getLength(taskId = 'default'): number {
    const tb = this.taskBuffers.get(taskId);
    return tb ? tb.buffer.length : 0;
  }

  public getSubscriberCount(taskId: string): number {
    return this.subscribers.get(taskId)?.size || 0;
  }

  public get minSeq(): number {
    return this.getMinSeq('default');
  }

  public get maxSeq(): number {
    return this.getMaxSeq('default');
  }

  public get length(): number {
    return this.getLength('default');
  }

  /**
   * 订阅指定任务的实时分块广播（用于 /resume 衔接实时流）
   */
  public subscribe(
    taskId: string,
    listener: (item: ChunkItem) => void,
    onEnd?: () => void
  ): () => void {
    let subs = this.subscribers.get(taskId);
    if (!subs) {
      subs = new Set();
      this.subscribers.set(taskId, subs);
    }
    subs.add(listener);

    if (onEnd) {
      let endSubs = this.endSubscribers.get(taskId);
      if (!endSubs) {
        endSubs = new Set();
        this.endSubscribers.set(taskId, endSubs);
      }
      endSubs.add(onEnd);
    }

    return () => {
      subs?.delete(listener);
      if (subs?.size === 0) {
        this.subscribers.delete(taskId);
      }
      if (onEnd) {
        const endSubs = this.endSubscribers.get(taskId);
        endSubs?.delete(onEnd);
        if (endSubs?.size === 0) {
          this.endSubscribers.delete(taskId);
        }
      }
    };
  }

  /**
   * 原子衔接历史缓冲与实时流订阅：
   * 先注册订阅者防止竞争窗口丢失，再提取历史分块，确保不漏分块且绝不重复下发
   */
  public subscribeAndGetChunksAfter(
    taskId: string,
    lastSeq: number,
    listener: (item: ChunkItem) => void,
    onEnd?: () => void
  ): { chunks: ChunkItem[]; unsubscribe: () => void } {
    let maxReplayedSeq = lastSeq;
    const pendingLiveChunks: ChunkItem[] = [];
    let isReplayDone = false;

    const wrappedListener = (item: ChunkItem) => {
      if (!isReplayDone) {
        pendingLiveChunks.push(item);
      } else {
        if (item.seq > maxReplayedSeq) {
          maxReplayedSeq = item.seq;
          listener(item);
        }
      }
    };

    const unsubscribe = this.subscribe(taskId, wrappedListener, onEnd);
    let chunks: ChunkItem[];
    try {
      const res = this.getChunksAfter(taskId, lastSeq);
      chunks = res.chunks;
    } catch (err) {
      // 游标覆盖错误（如 410 Gone）抛出前立即退订，严禁遗留失效响应的订阅者 (P2)
      unsubscribe();
      throw err;
    }
    if (chunks.length > 0) {
      maxReplayedSeq = chunks[chunks.length - 1].seq;
    }
    isReplayDone = true;

    for (const pending of pendingLiveChunks) {
      if (pending.seq > maxReplayedSeq) {
        maxReplayedSeq = pending.seq;
        listener(pending);
      }
    }

    return { chunks, unsubscribe };
  }

  /**
   * 标记任务结束并通知所有实时订阅者关闭响应
   */
  public finishTask(taskId: string): void {
    const endListeners = this.endSubscribers.get(taskId);
    if (endListeners) {
      for (const listener of endListeners) {
        try {
          listener();
        } catch {
          // ignore
        }
      }
    }
    this.subscribers.delete(taskId);
    this.endSubscribers.delete(taskId);
  }

  /**
   * 写入分块并分配任务私有的严格自增单调递增序号，并向活跃订阅者实时广播
   */
  public append(chunk: string): ChunkItem;
  public append(taskId: string, chunk: string): ChunkItem;
  public append(arg1: string, arg2?: string): ChunkItem {
    const taskId = arg2 !== undefined ? arg1 : 'default';
    const chunk = arg2 !== undefined ? arg2 : arg1;

    const tb = this.getOrCreateTaskBuffer(taskId);
    const seq = tb.nextSeq++;
    const item: ChunkItem = { seq, raw: chunk };
    tb.buffer.push(item);
    if (tb.buffer.length > this.capacity) {
      tb.buffer.shift();
    }

    const subs = this.subscribers.get(taskId);
    if (subs) {
      for (const listener of subs) {
        try {
          listener(item);
        } catch {
          // 容错处理
        }
      }
    }

    return item;
  }

  /**
   * 检索指定任务中序号大于 lastSeq 的分块序列；
   * 严格核验覆盖边界：仅在 lastSeq < minSeq - 1 时判定为已被淘汰覆盖并抛出 410 缓冲溢出异常 (TC-V06-04)
   */
  public getChunksAfter(lastSeq: number): {
    chunks: ChunkItem[];
    minSeq: number;
    maxSeq: number;
  };
  public getChunksAfter(taskId: string, lastSeq: number): {
    chunks: ChunkItem[];
    minSeq: number;
    maxSeq: number;
  };
  public getChunksAfter(arg1: string | number, arg2?: number): {
    chunks: ChunkItem[];
    minSeq: number;
    maxSeq: number;
  } {
    const taskId = typeof arg1 === 'string' ? arg1 : 'default';
    const lastSeq = typeof arg1 === 'number' ? arg1 : (arg2 ?? 0);

    const tb = this.taskBuffers.get(taskId);
    if (!tb || tb.buffer.length === 0) {
      return { chunks: [], minSeq: 1, maxSeq: 0 };
    }

    const min = tb.buffer[0].seq;
    const max = tb.buffer[tb.buffer.length - 1].seq;

    // 修复一位边界偏差：当 lastSeq === min - 1 时，min 及之后的分块全部在缓冲区内，允许正常续流；
    // 只有在 lastSeq 严格小于 min - 1 时，才说明所需分块已经从环形缓冲区头部被淘汰溢出
    if (lastSeq < min - 1) {
      throw new BusinessException(
        ErrorCode.AI_STREAM_BUFFER_OVERFLOW,
        `Stream buffer overflow: requested seq ${lastSeq} is older than buffer minSeq ${min}`
      );
    }

    const chunks = tb.buffer.filter((item) => item.seq > lastSeq);
    return { chunks, minSeq: min, maxSeq: max };
  }

  /**
   * 清理指定任务的环形缓冲区与订阅者（先通知订阅者响应结束再清除状态）
   */
  public clearTask(taskId: string): void {
    this.finishTask(taskId);
    this.taskBuffers.delete(taskId);
    this.subscribers.delete(taskId);
    this.endSubscribers.delete(taskId);
  }

  /**
   * 校验与解析 Last-Event-ID 请求头格式 (TC-V06-09)
   * 严格核验 UUID v4 规范与单调序号，校验与当前路由绑定的 taskId 是否一致
   */
  public parseAndValidateLastEventId(
    lastEventId: string,
    currentTaskId: string
  ): { taskId: string; seq: number } {
    if (!lastEventId || typeof lastEventId !== 'string') {
      throw new BusinessException(
        ErrorCode.AI_PROTOCOL_VIOLATION,
        'Missing or invalid Last-Event-ID header'
      );
    }

    // 严格匹配 UUID v4: 8-4-4(4xxx)-4([89ab]xxx)-12 : 数字序号
    const regex = /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}):([0-9]+)$/i;
    const match = lastEventId.match(regex);
    if (!match) {
      throw new BusinessException(
        ErrorCode.AI_PROTOCOL_VIOLATION,
        `Invalid Last-Event-ID format: "${lastEventId}". Must be <uuid-v4>:<seq>`
      );
    }

    const [, parsedTaskId, seqStr] = match;
    if (parsedTaskId !== currentTaskId) {
      throw new BusinessException(
        ErrorCode.AI_PROTOCOL_VIOLATION,
        `Task ID mismatch in Last-Event-ID: header contains ${parsedTaskId}, expected ${currentTaskId}`
      );
    }

    return {
      taskId: parsedTaskId,
      seq: parseInt(seqStr, 10),
    };
  }
}
