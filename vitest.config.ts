import { defineConfig } from 'vitest/config';
import { BalancedSequencer } from './test/support/sequencer.ts';

export default defineConfig({
  test: {
    include: ['{apps,packages}/*/test/**/*.test.ts'],
    globalSetup: 'test/support/global-setup.ts',
    sequence: { sequencer: BalancedSequencer },
    testTimeout: 20_000,
    hookTimeout: 90_000,
    // 平常只等 1 秒，机器忙的时候后台来不及走到那一步。
    expect: { poll: { timeout: 10_000 } },
  },
});
