import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

/** 数据库正在启动或关闭。其他由数据库明确返回的错误，例如密码不对，等也没有用。 */
const STARTING = new Set(['57P01', '57P02', '57P03']);

/**
 * 等数据库能用。容器刚启动时要几秒钟初始化，这时连接会被拒绝或中途断开。
 * 等到 timeoutMs 还不行，或者是等也没有用的错误，就抛出最后一次的错误。
 * signal 中断时不再等，直接返回。
 */
export async function waitForDatabase(
  pool: pg.Pool,
  { timeoutMs, onWait, signal }: { timeoutMs: number; onWait: () => void; signal?: AbortSignal },
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 0; ; attempt += 1) {
    try {
      await pool.query('select 1');
      return;
    } catch (error) {
      if (signal?.aborted) return;
      const hopeless = error instanceof pg.DatabaseError && !STARTING.has(error.code ?? '');
      if (hopeless || Date.now() > deadline) throw error;
      if (attempt === 0) onWait();
      await sleep(500, undefined, { signal }).catch(() => {});
      if (signal?.aborted) return;
    }
  }
}
