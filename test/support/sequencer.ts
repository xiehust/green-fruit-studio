import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * 特别慢的测试文件在 CI 上要多少秒。只影响怎么分份，不准也不会漏掉测试。
 * 有一份明显比别的慢时，照 CI 日志更新。
 */
const SLOW_FILES: Record<string, number> = {
  'apps/worker/test/results.test.ts': 204,
  'apps/worker/test/magi-2-batch.test.ts': 192,
  'apps/cli/test/update-rollback.test.ts': 175,
  'apps/cli/test/backup.test.ts': 156,
  'apps/worker/test/magi-2.test.ts': 123,
  'apps/cli/test/update.test.ts': 117,
  'apps/cli/test/import.test.ts': 109,
  'apps/cli/test/crash.test.ts': 106,
  'apps/cli/test/package.test.ts': 95,
  'apps/api/test/candidates.test.ts': 88,
  'apps/worker/test/video.test.ts': 82,
  'apps/worker/test/crash.test.ts': 73,
  'apps/cli/test/run.test.ts': 64,
  'apps/worker/test/self-hosted-errors.test.ts': 61,
  'apps/worker/test/held.test.ts': 53,
  'apps/api/test/rescripts.test.ts': 43,
  'apps/worker/test/demo.test.ts': 40,
  'apps/worker/test/self-hosted-offline.test.ts': 40,
  'apps/worker/test/stop.test.ts': 39,
  'apps/worker/test/breakdown-process.test.ts': 35,
  'packages/models/test/simulated-video.test.ts': 35,
  'apps/cli/test/terminal.test.ts': 29,
  'apps/worker/test/self-hosted.test.ts': 26,
  'apps/cli/test/install.test.ts': 25,
  'apps/worker/test/write-back.test.ts': 22,
  'apps/worker/test/images.test.ts': 22,
  'packages/shared/test/breakdown-options.test.ts': 21,
  'apps/api/test/regroup.test.ts': 19,
  'apps/api/test/recordings.test.ts': 18,
  'apps/api/test/jobs.test.ts': 17,
  'apps/api/test/home-speed.test.ts': 16,
  'apps/api/test/images.test.ts': 16,
  'apps/api/test/batches.test.ts': 15,
  'apps/api/test/script-files.test.ts': 15,
  'apps/api/test/scripts.test.ts': 15,
  'apps/worker/test/magi-2-many.test.ts': 14,
  'apps/worker/test/unknown.test.ts': 14,
  'apps/api/test/breakdown-editing.test.ts': 13,
  'apps/api/test/home.test.ts': 12,
  'packages/shared/test/breakdown-limits.test.ts': 12,
  'packages/shared/test/rescript-random.test.ts': 11,
  'packages/models/test/changes.test.ts': 11,
  'apps/api/test/media.test.ts': 10,
  'apps/worker/test/speech.test.ts': 10,
  'packages/media/test/audio-video.test.ts': 8,
  'apps/api/test/select-only.test.ts': 8,
  'apps/worker/test/breakdown.test.ts': 8,
  'apps/api/test/confirm.test.ts': 7,
  'packages/media/test/recordings.test.ts': 7,
  'packages/shared/test/breakdown-random.test.ts': 7,
  'apps/api/test/timeline.test.ts': 7,
  'packages/shared/test/rescript-follow.test.ts': 6,
  'packages/models/test/breakdown-answer.test.ts': 6,
  'packages/db/test/leftovers.test.ts': 6,
  'apps/api/test/canvas.test.ts': 6,
  'apps/api/test/server.test.ts': 6,
};
const OTHER_SECONDS = 2;
/**
 * 同时启动好几套 studio 的，一个就占满 CI 的机器，两个碰到一起会互相拖到超时。最先放，所以份数不少于这几个时，
 * 每份最多一个。
 */
const APART = new Set([
  'apps/cli/test/backup.test.ts',
  'apps/cli/test/update-rollback.test.ts',
  'apps/cli/test/update.test.ts',
  'apps/cli/test/crash.test.ts',
]);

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
      .sort(
        (a, b) =>
          Number(APART.has(b.path)) - Number(APART.has(a.path)) ||
          b.seconds - a.seconds ||
          (a.path < b.path ? -1 : 1),
      );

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
