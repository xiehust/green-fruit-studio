import type { Database } from '@green-fruit/db';
import { isStuck, type NewJob, stallOf } from '@green-fruit/jobs';
import {
  IMPORTED_VIDEO,
  isEnglish,
  isSoundStale,
  type SoundInput,
  VIDEO_MODELS,
  type VideoInput,
  type VideoModel,
  videoModelOf,
  withSeed,
} from '@green-fruit/models';
import { checkVideoModel, type ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  ACTIVE_STATUSES,
  type BatchPlace,
  isSoundPending,
  isTalking,
  type SoundItem,
  type SoundQuote,
  type SoundState,
  type soundQuoteSchema,
  type TimelineBed,
} from '@green-fruit/shared';
import { type Kysely, type Selectable, sql } from 'kysely';
import type { z } from 'zod';
import { anyOf } from './any-of.ts';
import { readScope } from './batches.ts';
import { fingerprintOf } from './freshness.ts';
import { draftVoices, readRespokenVideos } from './revoicing.ts';
import { readSegments, type SegmentContent } from './segments.ts';
import { pickCandidates } from './stages.ts';

/*
 * 现场声和环境声，见 ADR 0030：现在各是什么样，还能做哪些，成片里用哪一条。用的永远是最新做好的、能用的那一条。
 */

type Options = z.output<typeof soundQuoteSchema>;

/** 做一条的一次任务，以及后台处理之后听到什么。 */
interface Made {
  jobId: string;
  /** 给哪个视频做的，或者哪个地点的。 */
  owner: string;
  status: string;
  problem: string;
  /** 交上去了还没有结果的，现在怎么样。 */
  pending: 'busy' | 'off' | 'stalled' | 'waiting' | 'attention' | null;
  sounds: string[];
  /** 处理好的声音文件。还没有处理好、没有声音的为 null。 */
  sound: { mediaId: string; durationMs: number } | null;
  /** 能用的那一份：里面没有人说话，或者主人听过、决定放它。 */
  usable: { mediaId: string; durationMs: number } | null;
  /** 处理好了，但是不能用，或者还没有处理。 */
  heard: 'checking' | 'talking' | 'silent' | 'broken' | 'ok';
}

/** 这几个视频的现场声，或者这几个地点的环境声，新的在前。取消了的不算。 */
async function readMade(
  db: Kysely<Database>,
  column: 'source_job_id' | 'location_id',
  owners: readonly string[],
): Promise<Map<string, Made[]>> {
  if (owners.length === 0) return new Map();
  const rows = await db
    .selectFrom('jobs')
    .leftJoin('heard_voices as heard', 'heard.job_id', 'jobs.id')
    .leftJoin('media_files as media', 'media.id', 'heard.sound_id')
    .select(['jobs.id', `jobs.${column} as owner`, 'jobs.status', 'jobs.problem'])
    .select(['jobs.attempts', 'jobs.overdue_at', 'jobs.provider_status', 'jobs.stall'])
    // 主人听过、打开了的，跟着这一条声音走，不跟着视频：重做的要另外听过。
    .select(
      sql<boolean>`exists (
        select from final_cuts, jsonb_array_elements(final_cuts.settings -> 'shots') as cut
        where final_cuts.work_id = jobs.work_id and cut -> 'fieldSound' = 'true'::jsonb
          and cut ->> 'fieldId' = heard.sound_id::text
      )`.as('kept'),
    )
    .select(['heard.sound_id', 'heard.talk_ms', 'heard.is_silent', 'heard.problem as trouble'])
    .select('media.duration_ms')
    .select(sql<string[]>`jobs.input->'sounds'`.as('sounds'))
    .where('jobs.kind', '=', 'sound')
    // 照标准音重说的也记着是哪个视频，见 revoicing.ts。
    .where('jobs.speaker_id', 'is', null)
    .where('jobs.status', '<>', 'cancelled')
    .where(`jobs.${column}`, '=', anyOf(owners))
    .orderBy('jobs.created_at', 'desc')
    .orderBy('jobs.id', 'desc')
    .execute();
  const made = rows.map((row): Made => {
    const heard =
      row.status !== 'succeeded' || row.talk_ms === null
        ? row.trouble
          ? 'broken'
          : 'checking'
        : row.is_silent || !row.sound_id
          ? 'silent'
          : isTalking(row.talk_ms, row.sounds)
            ? 'talking'
            : 'ok';
    const sound =
      (heard === 'ok' || heard === 'talking') && row.sound_id
        ? { mediaId: row.sound_id, durationMs: row.duration_ms ?? 0 }
        : null;
    return {
      ...{ jobId: row.id, owner: row.owner ?? '', status: row.status, sounds: row.sounds, heard },
      problem: row.trouble || row.problem,
      pending: pendingOf(row),
      sound,
      usable: heard === 'ok' || row.kept ? sound : null,
    };
  });
  return Map.groupBy(made, ({ owner }) => owner);
}

