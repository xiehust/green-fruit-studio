import type { Database } from '@green-fruit/db';
import {
  type AgentBreakdownInput,
  type BreakdownInput,
  IMPORTED_VIDEO,
  type ImageInput,
  type MusicInput,
  RECORDING_MODEL,
  type SoundInput,
  type SpeechInput,
  snapshotHash,
  type VideoInput,
} from '@green-fruit/models';
import {
  agentName,
  type BreakdownContent,
  type ImageTarget,
  type MusicJobKind,
  type ReferenceKind,
  spentCents,
  type VideoMode,
} from '@green-fruit/shared';
import { type Kysely, sql, type Transaction } from 'kysely';
import { readSpending } from './budget.ts';
import { recordEvents } from './events.ts';
import { findPaid } from './paid.ts';
import {
  IMAGE_OWNER_COLUMNS,
  type PendingScope,
  readLastBreakdowns,
  readPendingVideosOf,
  readSeenImages,
} from './pending.ts';
import { attachResult, insertBreakdown, type ResultFile } from './transitions.ts';

interface JobBase {
  /** 同一次提交里的哪一项。 */
  item: string;
  estimatedCents: number;
  model: { model: string; label: string; simulated: boolean };
  /** 用哪个供应商的密钥。模拟的没有。 */
  providerId?: string | null;
}
/** 为镜头生成配音或视频。 */
export interface NewShotJob extends JobBase {
  kind: 'video' | 'speech';
  segmentId: string | null;
  shotId: string;
  lineId: string | null;
  shotNumber: number;
  /** 完整的快照。提交之后镜头、定稿怎么改，任务都不受影响。 */
  input: VideoInput | SpeechInput;
  /** 视频的生成方式。配音没有。 */
  videoMode?: VideoMode;
}
export interface NewBreakdownJob extends JobBase {
  kind: 'breakdown';
  scriptEpisodeId: string;
  /** 提交的人看到的这一集最近一次拆分，没有拆过为 null。锁住作品之后再核对，见 submitJobs。 */
  lastJobId: string | null;
  /** text_models 的编号。模拟的为 null。 */
  textModelId: string | null;
  input: BreakdownInput;
}
export interface NewImageJob extends JobBase {
  kind: 'image';
  reference: { kind: ReferenceKind; id: string };
  target: ImageTarget;
  /** 报价时看过哪些出图任务，见 readSeenImages。锁住作品之后再核对，免得旧页面又花一次。 */
  seen: readonly string[];
  input: ImageInput;
}
/** 做一个音色的试听。只属于作品，花的是它的预算。 */
export interface NewVoiceSampleJob extends JobBase {
  kind: 'voice_sample';
  input: SpeechInput;
}
/** 给一个视频补现场声，或者给一个地点做环境声，见 ADR 0030。 */
export interface NewSoundJob extends JobBase {
  kind: 'sound';
  /** 现场声：哪一段的哪个视频，第一个镜头是哪个。 */
  field: {
    sourceJobId: string;
    segmentId: string;
    shot: { id: string; number: number };
    /** 照谁的标准音重说，见 ADR 0031。补现场声时没有。 */
    speakerId?: string;
  } | null;
  /** 环境声：哪个地点。 */
  locationId: string | null;
  input: SoundInput;
}
/** 出一首歌、一段配乐，或者给一段现成的歌对歌词、分人声，见 ADR 0040。只属于作品。 */
export interface NewMusicJob extends JobBase {
  kind: MusicJobKind;
  /** 对歌词的是哪一段，出歌和配乐的为 null。 */
  musicId: string | null;
  input: MusicInput;
}
export type NewJob =
  NewShotJob | NewBreakdownJob | NewImageJob | NewVoiceSampleJob | NewSoundJob | NewMusicJob;

