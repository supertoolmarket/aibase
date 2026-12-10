/**
 * 从 AbortSignal.reason 构造标准化 AbortError（保持 name === 'AbortError' 语义）
 */
export function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason;
  const err = new Error(typeof reason === 'string' && reason ? reason : 'This operation was aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * 识别标准 AbortError / DOMException Abort
 */
export function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as any).name;
  return name === 'AbortError' || (name === 'DOMException' && /abort/i.test(String((err as any).message)));
}

/**
 * 在 AbortSignal 竞争保护下等待异步操作（如用户 async transform / refine），
 * 确保等待期间触发取消时立即以 AbortError 退出，并在完成回调前复检 aborted 状态，同时吞掉迟到的未处理拒绝。
 */
export async function awaitWithAbort<T>(promise: Promise<T>, abortSignal?: AbortSignal): Promise<T> {
  if (!abortSignal) {
    return await promise;
  }
  if (abortSignal.aborted) {
    promise.catch(() => {});
    throw createAbortError(abortSignal.reason);
  }
  return await new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      settled = true;
      abortSignal.removeEventListener('abort', onAbort);
      reject(createAbortError(abortSignal.reason));
    };
    abortSignal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        abortSignal.removeEventListener('abort', onAbort);
        if (abortSignal.aborted) {
          reject(createAbortError(abortSignal.reason));
        } else {
          resolve(value);
        }
      },
      (err) => {
        if (settled) return;
        settled = true;
        abortSignal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}
