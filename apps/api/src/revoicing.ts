import type { Database } from '@green-fruit/db';
import { isKeptVoice, type NewJob } from '@green-fruit/jobs';
import {
  isEnglish,
  isSoundStale,
  type SoundInput,
  scheduleLines,
  type VideoInput,
  type VoiceInput,
  type VoiceLine,
} from '@green-fruit/models';
import {
  type BatchPlace,
  completeEnglish,
  findCutOff,
  type HeardLine,
  isShortLine,
  isSoundPending,
  judgeSpeech,
  likelyPlaceOf,
  OVERLAP_MS,
  type Revoiced,
  type SoundItem,
  type SoundState,
  type SpeechVerdict,
  type TimeSpan,
  worstOf,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { anyOf } from './any-of.ts';
import { readApprovedVoices } from './reference-voices.ts';
import type { SegmentContent } from './segments.ts';
import { MODEL, pendingOf, type ScopeSegments, type SourceVideo, type Trouble } from './sounds.ts';

/*
 * 照角色的标准音把拍好的台词重说一遍，见 ADR 0031：现在各是什么样，还能做哪些，成片里用哪一条。一个视频里有几个人说
 * 话，就是几个任务，由后台接成一条（revoicings）。
 */

/** 台词怎么称呼，例如“镜头 3 第 1 句”。不写内容，能放进给 agent 的说明里。 */
async function readLineNames(
  db: Kysely<Database>,
  lineIds: readonly string[],
): Promise<(lineId: string) => string> {
  const rows =
    lineIds.length === 0
      ? []
      : await db
          .selectFrom('lines')
          .innerJoin('shots', 'shots.id', 'lines.shot_id')
          .select(['lines.id', 'shots.number'])
          .select(
            sql<number>`(
              select count(*)::int from lines as earlier
              where earlier.shot_id = lines.shot_id and earlier.position <= lines.position
            )`.as('order'),
          )
          .where('lines.id', '=', anyOf([...new Set(lineIds)]))
          .execute();
  const names = new Map(rows.map((row) => [row.id, `镜头 ${row.number} 第 ${row.order} 句`]));
  return (id) => names.get(id) ?? '有一句已经删掉的台词';
}

/** 照着谁说的。重说的写在外面，拍的时候就照标准音说的（ADR 0032）写在请求里，那个视频自己就是那个人的一条。 */
const VOICE = sql`coalesce(jobs.input -> 'voice', jobs.input #> '{request,voice}')`;
const SPEAKER = sql<string | null>`${VOICE} ->> 'speakerId'`;

type SpokenLine = TimeSpan & { lineId: string; speakerId: string };
type CutOff = { line: SpokenLine; next: SpokenLine };

/** 接好的一条，和它用的几条各自核对得怎么样。 */
interface Combined extends Revoiced {
  /** 用了哪几条，每人一条。 */
  takeIds: string[];
  /** 前一个人还没有说完，后一个人就开口的是哪几处，接起来会少半截。 */
  cutOff: CutOff[];
  /** 主人听过，选了放它。 */
  isKept: boolean;
  /** 主人选了放别的：视频自己的声音，或者录音。 */
  isReplaced: boolean;
}

/** 这几个视频接好的，新的在前。主人选定过的，程序自己做出来的别的不在里面。 */
async function readCombined(
  db: Kysely<Database>,
  videoJobIds: readonly string[],
): Promise<Map<string, Combined[]>> {
  if (videoJobIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('revoicings')
    .select(['source_job_id', 'take_ids', 'media_id', 'lines'])
    .select(isKeptVoice.as('kept'))
    .select(
      sql<boolean>`exists (
        select from final_cuts, jsonb_array_elements(final_cuts.settings -> 'voices') as choice
        where final_cuts.work_id = revoicings.work_id and choice ->> 'use' <> 'revoiced'
          and choice ->> 'jobId' = revoicings.source_job_id::text
      )`.as('replaced'),
    )
    .where('source_job_id', '=', anyOf(videoJobIds))
    .orderBy('id', 'desc')
    .execute();
  if (rows.length === 0) return new Map();
  const takes = await db
    .selectFrom('jobs')
    .innerJoin('heard_voices as heard', 'heard.job_id', 'jobs.id')
    .select(['jobs.id', 'heard.speech', SPEAKER.as('speaker_id')])
    .select(sql<string | null>`${VOICE} ->> 'referenceId'`.as('reference_id'))
    .select(sql<string | null>`${VOICE} ->> 'retryOf'`.as('retry_of'))
    .select(
      sql<number>`(
        select count(distinct line ->> 'characterId')::int
        from jsonb_array_elements(${VOICE} -> 'lines') as line
      )`.as('speakers'),
    )
    .where('jobs.id', '=', anyOf([...new Set(rows.flatMap((row) => row.take_ids))]))
    .execute();
  const takeOf = new Map(takes.map((take) => [take.id, take]));
  const approved = await readApprovedVoices(db, [
    ...new Set(takes.flatMap(({ speaker_id }) => speaker_id ?? [])),
  ]);
  const nameOf = await readLineNames(
    db,
    takes.flatMap(({ speech }) => speech?.lines.map(({ lineId }) => lineId) ?? []),
  );
  /** 和主人选定的那条比，有没有他自己又点了重做的。程序自动重做的、补着核对以前的，都不算。 */
  const isRemade = (row: { take_ids: string[] }, kept: { take_ids: string[] }) =>
    row.take_ids.some((id) => {
      const [take, before] = [
        takeOf.get(id),
        kept.take_ids.find((own) => takeOf.get(own)?.speaker_id === takeOf.get(id)?.speaker_id),
      ];
      return id > (before ?? '') && !kept.take_ids.includes(take?.retry_of ?? '');
    });
  const kept = rows.filter((row) => row.kept);
  const usable = rows.filter((row) => row.kept || kept.every((one) => isRemade(row, one)));
  const combined = usable.map((row) => {
    const own = row.take_ids.flatMap((id) => takeOf.get(id) ?? []);
    const judged = own.map(({ speech }) => judgeSpeech(speech, nameOf));
    const cutOff = findCutOff(
      row.lines.flatMap(({ lineId }) =>
        own.flatMap(({ speech, speaker_id: speakerId }) =>
          (speech?.lines ?? [])
            .filter((line) => line.lineId === lineId)
            .map(
              ({ startMs, endMs }): SpokenLine => ({
                ...{ lineId, speakerId: speakerId ?? '', startMs, endMs },
              }),
            ),
        ),
      ),
    );
    const isNative = row.take_ids.join() === row.source_job_id;
    const isOld = own.some((take) => approved.get(take.speaker_id ?? '')?.id !== take.reference_id);
    return {
      jobId: row.source_job_id,
      ...{ soundId: row.media_id, lines: row.lines, takeIds: row.take_ids, cutOff },
      ...{ isKept: row.kept, isReplaced: row.replaced },
      verdict: cutOff.length > 0 ? 'bad' : worstOf(judged.map(({ verdict }) => verdict)),
      problems: [...judged.flatMap(({ problems }) => problems), ...describeCutOff(cutOff, nameOf)],
      details: judged.flatMap(({ details }) => details),
      ...(isOld ? { isOld: true as const } : {}),
      ...(isNative ? { isNative: true as const } : {}),
      ...(row.take_ids.length < (own[0]?.speakers ?? 1) ? { isPartial: true as const } : {}),
    };
  });
  return new Map(
    [...Map.groupBy(combined, ({ jobId }) => jobId)].map(([jobId, all]) => [
      jobId,
      all.map(({ jobId: _, ...one }) => one),
    ]),
  );
}

const isUsable = ({ verdict, isKept }: Combined) => isKept || verdict === 'ok';
/**
 * 用哪一条：最新的能用的；都不能用时给最新的，由主人听过再决定。还有人没有照标准音说过的那一条，是凑齐之前先放着的，除非
 * 主人选定了它。
 */
function pickCombined(all: readonly Combined[] | undefined): Combined | undefined {
  const whole = (all ?? []).filter(({ isPartial }) => !isPartial);
  return whole.find(isUsable) ?? all?.find(({ isKept }) => isKept) ?? whole[0] ?? all?.[0];
}
/** 接起来会少半截的几句。 */
const describeCutOff = (all: readonly CutOff[], nameOf: (lineId: string) => string) =>
  all.map(({ line }) => `${nameOf(line.lineId)}还没有说完，后一个人就开口了，接起来会少半截`);

/**
 * 叠着的两句，要重说的是谁：比现在请他说的说得久的，开口比现在请他的早的。例如没有听写的模型时，是照估的时间请后一个人说
 * 的。看不出是谁的，两个都算。
 */
function isAtFault({ line, next }: CutOff, speakerId: string, asked: readonly VoiceLine[]) {
  const askedOf = ({ lineId }: SpokenLine) => asked.find((one) => one.lineId === lineId);
  const isSlow = line.endMs - (askedOf(line)?.endMs ?? line.endMs) > OVERLAP_MS;
  const isEarly = (askedOf(next)?.startMs ?? next.startMs) - next.startMs > OVERLAP_MS;
  const isUnclear = !isSlow && !isEarly;
  return (
    (speakerId === line.speakerId && (isSlow || isUnclear)) ||
    (speakerId === next.speakerId && (isEarly || isUnclear))
  );
}

/** 这几个视频各用哪一条重说的。没有的不在里面。 */
export async function readRevoiced(
  db: Kysely<Database>,
  videoJobIds: readonly string[],
): Promise<Map<string, Revoiced>> {
  return new Map(
    [...(await readCombined(db, videoJobIds))].flatMap(([jobId, all]) => {
      const own = pickCombined(all);
      if (!own) return [];
      const { isKept: _, isReplaced: __, takeIds: ___, cutOff: ____, ...revoiced } = own;
      return [[jobId, revoiced] as const];
    }),
  );
}

/** 成片里放着重说的那几个视频：里面已经有现场声，不用再补。 */
export async function readRespokenVideos(
  db: Kysely<Database>,
  videoJobIds: readonly string[],
): Promise<Set<string>> {
  const combined = await readCombined(db, videoJobIds);
  return new Set(
    [...combined].flatMap(([jobId, all]) => {
      const own = pickCombined(all);
      return own && isUsable(own) && !own.isReplaced ? jobId : [];
    }),
  );
}

/** 一个人照标准音说的一次任务。 */
interface Take {
  jobId: string;
  speakerId: string;
  status: string;
  pending: Exclude<ReturnType<typeof pendingOf>, undefined>;
  problem: string;
  /** 后台处理过了没有，声音取出来了没有。 */
  isHeard: boolean;
  hasSound: boolean;
  verdict: SpeechVerdict;
  problems: string[];
  details: string[];
  voice: VoiceInput;
  sounds: string[];
}

async function readTakes(
  db: Kysely<Database>,
  videoJobIds: readonly string[],
): Promise<Map<string, Take[]>> {
  if (videoJobIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('jobs')
    .leftJoin('heard_voices as heard', 'heard.job_id', 'jobs.id')
    .select(['jobs.id', 'jobs.status', 'jobs.problem', SPEAKER.as('speaker_id')])
    .select(sql<string>`coalesce(jobs.source_job_id, jobs.id)::text`.as('owner'))
    .select(['jobs.attempts', 'jobs.overdue_at', 'jobs.provider_status', 'jobs.stall'])
    .select(['heard.sound_id', 'heard.speech', 'heard.problem as trouble', 'heard.version'])
    .select(sql<VoiceInput>`${VOICE}`.as('voice'))
    .select(sql<string[] | null>`jobs.input -> 'sounds'`.as('sounds'))
    .select(
      sql<string[]>`array(
        select coalesce(shot #>> '{english,sound}', '')
          from jsonb_array_elements(jobs.input #> '{snapshot,shots}') as shot)`.as('filmed_sounds'),
    )
    .where('jobs.status', '<>', 'cancelled')
    .where(SPEAKER, 'is not', null)
    .where((eb) =>
      eb.or([
        eb('jobs.source_job_id', '=', anyOf(videoJobIds)),
        eb('jobs.id', '=', anyOf(videoJobIds)),
      ]),
    )
    .orderBy('jobs.created_at', 'desc')
    .orderBy('jobs.id', 'desc')
    .execute();
  const nameOf = await readLineNames(
    db,
    rows.flatMap(({ speech }) => speech?.lines.map(({ lineId }) => lineId) ?? []),
  );
  const takes = rows.map((row) => ({
    owner: row.owner,
    ...{ jobId: row.id, speakerId: row.speaker_id ?? '', status: row.status },
    ...{ voice: row.voice, sounds: row.sounds ?? row.filmed_sounds, pending: pendingOf(row) },
    problem: row.trouble || row.problem,
    isHeard: row.version !== null,
    hasSound: row.sound_id !== null,
    ...judgeSpeech(row.speech, nameOf),
  }));
  return Map.groupBy(takes, ({ owner }) => owner);
}

/** 几个人里先说最要紧的那一个。 */
const URGENT: readonly SoundState[] = [
  ...(['attention', 'stalled', 'off', 'waiting', 'busy', 'checking'] as const),
  ...(['failed', 'doubtful', 'none', 'unchecked', 'stale', 'fallback', 'done'] as const),
];
/** 做了还不能用的，再点一次就重做这个人的。没有核对的要先听，不自动重做。 */
const isToMake = (state: SoundState) =>
  state === 'none' || state === 'failed' || state === 'doubtful';

function stateOfSpeaker(takes: readonly Take[], isStale: (take: Take) => boolean): SoundState {
  const [latest] = takes;
  if (!latest) return 'none';
  if (latest.pending) return latest.pending;
  if (latest.status === 'succeeded' && !latest.isHeard) return 'checking';
  const good = takes.find(({ hasSound, verdict }) => hasSound && verdict === 'ok');
  if (good) {
    // 重做的那一条也是照以前的标准音做的，要紧的就不是它没有做好了。
    if (isStale(latest)) return 'stale';
    return good !== latest ? 'fallback' : 'done';
  }
  if (latest.status !== 'succeeded' || !latest.hasSound) return 'failed';
  return latest.verdict === 'unchecked' ? 'unchecked' : 'doubtful';
}

type Planned = {
  item: Omit<SoundItem, 'included'>;
  /** 现在会做的，和“重做”时会做的。 */
  toMake: NewJob[];
  toRemake: NewJob[];
};

/** 有台词的段，各能不能照标准音重说，说过的怎么样。 */
export async function draftVoices(
  db: Kysely<Database>,
  segments: ScopeSegments,
  contents: ReadonlyMap<string, SegmentContent>,
  {
    videoOf,
    whyNotRedo,
    providerId,
  }: {
    videoOf: ReadonlyMap<string, SourceVideo>;
    whyNotRedo: (video: SourceVideo | undefined) => Trouble | null;
    providerId: string | null;
  },
): Promise<Planned[]> {
  const own = segments.flatMap((segment) => {
    const content = contents.get(segment.segmentId);
    return content?.shots.some(({ lines }) => lines.length > 0) ? [{ segment, content }] : [];
  });
  const videoIds = own.flatMap(({ segment }) => videoOf.get(segment.segmentId)?.id ?? []);
  const speakers = own.flatMap(({ content }) =>
    content.shots.flatMap(({ lines }) => lines.map(({ characterId }) => characterId)),
  );
  const approved = await readApprovedVoices(db, [...new Set(speakers)]);
  const takes = await readTakes(db, videoIds);
  const combined = await readCombined(db, videoIds);
  const details = await readVideoDetails(db, videoIds);
  const tones = await readTones(
    db,
    own.flatMap(({ segment }) => segment.shots.map(({ id }) => id)),
  );
  const nameOf = await readLineNames(
    db,
    own.flatMap(({ content }) => content.shots.flatMap(({ lines }) => lines.map(({ id }) => id))),
  );
  return own.map(({ segment, content }): Planned => {
    const video = videoOf.get(segment.segmentId);
    const detail = details.get(video?.id ?? '');
    const { style, aspectRatio, shots, characters } = content.snapshot;
    const sounds = shots.map(({ english }) => english?.sound.trim() ?? '');
    const lines = detail ? linesOf(detail, tones) : [];
    const trouble = whyNotRedo(video) ?? whyNotVoice({ content, detail, lines, sounds, approved });
    const speakerIds = [...new Set(lines.map(({ characterId }) => characterId))];
    const made = takes.get(video?.id ?? '') ?? [];
    const picked = pickCombined(combined.get(video?.id ?? ''));
    /** 每个人都照标准音说过的那一条。 */
    const whole = picked?.isPartial ? undefined : picked;
    const cutOff = whole?.isKept ? [] : (whole?.cutOff ?? []);
    const states = speakerIds.map((speakerId) => {
      const own = made.filter((take) => take.speakerId === speakerId);
      const state = stateOfSpeaker(own, ({ voice, sounds: then }) => {
        const toneOf = (list: readonly VoiceLine[]) =>
          list.filter((line) => line.characterId === speakerId).map(({ tone }) => tone);
        return (
          voice.referenceId !== approved.get(speakerId)?.id ||
          isSoundStale(then, sounds) ||
          isSoundStale(toneOf(voice.lines), toneOf(lines))
        );
      });
      const mine = cutOff.filter((one) => isAtFault(one, speakerId, lines));
      const [latest] = own;
      if (!latest || mine.length === 0 || !['done', 'stale', 'fallback'].includes(state)) {
        return { speakerId, state, latest };
      }
      // 自己说得都对，但是和别人叠着。
      const problems = describeCutOff(mine, nameOf);
      return { speakerId, state: 'doubtful' as const, latest: { ...latest, problems } };
    });
    const worst = URGENT.map((state) => states.find((one) => one.state === state)).find(Boolean);
    const now = shots.flatMap((shot) => shot.lines);
    /** 台词改过的不放。 */
    const isSame = (one: Combined) =>
      one.lines.length === now.length &&
      now.every(({ id, text }, at) => one.lines[at]?.lineId === id && one.lines[at].text === text);
    const isUsed = whole !== undefined && isUsable(whole) && isSame(whole);
    /** 成片里正在放的。有一句没有配音时没有别的声音能放，有问题也先放着，和 final-cut.ts 的 applyVoices 一样。 */
    const isPlaying =
      picked !== undefined &&
      isSame(picked) &&
      !picked.isReplaced &&
      (isUsable(picked) || now.some(({ id }) => !content.takes.get(id)?.current));
    /** 选定之后他自己又重做过，没有换上。程序自动重做的不用提。 */
    const isRemadeInVain = states.some(
      ({ latest }) =>
        latest &&
        !whole?.takeIds.includes(latest.jobId) &&
        !whole?.takeIds.includes(latest.voice.retryOf ?? ''),
    );
    const isBusy = worst && (isSoundPending(worst.state) || worst.state === 'checking');
    const state: SoundState = isBusy
      ? worst.state
      : trouble && !isUsed
        ? 'blocked'
        : // 合格了，但是主人选了放别的：不能说正在用。
          isUsed && whole.isReplaced
          ? 'replaced'
          : // 主人听过、选了的就算好了，几个人各自核对得怎样不再提。
            isUsed && whole.isKept
            ? isRemadeInVain
              ? 'fallback'
              : whole.isOld
                ? 'stale'
                : 'done'
            : (worst?.state ?? 'none');
    const [first] = segment.shots;
    const jobOf = (speakerId: string): NewJob | null => {
      const reference = approved.get(speakerId);
      if (!video || !first || !reference || trouble) return null;
      const name = characters.find(({ characterId }) => characterId === speakerId)?.name ?? '';
      const voice: VoiceInput = {
        ...{ speakerId, referenceId: reference.id, mediaId: reference.mediaId, lines },
      };
      const input: SoundInput = {
        ...{ title: `照${name}的声音重说`, sounds, scenario: 'success' },
        source: {
          ...{ jobId: video.id, mediaId: video.media_id, durationMs: video.duration_ms ?? 0 },
          frameAtMs: frameAt(lines, speakerId),
        },
        voice,
        request: {
          prompt: MODEL.sound.writeVoice({
            ...{ sounds, speakerId, lines, aspectRatio, styleType: style.type },
          }),
          durationSeconds: (video.duration_ms ?? 0) / 1000,
          ...{ aspectRatio, imageIds: [] },
        },
      };
      return {
        kind: 'sound',
        item: `voice:${segment.segmentId}:${speakerId}`,
        ...{ model: MODEL, providerId, estimatedCents: 0, locationId: null, input },
        field: {
          ...{ sourceJobId: video.id, segmentId: segment.segmentId, shot: first, speakerId },
        },
      };
    };
    const jobsOf = (ids: readonly string[]) => ids.flatMap((id) => jobOf(id) ?? []);
    const about = isUsed && state !== 'fallback' ? undefined : (worst?.latest ?? undefined);
    return {
      item: {
        ...{ kind: 'voice', id: segment.segmentId, name: '', shots: segment.shots, sounds, state },
        problem: trouble?.problem ?? explain(state, about),
        ...(about && about.details.length > 0 ? { details: about.details } : {}),
        place: trouble?.place ?? null,
        jobId: (worst?.latest ?? made[0])?.jobId ?? null,
        mediaId: isPlaying ? picked.soundId : null,
        ...(isPlaying ? { isPlaying: true as const } : {}),
        ...(picked?.isNative ? { isNative: true as const } : {}),
        ...(picked?.isPartial ? { isPartial: true as const } : {}),
      },
      // 主人听过、留下的，不自动重做。
      toMake: jobsOf(
        (isUsed && whole.isKept ? [] : states)
          .filter((one) => isToMake(one.state))
          .map(({ speakerId }) => speakerId),
      ),
      toRemake: jobsOf(speakerIds),
    };
  });
}

/** 哪里不对、在等什么、为什么没有做成。没有要说的是空的。 */
function explain(state: SoundState, take: Take | undefined): string {
  if (!take) return '';
  if (state === 'doubtful' || (state === 'fallback' && take.problems.length > 0)) {
    return `${state === 'fallback' ? '重做的那条' : ''}${take.problems.join('；')}`;
  }
  if (state === 'fallback') return take.problem || '重做的那条没有核对，或者没有做成';
  if (state === 'unchecked') {
    return take.problems.join('；') || take.problem || '这台电脑上还没有听写用的模型，所以没有核对';
  }
  return state === 'failed' || take.pending ? take.problem : '';
}

/** 开口之后这么久，嘴正在动。 */
const FRAME_AFTER_MS = 500;
/** 取这个人正在说话的一刻：先看出现在画面里的那几句。 */
function frameAt(lines: readonly VoiceLine[], speakerId: string): number {
  const own = lines.filter(({ characterId }) => characterId === speakerId);
  const line = own.find(({ offscreen }) => !offscreen) ?? own[0];
  if (!line) return 0;
  return Math.round(Math.min(line.startMs + FRAME_AFTER_MS, (line.startMs + line.endMs) / 2));
}

/** 拍的时候的镜头和台词，和每一句实际几时说。 */
interface VideoDetail {
  durationMs: number;
  shots: VideoInput['snapshot']['shots'];
  heard: HeardLine[] | null;
  /** 拍的时候就照标准音说的，听写出来的时间，每个人的都在里面。照配音拍的是空的。 */
  spoken: (TimeSpan & { lineId: string })[];
}
async function readVideoDetails(
  db: Kysely<Database>,
  jobIds: readonly string[],
): Promise<Map<string, VideoDetail>> {
  if (jobIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('jobs')
    .innerJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .innerJoin('media_files as media', 'media.id', 'file.media_id')
    .leftJoin('heard_voices as heard', 'heard.job_id', 'jobs.id')
    .select(['jobs.id', 'media.duration_ms', 'heard.lines', 'heard.speech'])
    .select(sql<VideoInput['snapshot']['shots']>`jobs.input #> '{snapshot,shots}'`.as('shots'))
    .where('jobs.id', '=', anyOf(jobIds))
    .execute();
  return new Map(
    rows.map((row) => [
      row.id,
      {
        ...{ durationMs: row.duration_ms ?? 0, shots: row.shots, heard: row.lines },
        spoken: [...(row.speech?.lines ?? []), ...(row.speech?.others ?? [])],
      },
    ]),
  );
}

/** 每句台词写的英文语气。 */
async function readTones(
  db: Kysely<Database>,
  shotIds: readonly string[],
): Promise<Map<string, string>> {
  const rows = await db
    .selectFrom('shots')
    .select('english')
    .where('id', '=', anyOf(shotIds))
    .where('english', 'is not', null)
    .execute();
  return new Map(
    rows.flatMap(({ english }) =>
      (completeEnglish(english)?.tones ?? []).map(({ lineId, tone }) => [lineId, tone] as const),
    ),
  );
}

/** 视频里的台词，照原来那条里开口和说完的时候。没有认出来的照排好的时间：锁着配音拍的不会推迟。 */
function linesOf(
  { shots, heard, spoken, durationMs }: VideoDetail,
  tones: ReadonlyMap<string, string>,
): VoiceLine[] {
  const places = new Map([
    ...(heard ?? []).map((line) => [line.lineId, likelyPlaceOf(line)] as const),
    ...spoken.map(({ lineId, startMs, endMs }) => [lineId, { startMs, endMs }] as const),
  ]);
  let lastEndMs = 0;
  const said = scheduleLines(shots).flatMap(({ lines, endMs: shotEndMs }) =>
    lines.map((line) => ({ ...line, ...(places.get(line.id) ?? {}), shotEndMs })),
  );
  return said.map(({ id, characterId, text, offscreen, startMs, endMs, shotEndMs }, index) => {
    const from = Math.max(lastEndMs, Math.round(startMs));
    // 吼一两个字，配音常常只有 0.3 秒，画面里的嘴张得久得多，所以往后放宽，不碰到下一句和下一个镜头。
    const roomMs = Math.min(shotEndMs, durationMs, said[index + 1]?.startMs ?? Infinity) - 200;
    // 只是按字数估的：前一句说得慢，把这一句推迟了，长短还照原来的。
    const least = spoken.length > 0 ? from + endMs - startMs : endMs;
    const until = isShortLine(text) ? Math.max(least, Math.min(from + SHOUT_MS, roomMs)) : least;
    lastEndMs = Math.min(durationMs, Math.max(from, Math.round(until)));
    return {
      ...{ lineId: id, characterId, text, offscreen, tone: tones.get(id)?.trim() ?? '' },
      ...{ startMs: from, endMs: lastEndMs },
    };
  });
}
/** 只有一两个字的，请它最多说这么久。 */
const SHOUT_MS = 1500;

function whyNotVoice({
  content,
  detail,
  lines,
  sounds,
  approved,
}: {
  content: SegmentContent;
  detail: VideoDetail | undefined;
  lines: readonly VoiceLine[];
  sounds: readonly string[];
  approved: ReadonlyMap<string, unknown>;
}): Trouble | null {
  const shot: BatchPlace = { kind: 'shot', id: null };
  const { shots } = content.snapshot;
  const now = shots.flatMap((one) => one.lines);
  const isSame =
    detail !== undefined &&
    now.length === lines.length &&
    now.every(
      ({ id, text, characterId }, at) =>
        lines[at]?.lineId === id &&
        lines[at].text === text &&
        lines[at].characterId === characterId,
    );
  if (!isSame) {
    return { problem: '台词在拍好之后改过，和嘴形对不上，要先重新拍', place: shot };
  }
  if (lines.some(({ startMs, endMs }) => endMs <= startMs)) {
    return { problem: '有一句台词没有在视频里说完，要先重新拍', place: shot };
  }
  for (const { number, lines: own } of shots) {
    for (const [at, { characterId }] of own.entries()) {
      if (approved.has(characterId)) continue;
      const problem = `镜头 ${number} 第 ${at + 1} 句说话的人还没有定稿的标准音，在设定页“角色的声音”里做一段、听过定稿`;
      return { problem, place: { kind: 'voice', id: content.workId } };
    }
  }
  const mixed = shots.filter(
    (one, at) =>
      !isEnglish(sounds[at] ?? '') ||
      lines.some(
        ({ lineId, tone }) => !isEnglish(tone) && one.lines.some(({ id }) => id === lineId),
      ),
  );
  if (mixed.length === 0) return null;
  const numbers = mixed.map(({ number }) => number).join('、');
  const problem = `镜头 ${numbers} 要有的声音或者语气里有英文以外的字，会被念出来，请改成英文`;
  return { problem, place: shot };
}
