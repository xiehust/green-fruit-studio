import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * 特别慢的测试文件在 CI 上要多少秒。只影响怎么分份，不准也不会漏掉测试。
 * 有一份明显比别的慢时，照 CI 日志更新。
 */
const SLOW_FILES: Record<string, number> = {
  'apps/worker/test/results.test.ts': 180,
  'apps/worker/test/magi-2-batch.test.ts': 168,
  'apps/api/test/candidates.test.ts': 100,
  'apps/worker/test/video.test.ts': 79,
  'apps/worker/test/crash.test.ts': 118,
  'apps/worker/test/magi-2.test.ts': 64,
  'apps/cli/test/update-rollback.test.ts': 240,
  'apps/cli/test/update.test.ts': 90,
  'apps/cli/test/package.test.ts': 90,
  'apps/cli/test/backup.test.ts': 170,
  'apps/cli/test/import.test.ts': 77,
  'apps/cli/test/terminal.test.ts': 79,
  'apps/worker/test/demo.test.ts': 44,
  'apps/worker/test/stop.test.ts': 40,
  'apps/worker/test/breakdown-process.test.ts': 31,
  'apps/cli/test/crash.test.ts': 115,
  'packages/models/test/simulated-video.test.ts': 27,
  'apps/cli/test/disk-full.test.ts': 26,
  'apps/cli/test/run.test.ts': 25,
  'packages/shared/test/breakdown-options.test.ts': 19,
  'apps/worker/test/write-back.test.ts': 16,
  'apps/api/test/rescripts.test.ts': 37,
  'apps/api/test/home.test.ts': 15,
  'apps/cli/test/install.test.ts': 15,
  'apps/worker/test/unknown.test.ts': 11,
  'apps/api/test/home-speed.test.ts': 10,
  'apps/api/test/script-files.test.ts': 10,
  'apps/api/test/changes.test.ts': 8,
  'apps/worker/test/speech.test.ts': 10,
  'apps/api/test/media.test.ts': 9,
  'apps/api/test/scripts.test.ts': 9,
  'packages/media/test/audio-video.test.ts': 9,
  'packages/models/test/changes.test.ts': 9,
  'packages/shared/test/breakdown-limits.test.ts': 8,
  'apps/api/test/jobs.test.ts': 7,
  'apps/worker/test/breakdown.test.ts': 7,
  'apps/api/test/confirm.test.ts': 6,
};
const OTHER_SECONDS = 2;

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
