import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * 特别慢的测试文件在 CI 上要多少秒。只影响怎么分份，不准也不会漏掉测试。
 * 有一份明显比别的慢时，照 CI 日志更新。一个文件不能拆到两份里，所以它自己就不能太慢：超过三分钟的拆成两个文件。
 */
const SLOW_FILES: Record<string, number> = {
  'apps/worker/test/magi-2-batch.test.ts': 226,
  'apps/cli/test/update.test.ts': 183,
  'apps/cli/test/releases.test.ts': 161,
  'apps/cli/test/package.test.ts': 157,
  'apps/cli/test/update-interrupted.test.ts': 156,
  'apps/cli/test/update-rollback.test.ts': 156,
  'apps/worker/test/revoicing.test.ts': 153,
  'apps/worker/test/location-sound.test.ts': 147,
  'apps/worker/test/magi-2.test.ts': 131,
  'apps/worker/test/exports.test.ts': 124,
  'apps/cli/test/backup.test.ts': 123,
  'apps/worker/test/results.test.ts': 122,
  'apps/worker/test/magi-2-fetch.test.ts': 120,
  'apps/worker/test/results-received.test.ts': 117,
  'apps/worker/test/native-lines.test.ts': 110,
  'apps/cli/test/import.test.ts': 107,
  'apps/worker/test/crash.test.ts': 102,
  'apps/cli/test/crash.test.ts': 101,
  'apps/worker/test/self-hosted-errors.test.ts': 96,
  'apps/worker/test/openings.test.ts': 90,
  'apps/api/test/candidates.test.ts': 89,
  'apps/worker/test/minimax-speech.test.ts': 87,
  'apps/api/test/rescripts.test.ts': 74,
  'apps/cli/test/run.test.ts': 71,
  'apps/worker/test/self-hosted-offline.test.ts': 71,
  'apps/cli/test/move.test.ts': 68,
  'apps/cli/test/sign-in.test.ts': 67,
  'apps/worker/test/video.test.ts': 67,
  'apps/worker/test/held.test.ts': 63,
  'apps/worker/test/breakdown-process.test.ts': 53,
  'apps/worker/test/first-frame.test.ts': 52,
  'apps/worker/test/self-hosted-h3.test.ts': 52,
  'apps/worker/test/demo.test.ts': 51,
  'apps/cli/test/terminal.test.ts': 50,
  'apps/api/test/agent-final.test.ts': 44,
  'apps/worker/test/voices.test.ts': 44,
  'apps/worker/test/minimax-images.test.ts': 42,
  'apps/api/test/batches.test.ts': 41,
  'apps/worker/test/stop.test.ts': 41,
  'apps/api/test/agent-shots.test.ts': 38,
  'apps/api/test/approvals-crash.test.ts': 33,
  'apps/api/test/recordings.test.ts': 33,
  'apps/worker/test/previz.test.ts': 33,
  'apps/worker/test/self-hosted.test.ts': 32,
  'apps/cli/test/crash-twice.test.ts': 29,
  'apps/api/test/approvals.test.ts': 28,
  'apps/cli/test/mcp.test.ts': 28,
  'apps/worker/test/self-hosted-images.test.ts': 28,
  'packages/media/test/export-video.test.ts': 28,
  'apps/api/test/deletion.test.ts': 27,
  'apps/cli/test/install.test.ts': 27,
  'packages/models/test/simulated-video.test.ts': 25,
  'apps/worker/test/write-back.test.ts': 24,
  'apps/api/test/home-speed.test.ts': 23,
  'apps/api/test/allowances.test.ts': 21,
  'apps/worker/test/archive.test.ts': 20,
  'packages/media/test/voice-match.test.ts': 20,
  'apps/api/test/regroup.test.ts': 18,
  'apps/api/test/archive-writes.test.ts': 17,
  'apps/api/test/home.test.ts': 15,
  'apps/api/test/jobs.test.ts': 15,
  'apps/api/test/scripts.test.ts': 15,
  'apps/worker/test/magi-2-many.test.ts': 15,
  'packages/shared/test/breakdown-options.test.ts': 15,
  'apps/api/test/images.test.ts': 14,
  'apps/worker/test/own-sound.test.ts': 14,
  'apps/api/test/breakdown-editing.test.ts': 13,
  'apps/cli/test/owner-music.test.ts': 12,
  'packages/previz/test/sandbox.test.ts': 12,
  'apps/api/test/select-only.test.ts': 11,
  'apps/worker/test/images.test.ts': 11,
  'apps/api/test/media.test.ts': 10,
  'apps/worker/test/breakdown.test.ts': 10,
  'apps/worker/test/speech.test.ts': 10,
  'apps/worker/test/unknown.test.ts': 10,
  'packages/media/test/audio-video.test.ts': 10,
  'packages/shared/test/breakdown-limits.test.ts': 10,
  'packages/shared/test/rescript-random.test.ts': 10,
  'apps/api/test/canvas.test.ts': 9,
  'apps/api/test/minimax.test.ts': 9,
  'apps/api/test/previz.test.ts': 9,
  'apps/api/test/script-files.test.ts': 9,
  'apps/api/test/archive.test.ts': 8,
  'apps/api/test/changes.test.ts': 8,
  'apps/api/test/stage.test.ts': 8,
  'apps/api/test/thumbnails.test.ts': 8,
  'apps/api/test/timeline.test.ts': 8,
  'packages/models/test/changes.test.ts': 8,
  'apps/api/test/agent.test.ts': 7,
  'apps/api/test/final-cuts.test.ts': 7,
  'apps/api/test/references.test.ts': 7,
  'apps/api/test/shots.test.ts': 7,
  'packages/media/test/recordings.test.ts': 7,
  'apps/api/test/confirm.test.ts': 6,
  'packages/models/test/breakdown-answer.test.ts': 6,
  'packages/previz/test/motion.test.ts': 6,
};
const OTHER_SECONDS = 1;
const secondsOf = (path: string) => SLOW_FILES[path] ?? OTHER_SECONDS;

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
        return { file, path, seconds: secondsOf(path) };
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

  /** 一份里几个文件同时跑，先跑慢的：慢的留到最后，就只剩它一个在跑，别的名额空着。 */
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (!shard) return super.sort(files);
    const seconds = (file: TestSpecification) => secondsOf(relative(root, file.moduleId));
    return files.toSorted((a, b) => seconds(b) - seconds(a));
  }
}
