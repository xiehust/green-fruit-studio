import type { Database } from '@green-fruit/db';
import { type ImportedFile, type VideoInput, videoModelOf } from '@green-fruit/models';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  type Ambience,
  ambienceOf,
  applyFinal,
  cutOf,
  DEFAULT_FRAME_RATE,
  type EpisodeTimeline,
  EXTRA_SOUND_MS,
  episodeLabel,
  estimateSpeechMs,
  followSong,
  frameRateOf,
  type HeardLine,
  isSong,
  layOutLines,
  layOutShots,
  likelyPlaceOf,
  musicOf,
  playsVideo,
  type Revoiced,
  type ShotTiming,
  sceneLabel,
  type TimelineLine,
  type TimelinePicture,
  type TimelineVoice,
  type TimeSpan,
  timelineStateOf,
  voiceOf,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { anyOf } from './any-of.ts';
import { readConsistently } from './consistent-read.ts';
import { ApiError } from './errors.ts';
import { readFinalCut, readMusics } from './final-cuts.ts';
import { readEpisodeProgressIn } from './progress.ts';
import { readRevoiced } from './revoicing.ts';
import { readSegments, type SegmentContent } from './segments.ts';
import { readFilmedSpans, readSong, readSpans } from './song-cut.ts';
import { canAddField, readBeds, readFieldSounds } from './sounds.ts';
import { pickCandidates } from './stages.ts';

/** 整集预演要的全部内容：每个镜头用什么画面，每句台词的声音和时间，照成片里裁过的、选过声音的来。查询次数不随镜头增加。 */
export const readEpisodeTimeline = (
  db: Kysely<Database>,
  runtime: ModelRuntime,
  episodeId: string,
) => readConsistently(db, (snapshot) => readPreviewIn(snapshot, runtime, episodeId));

/** 要在 readConsistently 里调用，平常用 readEpisodeTimeline。 */
export async function readPreviewIn(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  episodeId: string,
): Promise<EpisodeTimeline> {
  const timeline = await readTimelineIn(db, runtime, episodeId);
  const cut = await readFinalCut(db, episodeId);
  const applied = applyFinal(timeline, cut);
  if (!isSong(cut.music)) return applied;
  const song = musicOf(applied, cut.music, await readMusics(db, applied.workId));
  return song ? { ...applied, song } : applied;
}

