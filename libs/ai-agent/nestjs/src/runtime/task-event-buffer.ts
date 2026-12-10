import { Injectable, Optional, Inject, OnModuleDestroy } from '@nestjs/common';
import { ErrorCode, BusinessException } from '@supertoolmarket/ai-agent-core';

export const TASK_EVENT_BUFFER_CAPACITY_TOKEN = 'TASK_EVENT_BUFFER_CAPACITY_TOKEN';

export interface TaskEventFrame {
  seq: number;
  raw: string;
  event?: string;
  id?: string;
}

interface InternalTaskBuffer {
  buffer: TaskEventFrame[];
  nextSeq: number;
  minSeq: number;
  maxSeq: number;
  timer?: NodeJS.Timeout;
}

export interface TaskBufferQueryResult {
  frames: TaskEventFrame[];
  isOverrun: boolean;
  isFutureCursor: boolean;
  minSeq: number;
  maxSeq: number;
}

@Injectable()
export class TaskEventBuffer implements OnModuleDestroy {
  public capacity: number = 500;
  private readonly taskBuffers = new Map<string, InternalTaskBuffer>();
  private readonly subscribers = new Map<string, Set<(frame: TaskEventFrame) => void>>();
  private readonly endSubscribers = new Map<string, Set<() => void>>();

  constructor(
    @Optional()
    @Inject(TASK_EVENT_BUFFER_CAPACITY_TOKEN)
    capacity?: number
  ) {
    if (capacity && capacity > 0) {
      this.capacity = capacity;
    }
  }

  private getOrCreateTaskBuffer(taskId: string): InternalTaskBuffer {
    let tb = this.taskBuffers.get(taskId);
    if (!tb) {
      tb = {
        buffer: [],
        nextSeq: 1,
        minSeq: 0,
        maxSeq: 0,
      };
      this.taskBuffers.set(taskId, tb);
    }
    return tb;
  }

  public hasTask(taskId: string): boolean {
    return this.taskBuffers.has(taskId);
  }

  public getMinSeq(taskId = 'default'): number {
    const tb = this.taskBuffers.get(taskId);
    return tb ? tb.minSeq : 0;
  }

  public getMaxSeq(taskId = 'default'): number {
    const tb = this.taskBuffers.get(taskId);
    return tb ? tb.maxSeq : 0;
  }

