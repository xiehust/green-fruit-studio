import { basename } from 'node:path';
import type { Reporter, Suite, TestCase } from '@playwright/test/reporter';

/**
 * 比较慢的测试文件，在 CI 上平均每条要多少秒。只影响怎么分份，不准也不会漏掉测试。
 * 有一份明显比别的慢时，照 CI 日志更新。
 */
const SLOW_FILES: Record<string, number> = {
  'flow.test.ts': 45,
  'preview-playback.test.ts': 43,
  'one-sound.test.ts': 23,
  'select-only.test.ts': 21,
  'images.test.ts': 20,
  'candidates.test.ts': 18,
  'held.test.ts': 15,
  'self-hosted.test.ts': 15,
  'jobs.test.ts': 14,
  'magi-2.test.ts': 14,
  'compare.test.ts': 14,
  'paid-button.test.ts': 12,
  'together.test.ts': 11,
  'canvas.test.ts': 11,
  'home.test.ts': 11,
  'script-failure.test.ts': 11,
  'shot-sync.test.ts': 11,
  'unsaved-batch.test.ts': 11,
  'preview.test.ts': 10,
  'preview-full.test.ts': 10,
  'live.test.ts': 9,
  'paid-guard.test.ts': 8,
  'shell.test.ts': 8,
  'batch.test.ts': 8,
  'regroup.test.ts': 8,
  'shots.test.ts': 6.5,
  'agent.test.ts': 6,
  'rescript.test.ts': 6,
  'script.test.ts': 6,
  'settings.test.ts': 6,
  'leaving.test.ts': 5,
  'script-editing.test.ts': 5,
};
const OTHER_SECONDS = 4;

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