/** 没有裁过的，声音也还没有照主人选的换。 */
export async function readTimelineIn(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  episodeId: string,
): Promise<EpisodeTimeline> {
  const episode = await db
    .selectFrom('episodes')
    .innerJoin('works', 'works.id', 'episodes.work_id')
    .select(['episodes.id', 'episodes.title', 'works.id as work_id', 'works.aspect_ratio'])
    .select('works.work_kind as kind')
    .select(
      sql<number>`(
        select count(*)::int from episodes as earlier
        where earlier.work_id = episodes.work_id and earlier.position <= episodes.position
      )`.as('order'),
    )
    .where('episodes.id', '=', episodeId)
    .executeTakeFirst();
  if (!episode) throw new ApiError(404, 'not_found', '没有这一集');
  const scenes = await db
    .selectFrom('scenes')
    .innerJoin('locations', 'locations.id', 'scenes.location_id')
    .select(['scenes.id', 'scenes.time', 'locations.name as location', 'scenes.location_id'])
    .where('scenes.episode_id', '=', episodeId)
    .orderBy('scenes.position')
    .execute();
  const rows = await db
    .selectFrom('shots')
    .innerJoin('scenes', 'scenes.id', 'shots.scene_id')
    .select(['shots.id', 'shots.scene_id', 'shots.segment_id'])
    .where('scenes.episode_id', '=', episodeId)
    .orderBy('scenes.position')
    .orderBy('shots.position')
    .execute();

  const contents = await readSegments(db, [...new Set(rows.map((row) => row.segment_id))]);
  const videos = await readVideos(db, contents);
  const progress = await readEpisodeProgressIn(db, runtime, episodeId, contents);
  const progressOf = new Map(progress.shots.map((one) => [one.shotId, one]));

  const shots = rows.flatMap((row) => {
    const content = contents.get(row.segment_id);
    const shot = content?.shots.find(({ id }) => id === row.id);
    if (!content || !shot) return [];
    const lines = shot.lines.map((line) => ({
      line,
      take: content.takes.get(line.id)?.current ?? null,
    }));
    return [{ row, content, shot, lines }];
  });
  // 声音用哪里的，要看整段：合成一段的几个镜头用的是同一个视频。
  const voices = new Map(
    [...contents].map(([segmentId, content]) => [
      segmentId,
      voiceOf(
        // 照标准音说的不和配音比，怎么放由 revoiced 决定。
        videos.get(segmentId)?.isNative ? null : (videos.get(segmentId) ?? null),
        content.shots.map(({ id, durationMs, lines }) => ({
          id,
          durationMs,
          // 画外的唱词不在视频里，不和它比。
          lines: lines
            .filter(({ id: lineId }) => !content.sungOffscreen.has(lineId))
            .map((line) => ({
              id: line.id,
              mediaId: content.takes.get(line.id)?.current?.result.mediaId ?? null,
              offscreen: line.offscreen,
            })),
        })),
      ),
    ]),
  );
  const places = placesOf(contents, videos);
  const beds = await readBeds(
    db,
    scenes.map((scene) => scene.location_id),
  );
  const bedded = new Set(
    scenes
      .filter((scene) => beds.some(({ locationId }) => locationId === scene.location_id))
      .map(({ id }) => id),
  );
  const timings = layOutShots(
    shots.map(({ row, content, shot, lines }) => ({
      durationMs: shot.durationMs,
      // 有画外唱词的，句数和视频里的不一样，以后由 layOutSung 重新排。
      spoken: lines.some(({ line }) => content.sungOffscreen.has(line.id))
        ? undefined
        : voices.get(row.segment_id)?.spoken.get(shot.id),
      lines: lines.map(({ line, take }) => ({
        durationMs: take?.result.durationMs ?? estimateSpeechMs(line.text),
        pauseMs: line.pauseMs,
      })),
    })),
  );
  const timeline = shots.map(({ row, content, shot, lines }, index) => {
    const { lines: spans, ...timing } = timings[index] as ShotTiming;
    const own = progressOf.get(shot.id);
    const voice = voices.get(row.segment_id)?.voice ?? 'files';
    const nameOf = (id: string) =>
      content.snapshot.characters.find(({ characterId }) => characterId === id)?.name ??
      // 只在画外唱的，不在拍的内容里。
      content.snapshot.names.find((one) => one.characterId === id && one.current && !one.alias)
        ?.name ??
      '';
    return {
      shotId: shot.id,
      number: shot.number,
      sceneId: row.scene_id,
      size: shot.size,
      action: shot.action,
      ...timing,
      picture: pictureOf(
        shot.id,
        timing.endMs - timing.startMs,
        videos.get(row.segment_id),
        playsVideo(voice),
        content,
      ),
      voice,
      hasExtraSound: hasExtra(voice, videos.get(row.segment_id)),
      ...(bedded.has(row.scene_id) ? { hasBed: true as const } : {}),
      lines: lines.map(
        ({ line, take }, at): TimelineLine => ({
          lineId: line.id,
          character: nameOf(line.characterId),
          text: line.text,
          startMs: spans[at]?.startMs ?? timing.startMs,
          endMs: spans[at]?.endMs ?? timing.startMs,
          speech: take && {
            jobId: take.jobId,
            mediaId: take.result.mediaId,
            simulated: take.simulated,
            uploaded: take.uploaded,
            expired: take.expired,
          },
          recordedMs: take?.result.durationMs ?? estimateSpeechMs(line.text),
          pauseMs: line.pauseMs,
          inVideo: places.get(line.id) ?? null,
        }),
      ),
      state: own ? timelineStateOf(own) : ('none' as const),
      active: own?.active ?? null,
    };
  });
  const frameRates = new Map([...videos.values()].map((one) => [one.jobId, one.frameRate]));
  const frameRate = frameRateOf(
    timeline.flatMap(({ picture, startMs, endMs }) =>
      picture.kind === 'video'
        ? [{ frameRate: frameRates.get(picture.jobId) ?? 0, lengthMs: endMs - startMs }]
        : [],
    ),
  );
  const whole: EpisodeTimeline = {
    ...(frameRate === DEFAULT_FRAME_RATE ? {} : { frameRate }),
    episodeId: episode.id,
    workId: episode.work_id,
    label: episodeLabel(episode.order, episode.title, episode.kind),
    aspectRatio: episode.aspect_ratio,
    durationMs: timeline.at(-1)?.endMs ?? 0,
    ...(beds.length > 0 ? { beds } : {}),
    scenes: scenes.flatMap(({ id, time, location, location_id }, index) => {
      const own = timeline.filter((shot) => shot.sceneId === id);
      const [first, last] = [own[0], own.at(-1)];
      if (!first || !last) return [];
      return [
        {
          sceneId: id,
          label: sceneLabel(index + 1, location, time),
          location,
          locationId: location_id,
          startMs: first.startMs,
          endMs: last.endMs,
        },
      ];
    }),
    shots: timeline,
  };
  if (episode.kind !== 'mv') return whole;
  const { music } = await readFinalCut(db, episodeId);
  return followSong(whole, {
    spans: await readSpans(db, { episodeId }),
    filmed: await readFilmedSpans(
      db,
      [...videos.values()].map(({ jobId }) => jobId),
    ),
    timing: (await readSong(db, episode.work_id, music))?.timing ?? null,
  });
}

