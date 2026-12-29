import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';
import { FAKE_PROVIDER_HOST, TEXT_MODEL_STUDIO } from './e2e/text-model-studio.ts';

const port = Number(process.env.E2E_PORT || 4199);
// 管理员密码每次随机生成，通过环境变量传给测试服务和测试用例。
process.env.E2E_ADMIN_PASSWORD ??= randomBytes(16).toString('hex');

/** 管理员登录后的会话。只对这次测试的临时服务有效，不进仓库。 */
export const ADMIN_SESSION = 'test-results/admin-session.json';

const studioServer = (env: { E2E_PORT: string } & Record<string, string>) => ({
  command: 'node e2e/server.ts',
  env,
  url: `http://127.0.0.1:${env.E2E_PORT}/api/health`,
  timeout: 90_000,
  stdout: 'pipe' as const,
  // 让测试服务有机会删掉它的数据库容器。
  gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 15_000 },
});

export default defineConfig({
  testDir: 'e2e',
  // 每条测试用自己新建的作品，互不影响。
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://127.0.0.1:${port}`,
    locale: 'zh-CN',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: '登录', testMatch: 'sign-in.setup.ts' },
    { name: '用例', dependencies: ['登录'], use: { storageState: ADMIN_SESSION } },
  ],
  webServer: [
    studioServer({ E2E_PORT: String(port) }),
    studioServer({
      E2E_PORT: String(TEXT_MODEL_STUDIO.port),
      E2E_MODEL_HOSTS: FAKE_PROVIDER_HOST,
    }),
  ],
});
