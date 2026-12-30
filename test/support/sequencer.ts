import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * 特别慢的测试文件在 CI 上要多少秒。只影响怎么分份，不准也不会漏掉测试。
 * 有一份明显比别的慢时，照 CI 日志更新。
 */
const SLOW_FILES: Record<string, number> = {
  'apps/worker/test/magi-2-batch.test.ts': 228,
  'apps/worker/test/magi-2.test.ts': 196,
  'apps/cli/test/update-rollback.test.ts': 194,
  'apps/cli/test/backup.test.ts': 166,
  'apps/cli/test/update.test.ts': 166,
  'apps/cli/test/package.test.ts': 138,
  'apps/worker/test/crash.test.ts': 132,
  'apps/api/test/candidates.test.ts': 119,
  'apps/cli/test/releases.test.ts': 118,
  'apps/worker/test/results-received.test.ts': 112,
  'apps/worker/test/results.test.ts': 111,
  'apps/cli/test/crash.test.ts': 109,
  'apps/cli/test/import.test.ts': 102,
  'apps/worker/test/exports.test.ts': 92,
  'apps/worker/test/minimax-speech.test.ts': 85,
  'apps/worker/test/demo.test.ts': 82,
  'apps/worker/test/self-hosted-errors.test.ts': 81,
  'apps/worker/test/held.test.ts': 78,
  'apps/api/test/agent-final.test.ts': 75,
  'apps/worker/test/video.test.ts': 70,
  'apps/cli/test/move.test.ts': 69,
  'apps/worker/test/stop.test.ts': 63,
  'apps/worker/test/self-hosted-h3.test.ts': 62,
  'apps/api/test/rescripts.test.ts': 60,
  'apps/cli/test/run.test.ts': 60,
  'packages/media/test/export-video.test.ts': 59,
  'apps/cli/test/sign-in.test.ts': 53,
  'apps/worker/test/self-hosted.test.ts': 53,
  'apps/worker/test/previz.test.ts': 51,
  'apps/worker/test/self-hosted-offline.test.ts': 51,
  'packages/models/test/simulated-video.test.ts': 47,
  'apps/worker/test/voices.test.ts': 41,
  'apps/worker/test/minimax-images.test.ts': 40,
  'apps/worker/test/breakdown-process.test.ts': 37,
  'apps/api/test/agent-shots.test.ts': 33,
  'apps/api/test/approvals-crash.test.ts': 33,
  'apps/cli/test/terminal.test.ts': 32,
  'apps/api/test/recordings.test.ts': 31,
  'apps/cli/test/crash-twice.test.ts': 28,
  'apps/cli/test/install.test.ts': 28,
  'apps/api/test/scripts.test.ts': 27,
  'apps/worker/test/write-back.test.ts': 27,
  'apps/api/test/approvals.test.ts': 26,
  'apps/api/test/media.test.ts': 26,
  'apps/worker/test/unknown.test.ts': 25,
  'apps/api/test/allowances.test.ts': 24,
  'apps/api/test/batches.test.ts': 24,
  'apps/worker/test/self-hosted-images.test.ts': 24,
  'apps/api/test/images.test.ts': 21,
  'apps/api/test/jobs.test.ts': 18,
  'packages/media/test/voice-match.test.ts': 18,
  'apps/api/test/select-only.test.ts': 16,
  'apps/cli/test/mcp.test.ts': 16,
  'apps/api/test/breakdown-editing.test.ts': 14,
  'apps/api/test/deletion.test.ts': 14,
  'apps/cli/test/owner-music.test.ts': 14,
  'apps/worker/test/magi-2-many.test.ts': 14,
  'packages/models/test/changes.test.ts': 14,
  'packages/previz/test/sandbox.test.ts': 14,
  'apps/api/test/home-speed.test.ts': 13,
  'packages/shared/test/rescript-random.test.ts': 13,
  'apps/api/test/regroup.test.ts': 12,
  'apps/api/test/script-files.test.ts': 12,
  'apps/worker/test/breakdown.test.ts': 12,
  'packages/shared/test/breakdown-limits.test.ts': 12,
  'packages/shared/test/breakdown-options.test.ts': 12,
  'apps/api/test/agent.test.ts': 10,
  'apps/api/test/archive-writes.test.ts': 10,
  'apps/api/test/confirm.test.ts': 10,
  'apps/api/test/home.test.ts': 10,
  'apps/api/test/previz.test.ts': 10,
  'apps/worker/test/archive.test.ts': 10,
  'apps/worker/test/images.test.ts': 10,
  'packages/media/test/audio-video.test.ts': 10,
  'apps/api/test/archive.test.ts': 9,
  'apps/api/test/minimax.test.ts': 9,
  'apps/worker/test/speech.test.ts': 8,
  'apps/api/test/canvas.test.ts': 7,
  'apps/api/test/changes.test.ts': 7,
  'apps/api/test/timeline.test.ts': 7,
  'apps/worker/test/own-sound.test.ts': 6,
  'packages/previz/test/motion.test.ts': 6,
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