/**
 * 这几个视频各用哪一条现场声。都像是有人在说话的，给最新的那一条，由主人听过再决定；他决定放的照样写明，换一条就要
 * 重新听。没有的不在里面。
 */
export async function readFieldSounds(
  db: Kysely<Database>,
  videoJobIds: readonly string[],
): Promise<Map<string, { fieldId: string; fieldTalks?: true }>> {
  const made = await readMade(db, 'source_job_id', videoJobIds);
  return new Map(
    [...made].flatMap(([jobId, all]) => {
      const own = all.find(({ usable }) => usable) ?? all.find(({ sound }) => sound);
      if (!own?.sound) return [];
      const talks = own.heard === 'talking' ? { fieldTalks: true as const } : {};
      return [[jobId, { fieldId: own.sound.mediaId, ...talks }] as const];
    }),
  );
}

/** 这几个地点各用哪一条环境声。 */
export async function readBeds(
  db: Kysely<Database>,
  locationIds: readonly string[],
): Promise<TimelineBed[]> {
  const made = await readMade(db, 'location_id', [...new Set(locationIds)]);
  return [...made].flatMap(([locationId, all]) => {
    const used = all.find(({ usable }) => usable)?.usable;
    return used && used.durationMs > 0 ? [{ locationId, ...used }] : [];
  });
}

/** 用哪个模型做。现在只有原版 H3 能。 */
export const [MODEL] = VIDEO_MODELS.filter(({ sound }) => sound) as [
  VideoModel & Required<Pick<VideoModel, 'sound'>>,
];

export interface PlannedSounds {
  quote: SoundQuote;
  jobs: NewJob[];
}

type Draft = Omit<SoundItem, 'included' | 'mediaId' | 'jobId' | 'state'> & {
  made: Made[];
  /** 放着重说的台词，里面已经有现场声。 */
  isCovered?: boolean;
  /** 能做时要建的任务。 */
  job: NewJob | null;
};