/** 因为预算，或者刚刚又提交过，不能提交。message 可以直接显示。 */
export class SubmissionError extends Error {
  readonly code: 'no_budget' | 'over_budget' | 'quote_changed' | 'forbidden';
  constructor(code: SubmissionError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

/** agent 提交的，是它的哪一步。approvalId 是主人批准的那一份，没有就只能提交不收费的。 */
export interface AgentSource {
  activityId: string;
  approvalId: string | null;
}

const yuan = (cents: number) => `${(cents / 100).toFixed(2)} 元`;

/** 收费的是哪几个，写给人看，例如“镜头 2、5 的视频（MAGI-2）”。模型一样的合在一起，多的只写几种。 */
function describePaid(paid: readonly NewJob[]): string {
  const nameOf = (job: NewJob) => `${PAID_LABELS[job.kind]}（${job.model.label}）`;
  const groups = [...Map.groupBy(paid, nameOf)].map(([name, own]) => {
    const numbers = own.flatMap((job) => ('shotNumber' in job ? job.shotNumber : []));
    const shots = [...new Set(numbers)].toSorted((a, b) => a - b);
    const more = shots.length > 10 ? `等 ${shots.length} 个镜头` : '';
    return shots.length > 0
      ? `镜头 ${shots.slice(0, 10).join('、')}${more} 的${name}`
      : `${own.length} 个${name}`;
  });
  return `${groups.slice(0, 5).join('，')}${groups.length > 5 ? ' 等' : ''}`;
}
const PAID_LABELS: Record<NewJob['kind'], string> = {
  video: '视频',
  speech: '配音',
  breakdown: '拆剧本',
  image: '图',
  voice_sample: '音色试听',
  sound: '声音',
  song: '歌',
  score: '配乐',
  song_parts: '对歌词',
};

/**
 * 在一次事务里检查预算、占用预算并保存任务。先锁住作品，所以同时提交时一个一个来，
 * 合起来也不会超过上限。只锁不改，不动作品的 version。同一个请求编号重复提交时什么都不做。
 *
 * 里面有一个收费的，整份就要有预算上限，agent 提的还要主人批准；全部不收费的都不用，见 findPaid。
 *
 * 模拟的任务只和模拟的花费一起算，不占用真实预算，反过来也一样。
 */
export async function submitJobs(
  db: Kysely<Database>,
  {
    requestId,
    workId,
    userId,
    agent,
    pending = [],
    pendingScope = 'real',
    recheck,
    jobs,
  }: {
    requestId: string;
    workId: string;
    userId: string;
    /** 是外面的 agent 提的，主人自己提交的为 null。真实的要有主人的批准。 */
    agent: AgentSource | null;
    /**
     * 报价时看过各段的哪些视频任务，见 readPendingVideos 的 seen。锁住作品之后再核对一次：
     * 两个页面同时提交时，后一个要先看到提醒。
     */
    pending?: readonly { segmentId: string; seen: string[] }[];
    /** 核对时只看真实的，还是模拟的也看。要和报价时一样。 */
    pendingScope?: PendingScope;
    /**
     * 锁住作品之后再报一次价，返回还是不是看过的那份。报价和提交之间内容可能刚好被改掉，照旧的交，
     * 做好就已经过期，钱白花。
     */
    recheck?: (trx: Transaction<Database>) => Promise<boolean>;
    /** 可以用不同的模型。一起成功，或者一个都不提交。 */
    jobs: NewJob[];
  },
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const { budget_limit_cents: limit } = await trx
      .selectFrom('works')
      .select('budget_limit_cents')
      .where('id', '=', workId)
      .forNoKeyUpdate()
      .executeTakeFirstOrThrow();
    const existing = await trx
      .selectFrom('jobs')
      .select('id')
      .where('request_id', '=', requestId)
      .execute();
    if (existing.length > 0) return;
    const paid = await findPaid(trx, jobs, { isLocked: true });
    // 接口的名单之外再拦一次：不管从哪个接口进来，没有主人的批准，agent 都花不了真钱。
    if (agent && paid.length > 0) {
      await requireApproval(trx, agent, { workId, requestId, paid });
    }

    if (pending.length > 0) {
      const now = await readPendingVideosOf(
        trx,
        pending.map(({ segmentId }) => segmentId),
        pendingScope,
      );
      if (pending.some(({ segmentId, seen }) => now.get(segmentId)?.seen.join() !== seen.join())) {
        throw new SubmissionError('quote_changed', '这一段刚刚又提交过一个任务');
      }
    }
    await requireSegmentsInUse(trx, jobs);
    if (recheck && !(await recheck(trx))) {
      throw new SubmissionError('quote_changed', '内容或价格刚刚变了');
    }
    const breakdowns = jobs.filter((job) => job.kind === 'breakdown');
    if (breakdowns.length > 0) {
      const last = await readLastBreakdowns(
        trx,
        breakdowns.map((job) => job.scriptEpisodeId),
        { isPartial: breakdowns.some((job) => job.input.only !== undefined) },
      );
      if (breakdowns.some((job) => job.lastJobId !== (last.get(job.scriptEpisodeId) ?? null))) {
        const which = breakdowns.length > 1 ? '有一集' : '这一集';
        const message = `${which}刚刚在别处又拆过一次，没有提交。请看过最新的再决定`;
        throw new SubmissionError('quote_changed', message);
      }
    }
    const images = jobs.filter((job) => job.kind === 'image');
    // 一样出几张的，看过的都一样，核对一次就行。
    for (const image of new Map(images.map((one) => [one.reference.id, one])).values()) {
      if ((await readSeenImages(trx, image)).join() !== image.seen.join()) {
        throw new SubmissionError('quote_changed', '刚刚在别处又出过图，没有提交');
      }
    }
    // 拆剧本只花一毛钱左右，没有预算上限也能提交，否则刚导入就卡住。设了上限就照样检查。
    const needBudget = paid.filter((job) => job.kind !== 'breakdown');
    if (limit === null && needBudget.length > 0) {
      const others = jobs.length > needBudget.length ? '，不收费的也没有提交' : '';
      throw new SubmissionError(
        'no_budget',
        `${describePaid(needBudget)}是收费的，这部作品还没有设置预算上限${others}。请先在作品设置里填写，或者换成不收费的`,
      );
    }
    const spending = await readSpending(trx, workId);
    const short = [true, false].flatMap((simulated) => {
      const own = jobs.filter((job) => job.model.simulated === simulated);
      const wanted = own.reduce((sum, job) => sum + job.estimatedCents, 0);
      const used = spentCents(simulated ? spending.simulated : spending.real);
      if (limit === null || wanted === 0 || used + wanted <= limit) return [];
      const kind = simulated ? '模拟' : '';
      return `${kind}预算上限 ${yuan(limit)}，已用和占用 ${yuan(used)}，这次要 ${yuan(wanted)}，还差 ${yuan(used + wanted - limit)}`;
    });
    if (short.length > 0) {
      throw new SubmissionError('over_budget', `超过预算，没有提交：${short.join('；')}`);
    }
    if (jobs.length === 0) return;

    const rows = await trx
      .insertInto('jobs')
      .values(
        jobs.map((job) => ({
          request_id: requestId,
          request_item: job.item,
          work_id: workId,
          kind: job.kind,
          model: job.model.model,
          model_label: job.model.label,
          simulated: job.model.simulated,
          provider_id: job.providerId ?? null,
          ...columnsOf(job),
          input: JSON.stringify(job.input),
          estimated_cents: job.estimatedCents,
          cost_cents: job.estimatedCents,
          cost_state: 'reserved' as const,
          status: 'queued' as const,
          created_by: userId,
          agent_activity_id: agent?.activityId ?? null,
          approval_id: agent?.approvalId ?? null,
        })),
      )
      .returning([
        'id',
        'estimated_cents',
        sql<string | null>`coalesce(input #>> '{request,seed}', case when kind in ('song', 'score')
          then input ->> 'seed' end)`.as('seed'),
      ])
      .execute();
    await recordEvents(
      trx,
      rows.map(({ id, estimated_cents, seed }) => ({
        id,
        workId,
        status: 'queued',
        message:
          estimated_cents > 0
            ? `已提交，占用预算 ${yuan(estimated_cents)}`
            : `已提交，studio 不另外计费${seed === null ? '' : `。随机种子 ${seed}`}`,
        userId,
      })),
    );
  });
}

