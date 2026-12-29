import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT || 4199);
// 每个 studio 后面的三个端口给假的文字模型供应商用，见 e2e/text-providers.ts。
const homePort = port + 10;
// 管理员密码每次随机生成，通过环境变量传给测试服务和测试用例。
process.env.E2E_ADMIN_PASSWORD ??= randomBytes(16).toString('hex');

/** 管理员登录后的会话。只对这次测试的临时服务有效，不进仓库。 */
export const ADMIN_SESSION = 'test-results/admin-session.json';

export default defineConfig({
  testDir: 'e2e',
  // 每条测试用自己新建的作品，互不影响。
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: [['./e2e/shards.ts'], ['list'], ['html', { open: 'never' }]],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://127.0.0.1:${port}`,
    locale: 'zh-CN',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: '登录', testMatch: 'sign-in.setup.ts' },
    {
      name: '用例',
      testIgnore: 'home.test.ts',
      dependencies: ['登录'],
      use: { storageState: ADMIN_SESSION },
    },
    {
      name: '首页',
      testMatch: 'home.test.ts',
      use: { baseURL: `http://127.0.0.1:${homePort}` },
    },
  ],
  // 首页看的是全部作品，和别的用例共用会互相影响，所以另起一个空的。
  webServer: [port, homePort].map((one) => ({
    command: 'node e2e/server.ts',
    env: { E2E_PORT: String(one) },
    url: `http://127.0.0.1:${one}/api/health`,
    timeout: 90_000,
    stdout: 'pipe' as const,
    // 让测试服务有机会删掉它的数据库容器。
    gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 15_000 },
  })),
});