/** 每段、每个地点现在怎么样，这一次要做哪些。要在 readConsistently 里调用，查询的次数和几段无关。 */
export async function planSounds(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  options: Options,
): Promise<PlannedSounds> {
  const { workId, segments } = await readScope(db, options.scope);
  const contents = await readSegments(
    db,
    segments.map(({ segmentId }) => segmentId),
  );
  const access = await checkVideoModel(db, runtime, MODEL);
  const problem = 'problem' in access ? access.problem : null;
  const providerId = 'providerId' in access ? access.providerId : null;
  const videoOf =
    options.fields || options.voices ? await readSourceVideos(db, contents) : new Map();
  const drafts = [
    ...(options.fields ? await draftFields(db, segments, contents, { videoOf, providerId }) : []),
    ...(options.beds ? await draftBeds(db, segments, contents, providerId) : []),
  ];
  const voices = options.voices
    ? await draftVoices(db, segments, contents, { videoOf, whyNotRedo, providerId })
    : [];
  const excluded = new Set(options.exclude);
  const canMake = (item: Pick<SoundItem, 'id' | 'place'>) =>
    problem === null && !item.place && !excluded.has(item.id);
  const spoken = voices.map(({ item, toMake, toRemake }) => {
    const isWanted = options.remake
      ? !isSoundPending(item.state) && item.state !== 'checking'
      : toMake.length > 0 && !isSoundPending(item.state) && item.state !== 'checking';
    const own = isWanted && canMake(item) ? (options.remake ? toRemake : toMake) : [];
    return { jobs: own, item: { ...item, included: own.length > 0 } satisfies SoundItem };
  });
  const added = drafts.map(({ made, job, isCovered = false, ...item }) => {
    const [latest] = made;
    const state = isCovered ? 'covered' : stateOf(made, item);
    const isUsed = state === 'done' || state === 'stale' || state === 'fallback';
    const isWanted =
      ['none', 'failed', 'talking', 'silent'].includes(state) || (options.remake && isUsed);
    const included =
      isWanted && job !== null && !item.problem && problem === null && !excluded.has(item.id);
    return {
      jobs: included && job ? [job] : [],
      item: {
        ...item,
        state,
        // 不用补的，不用再催他写英文。
        problem: state === 'covered' ? '' : (explain(state, latest) ?? item.problem),
        jobId: latest?.jobId ?? null,
        mediaId: made.find(({ usable }) => usable)?.usable?.mediaId ?? null,
        included,
      } satisfies SoundItem,
    };
  });
  const planned = [...added, ...spoken];
  const jobs = planned.flatMap((one) => one.jobs);
  const { waitNote, priceNote } = MODEL.modes[0];
  return {
    jobs: jobs.map(
      (job) => ({ ...job, input: withSeed(MODEL, job.input as SoundInput) }) as NewJob,
    ),
    quote: {
      workId,
      items: planned.map(({ item }) => item),
      ...{ modelLabel: MODEL.label, free: MODEL.free, waitNote, priceNote, problem },
      fingerprint:
        jobs.length === 0
          ? null
          : fingerprintOf(
              planned.flatMap(({ jobs: own, item }) =>
                own.map(({ input }) => [item.id, item.jobId, input]),
              ),
            ),
    },
  };
}

function stateOf(
  made: readonly Made[],
  { sounds, problem }: Pick<SoundItem, 'sounds' | 'problem'>,
): SoundState {
  const [latest] = made;
  const used = made.find(({ usable }) => usable);
  if (latest?.pending) return latest.pending;
  if (latest?.status === 'succeeded' && latest.heard === 'checking') return 'checking';
  if (used && latest !== used) return 'fallback';
  if (used) return isSoundStale(used.sounds, sounds) ? 'stale' : 'done';
  if (problem) return 'blocked';
  if (!latest) return 'none';
  return latest.heard === 'talking' || latest.heard === 'silent' ? latest.heard : 'failed';
}
/** 交上去了还没有结果的现在怎么样。状态不明、没有下载成的也要先处理，不能再做一条。 */
export function pendingOf(
  row: Pick<Selectable<Database['jobs']>, 'status' | 'attempts' | 'overdue_at' | 'problem'> &
    Pick<Selectable<Database['jobs']>, 'provider_status' | 'stall'>,
): Made['pending'] {
  if (row.status === 'unknown' || row.status === 'download_failed') return 'attention';
  if (!ACTIVE_STATUSES.includes(row.status)) return null;
  const stall = stallOf(row);
  if (stall) return stall === 'off' ? 'off' : 'stalled';
  if (row.status === 'queued' && row.problem) return 'waiting';
  return isStuck(row) ? 'attention' : 'busy';
}

/** 没有做成、在等什么、为什么没有用上。没有要另外说的为 undefined。 */
function explain(state: SoundState, latest: Made | undefined): string | undefined {
  if (!latest) return undefined;
  if (state === 'fallback') {
    if (latest.heard === 'talking') return '重做的那条里面像是有人在说话';
    if (latest.heard === 'silent') return '重做的那条没有声音';
    return latest.problem || '重做的那条没有做成';
  }
  return state === 'failed' || state === 'busy' || latest.pending ? latest.problem : undefined;
}

export type ScopeSegments = Awaited<ReturnType<typeof readScope>>['segments'];
export interface Trouble {
  problem: string;
  place: BatchPlace;
}

