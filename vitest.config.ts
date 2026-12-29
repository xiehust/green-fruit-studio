import { defineConfig } from 'vitest/config';
import { BalancedSequencer } from './test/support/sequencer.ts';

export default defineConfig({
  test: {
    include: ['{apps,packages}/*/test/**/*.test.ts'],
    globalSetup: 'test/support/global-setup.ts',
    sequence: { sequencer: BalancedSequencer },
    testTimeout: 20_000,
    hookTimeout: 90_000,
  },
});
