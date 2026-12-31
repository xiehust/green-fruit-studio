import { planSounds } from '@green-fruit/api/sounds';
import { type NewJob, submitJobs } from '@green-fruit/jobs';
import { VIDEO_MODELS } from '@green-fruit/models';
import { sql } from 'kysely';
import { type Context, messageOf } from './context.ts';

/** 隔多久看一次有没有新拍好的。 */
const EVERY_MS = 5000;
/** 现在补不了的，隔多久再看，例如还没有写要有什么声音。 */
const RETRY_MS = 60_000;

type Filler = Pick<Context, 'db' | 'signal' | 'openVideo'> & Required<Pick<Context, 'runtime'>>;

/**
 * 作品打开了“拍好自动补现场声”的，视频拍好、又确定要用它之后，自动提交一条，见 ADR 0030。确定要用：选用了，或者这
 * 一段只拍了这一个。机器没有开、或者上面不是原版的权重时先等着。以前拍的不补，补过的、没有做成的、主人取消了的都不再自动来一次。
 */
export function createSoundFiller({
  runtime,
  ...context
}: Pick<Context, 'db' | 'signal' | 'runtime' | 'openVideo'>) {
  let working: Promise<void> | null = null;
  let nextAt = 0;
  /** 现在补不了的，到什么时候再看。 */
  const later = new Map<string, number>();
  return {
    next() {
      if (!runtime || working || Date.now() < nextAt) return;
      nextAt = Date.now() + EVERY_MS;
      working = fill({ ...context, runtime }, later)
        .catch((error) => {
          if (!context.signal.aborted) {
            console.error('没有自动补上现场声，稍后再试', messageOf(error));
          }
        })
        .finally(() => {
          working = null;
        });
    },
    finished: async () => {
      await working;
    },
  };
}

async function fill({ db, runtime, signal, openVideo }: Filler, later: Map<string, number>) {
  for (const [id, until] of later) if (until <= Date.now()) later.delete(id);
  const { protocol } = VIDEO_MODELS.find(({ sound }) => sound) ?? {};
  const models = VIDEO_MODELS.filter((model) => model.protocol === protocol && !model.simulated);
  const videos = await db
    .selectFrom('jobs')
    .innerJoin('works', 'works.id', 'jobs.work_id')
    .innerJoin('segments', 'segments.id', 'jobs.segment_id')
    .select(['jobs.id', 'jobs.work_id', 'jobs.segment_id', 'jobs.created_by'])
    .where('jobs.kind', '=', 'video')
    .where('jobs.status', '=', 'succeeded')
    .where('jobs.simulated', '=', false)
    .where(
      'jobs.model',
      'in',
      models.map(({ model }) => model),
    )
    .where('works.archived_at', 'is', null)
    .where('segments.retired_shots', 'is', null)
    .whereRef('jobs.created_at', '>=', 'works.fills_sound_since')
    .where(sql<boolean>`jobs.input #>> '{request,locked}' = 'true'`)
    .where(sql<boolean>`not exists (select from jobs as sound where sound.source_job_id = jobs.id)`)
    .where(
      sql<boolean>`(
        jobs.id = (
          select job_id from selections where selections.segment_id = jobs.segment_id
            order by created_at desc, id desc limit 1)
        or (not exists (select from selections where selections.segment_id = jobs.segment_id)
          and not exists (
            select from jobs as other where other.segment_id = jobs.segment_id
              and other.kind = 'video' and other.id <> jobs.id
              and other.status not in ('failed', 'cancelled')))
      )`,
    )
    // 没有写要有什么声音的补不了，刚看过的也不用再看，不然它们占着名额，后面的一直轮不到。
    .where(
      sql<boolean>`not exists (
        select from shots where shots.segment_id = jobs.segment_id
          and coalesce(btrim(shots.english ->> 'sound'), '') = ''
      )`,
    )
    .where(sql<boolean>`jobs.id <> all(${[...later.keys()]}::uuid[])`)
    .orderBy('jobs.id')
    .limit(50)
    .execute();
  /** 机器能不能做，一轮只问一次：没有开的要等一会儿才知道。 */
  let answer: Promise<boolean> | null = null;
  const isReady = (job: Machine) => {
    answer ??= checkMachine(openVideo, job);
    return answer;
  };
  for (const video of videos) {
    if (signal.aborted) return;
    // 先记下：补不了、出了错的，都过一会儿再看，不挡住别的。
    later.set(video.id, Date.now() + RETRY_MS);
    await fillOne({ db, runtime }, video, isReady).catch((error) => {
      console.error(`视频 ${video.id} 没有自动补上现场声`, messageOf(error));
    });
  }
}

type Machine = Pick<NewJob, 'model' | 'providerId'>;
/** 用草稿拍完的，机器上还不是原版；也可能已经关了。等能做了再交，不要交上去就失败，之后又不再来。 */
async function checkMachine(openVideo: Filler['openVideo'], { model, providerId }: Machine) {
  const vendor = await openVideo({
    ...{ model: model.model, simulated: model.simulated },
    ...{ provider_id: providerId ?? null, status: 'queued', video_mode: null },
  });
  if ('problem' in vendor || !vendor.checkRedo) return false;
  return vendor.checkRedo().then(
    () => true,
    () => false,
  );
}

async function fillOne(
  { db, runtime }: Pick<Filler, 'db' | 'runtime'>,
  video: { id: string; work_id: string; segment_id: string | null; created_by: string },
  isReady: (job: Machine) => Promise<boolean>,
) {
  const options = {
    scope: { kind: 'segments' as const, ids: [video.segment_id ?? ''] },
    ...{ fields: true, beds: true, voices: false, remake: false, exclude: [] as string[] },
  };
  const first = await planSounds(db, runtime, options);
  // 环境声只做从来没有做过的。
  options.exclude = first.quote.items.flatMap(({ id, state }) => (state === 'none' ? [] : [id]));
  const { quote, jobs } = await planSounds(db, runtime, options);
  const field = jobs.find((job) => job.kind === 'sound' && job.field);
  if (field?.kind !== 'sound' || field.field?.sourceJobId !== video.id) return;
  if (!(await isReady(field))) return;
  await submitJobs(db, {
    requestId: crypto.randomUUID(),
    workId: video.work_id,
    userId: video.created_by,
    agent: null,
    recheck: async (trx) =>
      (await planSounds(trx, runtime, options)).quote.fingerprint === quote.fingerprint,
    jobs,
  });
}
