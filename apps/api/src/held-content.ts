import type { Database } from '@green-fruit/db';
import {
  modeOf,
  previzOf,
  requestedUsage,
  type VideoInput,
  videoModelOf,
} from '@green-fruit/models';
import { type ConfirmReason, HELD_HOURS_MAX } from '@green-fruit/shared';
import type { Kysely, Selectable } from 'kysely';
import { anyOf } from './any-of.ts';
import { readConsistently } from './consistent-read.ts';
import { fingerprintOf } from './freshness.ts';
import { readSegments, type SegmentContent, snapshotToFilm } from './segments.ts';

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
  /** 里面已经删掉的镜头。 */
  deletedNumbers: number[];
}

/** 真正会发给供应商的内容。只改了别名之类、发出去的没有变时，它也不变。 */
const keyOf = ({ snapshot, request }: Pick<VideoInput, 'snapshot' | 'request'>) =>
  fingerprintOf([
    [
      ...[request.prompt, request.durationSeconds, request.aspectRatio, request.imageIds],
      // 没有白模的不写，以前确认过的才对得上。
      ...(request.previzId ? [request.previzId] : []),
    ],
    snapshot.shots.flatMap((shot) => shot.lines.map((line) => line.speech?.mediaId ?? null)),
  ]);
/** 改了分法、定稿或配音没有了：现在拼不出能交的内容。 */
const UNAVAILABLE = 'unavailable';
/** 镜头删掉了。和上面的分开：确认过暂时拼不出来的，之后又删了镜头，也要再停下。 */
const DELETED = 'deleted';

function keyNow(job: JobRow, content: SegmentContent | undefined): string {
  const model = videoModelOf(job);
  if (!model || !content?.ready) return UNAVAILABLE;
  // 这一段后来可能换了模型：停着的是给原来的那个的，它不能从开场图开始。
  const opening = model.opensFrom ? content.opening : null;
  const needsSpeech = !content.speaking.isUsed && !opening?.isUsed;
  if (needsSpeech && content.speechProblems.length > 0) return UNAVAILABLE;
  const snapshot = snapshotToFilm({ ...content, opening });
  const { prompt, durationSeconds, materials } = model.prepare(snapshot).request;
  const imageIds = materials.flatMap((one) => (one.kind === 'image' ? [one.mediaId] : []));
  const audio = materials.some((one) => one.kind === 'audio');
  const request = {
    ...{ prompt, durationSeconds, imageIds, audio, ...previzOf(materials) },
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
  const shotsOf = (job: JobRow) => (job.input as VideoInput).snapshot.shots;
  const left = await db
    .selectFrom('shots')
    .select('id')
    .where('id', '=', anyOf(jobs.flatMap((job) => shotsOf(job).map(({ id }) => id))))
    .execute();
  const leftIds = new Set(left.map(({ id }) => id));
  return new Map(
    jobs.map((job) => {
      const input = job.input as VideoInput;
      const deleted = shotsOf(job).filter(({ id }) => !leftIds.has(id));
      const model = videoModelOf(job);
      const cents = model
        ? modeOf(model, job.video_mode).cents(requestedUsage(input.request))
        : job.cost_cents;
      const key = deleted.length > 0 ? DELETED : keyNow(job, contents.get(job.segment_id ?? ''));
      const waitedMs = Date.now() - (job.paused_at?.getTime() ?? Date.now());
      const found: Record<ConfirmReason, boolean> = {
        waited: waitedMs > HELD_HOURS_MAX * 60 * 60 * 1000,
        content: key !== (job.confirmed_key ?? keyOf(input)),
        price: cents !== job.cost_cents,
      };
      // 确认过、马上就要交的，不会因为又改了内容再问一次。
      if (job.paused_at === null) {
        Object.assign(found, { content: deleted.length > 0, price: false });
      }
      const stored = job.confirm_reasons ?? [];
      const reasons = (Object.keys(found) as ConfirmReason[]).filter(
        (reason) => found[reason] || stored.includes(reason),
      );
      const deletedNumbers = deleted.map(({ number }) => number);
      return [job.id, { reasons, cents, key, deletedNumbers }];
    }),
  );
}

/** 还没有标出来、但已经要人确认的，和各自的原因。 */
export async function findHeldToAsk(
  db: Kysely<Database>,
): Promise<{ job: JobRow; reasons: ConfirmReason[] }[]> {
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
    return jobs
      .map((job) => ({ job, reasons: states.get(job.id)?.reasons ?? [] }))
      .filter(({ reasons }) => reasons.length > 0);
  });
}

/** 一个停下的任务为什么不能自动接着交。为空就可以。 */
export async function readHeldReasons(db: Kysely<Database>, job: JobRow): Promise<ConfirmReason[]> {
  const states = await readConsistently(db, (snapshot) => readHeldStates(snapshot, [job]));
  return states.get(job.id)?.reasons ?? [];
}