/** 主人批准的正是这一次提交，而且还没有用过。批准和提交在同一个事务里，所以这时还是 pending。 */
async function requireApproval(
  trx: Transaction<Database>,
  { activityId, approvalId }: AgentSource,
  { workId, requestId, paid }: { workId: string; requestId: string; paid: readonly NewJob[] },
) {
  const approval =
    approvalId &&
    (await trx
      .selectFrom('agent_approvals')
      .select('id')
      .where('id', '=', approvalId)
      .where('activity_id', '=', activityId)
      .where('work_id', '=', workId)
      .where('status', '=', 'pending')
      .where('expires_at', '>', sql<Date>`now()`)
      .where(sql<boolean>`requests @> ${JSON.stringify([{ body: { requestId } }])}::jsonb`)
      .forUpdate()
      .executeTakeFirst());
  if (!approval) {
    throw new SubmissionError(
      'forbidden',
      `${describePaid(paid)}是收费的，要主人在网页上批准，才能提交`,
    );
  }
}

/** 每种任务自己的几列：属于哪个镜头、哪一集剧本，还是哪个造型或地点。 */
function columnsOf(job: NewJob) {
  switch (job.kind) {
    case 'breakdown':
      return {
        shot_number: null,
        script_episode_id: job.scriptEpisodeId,
        text_model_id: job.textModelId,
      };
    case 'image':
      return { shot_number: null, image_target: job.target, ...ownerColumns(job.reference) };
    case 'voice_sample':
      return { shot_number: null };
    case 'song':
    case 'score':
    case 'song_parts':
      return { shot_number: null, music_id: job.musicId };
    case 'sound':
      return job.field
        ? {
            source_job_id: job.field.sourceJobId,
            speaker_id: job.field.speakerId ?? null,
            segment_id: job.field.segmentId,
            shot_id: job.field.shot.id,
            shot_number: job.field.shot.number,
          }
        : { shot_number: null, location_id: job.locationId };
    default:
      return {
        video_mode: job.videoMode ?? null,
        segment_id: job.segmentId,
        shot_id: job.shotId,
        line_id: job.lineId,
        shot_number: job.shotNumber,
        snapshot_hash: 'snapshot' in job.input ? snapshotHash(job.input.snapshot) : null,
      };
  }
}
const ownerColumns = ({ kind, id }: NewImageJob['reference']) => ({
  [IMAGE_OWNER_COLUMNS[kind]]: id,
});

