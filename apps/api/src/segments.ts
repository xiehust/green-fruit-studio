import type { Database } from '@green-fruit/db';
import {
  type ApprovedSnapshot,
  DEFAULT_VIDEO_MODEL_ID,
  findVideoModel,
  isEnglish,
  type LineSpeechState,
  type NameEntry,
  NO_SOUND,
  type Origin,
  type PrevizSnapshot,
  pickEnglish,
  type SegmentSnapshot,
  type ShotSnapshot,
  snapshotHash,
  VIDEO_MODELS,
  type VideoModel,
} from '@green-fruit/models';
import {
  bringsPlate,
  completeEnglish,
  completeLineDelivery,
  ENGLISH_SOURCE_LABELS,
  englishSourceOf,
  estimateSpeechMs,
  filmedSecondsOf,
  isShortLine,
  type OpeningPreview,
  type OpeningSnapshot,
  type OpeningUse,
  type ProblemLink,
  type Reference,
  type Segment,
  type ShotContent,
  type ShotEnglish,
  SPEECH_PAUSE_MS,
  type Speaking,
  staleSources,
  type VideoMode,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { anyOf } from './any-of.ts';
import { readConsistently } from './consistent-read.ts';
import { ApiError } from './errors.ts';
import { readApprovedVoices } from './reference-voices.ts';
import { readReferences } from './references.ts';
import { filmedIn, readSongFiles, readSpans, type StoredSpan } from './song-cut.ts';
import { readSung } from './sung.ts';
import { type LineTakes, readLineTakes, toSpokenLine, voiceName } from './takes.ts';

export async function findSegment(db: Kysely<Database>, id: string): Promise<Segment> {
  const segment = await db
    .selectFrom('segments')
    .select([
      'id',
      'blocking',
      'video_model as videoModel',
      'speaking',
      'version',
      'save_id as saveId',
    ])
    .where('id', '=', id)
    .where('retired_shots', 'is', null)
    .executeTakeFirst();
  if (!segment) throw await whyNoSegment(db, id);
  const shots = await db
    .selectFrom('shots')
    .select(['id', 'number'])
    .where('segment_id', '=', id)
    .orderBy('position')
    .execute();
  return { ...segment, shots };
}

/** 找不到正在用的段时，说清楚是没有了，还是合成一段或拆开之后不再用了。 */
export async function whyNoSegment(db: Kysely<Database>, id: string): Promise<ApiError> {
  const retired = await db
    .selectFrom('segments')
    .select('id')
    .where('id', '=', id)
    .executeTakeFirst();
  return retired
    ? new ApiError(409, 'not_ready', RETIRED)
    : new ApiError(404, 'not_found', '没有这个生成段');
}
const RETIRED = '这几个镜头刚合成一段，或者拆开了，原来的那一段不再用。请刷新页面';

export interface SegmentShot extends ShotContent {
  id: string;
  number: number;
  english: ShotEnglish | null;
}

export interface SegmentContent {
  id: string;
  workId: string;
  /** 作品默认的生成方式。模型可能没有这种方式。 */
  videoMode: VideoMode;
  sceneId: string;
  /** 会用哪个模型：单独选的，或者作品默认的。 */
  videoModel: VideoModel;
  /** 这一段单独选的，没有另选时为 null；以及作品默认的。 */
  modelChoice: { own: string | null; workDefault: string };
  /** 这一段的镜头，按顺序。 */
  shots: SegmentShot[];
  /**
   * 现在的内容，用来和候选生成时的比较。还没有定稿的造型和地点是空的，所以 ready 为 false 时
   * 不能拿去生成。
   */
  snapshot: SegmentSnapshot;
  /** 照标准音说时用的那一份，见 SpokenPlan。没有台词的为 null。 */
  spoken: SegmentSnapshot | null;
  speaking: SpokenPlan;
  opening: OpeningPlan | null;
  ready: boolean;
  location: Origin;
  looks: Map<string, Origin>;
  /** MV 里谁在唱，不唱的和漫剧的为 null。 */
  singerId: string | null;
  /** 每句台词的配音候选。 */
  takes: Map<string, LineTakes>;
  /** 成片里写着是唱的那几句，声音在歌里，不用配音，见 ADR 0038。 */
  sung: ReadonlySet<string>;
  /** 其中画外的：画面里没有人在唱，拍的时候当作没有这几句，只出字幕，所以 snapshot 里没有它们。 */
  sungOffscreen: ReadonlySet<string>;
  /** 每句台词现在用哪次配音，能不能用，以及角色现在选的音色。 */
  speech: Map<string, LineSpeechState>;
  problems: string[];
  /** 还缺能用的配音。和 problems 分开，因为镜头本身已经填完了。 */
  speechProblems: string[];
  notes: string[];
  links: ProblemLink[];
}

/** 有台词的怎么拍，见 ADR 0032。 */
export interface SpokenPlan {
  /** 这一段另选的，和作品默认的。 */
  own: Speaking | null;
  workDefault: Speaking;
  /** 不用配音，照标准音说。 */
  isUsed: boolean;
  /**
   * 想照标准音说还差什么。和用哪个模型无关。写齐了的、没有台词的是空的。
   */
  missing: ProblemLink[];
  /** 选了照标准音说，还差东西，配音又没有配齐：两样都拍不了。从开场图开始拍的只能照标准音说，还差东西也算。 */
  isStuck: boolean;
  /** 两样都拍不了时，差什么。 */
  stuck: string[];
}

/** 选好的开场图怎么用，见 ADR 0035。 */
export type OpeningPlan = Omit<OpeningPreview, 'changes'> & {
  /** 一开始画面里的人，从左到右。 */
  people: string[];
};

/** 从开场图开始拍的那一份：不带白模，别的照原来的。 */
export function openedOf(
  { previz, names, ...rest }: SegmentSnapshot,
  { jobId, number, mediaId, people, plate, peopleCount }: OpeningPlan,
): SegmentSnapshot {
  const opening = {
    ...{ jobId, number, mediaId, people, plate: plate.isSent ? plate.mediaId : null },
    ...(plate.isOwn ? { hasOwnPlate: true as const } : {}),
    ...(peopleCount === undefined ? {} : { peopleCount }),
  };
  return { ...rest, opening, names };
}
type Filmable = Pick<SegmentContent, 'snapshot' | 'spoken' | 'speaking' | 'opening'>;
/** 这一次拍真正要用的那一份。 */
export const snapshotToFilm = ({
  snapshot,
  spoken,
  speaking,
  opening,
}: Filmable): SegmentSnapshot =>
  // 从开场图开始拍的只能照标准音说，还差东西时也照那一份去看差什么。
  opening?.isUsed
    ? openedOf(spoken ?? snapshot, opening)
    : speaking.isUsed && spoken
      ? spoken
      : snapshot;

/** 做的时候的内容和现在的是不是一模一样，不管当时是照哪一种拍的。 */
export const isSameContent = (
  { snapshot, spoken, opening }: Omit<Filmable, 'speaking'>,
  hash: string | null | undefined,
): boolean =>
  [snapshot, ...(spoken ? [spoken] : [])]
    .flatMap((one) => (opening ? [one, openedOf(one, opening)] : [one]))
    .some((one) => snapshotHash(one) === hash);

type ReadOptions = Parameters<typeof readSegments>[2];
export const readSegment = (db: Kysely<Database>, segmentId: string, options?: ReadOptions) =>
  readConsistently(db, (snapshot) => readSegmentIn(snapshot, segmentId, options));

/** 要在 readConsistently 里调用，平常用 readSegment。 */
export async function readSegmentIn(
  db: Kysely<Database>,
  segmentId: string,
  options?: ReadOptions,
): Promise<SegmentContent> {
  const content = (await readSegments(db, [segmentId], options)).get(segmentId);
  if (!content) throw new ApiError(404, 'not_found', '没有这个生成段');
  return content;
}

/**
 * 收集生成每段视频所依据的全部内容。造型和地点只读当前定稿，不读正在改的内容。
 *
 * 不管几段，查询的次数都一样，所以一集、几十部作品都一次读完，不要一段一段地读。
 * 已经不在的段不返回。要在 readConsistently 里调用，几次查询才对得上。
 */
export async function readSegments(
  db: Kysely<Database>,
  segmentIds: readonly string[],
  {
    videoModel,
    withoutOpenings = false,
  }: {
    /** 这一次统一用的模型，不管各段选的是什么。只影响算出来的结果，不会改掉各段的选择。 */
    videoModel?: string | null | undefined;
    /** 这一次不用开场图，选过的也照老办法拍。一样不改掉主人选的。 */
    withoutOpenings?: boolean | undefined;
  } = {},
): Promise<Map<string, SegmentContent>> {
  const loaded = await loadSegments(db, segmentIds);
  if (!loaded) return new Map();
  const { sources, assemble } = loaded;
  return new Map(
    sources.map((source) => {
      const model = videoModel ? { own_video_model: videoModel } : {};
      const isOwn = (shot: { segment_id: string }) => shot.segment_id === source.id;
      return [source.id, assemble({ ...source, ...model, withoutOpenings }, isOwn)];
    }),
  );
}

/** 假如换一种分法，每一段会是什么样子。shotIds 都要是 segmentIds 里的镜头，在同一场。 */
export async function readRegrouped(
  db: Kysely<Database>,
  segmentIds: readonly string[],
  groups: readonly { shotIds: readonly string[]; blocking: string; videoModel: string | null }[],
): Promise<SegmentContent[]> {
  const loaded = await loadSegments(db, segmentIds);
  const [source] = loaded?.sources ?? [];
  if (!loaded || !source) return [];
  return groups.map(({ shotIds, blocking, videoModel }) =>
    loaded.assemble({ ...source, id: '', blocking, own_video_model: videoModel }, ({ id }) =>
      shotIds.includes(id),
    ),
  );
}

export interface Joining {
  key: string;
  segmentId: string;
  shotId: string;
  member: { characterId: string; lookId: string };
}
/** 假如镜头里多一个人出场，那一段会是什么样子。每一处单独看，互不影响。 */
export async function readJoining(
  db: Kysely<Database>,
  joining: readonly Joining[],
): Promise<Map<string, SegmentContent>> {
  if (joining.length === 0) return new Map();
  const loaded = await loadSegments(
    db,
    [...new Set(joining.map((one) => one.segmentId))],
    joining.map(({ member }) => member.lookId),
  );
  return new Map(
    joining.flatMap((one) => {
      const source = loaded?.sources.find(({ id }) => id === one.segmentId);
      if (!loaded || !source) return [];
      const isOwn = (shot: { segment_id: string }) => shot.segment_id === one.segmentId;
      return [[one.key, loaded.assemble(source, isOwn, one)] as const];
    }),
  );
}

/** 读出这几段用到的全部内容，和把一组镜头拼成一段的办法。lookIds 是另外还要用的造型。 */
async function loadSegments(
  db: Kysely<Database>,
  segmentIds: readonly string[],
  lookIds: readonly string[] = [],
) {
  const sources = await db
    .selectFrom('segments')
    .innerJoin('scenes', 'scenes.id', 'segments.scene_id')
    .innerJoin('works', 'works.id', 'segments.work_id')
    .select([
      'segments.id',
      'segments.scene_id',
      'segments.blocking',
      'segments.video_model as own_video_model',
      'segments.speaking as own_speaking',
      'works.speaking',
      'works.video_model',
      'works.video_mode',
      'scenes.time',
      'scenes.location_id',
      'works.id as work_id',
      'works.aspect_ratio',
      'works.style_type',
      'works.style_description',
    ])
    .where('segments.id', '=', anyOf(segmentIds))
    .execute();
  if (sources.length === 0) return null;
  const unique = (ids: string[]) => [...new Set(ids)];
  const workIds = unique(sources.map((source) => source.work_id));

  const sceneShots = await db
    .selectFrom('shots')
    .select(['id', 'scene_id', 'segment_id', 'number', 'duration_ms', 'size', 'camera_move'])
    .select(['action', 'camera_position', 'lens', 'composition', 'eyeline', 'focus', 'english'])
    .select(['from_opening', 'opening_plate'])
    .where('scene_id', '=', anyOf(unique(sources.map((source) => source.scene_id))))
    .orderBy('position')
    .execute();
  const wanted = new Set(sources.map((source) => source.id));
  const shotIds = sceneShots.flatMap((shot) => (wanted.has(shot.segment_id) ? shot.id : []));
  const cast = await db
    .selectFrom('shot_cast')
    .select(['shot_id', 'character_id as characterId', 'look_id as lookId'])
    .where('shot_id', '=', anyOf(shotIds))
    .orderBy('position')
    .execute();
  const lines = await db
    .selectFrom('lines')
    .select(['shot_id', 'id', 'character_id as characterId', 'text', 'tone', 'offscreen'])
    .select(['pause_ms as pauseMs', 'delivery'])
    .where('shot_id', '=', anyOf(shotIds))
    .orderBy('position')
    .execute();
  const characters = await db
    .selectFrom('characters')
    .select(['id', 'work_id', 'name', 'aliases', 'voice_id', 'delivery', 'disabled_at'])
    .where('work_id', '=', anyOf(workIds))
    .orderBy('id')
    .execute();
  const characterOf = new Map(characters.map((character) => [character.id, character]));
  const looks = await readReferences(db, 'look', {
    ids: unique([...cast.map((member) => member.lookId), ...lookIds]),
  });
  const locations = await readReferences(db, 'location', {
    ids: unique(sources.map((source) => source.location_id)),
  });
  const takes = await readLineTakes(
    db,
    lines.map((line) => toSpokenLine(line, characterOf.get(line.characterId))),
  );

  const shotsOf = Map.groupBy(sceneShots, (shot) => shot.scene_id);
  const castOf = Map.groupBy(cast, (member) => member.shot_id);
  const linesOf = Map.groupBy(lines, (line) => line.shot_id);
  const toShot = (row: (typeof sceneShots)[number]): SegmentShot => ({
    id: row.id,
    number: row.number,
    durationMs: row.duration_ms,
    size: row.size,
    cameraMove: row.camera_move,
    action: row.action,
    cameraPosition: row.camera_position,
    lens: row.lens,
    composition: row.composition,
    eyeline: row.eyeline,
    focus: row.focus,
    english: completeEnglish(row.english),
    cast: (castOf.get(row.id) ?? []).map(({ characterId, lookId }) => ({ characterId, lookId })),
    lines: (linesOf.get(row.id) ?? []).map(({ shot_id, ...line }) => ({
      ...line,
      delivery: completeLineDelivery(line.delivery),
    })),
  });
  const previzes = await db
    .selectFrom('previzes')
    .select(['segment_id', 'id', 'number', 'shots', 'people', 'beats', 'track_id as trackId'])
    .where('segment_id', '=', anyOf(sources.map((source) => source.id)))
    .where('in_use', '=', true)
    .execute();
  const spans = await readSpans(db, { shotIds });
  const rows: SegmentRows = {
    openings: await readChosenOpenings(db, sceneShots, shotIds),
    previzes: new Map(
      previzes.map(({ segment_id, ...previz }) => [segment_id ?? '', previz] as const),
    ),
    characters: characterOf,
    references: new Map([...looks, ...locations].map((one) => [one.id, one])),
    takes,
    names: await readNames(db, workIds, characters),
    voices: await readApprovedVoices(db, unique(lines.map((line) => line.characterId))),
    sung: await readSung(db, shotIds),
    spans,
    songs: await readSongFiles(db, spans),
  };
  /** isOwn 决定哪些镜头属于这一段。joining 是假如再多一个人出场。 */
  const assemble = (
    source: (typeof sources)[number] & Pick<SegmentSource, 'withoutOpenings'>,
    isOwn: (shot: { id: string; segment_id: string }) => boolean,
    joining?: Joining,
  ) => {
    const around = shotsOf.get(source.scene_id) ?? [];
    const indexes = around.flatMap((shot, index) => (isOwn(shot) ? index : []));
    const isBroken = indexes.some(
      (value, index) => index > 0 && value !== (indexes[index - 1] ?? 0) + 1,
    );
    const shots = around.filter(isOwn).map(toShot);
    const joined = shots.find((shot) => shot.id === joining?.shotId);
    if (joined && joining) joined.cast.push(joining.member);
    return assembleSegment({ ...source, shots, isBroken }, rows);
  };
  return { sources, assemble };
}

/** 各段共用的内容，按编号取。 */
interface SegmentRows {
  /** 各个镜头选好的开场图。 */
  openings: ReadonlyMap<string, ChosenOpening>;
  /** 用着的白模，按段。假如换一种分法时，新的那一段还没有。 */
  previzes: ReadonlyMap<string, PrevizSnapshot>;
  characters: ReadonlyMap<string, CharacterRow>;
  references: ReadonlyMap<string, Reference>;
  takes: ReadonlyMap<string, LineTakes>;
  /** 各个角色定稿的标准音。 */
  voices: ReadonlyMap<string, { id: string; mediaId: string }>;
  /** 唱的台词。 */
  sung: ReadonlySet<string>;
  /** 照歌切的镜头，从歌里的几时到几时。漫剧的没有。 */
  spans: ReadonlyMap<string, StoredSpan>;
  /** 各支 MV 用着哪首歌的文件，按集。 */
  songs: ReadonlyMap<string, string>;
  /** 按作品。 */
  names: ReadonlyMap<string, NameEntry[]>;
}
interface CharacterRow {
  id: string;
  work_id: string;
  name: string;
  aliases: string[];
  voice_id: string | null;
  disabled_at: Date | null;
}
interface SegmentSource {
  id: string;
  scene_id: string;
  work_id: string;
  own_video_model: string | null;
  own_speaking: Speaking | null;
  speaking: Speaking;
  video_model: string;
  video_mode: VideoMode;
  blocking: string;
  time: string;
  location_id: string;
  aspect_ratio: SegmentSnapshot['aspectRatio'];
  style_type: SegmentSnapshot['style']['type'];
  style_description: string;
  shots: SegmentShot[];
  /** 段里的镜头中间隔着别的镜头。 */
  isBroken: boolean;
  /** 见 readSegments。 */
  withoutOpenings?: boolean;
}

/** 外键保证引用的东西都在，正常不会用到。 */
function mustGet<T>(rows: ReadonlyMap<string, T>, id: string): T {
  const row = rows.get(id);
  if (row === undefined) throw new Error('镜头引用的造型、地点或角色不存在');
  return row;
}

/** 把读到的拼成一段，并找出还缺什么。只计算，不查数据库。 */
function assembleSegment(source: SegmentSource, rows: SegmentRows): SegmentContent {
  const problems: string[] = [];
  let videoModel = findVideoModel(source.own_video_model ?? source.video_model);
  if (!videoModel) {
    videoModel = findVideoModel(DEFAULT_VIDEO_MODEL_ID) as VideoModel;
    problems.push('选的视频模型已经没有了，请重新选择');
  }
  const notes: string[] = [];
  const links: ProblemLink[] = [];
  /** 当前定稿。没有时记下问题，返回空的一份。 */
  const approvedOf = (reference: Reference, label: string): ApprovedSnapshot => {
    const current = reference.approved[0];
    const { id: referenceId, kind } = reference;
    const add = (list: string[], text: string) => {
      list.push(text);
      links.push({ text, kind, id: referenceId });
    };
    if (!current) {
      add(problems, `${label}还没有定稿`);
      return { approvedId: '', name: reference.name, description: '', images: [] };
    }
    if (reference.disabledAt || reference.character?.disabledAt) {
      add(notes, `${label}已停用。这个镜头仍然可以用它，用的是第 ${current.number} 版定稿`);
    }
    if (reference.status === 'changed') {
      add(
        notes,
        `${label}有改动，还没有重新定稿。这个镜头仍用第 ${current.number} 版定稿，重新定稿后才会提示可能过期`,
      );
    }
    const { id, name, description, images } = current;
    return { approvedId: id, name, description, images };
  };

  const { shots } = source;
  const sungOffscreen = new Set(
    shots.flatMap(({ lines }) =>
      lines.flatMap(({ id, offscreen }) => (offscreen && rows.sung.has(id) ? id : [])),
    ),
  );
  /** 照着拍的：画外的唱词去掉。 */
  const filmed = shots.map((shot) => ({
    ...shot,
    lines: shot.lines.filter(({ id }) => !sungOffscreen.has(id)),
  }));
  if (shots.length === 0) problems.push(RETIRED);
  if (source.isBroken) {
    problems.push('同一个生成段里的镜头必须前后相连，现在中间隔着别的镜头');
  }
  const nameOf = (id: string) => rows.characters.get(id)?.name ?? '';

  // 先出场的排在前面，只在画外说话的排在最后。
  const looks = new Map<string, string>();
  for (const { characterId, lookId } of shots.flatMap((shot) => shot.cast)) {
    const chosen = looks.get(characterId);
    if (chosen && chosen !== lookId) {
      problems.push(`${nameOf(characterId)}在同一个生成段里有两个造型，请分成两段`);
    }
    looks.set(characterId, chosen ?? lookId);
  }
  const characters: SegmentSnapshot['characters'] = [];
  const origins = new Map<string, Origin>();
  const originOf = ({ id, approved }: Reference): Origin => ({
    ownerId: id,
    number: approved[0]?.number ?? null,
  });
  for (const [characterId, lookId] of looks) {
    const reference = mustGet(rows.references, lookId);
    const approved = approvedOf(reference, `造型“${reference.characterName}·${reference.name}”`);
    origins.set(characterId, originOf(reference));
    characters.push({
      characterId,
      name: nameOf(characterId),
      look: {
        ...approved,
        appearance: reference.approved[0]?.characterAppearance ?? '',
        characterName: reference.approved[0]?.characterName ?? nameOf(characterId),
      },
    });
  }
  const speakers = new Set(filmed.flatMap((shot) => shot.lines.map((line) => line.characterId)));
  for (const characterId of speakers) {
    if (looks.has(characterId)) continue;
    if (rows.characters.get(characterId)?.disabled_at) {
      notes.push(`角色“${nameOf(characterId)}”已停用，这个镜头里仍然有它的台词`);
    }
    characters.push({ characterId, name: nameOf(characterId), look: null });
  }

  const previz = rows.previzes.get(source.id);
  const place = mustGet(rows.references, source.location_id);
  const location = approvedOf(place, `地点“${place.name}”`);
  const voiceOf = (id: string) => rows.characters.get(id)?.voice_id ?? null;
  const everyLine = shots.flatMap((shot) => shot.lines);
  const lines = filmed.flatMap((shot) => shot.lines);
  const takes = new Map(
    everyLine.flatMap(({ id }) => {
      const found = rows.takes.get(id);
      return found ? [[id, found]] : [];
    }),
  );
  /** 过期又没有确认的不能用：声音和提示词里的原文会对不上。 */
  const usable = (lineId: string) => {
    const current = takes.get(lineId)?.current;
    return current && !current.expired ? current : null;
  };
  // 画面里的人在唱的，要对着歌的口型拍，studio 里还拍不了，也不能照没有配音的去拍，白花钱。
  for (const { number, lines: own } of filmed) {
    const count = own.filter(({ id }) => rows.sung.has(id)).length;
    if (count > 0) {
      problems.push(
        `镜头 ${number} 有 ${count} 句是画面里的人在唱，studio 里还不能照着歌拍。请在别处拍好，再导入视频；画面里没有人在唱的，把这句改成画外音就能生成`,
      );
    }
  }
  // MV 的一段只有一个镜头。
  const span = rows.spans.get(shots[0]?.id ?? '');
  if (span?.singerId) {
    problems.push(
      `镜头 ${shots[0]?.number} 里${nameOf(span.singerId)}在唱，studio 里还不能照着歌声拍。请在别处拍好再导入，或者在“照歌切”里改成不唱`,
    );
  }
  const { minSeconds, maxSeconds } = videoModel.capabilities;
  const wantedSeconds = span && filmedSecondsOf(span, { min: minSeconds });
  if (wantedSeconds && wantedSeconds > maxSeconds && !span.singerId) {
    problems.push(
      `镜头 ${shots[0]?.number} 要拍 ${wantedSeconds} 秒，${videoModel.label} 一次最多拍 ${maxSeconds} 秒。请在“照歌切”里切短`,
    );
  }
  const speechProblems = filmed.flatMap(({ id, number, lines: own }) => {
    const waiting = own.filter((line) => !usable(line.id) && !rows.sung.has(line.id));
    const made = waiting.filter((line) => takes.get(line.id)?.current);
    // 选用的过期了，但已经有新的：重做没有用，要换上新的。
    const remade = made.filter((line) => takes.get(line.id)?.takes.some((take) => !take.expired));
    const expired = made.length - remade.length;
    const missing = waiting.length - made.length;
    const texts = [
      ...(missing > 0 ? [`镜头 ${number} 有 ${missing} 句台词还没有配音`] : []),
      ...(expired > 0
        ? [`镜头 ${number} 有 ${expired} 句台词的配音可能过期，请在“配音”里确认继续用，或者重做`]
        : []),
      ...(remade.length > 0
        ? [`镜头 ${number} 有 ${remade.length} 句台词已经有新的配音，请在“配音”里选用它`]
        : []),
    ];
    for (const text of texts) links.push({ text, kind: 'speech', id });
    return texts;
  });

  const snapshot: SegmentSnapshot = {
    aspectRatio: source.aspect_ratio,
    style: { type: source.style_type, description: source.style_description },
    time: source.time,
    blocking: source.blocking,
    location,
    characters,
    shots: filmed.map((shot, index) => ({
      id: shot.id,
      number: shot.number,
      // 照歌切的，长短不一定是整数秒，往上凑，多出来的剪掉。
      durationMs: span ? filmedIn(span, videoModel) : shot.durationMs,
      size: shot.size,
      cameraMove: shot.cameraMove,
      action: shot.action,
      cameraPosition: shot.cameraPosition,
      lens: shot.lens,
      composition: shot.composition,
      eyeline: shot.eyeline,
      focus: shot.focus,
      ...describeEnglish(shots[index] ?? shot, source, index === 0),
      cast: shot.cast.map((member) => member.characterId),
      lines: shot.lines.map(({ pauseMs, delivery, ...line }) => {
        const take = usable(line.id);
        return {
          ...line,
          ...(pauseMs === SPEECH_PAUSE_MS ? {} : { pauseMs }),
          // 还没有能用的配音时，时长按字数估计。
          durationMs: take?.result.durationMs ?? estimateSpeechMs(line.text),
          speech: take ? { jobId: take.jobId, mediaId: take.result.mediaId } : null,
        };
      }),
    })),
    names: rows.names.get(source.work_id) ?? [],
    ...(previz ? { previz } : {}),
    ...(span
      ? {
          span: {
            ...{ startMs: span.startMs, endMs: span.endMs, leadMs: 0 },
            songId: rows.songs.get(span.episodeId) ?? '',
          },
        }
      : {}),
  };
  const spoken = lines.length > 0 ? toSpoken(snapshot, filmed, rows.voices) : null;
  const missing = spoken ? findMissing(spoken, rows.voices, source.work_id) : [];
  const opening = planOpening(source, rows.openings, videoModel);
  const wantsOwn =
    lines.length > 0 &&
    videoModel.speaks === true &&
    (source.own_speaking ?? source.speaking) === 'own';
  // 视频里只有说的那几句，成片又要把唱的排进去，声音接不上，拍了也白花钱。
  const isMixed = wantsOwn && sungOffscreen.size > 0;
  const stuck = isMixed
    ? [MIXED]
    : wantsOwn
      ? missing.length > 0 && (speechProblems.length > 0 || opening?.isUsed)
        ? missing.map(({ text }) => text)
        : []
      : opening?.isUsed && lines.length > 0
        ? [ONLY_OWN]
        : [];
  const speaking: SpokenPlan = {
    ...{ own: source.own_speaking, workDefault: source.speaking, missing },
    isUsed: wantsOwn && missing.length === 0 && !isMixed,
    isStuck: stuck.length > 0,
    stuck,
  };
  if (wantsOwn) links.push(...missing);

  return {
    id: source.id,
    workId: source.work_id,
    sceneId: source.scene_id,
    videoMode: source.video_mode,
    videoModel,
    modelChoice: { own: source.own_video_model, workDefault: source.video_model },
    shots,
    problems,
    speechProblems,
    notes,
    links,
    ready: problems.length === 0,
    location: originOf(place),
    looks: origins,
    singerId: span?.singerId ?? null,
    takes,
    sung: new Set(everyLine.flatMap(({ id }) => (rows.sung.has(id) ? id : []))),
    sungOffscreen,
    speech: new Map(
      everyLine.map(({ id, characterId }) => {
        const current = takes.get(id)?.current;
        const take = current && {
          jobId: current.jobId,
          voice: current.voice,
          durationMs: current.result.durationMs,
          usable: !current.expired,
        };
        // 现在用的是录音时，不和角色的音色比：改了台词不能说成音色也换了。
        const voice = current?.uploaded ? current.voice : voiceName(voiceOf(characterId));
        return [id, { voice, take: take ?? null }];
      }),
    ),
    snapshot,
    spoken,
    speaking,
    opening,
  };
}
const MIXED =
  '这一段又有人说话，又有画外的唱词，照标准音说的声音接不上。把唱的那句挪到没有人说话的镜头，或者改成照配音拍';
const ONLY_OWN =
  '从开场图开始拍，台词只能照标准音说，这一段选的是照配音拍。请在“台词怎么拍”里换过来，或者改成照老办法拍';

/** 一个镜头选好的那一张。 */
interface ChosenOpening
  extends Pick<OpeningPlan, 'jobId' | 'number' | 'mediaId' | 'people' | 'peopleCount'> {
  use: OpeningUse;
  drawn: OpeningSnapshot;
  /** 画的时候背景是这一场自己的空景。 */
  hasOwnPlate: boolean;
}

/** 各个镜头现在选好的开场图，和主人选的怎么用。没有选的不在里面。 */
async function readChosenOpenings(
  db: Kysely<Database>,
  shots: readonly { id: string; from_opening: boolean; opening_plate: boolean | null }[],
  shotIds: readonly string[],
): Promise<Map<string, ChosenOpening>> {
  const choices = await db
    .selectFrom('picture_choices')
    .distinctOn('shot_id')
    .select(['shot_id', 'job_id'])
    .where('shot_id', '=', anyOf(shotIds))
    .orderBy('shot_id')
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  const chosen = new Map(choices.map((row) => [row.job_id, row.shot_id]));
  // 编号按出好的先后，所以没有选的也要数。
  const made = await db
    .selectFrom('jobs')
    .innerJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .select(['jobs.id', 'jobs.opening_shot_id as shot_id', 'file.media_id'])
    .select(sql<OpeningSnapshot | null>`jobs.input -> 'opening'`.as('drawn'))
    .select(sql<number | null>`(jobs.input ->> 'peopleCount')::int`.as('people_count'))
    // 空景是任务出的图；地点的定稿图不是这样来的。
    .select(
      sql<boolean>`exists (
        select from job_files as drawn join jobs as plate on plate.id = drawn.job_id
          where drawn.media_id = (jobs.input #>> '{opening,plate,mediaId}')::uuid
            and drawn.role = 'result' and plate.image_target = 'plate'
      )`.as('has_own_plate'),
    )
    .where('jobs.opening_shot_id', '=', anyOf(choices.flatMap((row) => row.shot_id ?? [])))
    .where('jobs.status', '=', 'succeeded')
    .orderBy('jobs.created_at')
    .orderBy('jobs.id')
    .execute();
  const found = new Map<string, ChosenOpening>();
  for (const [shotId, own] of Map.groupBy(made, (row) => row.shot_id ?? '')) {
    const index = own.findIndex((row) => chosen.get(row.id) === shotId);
    const [row, shot] = [own[index], shots.find(({ id }) => id === shotId)];
    if (!row?.drawn || !shot) continue;
    found.set(shotId, {
      ...{ jobId: row.id, number: index + 1, mediaId: row.media_id, drawn: row.drawn },
      hasOwnPlate: row.has_own_plate,
      ...(row.people_count === null ? {} : { peopleCount: row.people_count }),
      people: row.drawn.people.map(({ characterId }) => characterId),
      use: { fromOpening: shot.from_opening, withPlate: shot.opening_plate },
    });
  }
  return found;
}

/** 选好的开场图能不能用、怎么用。能不能还看用哪个模型。 */
function planOpening(
  {
    shots,
    scene_id: sceneId,
    withoutOpenings,
  }: Pick<SegmentSource, 'shots' | 'scene_id' | 'withoutOpenings'>,
  openings: SegmentRows['openings'],
  videoModel: VideoModel,
): OpeningPlan | null {
  const own = shots.find(({ id }) => openings.has(id));
  const chosen = own && openings.get(own.id);
  if (!own || !chosen) return null;
  const { drawn, use, hasOwnPlate, ...rest } = chosen;
  const why = !use.fromOpening
    ? ''
    : shots.length > 1
      ? `镜头 ${own.number} 选好了开场图，可是它和别的镜头合成了一段：锁住第一帧只管得住第一个镜头。要从它开始拍，请先拆开`
      : videoModel.opensFrom
        ? ''
        : `选好了开场图，可是${videoModel.label} 不能从它开始拍${videoModel.whyNoOpenings ? `：${videoModel.whyNoOpenings}` : ''}。要从它开始，请把视频模型换成“${OPENS_FROM}”`;
  const isUsed = use.fromOpening && why === '';
  return {
    ...rest,
    ...{ sceneId, shotId: own.id, use },
    ...(withoutOpenings
      ? { isUsed: false, why: '', ...(isUsed ? { isSkipped: true as const } : {}) }
      : { isUsed, why }),
    plate: {
      mediaId: drawn.plate.mediaId,
      isSent: use.withPlate ?? bringsPlate(own.size, drawn),
      isOwn: hasOwnPlate,
    },
  };
}
/** 哪几个模型能从开场图开始拍，给人看的名称。 */
const OPENS_FROM = VIDEO_MODELS.flatMap(({ opensFrom, label }) => (opensFrom ? label : [])).join(
  '”或“',
);

/**
 * 照标准音说的那一份：配音都不看，时长按字数估，语气换成英文的那一句。带谁的标准音：话最多的那个人，一样多的先说话的。一次
 * 只能带一段，别人的拍好之后再照各自的重说。
 */
function toSpoken(
  snapshot: SegmentSnapshot,
  shots: readonly SegmentShot[],
  voices: SegmentRows['voices'],
): SegmentSnapshot {
  const tones = new Map(
    shots.flatMap(({ english }) =>
      (english?.tones ?? []).map(({ lineId, tone }) => [lineId, tone] as const),
    ),
  );
  const amounts = new Map<string, number>();
  const spoken = snapshot.shots.map((shot) => ({
    ...shot,
    lines: shot.lines.map((line) => {
      const durationMs = Math.max(
        estimateSpeechMs(line.text),
        // 吼一声，按字数算太短。
        isShortLine(line.text) ? SHOUT_MIN_MS : 0,
      );
      amounts.set(line.characterId, (amounts.get(line.characterId) ?? 0) + durationMs);
      return { ...line, durationMs, tone: tones.get(line.id)?.trim() ?? '', speech: null };
    }),
  }));
  const most = Math.max(...amounts.values());
  const [characterId = ''] = [...amounts].find(([, amount]) => amount === most) ?? [];
  const { id: referenceId = '', mediaId = '' } = voices.get(characterId) ?? {};
  return { ...snapshot, shots: spoken, voice: { characterId, referenceId, mediaId } };
}
const SHOUT_MIN_MS = 1000;

/** 照标准音说还差什么：每个说话的人都要有标准音，每个镜头都要有能用的英文，语气也只能是英文。 */
function findMissing(
  spoken: SegmentSnapshot,
  voices: SegmentRows['voices'],
  workId: string,
): ProblemLink[] {
  const { shots } = spoken;
  const [first] = shots;
  const speechless = new Map<string, string>();
  for (const { number, lines } of shots) {
    for (const [at, { characterId }] of lines.entries()) {
      if (voices.has(characterId) || speechless.has(characterId)) continue;
      const text = `镜头 ${number} 第 ${at + 1} 句说话的人还没有定稿的标准音`;
      speechless.set(characterId, text);
    }
  }
  const foreign = shots.filter(({ lines }) => lines.some(({ tone }) => !isEnglish(tone)));
  const { missing } = pickEnglish(spoken);
  return [
    ...[...speechless.values()].map((text) => ({ text, kind: 'voice' as const, id: workId })),
    // 没有写要有什么声音的也能拍，由模型自己来。
    ...missing
      .filter((text) => !text.endsWith(NO_SOUND))
      .map((text) => {
        const own = shots.find(({ number }) => text.startsWith(`镜头 ${number}`)) ?? first;
        return { text, kind: 'english' as const, id: own?.id ?? '' };
      }),
    ...foreign.map(({ id, number }) => ({
      ...{ text: `镜头 ${number} 台词的语气里有英文以外的字，会被念出来`, id },
      kind: 'english' as const,
    })),
  ];
}

/** 没有写英文的什么都不加，以前的快照和确认过的才不会变。 */
function describeEnglish(
  shot: SegmentShot,
  { time, blocking }: SegmentSource,
  isFirst: boolean,
): Pick<ShotSnapshot, 'english'> {
  // 只写了语气的也一样：它只在重说台词时用。
  if (!shot.english || (!shot.english.text && !shot.english.sound)) return {};
  const { text, sound } = shot.english;
  const stale = staleSources(shot.english, englishSourceOf(shot, { time, blocking }), { isFirst });
  return {
    english: {
      ...{ text, sound },
      ...(stale.length > 0 ? { stale: stale.map((field) => ENGLISH_SOURCE_LABELS[field]) } : {}),
    },
  };
}

/** 作品里全部角色现在的称呼和别名，以及历次定稿时用过的旧名：镜头里可能还写着旧名。 */
async function readNames(
  db: Kysely<Database>,
  workIds: string[],
  characters: CharacterRow[],
): Promise<Map<string, NameEntry[]>> {
  const approved = await db
    .selectFrom('approved_references as approved')
    .innerJoin('looks', 'looks.id', 'approved.look_id')
    .select(['approved.work_id', 'looks.character_id', 'approved.character_name'])
    .distinct()
    .where('approved.work_id', '=', anyOf(workIds))
    .orderBy('looks.character_id')
    .orderBy('approved.character_name')
    .execute();
  const currentOf = Map.groupBy(characters, (character) => character.work_id);
  const approvedOf = Map.groupBy(approved, (one) => one.work_id);
  return new Map(
    workIds.map((workId) => {
      const current = currentOf.get(workId) ?? [];
      const old = (approvedOf.get(workId) ?? []).flatMap(({ character_id, character_name }) => {
        if (!character_name) return [];
        const owner = current.find(({ id }) => id === character_id);
        const isOld = owner && ![owner.name, ...owner.aliases].includes(character_name);
        return isOld ? [{ name: character_name, characterId: character_id, current: false }] : [];
      });
      const names = current.flatMap(({ id, name, aliases }) => [
        { name, characterId: id, current: true },
        ...aliases.map((alias) => ({ name: alias, characterId: id, current: true, alias: true })),
      ]);
      return [workId, [...names, ...old]];
    }),
  );
}
