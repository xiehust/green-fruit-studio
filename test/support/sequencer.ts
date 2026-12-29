import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * 特别慢的测试文件在 CI 上要多少秒。只影响怎么分份，不准也不会漏掉测试。
 * 有一份明显比别的慢时，照 CI 日志更新。
 */
const SLOW_FILES: Record<string, number> = {
  'apps/worker/test/results.test.ts': 206,
  'apps/api/test/candidates.test.ts': 87,
  'apps/worker/test/crash.test.ts': 56,
  'apps/worker/test/stop.test.ts': 38,
  'apps/worker/test/demo.test.ts': 37,
  'apps/worker/test/video.test.ts': 35,
  'apps/worker/test/write-back.test.ts': 16,
  'apps/api/test/home-speed.test.ts': 30,
  'apps/api/test/home.test.ts': 15,
  'apps/worker/test/breakdown-process.test.ts': 25,
  'packages/shared/test/breakdown-options.test.ts': 40,
  'packages/shared/test/breakdown-random.test.ts': 20,
};
const OTHER_SECONDS = 4;

/**
 * 用 --shard 拆成几份时按耗时分，每份差不多久。Vitest 自带的只看文件数，会把慢的分到一起。
 * 每份都从同样的全部文件算起，每个文件正好放进其中一份。
 */
export class BalancedSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (!shard) return files;
    const all = files
      .map((file) => {
        const path = relative(root, file.moduleId);
        return { file, path, seconds: SLOW_FILES[path] ?? OTHER_SECONDS };
      })
      .sort((a, b) => b.seconds - a.seconds || (a.path < b.path ? -1 : 1));

    const parts = Array.from({ length: shard.count }, () => ({
      seconds: 0,
      files: [] as TestSpecification[],
    }));
    for (const { file, seconds } of all) {
      // 先放慢的，每次放进目前最短的一份。
      const shortest = parts.reduce((a, b) => (b.seconds < a.seconds ? b : a));
      shortest.files.push(file);
      shortest.seconds += seconds;
    }
    return parts[shard.index - 1]?.files ?? [];
  }
}