/** 一段现在该看的视频。shots 是生成时的镜头和时长，由它知道每个镜头在哪一截。 */
interface SegmentVideo {
  jobId: string;
  mediaId: string;
  selected: boolean;
  simulated: boolean;
  expired: boolean;
  durationMs: number;
  shots: { id: string; durationMs: number }[];
  /** 台词在里面实际几时说。后台还没有比过时为 null。 */
  heard: HeardLine[] | null;
  problem: string;
  extraMs: number;
  /** 单独取出来的声音。 */
  soundId: string | null;
  /** 整段没有台词时，它自己的声音怎么样。 */
  ambience: Ambience | null;
  /** 补的现场声。没有补过的为空。 */
  field: { fieldId?: string; fieldTalks?: true };
  canAddField: boolean;
  /** 拍的时候就照标准音说，不用配音。 */
  isNative: boolean;
  /** 从开场图开始拍的，见 ADR 0035。 */
  isOpened: boolean;
  /** 照角色的标准音重说的。没有的为 undefined。 */
  revoiced: Revoiced | undefined;
  /** 每秒几帧。 */
  frameRate: number;
  /** 在别处做好、导进来的。 */
  isUploaded: boolean;
}

async function readVideos(
  db: Kysely<Database>,
  contents: ReadonlyMap<string, SegmentContent>,
): Promise<Map<string, SegmentVideo>> {
  const picked = await pickCandidates(db, contents);
  const rows = await db
    .selectFrom('jobs')
    .innerJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .innerJoin('media_files as media', 'media.id', 'file.media_id')
    .leftJoin('heard_voices as heard', 'heard.job_id', 'jobs.id')
    .select([
      'jobs.id',
      'jobs.simulated',
      'media.duration_ms',
      'heard.lines',
      'heard.sound_id',
      'heard.problem',
      'heard.extra_ms',
      'heard.talk_ms',
      'heard.is_silent',
    ])
    // 快照里还有提示词用的全部文字，这里只要镜头的编号、时长和要有的声音。
    .select(sql<VideoInput['snapshot']['shots']>`jobs.input->'snapshot'->'shots'`.as('shots'))
    .select(['jobs.model', sql<VideoInput['request']>`jobs.input->'request'`.as('request')])
    .select(sql<ImportedFile | null>`jobs.input->'imported'`.as('imported'))
    .where('jobs.id', '=', anyOf([...picked.values()].map(({ jobId }) => jobId)))
    .execute();
  const rowOf = new Map(rows.map((row) => [row.id, row]));
  const fields = await readFieldSounds(
    db,
    rows.map(({ id }) => id),
  );
  const revoiced = await readRevoiced(
    db,
    rows.map(({ id }) => id),
  );
  return new Map(
    [...picked].flatMap(([segmentId, { jobId, mediaId, isSelected, expired }]) => {
      const row = rowOf.get(jobId);
      if (!row) return [];
      const isMute = contents.get(segmentId)?.shots.every(({ lines }) => lines.length === 0);
      const video: SegmentVideo = {
        jobId,
        mediaId,
        selected: isSelected,
        simulated: row.simulated,
        expired,
        durationMs: row.duration_ms ?? 0,
        shots: row.shots.map(({ id, durationMs }) => ({ id, durationMs })),
        heard: row.lines,
        problem: row.problem ?? '',
        extraMs: row.extra_ms ?? 0,
        // 静音的和没有声音一样，不能拿来放。
        soundId: row.is_silent ? null : row.sound_id,
        canAddField: canAddField(row),
        isNative: row.request.voice !== undefined,
        isOpened: row.request.openingId !== undefined,
        field: fields.get(jobId) ?? {},
        revoiced: revoiced.get(jobId),
        frameRate:
          row.imported?.frameRate ?? videoModelOf(row)?.frameRate ?? DEFAULT_VIDEO_FRAME_RATE,
        isUploaded: row.imported !== null,
        ambience:
          !isMute || row.simulated
            ? null
            : ambienceOf(
                row.lines && {
                  hasSound: row.sound_id !== null,
                  isSilent: row.is_silent === true,
                  talkMs: row.talk_ms,
                  problem: row.problem ?? '',
                },
                row.shots.map(({ english }) => english?.sound ?? ''),
              ),
      };
      return [[segmentId, video] as const];
    }),
  );
}