/**
 * 主人看过之后，让余额不足停下的几个接着交，按现在的价格重新占用。交的仍是提交时的那份内容。
 * 都还停着、预算也够才行，否则一个都不动。
 */
export async function confirmHeldJobs(
  db: Kysely<Database>,
  {
    workId,
    userId,
    jobs,
  }: {
    workId: string;
    userId: string;
    /** key 是看到的现在的内容，之后没有再变就不再问。 */
    jobs: readonly { id: string; cents: number; key: string }[];
  },
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const { budget_limit_cents: limit } = await trx
      .selectFrom('works')
      .select('budget_limit_cents')
      .where('id', '=', workId)
      .forNoKeyUpdate()
      .executeTakeFirstOrThrow();
    const rows = await trx
      .selectFrom('jobs')
      .select(['id', 'cost_cents'])
      .where('work_id', '=', workId)
      .where('id', '=', sql<string>`any(${jobs.map(({ id }) => id)}::uuid[])`)
      .where('status', '=', 'queued')
      .where('provider_status', '=', 'paused')
      .where('simulated', '=', false)
      // 镜头刚刚删掉的，做出来也没有地方能选用。删镜头也要先锁作品，所以这里看到的就是准的。
      .where('shot_id', 'is not', null)
      .forNoKeyUpdate()
      .execute();
    if (rows.length !== jobs.length) {
      throw new SubmissionError('quote_changed', '停下的任务刚刚变了');
    }
    // 已经占着的就在用掉的里面，所以只看多出来的。上限后来改小了的，也要先处理。
    const reserved = rows.reduce((sum, row) => sum + row.cost_cents, 0);
    const wanted = jobs.reduce((sum, job) => sum + job.cents, 0);
    const used = spentCents((await readSpending(trx, workId)).real) - reserved;
    if (limit === null) {
      throw new SubmissionError('no_budget', '这部作品没有设置预算上限，没有接着交');
    }
    if (used + wanted > limit) {
      throw new SubmissionError(
        'over_budget',
        `超过预算，没有接着交：预算上限 ${yuan(limit)}，别的已用和占用 ${yuan(used)}，这几个要 ${yuan(wanted)}，还差 ${yuan(used + wanted - limit)}`,
      );
    }
    for (const { id, cents, key } of jobs) {
      await trx
        .updateTable('jobs')
        .set({
          cost_cents: cents,
          confirm_reasons: null,
          confirmed_key: key,
          paused_at: null,
          provider_status: null,
          problem: '',
          attempts: 0,
          next_attempt_at: sql<Date>`now()`,
        })
        .where('id', '=', id)
        .execute();
    }
    await recordEvents(
      trx,
      jobs.map(({ id, cents }) => ({
        id,
        workId,
        status: 'queued',
        message: `看过之后确认接着交，占用预算 ${yuan(cents)}`,
        userId,
      })),
    );
  });
}

