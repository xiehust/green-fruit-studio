import type { Pool } from 'pg';
import { RateLimiterPostgres, RateLimiterRes } from 'rate-limiter-flexible';
import { ApiError } from './errors.ts';
import { sourceNetwork } from './proxy.ts';

const WINDOW_SECONDS = 15 * 60;
export const MAX_FAILURES_PER_ACCOUNT = 10;
export const MAX_FAILURES_PER_IP = 30;

/** 登录限速。次数存在数据库里，重启服务不会清零。 */
export function createSignInLimit(pool: Pool) {
  const limiter = (keyPrefix: string, points: number) =>
    new RateLimiterPostgres({
      storeClient: pool,
      storeType: 'pool',
      tableName: 'sign_in_attempts',
      tableCreated: true,
      keyPrefix,
      points,
      duration: WINDOW_SECONDS,
    });
  const perAccount = limiter('account', MAX_FAILURES_PER_ACCOUNT);
  const perIp = limiter('ip', MAX_FAILURES_PER_IP);

  return {
    /** 核对密码之前先计一次，这样同时发出大量请求也绕不过去。账号不存在时同样计数。 */
    async count(username: string, ip: string) {
      try {
        await perIp.consume(sourceNetwork(ip));
        await perAccount.consume(username);
      } catch (error) {
        if (!(error instanceof RateLimiterRes)) throw error;
        const retryAfterSeconds = Math.ceil(error.msBeforeNext / 1000);
        throw new ApiError(
          429,
          'too_many_attempts',
          `登录失败次数过多，请 ${Math.ceil(retryAfterSeconds / 60)} 分钟后再试`,
          { retryAfterSeconds },
        );
      }
    },
    /**
     * 登录成功后，把刚才计的那次撤回，只限制失败的次数。
     * 地址的计数不清零，否则有账号的人可以穿插着登录自己的账号，无限次地试别人的。
     */
    async forgive(username: string, ip: string) {
      await perAccount.delete(username);
      await perIp.reward(sourceNetwork(ip));
    },
  };
}