  public getLength(taskId = 'default'): number {
    const tb = this.taskBuffers.get(taskId);
    return tb ? tb.buffer.length : 0;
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

  public getSubscriberCount(taskId: string): number {
    return this.subscribers.get(taskId)?.size || 0;
  }

  /**
   * 写入事件帧，分配单调自增序号，并在超限时滚动淘汰最早帧
   */
  public append(raw: string): TaskEventFrame;
  public append(taskId: string, raw: string, event?: string): TaskEventFrame;
  public append(arg1: string, arg2?: string, arg3?: string): TaskEventFrame {
    const taskId = arg2 !== undefined ? arg1 : 'default';
    const raw = arg2 !== undefined ? arg2 : arg1;
    const event = arg3;

    const tb = this.getOrCreateTaskBuffer(taskId);
    const seq = tb.nextSeq++;
    const frame: TaskEventFrame = {
      seq,
      raw,
      event,
      id: `${taskId}:${seq}`,
    };

    tb.buffer.push(frame);
    tb.maxSeq = seq;
    if (tb.buffer.length === 1) {
      tb.minSeq = seq;
    }

    if (tb.buffer.length > this.capacity) {
      tb.buffer.shift();
      tb.minSeq = tb.buffer[0].seq;
    }

    const subs = this.subscribers.get(taskId);
    if (subs) {
      for (const listener of subs) {
        try {
          listener(frame);
        } catch {
          // 容错处理
        }
      }
    }

    return frame;
  }

  /**
   * 获取指定任务的当前最高水位序号
   */
  public getLatestSeq(taskId: string): number {
    return this.taskBuffers.get(taskId)?.maxSeq ?? 0;
  }

  /**
   * 查询指定序号之后的历史事件帧，进行高低水位与极端边界校验
   */
  public getFramesAfter(lastSeq: number): TaskBufferQueryResult;
  public getFramesAfter(taskId: string, lastSeq: number): TaskBufferQueryResult;
  public getFramesAfter(arg1: string | number, arg2?: number): TaskBufferQueryResult {
    const taskId = typeof arg1 === 'string' ? arg1 : 'default';
    const lastSeq = typeof arg1 === 'number' ? arg1 : (arg2 ?? 0);

    const tb = this.taskBuffers.get(taskId);
    if (!tb || tb.buffer.length === 0) {
      return {
        frames: [],
        isOverrun: false,
        isFutureCursor: lastSeq > 0,
        minSeq: 0,
        maxSeq: 0,
      };
    }

    const minSeq = tb.minSeq;
    const maxSeq = tb.maxSeq;

    // 边界 D: 请求未来序号 (大于当前最高水位)
    if (lastSeq > maxSeq) {
      return {
        frames: [],
        isOverrun: false,
        isFutureCursor: true,
        minSeq,
        maxSeq,
      };
    }

    // 边界 B: 游标落后于最早帧 (小于 minSeq - 1)
    if (lastSeq < minSeq - 1) {
      return {
        frames: [],
        isOverrun: true,
        isFutureCursor: false,
        minSeq,
        maxSeq,
      };
    }

    // 正常窗口与边界 A/C: 包含 lastSeq === minSeq - 1 与 lastSeq === maxSeq
    const frames = tb.buffer.filter((item) => item.seq > lastSeq);
    return {
      frames,
      isOverrun: false,
      isFutureCursor: false,
      minSeq,
      maxSeq,
    };
  }

  /**
   * 订阅指定任务的实时事件帧广播
   */
  public subscribe(
    taskId: string,
    listener: (frame: TaskEventFrame) => void,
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
   * 原子衔接历史事件缓冲与实时流广播：
   * 先注册订阅者暂存并发实时帧，再提取历史差量帧，防止竞争窗口漏发与重复
   */
  public subscribeAndGetFramesAfter(
    taskId: string,
    lastSeq: number,
    listener: (frame: TaskEventFrame) => void,
    onEnd?: () => void
  ): {
    frames: TaskEventFrame[];
    unsubscribe: () => void;
    isOverrun: boolean;
    isFutureCursor: boolean;
    minSeq: number;
    maxSeq: number;
  } {
    let maxReplayedSeq = lastSeq;
    const pendingLiveFrames: TaskEventFrame[] = [];
    let isReplayDone = false;

    const wrappedListener = (frame: TaskEventFrame) => {
      if (!isReplayDone) {
        pendingLiveFrames.push(frame);
      } else {
        if (frame.seq > maxReplayedSeq) {
          maxReplayedSeq = frame.seq;
          listener(frame);
        }
      }
    };

    const unsubscribe = this.subscribe(taskId, wrappedListener, onEnd);
    const query = this.getFramesAfter(taskId, lastSeq);

    if (query.isOverrun || query.isFutureCursor) {
      unsubscribe();
      return {
        frames: [],
        unsubscribe,
        isOverrun: query.isOverrun,
        isFutureCursor: query.isFutureCursor,
        minSeq: query.minSeq,
        maxSeq: query.maxSeq,
      };
    }

    if (query.frames.length > 0) {
      maxReplayedSeq = query.frames[query.frames.length - 1].seq;
    }
    isReplayDone = true;

    for (const pending of pendingLiveFrames) {
      if (pending.seq > maxReplayedSeq) {
        maxReplayedSeq = pending.seq;
        listener(pending);
      }
    }

    return {
      frames: query.frames,
      unsubscribe,
      isOverrun: false,
      isFutureCursor: false,
      minSeq: query.minSeq,
      maxSeq: query.maxSeq,
    };
  }

  /**
   * 标记任务终结并启动 TTL 定时清理 (默认 5 分钟)
   */
  public markTerminal(taskId: string, ttlMs: number = 5 * 60 * 1000): void {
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

    const tb = this.taskBuffers.get(taskId);
    if (tb) {
      if (tb.timer) {
        clearTimeout(tb.timer);
      }
      if (ttlMs <= 0) {
        this.clearTask(taskId);
      } else {
        tb.timer = setTimeout(() => {
          this.clearTask(taskId);
        }, ttlMs);
        if (typeof tb.timer.unref === 'function') {
          tb.timer.unref();
        }
      }
    }
  }

  public markCompleted(taskId: string, ttlMs: number = 5 * 60 * 1000): void {
    this.markTerminal(taskId, ttlMs);
  }

  public finishTask(taskId: string, ttlMs: number = 5 * 60 * 1000): void {
    this.markTerminal(taskId, ttlMs);
  }

  /**
   * 立即清理任务缓存
   */
  public clearTask(taskId: string): void {
    const tb = this.taskBuffers.get(taskId);
    if (tb?.timer) {
      clearTimeout(tb.timer);
    }
    this.taskBuffers.delete(taskId);
    this.subscribers.delete(taskId);
    this.endSubscribers.delete(taskId);
  }

  /**
   * 解析并校验 Last-Event-ID 游标格式规范 (<taskId>:<seq>)
   */
  public parseAndValidateLastEventId(
    lastEventId: string,
    currentTaskId?: string
  ): { taskId: string; seq: number } {
    if (!lastEventId || typeof lastEventId !== 'string') {
      throw new BusinessException(
        ErrorCode.AI_PROTOCOL_VIOLATION,
        'Missing or invalid Last-Event-ID header'
      );
    }

    const regex = /^([a-zA-Z0-9_\-]+):([0-9]+)$/;
    const match = lastEventId.match(regex);
    if (!match) {
      throw new BusinessException(
        ErrorCode.AI_PROTOCOL_VIOLATION,
        `Invalid Last-Event-ID format: "${lastEventId}". Must be <taskId>:<seq>`
      );
    }

    const [, parsedTaskId, seqStr] = match;
    if (currentTaskId && parsedTaskId !== currentTaskId) {
      throw new BusinessException(
        ErrorCode.TASK_ID_MISMATCH,
        `Task ID mismatch in Last-Event-ID: header contains ${parsedTaskId}, expected ${currentTaskId}`
      );
    }

    return {
      taskId: parsedTaskId,
      seq: parseInt(seqStr, 10),
    };
  }

  onModuleDestroy() {
    for (const [, tb] of this.taskBuffers) {
      if (tb.timer) {
        clearTimeout(tb.timer);
      }
    }
    this.taskBuffers.clear();
    this.subscribers.clear();
    this.endSubscribers.clear();
  }
}