/** 报价之后刚合成一段或拆开的，不能再为原来的段花钱：做好了也不能选用。 */
async function requireSegmentsInUse(trx: Kysely<Database>, jobs: readonly NewJob[]) {
  const ids = jobs.flatMap((job) => (job.kind === 'video' && job.segmentId) || []);
  if (ids.length === 0) return;
  const retired = await trx
    .selectFrom('segments')
    .select('id')
    .where('id', '=', sql<string>`any(${ids}::uuid[])`)
    .where('retired_shots', 'is not', null)
    .limit(1)
    .execute();
  if (retired.length > 0) throw new SubmissionError('quote_changed', '镜头刚刚合成一段或拆开了');
}

/**
 * 人上传的录音，直接就是一个成功的配音任务：没有请模型生成，花费是 0，所以不检查预算。
 * 文件要先写好。同一个请求编号重复上传时什么都不做，返回 false。
 */
export async function addRecording(
  db: Kysely<Database>,
  {
    requestId,
    workId,
    userId,
    shot,
    lineId,
    input,
    file,
  }: {
    requestId: string;
    workId: string;
    userId: string;
    shot: { id: string; number: number };
    lineId: string;
    input: SpeechInput;
    file: ResultFile;
  },
): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const added = await trx
      .insertInto('jobs')
      .values({
        request_id: requestId,
        request_item: lineId,
        work_id: workId,
        kind: 'speech',
        model: RECORDING_MODEL.model,
        model_label: RECORDING_MODEL.label,
        simulated: RECORDING_MODEL.simulated,
        shot_id: shot.id,
        line_id: lineId,
        shot_number: shot.number,
        input: JSON.stringify(input),
        estimated_cents: 0,
        cost_cents: 0,
        cost_state: 'settled',
        status: 'succeeded',
        created_by: userId,
      })
      .onConflict((conflict) => conflict.constraint('jobs_request_unique').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!added) return false;
    const job = { id: added.id, workId };
    await attachResult(trx, job, file);
    const message = '自己上传的录音，没有花费';
    await recordEvents(trx, [{ ...job, status: 'succeeded', message, userId }]);
    return true;
  });
}

/**
 * 在别处做好、导进来的视频，直接就是一个成功的视频任务，见 ADR 0038：没有请模型生成，花费是 0，不检查预算。文件要先写好。
 * 同一个请求编号重复导入时什么都不做。段刚刚合成或拆开、镜头变过时返回 null，什么都不写。
 */