/** 模型已经去掉了的旧视频，当作是这么多。 */
const DEFAULT_VIDEO_FRAME_RATE = 24;

/** 放视频自己的声音时，里面有没有台词以外的声音。照着重新说的，多出来的一小截没有算进台词，但会听到。 */
const hasExtra = (voice: TimelineVoice, video: SegmentVideo | undefined): boolean =>
  voice === 'video'
    ? (video?.extraMs ?? 0) >= EXTRA_SOUND_MS
    : voice === 'respoken' && (video?.heard ?? []).some(({ respoken }) => respoken?.extraMs);

/**
 * 每句台词在视频里大概几时说，主人自己选声音时从这里开始调。比过的用比出来的，别的照我们排的时间猜：从这个镜头在视频
 * 里的那一截开头算起。
 */
function placesOf(
  contents: ReadonlyMap<string, SegmentContent>,
  videos: ReadonlyMap<string, SegmentVideo>,
): Map<string, TimeSpan> {
  const places = new Map<string, TimeSpan>();
  for (const [segmentId, video] of videos) {
    const heard = new Map(video.heard?.map((line) => [line.lineId, likelyPlaceOf(line)]));
    for (const shot of contents.get(segmentId)?.snapshot.shots ?? []) {
      const own = cutOf(video, shot.id, Number.POSITIVE_INFINITY);
      if (!own) continue;
      const guessed = layOutLines(own.fromMs, shot.lines).lines;
      for (const [index, { id }] of shot.lines.entries()) {
        const place = heard.get(id) ?? guessed[index];
        if (place) places.set(id, place);
      }
    }
  }
  return places;
}

/** 一个镜头用什么画面：视频里它的那一截；没有就用地点的定稿；地点也没有定稿就是纯色。 */
function pictureOf(
  shotId: string,
  lengthMs: number,
  video: SegmentVideo | undefined,
  /** 放视频自己的声音，不是我们的配音。 */
  isHeard: boolean,
  { snapshot }: SegmentContent,
): TimelinePicture {
  const cut = video && cutOf(video, shotId, lengthMs);
  const whole = video && cutOf(video, shotId, Number.POSITIVE_INFINITY);
  if (cut && whole) {
    const { jobId, mediaId, selected, simulated, expired } = video;
    const { soundId: ownSoundId, ambience } = video;
    const soundId = isHeard ? ownSoundId : null;
    const source = {
      ...{ jobId, mediaId, selected, simulated, expired, soundId, ownSoundId, ambience },
      ...(video.isNative ? { isNative: true as const } : {}),
      ...(video.isOpened ? { isOpened: true as const } : {}),
      ...(video.isUploaded ? { isUploaded: true as const } : {}),
      ...(video.revoiced ? { revoiced: video.revoiced } : {}),
      ...video.field,
      ...(video.canAddField ? { canAddField: true as const } : {}),
    };
    const reach = { ownToMs: whole.toMs, videoMs: video.durationMs };
    return { kind: 'video', ...source, ...cut, ...reach };
  }
  const { images, name } = snapshot.location;
  const image = images.find(({ purpose }) => purpose === 'wide') ?? images[0];
  return image ? { kind: 'still', imageId: image.id, location: name } : { kind: 'blank' };
}
