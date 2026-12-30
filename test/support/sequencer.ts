import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * 特别慢的测试文件在 CI 上要多少秒。只影响怎么分份，不准也不会漏掉测试。
 * 有一份明显比别的慢时，照 CI 日志更新。
 */
const SLOW_FILES: Record<string, number> = {
  'apps/worker/test/magi-2-batch.test.ts': 318,
  'apps/worker/test/results.test.ts': 258,
  'apps/cli/test/update-rollback.test.ts': 235,
  'apps/cli/test/backup.test.ts': 170,
  'apps/cli/test/update.test.ts': 153,
  'apps/worker/test/magi-2.test.ts': 146,
  'apps/cli/test/package.test.ts': 128,
  'apps/worker/test/held.test.ts': 127,
  'apps/worker/test/crash.test.ts': 105,
  'apps/cli/test/crash.test.ts': 94,
  'apps/api/test/candidates.test.ts': 92,
  'apps/worker/test/minimax-speech.test.ts': 92,
  'apps/cli/test/run.test.ts': 83,
  'apps/cli/test/move.test.ts': 82,
  'apps/worker/test/video.test.ts': 79,
  'apps/cli/test/import.test.ts': 78,
  'apps/cli/test/releases.test.ts': 76,
  'apps/worker/test/demo.test.ts': 70,
  'apps/worker/test/self-hosted-errors.test.ts': 65,
  'apps/api/test/rescripts.test.ts': 58,
  'apps/worker/test/self-hosted-offline.test.ts': 56,
  'apps/cli/test/sign-in.test.ts': 55,
  'packages/models/test/simulated-video.test.ts': 54,
  'apps/worker/test/stop.test.ts': 46,
  'apps/api/test/agent-shots.test.ts': 45,
  'apps/worker/test/images.test.ts': 38,
  'apps/api/test/approvals.test.ts': 38,
  'apps/worker/test/breakdown-process.test.ts': 37,
  'apps/api/test/recordings.test.ts': 36,
  'apps/cli/test/terminal.test.ts': 34,
  'apps/api/test/jobs.test.ts': 33,
  'apps/api/test/images.test.ts': 28,
  'apps/cli/test/install.test.ts': 27,
  'apps/api/test/approvals-crash.test.ts': 27,
  'apps/worker/test/self-hosted.test.ts': 26,
  'apps/worker/test/write-back.test.ts': 25,
  'apps/api/test/allowances.test.ts': 25,
  'apps/cli/test/crash-twice.test.ts': 24,
  'apps/api/test/batches.test.ts': 23,
  'apps/worker/test/voices.test.ts': 21,
  'apps/api/test/home-speed.test.ts': 20,
  'apps/api/test/scripts.test.ts': 20,
  'apps/cli/test/mcp.test.ts': 18,
  'apps/api/test/breakdown-editing.test.ts': 18,
  'apps/api/test/regroup.test.ts': 17,
  'apps/api/test/script-files.test.ts': 17,
  'apps/api/test/media.test.ts': 17,
  'apps/api/test/references.test.ts': 16,
  'packages/shared/test/breakdown-options.test.ts': 15,
  'apps/api/test/home.test.ts': 15,
  'apps/worker/test/breakdown.test.ts': 14,
  'apps/worker/test/magi-2-many.test.ts': 13,
  'packages/media/test/audio-video.test.ts': 12,
  'apps/worker/test/unknown.test.ts': 11,
  'apps/api/test/select-only.test.ts': 11,
  'apps/api/test/confirm.test.ts': 11,
  'apps/api/test/agent.test.ts': 11,
  'packages/shared/test/rescript-random.test.ts': 10,
  'apps/api/test/minimax.test.ts': 10,
  'apps/api/test/changes.test.ts': 9,
  'apps/worker/test/speech.test.ts': 9,
  'packages/shared/test/breakdown-random.test.ts': 9,
  'packages/media/test/voice-match.test.ts': 9,
  'packages/shared/test/breakdown-limits.test.ts': 8,
  'packages/shared/test/rescript-follow.test.ts': 8,
  'packages/models/test/changes.test.ts': 7,
  'packages/models/test/breakdown-answer.test.ts': 7,
  'apps/api/test/video-models.test.ts': 7,
  'apps/api/test/timeline.test.ts': 6,
  'apps/api/test/approvals-flow.test.ts': 6,
  'apps/api/test/shots.test.ts': 6,
  'apps/api/test/server.test.ts': 6,
  'packages/media/test/recordings.test.ts': 5,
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