/** 每一段现在该看的视频，重做声音要看的那几样。键是段的编号。 */
export type SourceVideo = Awaited<ReturnType<typeof readVideos>>[number];
async function readSourceVideos(
  db: Kysely<Database>,
  contents: ReadonlyMap<string, SegmentContent>,
): Promise<Map<string, SourceVideo>> {
  const picked = await pickCandidates(db, contents);
  const videos = await readVideos(
    db,
    [...picked.values()].map(({ jobId }) => jobId),
  );
  const own = new Map(videos.map((video) => [video.id, video]));
  return new Map(
    [...picked].flatMap(([segmentId, { jobId }]) => {
      const video = own.get(jobId);
      return video ? [[segmentId, video] as const] : [];
    }),
  );
}
const readVideos = (db: Kysely<Database>, jobIds: readonly string[]) =>
  db
    .selectFrom('jobs')
    .innerJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .innerJoin('media_files as media', 'media.id', 'file.media_id')
    .select(['jobs.id', 'jobs.model', 'jobs.simulated', 'jobs.model_label'])
    .select(['media.id as media_id', 'media.duration_ms'])
    .select(sql<VideoInput['request']>`jobs.input->'request'`.as('request'))
    .where('jobs.id', '=', anyOf(jobIds))
    .execute();

/** 有台词的段，各能不能补。没有台词的不列：它拍的时候就有自己的声音。 */
async function draftFields(
  db: Kysely<Database>,
  segments: ScopeSegments,
  contents: ReadonlyMap<string, SegmentContent>,
  { videoOf, providerId }: { videoOf: ReadonlyMap<string, SourceVideo>; providerId: string | null },
): Promise<Draft[]> {
  const own = segments.flatMap((segment) => {
    const content = contents.get(segment.segmentId);
    return content?.shots.some(({ lines }) => lines.length > 0) ? [{ segment, content }] : [];
  });
  const jobIds = own.flatMap(({ segment }) => videoOf.get(segment.segmentId)?.id ?? []);
  const made = await readMade(db, 'source_job_id', jobIds);
  const respoken = await readRespokenVideos(db, jobIds);
  return own.map(({ segment, content }) => {
    const video = videoOf.get(segment.segmentId);
    const { style, aspectRatio, shots } = content.snapshot;
    const sounds = shots.map(({ english }) => english?.sound.trim() ?? '');
    const trouble = whyNotField(video, shots, sounds);
    const [first] = segment.shots;
    const source = video && {
      ...{ jobId: video.id, mediaId: video.media_id, durationMs: video.duration_ms ?? 0 },
    };
    return {
      ...{ kind: 'field', id: segment.segmentId, name: '', shots: segment.shots, sounds },
      ...{ problem: trouble?.problem ?? '', place: trouble?.place ?? null },
      made: video ? (made.get(video.id) ?? []) : [],
      isCovered: respoken.has(video?.id ?? '') || video?.request.voice !== undefined,
      job:
        source && first && !trouble
          ? {
              ...{ kind: 'sound', item: `field:${segment.segmentId}`, model: MODEL, providerId },
              ...{ estimatedCents: 0, locationId: null },
              field: { sourceJobId: source.jobId, segmentId: segment.segmentId, shot: first },
              input: {
                ...{ title: '', sounds, source, scenario: 'success' },
                request: {
                  prompt: MODEL.sound.writeField({ sounds, styleType: style.type }),
                  ...{ durationSeconds: source.durationMs / 1000, aspectRatio, imageIds: [] },
                },
              },
            }
          : null,
    };
  });
}

/** 视频是能重做声音的模型拍的，又锁着配音。 */
export const canAddField = (video: {
  model: string;
  simulated: boolean;
  request: VideoInput['request'];
}): boolean => isOfSameKind(video) && isLocked(video);
const isOfSameKind = (video: { model: string; simulated: boolean }) =>
  videoModelOf(video)?.protocol === MODEL.protocol;
const isLocked = ({ request }: { request: VideoInput['request'] }) =>
  request.locked === true && !request.silent;

