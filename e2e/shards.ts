import { basename } from 'node:path';
import type { Reporter, Suite, TestCase } from '@playwright/test/reporter';

/**
 * 比较慢的测试文件，在 CI 上平均每条要多少秒。只影响怎么分份，不准也不会漏掉测试。
 * 有一份明显比别的慢时，照 CI 日志更新。
 */
const SLOW_FILES: Record<string, number> = {
  'flow.test.ts': 42,
  'preview-playback.test.ts': 40,
  'magi-2.test.ts': 19,
  'self-hosted.test.ts': 15,
  'candidates.test.ts': 15,
  'compare.test.ts': 14,
  'jobs.test.ts': 12,
  'shot-sync.test.ts': 12,
  'images.test.ts': 10,
  'paid-button.test.ts': 12,
  'paid-guard.test.ts': 12,
  'preview.test.ts': 9,
  'preview-full.test.ts': 7,
  'script-failure.test.ts': 8,
  'unsaved-batch.test.ts': 8,
  'one-sound.test.ts': 9,
  'rescript.test.ts': 7,
  'shell.test.ts': 6.5,
  'script.test.ts': 5,
  'script-editing.test.ts': 5,
  'batch.test.ts': 5,
  'shots.test.ts': 4.5,
  'home.test.ts': 4,
  'canvas.test.ts': 6,
  'settings.test.ts': 3,
};
const OTHER_SECONDS = 2;

/**
 * 用 --shard 拆成几份时按耗时分，每份差不多久。Playwright 自带的只看条数，会把慢的分到一起。
 * 每份都从同样的全部用例算起，每条正好放进其中一份。只借用报告器的接口，不输出内容。
 */
export default class BalancedShards implements Reporter {
  printsToStdio() {
    return false;
  }

  async preprocess({
    config,
    suite,
    testRun,
  }: Parameters<NonNullable<Reporter['preprocess']>>[0]): Promise<void> {
    if (!config.shard) return;
    const { current, total } = config.shard;
    // 登录这样的准备步骤，每一份都要先运行。
    const setups = new Set(config.projects.flatMap((project) => project.dependencies));

    // 设成按顺序运行的一组要放在同一份里，其余的每条单独分。
    const units = new Map<Suite | TestCase, TestCase[]>();
    for (const project of suite.suites) {
      if (setups.has(project.title)) continue;
      for (const test of project.allTests()) {
        let unit: Suite | TestCase = test;
        for (let at: Suite | undefined = test.parent; at && at !== project; at = at.parent) {
          if (testRun.mode(at) !== 'parallel') unit = at;
        }
        units.set(unit, [...(units.get(unit) ?? []), test]);
      }
    }

    const secondsOf = (test: TestCase) => SLOW_FILES[basename(test.location.file)] ?? OTHER_SECONDS;
    const all = [...units.values()]
      .map((tests) => ({
        tests,
        seconds: tests.reduce((sum, test) => sum + secondsOf(test), 0),
        id: tests[0]?.id ?? '',
      }))
      .sort((a, b) => b.seconds - a.seconds || (a.id < b.id ? -1 : 1));
    const parts = Array.from({ length: total }, () => ({ seconds: 0, tests: [] as TestCase[] }));
    for (const { tests, seconds } of all) {
      // 先放慢的，每次放进目前最短的一份。
      const shortest = parts.reduce((a, b) => (b.seconds < a.seconds ? b : a));
      shortest.tests.push(...tests);
      shortest.seconds += seconds;
    }

    testRun.skipSharding();
    for (const [index, { tests }] of parts.entries()) {
      if (index !== current - 1) for (const test of tests) testRun.exclude(test);
    }
  }
}
