import { basename } from 'node:path';
import type { Reporter, Suite, TestCase } from '@playwright/test/reporter';

/**
 * 比较慢的测试文件，在 CI 上平均每条要多少秒。只影响怎么分份，不准也不会漏掉测试。
 * 有一份明显比别的慢时，照 CI 日志更新。
 */
const SLOW_FILES: Record<string, number> = {
  'final-export.test.ts': 60,
  'flow.test.ts': 47,
  'select-only.test.ts': 26,
  'candidates.test.ts': 20,
  'compare.test.ts': 19,
  'final.test.ts': 19,
  'one-sound.test.ts': 18,
  'images.test.ts': 17,
  'held.test.ts': 15,
  'preview-voice.test.ts': 15,
  'self-hosted-images.test.ts': 15,
  'self-hosted.test.ts': 15,
  'jobs.test.ts': 14,
  'minimax-images.test.ts': 14,
  'previz.test.ts': 14,
  'self-hosted-h3.test.ts': 14,
  'archive.test.ts': 12,
  'paid-button.test.ts': 12,
  'canvas.test.ts': 11,
  'script-failure.test.ts': 11,
  'together.test.ts': 11,
  'live.test.ts': 9,
  'batch.test.ts': 8,
  'magi-2.test.ts': 8,
  'paid-guard.test.ts': 8,
  'preview.test.ts': 8,
  'shot-sync.test.ts': 8,
  'preview-full.test.ts': 7,
  'regroup.test.ts': 7,
  'shell.test.ts': 7,
  'shots.test.ts': 7,
  'speech.test.ts': 7,
  'agent.test.ts': 6,
  'home.test.ts': 6,
  'rescript.test.ts': 6,
  'script.test.ts': 6,
  'settings.test.ts': 6,
  'leaving.test.ts': 5,
  'script-editing.test.ts': 5,
  'unsaved-batch.test.ts': 5,
};
const OTHER_SECONDS = 4;
/**
 * 比同一个文件里别的慢得多的，按名字的开头单独记，上面的平均里不算它们。不单独记的话，几条碰巧分到
 * 一起，那一份就会慢一两分钟。
 */
const SLOW_TESTS: [string, number][] = [
  ['真实的任务一直查不到、不再等、付了钱没下载下来', 67],
  ['无障碍检查（深色）：真实模型的面板', 49],
  ['无障碍检查（浅色）：真实模型的面板', 49],
  ['视频半分钟没有回答', 43],
  ['任务记录里的播放器也算', 38],
  ['余额不足时暂停，告诉主人去充值', 36],
  ['网络很慢但一直在收的视频', 33],
  ['候选多的时候，最右边的不会被小地图盖住', 32],
  ['正在放的这个镜头自己有了更新', 32],
  ['集、镜头、生成记录，包括可能过期和状态不明', 31],
  ['一直查不到结果：先按扣费记账', 30],
  ['点开镜头看制作过程', 28],
  ['没保存的镜头这次不会做的', 27],
];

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

    const secondsOf = ({ title, location }: TestCase) =>
      SLOW_TESTS.find(([start]) => title.startsWith(start))?.[1] ??
      SLOW_FILES[basename(location.file)] ??
      OTHER_SECONDS;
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
