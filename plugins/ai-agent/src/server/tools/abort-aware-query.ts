import type { Pool, PoolClient } from 'pg';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';

export interface RunCancellablePgQueryOptions {
  rawPool: Pool;
  abortSignal?: AbortSignal;
  statementTimeoutMs?: number;
  cancelTimeoutMs?: number;
  cancelPool?: Pool;
}

export function throwIfToolAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    if (signal.reason instanceof Error) {
      throw signal.reason;
    }
    throw new BusinessException(
      ErrorCode.AI_TASK_TIMEOUT,
      'Tool execution was aborted',
      { toolAborted: true, reason: signal.reason },
    );
  }
}

function raceTimeout<T>(promise: Promise<T>, ms: number, timeoutValue: T): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const timeoutPromise = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(timeoutValue), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  });
}

export async function runCancellablePgQuery<T>(
  options: RunCancellablePgQueryOptions,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  throwIfToolAborted(options.abortSignal);

  const { rawPool, abortSignal, statementTimeoutMs } = options;
  const cancelTimeoutMs = options.cancelTimeoutMs ?? 3000;

  const client = await rawPool.connect();
  let isDisposed = false;
  const discardConnection = () => {
    if (!isDisposed) {
      isDisposed = true;
      try {
        client.release(true);
      } catch {}
    }
  };
  const releaseConnection = () => {
    if (!isDisposed) {
      isDisposed = true;
      try {
        client.release();
      } catch {}
    }
  };

  let backendPid: number;
  try {
    const pidRes = await client.query('SELECT pg_backend_pid() AS pid');
    backendPid = Number(pidRes.rows?.[0]?.pid);
    if (!backendPid) {
      throw new Error('Failed to retrieve PostgreSQL backend pid');
    }
    if (statementTimeoutMs && statementTimeoutMs > 0) {
      await client.query(`SET LOCAL statement_timeout = ${Math.floor(statementTimeoutMs)}`);
    }
    await client.query('BEGIN');
  } catch (err) {
    discardConnection();
    throw err;
  }

  let queryPromise: Promise<T>;
  try {
    queryPromise = fn(client);
  } catch (err) {
    try {
      await client.query('ROLLBACK');
      releaseConnection();
    } catch {
      discardConnection();
    }
    throw err;
  }

  if (!abortSignal) {
    try {
      const result = await queryPromise;
      await client.query('COMMIT');
      releaseConnection();
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
        releaseConnection();
      } catch {
        discardConnection();
      }
      throw err;
    }
  }

  let abortListener: (() => void) | null = null;
  const cancelChannelPool = options.cancelPool ?? rawPool;

  const cancelExecution = async (): Promise<never> => {
    const cleanupDeadline = Date.now() + cancelTimeoutMs;
    const remainingMs = () => Math.max(10, cleanupDeadline - Date.now());

    try {
      let cancelClient: PoolClient | null = null;
      let cancelOk = false;
      let connectTimedOut = false;
      try {
        const getCancelClientPromise = cancelChannelPool.connect();
        getCancelClientPromise
          .then((lateClient) => {
            if (connectTimedOut && lateClient) {
              try {
                lateClient.release();
              } catch {}
            }
          })
          .catch(() => {});

        cancelClient = await raceTimeout(getCancelClientPromise, remainingMs(), null);
        if (!cancelClient) {
          connectTimedOut = true;
        }
        if (cancelClient) {
          const cancelQueryPromise = cancelClient
            .query('SELECT pg_cancel_backend($1) AS ok', [backendPid])
            .then((r) => r.rows?.[0]?.ok === true);
          cancelOk = await raceTimeout(cancelQueryPromise, remainingMs(), false);
        }
      } catch {
        cancelOk = false;
      } finally {
        if (cancelClient) {
          try {
            cancelClient.release();
          } catch {}
        }
      }

      if (!cancelOk) {
        discardConnection();
        throw (
          abortSignal.reason ??
          new BusinessException(ErrorCode.AI_TASK_TIMEOUT, 'Database query cancelled (discarded)', {
            backendPid,
          })
        );
      }

      const queryExited = await raceTimeout(
        queryPromise.then(() => true).catch(() => true),
        remainingMs(),
        false,
      );
      if (!queryExited) {
        discardConnection();
        throw (
          abortSignal.reason ??
          new BusinessException(ErrorCode.AI_TASK_TIMEOUT, 'Database query cancel wait timed out', {
            backendPid,
          })
        );
      }

      const rollbackOk = await raceTimeout(
        client
          .query('ROLLBACK')
          .then(() => true)
          .catch(() => false),
        remainingMs(),
        false,
      );
      if (rollbackOk) {
        releaseConnection();
      } else {
        discardConnection();
      }

      throw (
        abortSignal.reason ??
        new BusinessException(ErrorCode.AI_TASK_TIMEOUT, 'Database query cancelled', {
          backendPid,
        })
      );
    } catch (err) {
      discardConnection();
      throw err;
    }
  };

  let cancelExecutionPromise: Promise<never> | null = null;
  const runCancel = (): Promise<never> => {
    if (!cancelExecutionPromise) {
      cancelExecutionPromise = cancelExecution();
    }
    return cancelExecutionPromise;
  };

  const abortPromise = new Promise<never>((_, reject) => {
    if (abortSignal.aborted) {
      runCancel().catch(reject);
    } else {
      abortListener = () => {
        runCancel().catch(reject);
      };
      abortSignal.addEventListener('abort', abortListener, { once: true });
    }
  });

  try {
    const result = await Promise.race([queryPromise, abortPromise]);
    if (abortSignal.aborted) {
      await (cancelExecutionPromise ?? runCancel());
    }
    if (abortListener) {
      abortSignal.removeEventListener('abort', abortListener);
    }
    await client.query('COMMIT');
    releaseConnection();
    return result;
  } catch (err) {
    if (abortListener) {
      abortSignal.removeEventListener('abort', abortListener);
    }
    if (abortSignal?.aborted) {
      try {
        await (cancelExecutionPromise ?? runCancel());
      } catch (cancelErr) {
        throw abortSignal.reason ?? cancelErr;
      }
    }
    if (!isDisposed) {
      try {
        await client.query('ROLLBACK');
        releaseConnection();
      } catch {
        discardConnection();
      }
    }
    if (abortSignal.aborted && abortSignal.reason) {
      throw abortSignal.reason;
    }
    throw err;
  }
}