/** 重做声音都要的：有拍好的视频，是这个模型拍的，锁着配音。 */
function whyNotRedo(video: SourceVideo | undefined): Trouble | null {
  const place: BatchPlace = { kind: 'shot', id: null };
  if (!video) return { problem: '还没有视频，先拍好、选用', place };
  if (video.model === IMPORTED_VIDEO.model) {
    const problem = '视频是在别处做好、导进来的，只有在 studio 里用自部署 H3 拍的能做';
    return { problem, place };
  }
  if (video.model === IMPORTED_VIDEO.model) {
    const problem = '视频是在别处做好、导进来的，只有在 studio 里用自部署 H3 拍的能做';
    return { problem, place };
  }
  if (!isOfSameKind(video)) {
    const problem = `视频是用“${video.model_label}”拍的，只有自部署 H3 拍的能做`;
    return { problem, place };
  }
  if (!isLocked(video) && !video.request.voice) {
    return { problem: '拍的时候没有用配音，分不清哪里在说话。配好音再拍一条', place };
  }
  return null;
}

function whyNotField(
  video: SourceVideo | undefined,
  shots: SegmentContent['snapshot']['shots'],
  sounds: readonly string[],
): Trouble | null {
  const trouble = whyNotRedo(video);
  if (trouble) return trouble;
  const shot: BatchPlace = { kind: 'shot', id: null };
  const missing = shots.filter((_, at) => sounds[at] === '').map(({ number }) => number);
  if (missing.length > 0) {
    const problem = `镜头 ${missing.join('、')} 没有用英文写要有什么声音，写在英文的拍摄说明里`;
    return { problem, place: shot };
  }
  const mixed = shots.filter((_, at) => !isEnglish(sounds[at] ?? '')).map(({ number }) => number);
  if (mixed.length > 0) {
    const problem = `镜头 ${mixed.join('、')} 要有的声音里有英文以外的字，会被念出来，请改成英文`;
    return { problem, place: shot };
  }
  return null;
}

/** 这几段用到的地点，各能不能做环境声。 */
async function draftBeds(
  db: Kysely<Database>,
  segments: ScopeSegments,
  contents: ReadonlyMap<string, SegmentContent>,
  providerId: string | null,
): Promise<Draft[]> {
  if (segments.length === 0) return [];
  const rows = await db
    .selectFrom('scenes')
    .innerJoin('locations', 'locations.id', 'scenes.location_id')
    .select(['scenes.id as scene_id', 'locations.id', 'locations.name', 'locations.sound'])
    .where('scenes.id', '=', anyOf([...new Set(segments.map(({ sceneId }) => sceneId))]))
    .execute();
  const placeOf = new Map(rows.map((row) => [row.scene_id, row]));
  const groups = Map.groupBy(segments, ({ sceneId }) => placeOf.get(sceneId)?.id);
  const made = await readMade(
    db,
    'location_id',
    rows.map(({ id }) => id),
  );
  return [...groups].flatMap(([id, own]): Draft[] => {
    const location = placeOf.get(own[0]?.sceneId ?? '');
    const content = own.map(({ segmentId }) => contents.get(segmentId)).find((one) => one);
    if (!id || !location || !content) return [];
    const { aspectRatio, style, location: approved } = content.snapshot;
    const sound = location.sound.trim();
    const image = approved.images.find(({ purpose }) => purpose === 'wide') ?? approved.images[0];
    const problem = !sound
      ? '没有写这个地点听得到什么，写在地点的“听得到什么”里，用英文'
      : !isEnglish(sound)
        ? '听得到什么里有英文以外的字，会被念出来，请改成英文'
        : !image
          ? '这个地点还没有定稿的图'
          : '';
    return [
      {
        ...{ kind: 'bed', id, name: location.name, sounds: [sound], problem },
        shots: own.flatMap(({ shots }) => shots),
        place: problem ? { kind: 'location', id } : null,
        made: made.get(id) ?? [],
        job:
          image && !problem
            ? {
                ...{ kind: 'sound', item: `bed:${id}`, model: MODEL, providerId },
                ...{ estimatedCents: 0, field: null, locationId: id },
                input: {
                  title: `${location.name}的环境声`,
                  ...{ sounds: [sound], source: null, scenario: 'success' },
                  request: {
                    prompt: MODEL.sound.writeBed({ sound, aspectRatio, styleType: style.type }),
                    durationSeconds: MODEL.sound.bedSeconds,
                    ...{ aspectRatio, imageIds: [image.id] },
                  },
                },
              }
            : null,
      },
    ];
  });
}
