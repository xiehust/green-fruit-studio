import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

/** 由 pack.ts 执行，在打包的这台 Linux 上做一份“搬走”的，见 moved.test.ts。 */
export default defineConfig({
  test: {
    root: resolve(import.meta.dirname, '../..'),
    include: ['packaging/check/*.test.ts'],
    globalSetup: 'test/support/global-setup.ts',
    testTimeout: 180_000,
    hookTimeout: 120_000,
  },
});
