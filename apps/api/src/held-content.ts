import type { Database } from '@green-fruit/db';
import { modeOf, type VideoInput, videoModelOf } from '@green-fruit/models';
import { type ConfirmReason, HELD_HOURS_MAX } from '@green-fruit/shared';
import type { Kysely, Selectable } from 'kysely';
import { readConsistently } from './consistent-read.ts';
import { fingerprintOf } from './freshness.ts';
import { readSegments, type SegmentContent } from './segments.ts';

/**
 * 余额不足停下的视频，能不能在充值之后自动接着交。后台任务进程也用它（@green-fruit/api/held），所以这里只读
 * 数据库，不依赖接口服务的别的部分。
 */

type JobRow = Selectable<Database['jobs']>;
export interface HeldState {
  /** 为空时可以自动接着交。 */
  reasons: ConfirmReason[];
  /** 按现在的单价要多少。 */
  cents: number;
  /** 现在的内容是什么样。确认时记下，之后没有再变就不再问。 */
  key: string;
}

/** 真正会发给供应商的内容。只改了别名之类、发出去的没有变时，它也不变。 */
const keyOf = ({ snapshot, request }: Pick<VideoInput, 'snapshot' | 'request'>) =>
  fingerprintOf([
    [request.prompt, request.durationSeconds, request.aspectRatio, request.imageIds],
    snapshot.shots.flatMap((shot) => shot.lines.map((line) => line.speech?.mediaId ?? null)),
  ]);
/** 镜头删了、改了分法、定稿或配音没有了：现在拼不出能交的内容。 */
const UNAVAILABLE = 'unavailable';

function keyNow(job: JobRow, content: SegmentContent | undefined): string {
  const model = videoModelOf(job);
  if (!model || !content?.ready || content.speechProblems.length > 0) return UNAVAILABLE;
  const { snapshot } = content;
  const { prompt, durationSeconds, materials } = model.prepare(snapshot).request;
  const imageIds = materials.flatMap((one) => (one.kind === 'image' ? [one.mediaId] : []));
  const audio = materials.some((one) => one.kind === 'audio');
  const request = {
    ...{ prompt, durationSeconds, imageIds, audio },
    aspectRatio: snapshot.aspectRatio,
  };
  return keyOf({ snapshot, request });
}

/** 停下之后有没有变。不管几个，查询的次数都一样。要在 readConsistently 里调用。 */
export async function readHeldStates(
  db: Kysely<Database>,
  jobs: readonly JobRow[],
): Promise<Map<string, HeldState>> {
  const contents = await readSegments(
    db,
    jobs.flatMap((job) => job.segment_id ?? []),
  );
  return new Map(
    jobs.map((job) => {
      const input = job.input as VideoInput;
      const { durationSeconds, imageIds } = input.request;
      const model = videoModelOf(job);
      const cents = model
        ? modeOf(model, job.video_mode).cents({ seconds: durationSeconds, images: imageIds.length })
        : job.cost_cents;
      const key = keyNow(job, contents.get(job.segment_id ?? ''));
      const waitedMs = Date.now() - (job.paused_at?.getTime() ?? Date.now());
      const found: Record<ConfirmReason, boolean> = {
        waited: waitedMs > HELD_HOURS_MAX * 60 * 60 * 1000,
        content: key !== (job.confirmed_key ?? keyOf(input)),
        price: cents !== job.cost_cents,
      };
      const stored = job.confirm_reasons ?? [];
      const reasons = (Object.keys(found) as ConfirmReason[]).filter(
        (reason) => found[reason] || stored.includes(reason),
      );
      return [job.id, { reasons, cents, key }];
    }),
  );
}

/** 还没有标出来、但已经要人确认的，和各自的原因。 */
export async function findHeldToAsk(
  db: Kysely<Database>,
): Promise<{ id: string; reasons: ConfirmReason[] }[]> {
  return readConsistently(db, async (snapshot) => {
    const jobs = await snapshot
      .selectFrom('jobs')
      .selectAll()
      .where('kind', '=', 'video')
      .where('status', '=', 'queued')
      .where('paused_at', 'is not', null)
      .where('confirm_reasons', 'is', null)
      .execute();
    const states = jobs.length > 0 ? await readHeldStates(snapshot, jobs) : new Map();
    return [...states]
      .map(([id, { reasons }]) => ({ id, reasons }))
      .filter(({ reasons }) => reasons.length > 0);
  });
}

/** 一个停下的任务为什么不能自动接着交。为空就可以。 */
export async function readHeldReasons(db: Kysely<Database>, job: JobRow): Promise<ConfirmReason[]> {
  const states = await readConsistently(db, (snapshot) => readHeldStates(snapshot, [job]));
  return states.get(job.id)?.reasons ?? [];
}
