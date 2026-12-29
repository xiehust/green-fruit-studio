import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';
import { inStudio, MAIN } from './e2e/studios.ts';

// 管理员密码每次随机生成，通过环境变量传给测试服务和测试用例。
process.env.E2E_ADMIN_PASSWORD ??= randomBytes(16).toString('hex');

export default defineConfig({
  testDir: 'e2e',
  // 每条测试用自己新建的作品，互不影响。
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: [['./e2e/shards.ts'], ['list'], ['html', { open: 'never' }]],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: MAIN.url,
    locale: 'zh-CN',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: '登录', testMatch: 'sign-in.setup.ts' },
    { name: '用例', dependencies: ['登录'], use: inStudio(MAIN) },
  ],
  webServer: {
    command: 'node e2e/server.ts',
    env: { E2E_PORT: String(MAIN.port) },
    // 几套都启动好之后才有回答，见 server.ts。
    url: `${MAIN.url}/api/health`,
    timeout: 90_000,
    stdout: 'pipe',
    // 让测试服务有机会删掉它的数据库容器。
    gracefulShutdown: { signal: 'SIGTERM', timeout: 15_000 },
  },
});
