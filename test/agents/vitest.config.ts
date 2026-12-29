import { defineConfig } from 'vitest/config';

/** 真的 Claude Code 和 Codex，先执行 npm ci --prefix test/agents。 */
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['*.test.ts'],
    testTimeout: 300_000,
    hookTimeout: 120_000,
    expect: { poll: { timeout: 30_000 } },
  },
});