export async function addImportedVideo(
  db: Kysely<Database>,
  video: {
    requestId: string;
    workId: string;
    userId: string;
    /** agent 的哪一步导进来的。 */
    activityId: string | null;
    segmentId: string;
    /** 导入时看到的这一段的镜头，按先后。 */
    shots: readonly { id: string; number: number }[];
    input: VideoInput;
    file: ResultFile;
  },
): Promise<{ id: string; created: boolean } | null> {
  const { requestId, workId, userId, segmentId, shots, input, file } = video;
  const [first] = shots;
  if (!first) return null;
  return db.transaction().execute(async (trx) => {
    // 锁住段，合成一段、拆开和删镜头都要等着。
    const segment = await trx
      .selectFrom('segments')
      .select('id')
      .where('id', '=', segmentId)
      .where('retired_shots', 'is', null)
      .forShare()
      .executeTakeFirst();
    const now = await trx
      .selectFrom('shots')
      .select('id')
      .where('segment_id', '=', segmentId)
      .orderBy('position')
      .execute();
    const isSame = now.length === shots.length && now.every(({ id }, at) => id === shots[at]?.id);
    if (!segment || !isSame) return null;
    const added = await trx
      .insertInto('jobs')
      .values({
        request_id: requestId,
        request_item: '',
        work_id: workId,
        kind: 'video',
        model: IMPORTED_VIDEO.model,
        model_label: IMPORTED_VIDEO.label,
        simulated: IMPORTED_VIDEO.simulated,
        segment_id: segmentId,
        shot_id: first.id,
        shot_number: first.number,
        agent_activity_id: video.activityId,
        input: JSON.stringify(input),
        estimated_cents: 0,
        cost_cents: 0,
        cost_state: 'settled',
        status: 'succeeded',
        created_by: userId,
      })
      .onConflict((conflict) => conflict.constraint('jobs_request_unique').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!added) {
      const { id } = await trx
        .selectFrom('jobs')
        .select('id')
        .where('request_id', '=', requestId)
        .executeTakeFirstOrThrow();
      return { id, created: false };
    }
    const job = { id: added.id, workId };
    await attachResult(trx, job, file);
    const message = '在别处做好、导入的视频，没有花费';
    await recordEvents(trx, [{ ...job, status: 'succeeded', message, userId }]);
    return { id: added.id, created: true };
  });
}

/**
 * agent 自己读完剧本、拆好的一份，直接就是一个成功的拆分任务：没有请模型，花费是 0。拆得对不对，调用的人已经
 * 核对过。返回拆分稿的编号；同一步重复提交时返回第一次的。
 */
export async function addAgentBreakdown(
  db: Kysely<Database>,
  draft: {
    requestId: string;
    activityId: string;
    /** 它自己报的名字。 */
    client: string;
    workId: string;
    scriptEpisodeId: string;
    userId: string;
    input: AgentBreakdownInput;
    content: BreakdownContent;
    problems: readonly string[];
  },
): Promise<{ id: string; created: boolean }> {
  const { requestId, workId, scriptEpisodeId, userId } = draft;
  return db.transaction().execute(async (trx) => {
    const added = await trx
      .insertInto('jobs')
      .values({
        request_id: requestId,
        request_item: scriptEpisodeId,
        work_id: workId,
        kind: 'breakdown',
        model: `agent:${draft.client}`,
        model_label: agentName(draft.client),
        simulated: false,
        script_episode_id: scriptEpisodeId,
        shot_number: null,
        agent_activity_id: draft.activityId,
        input: JSON.stringify(draft.input),
        estimated_cents: 0,
        cost_cents: 0,
        cost_state: 'settled',
        status: 'succeeded',
        created_by: userId,
      })
      .onConflict((conflict) => conflict.constraint('jobs_request_unique').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!added) {
      const { id } = await trx
        .selectFrom('breakdowns')
        .innerJoin('jobs', 'jobs.id', 'breakdowns.job_id')
        .select('breakdowns.id')
        .where('jobs.request_id', '=', requestId)
        .executeTakeFirstOrThrow();
      return { id, created: false };
    }
    const id = await insertBreakdown(trx, { ...draft, jobId: added.id });
    const message = `${agentName(draft.client)} 拆的，没有花费`;
    await recordEvents(trx, [{ id: added.id, workId, status: 'succeeded', message, userId }]);
    return { id, created: true };
  });
}
