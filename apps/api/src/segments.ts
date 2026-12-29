import type { Database } from '@green-fruit/db';
import {
  type ApprovedSnapshot,
  DEFAULT_VIDEO_MODEL_ID,
  findVideoModel,
  type LineSpeechState,
  type NameEntry,
  type Origin,
  type SegmentSnapshot,
  type VideoModel,
} from '@green-fruit/models';
import {
  estimateSpeechMs,
  type ProblemLink,
  type Reference,
  type Segment,
  type Shot,
  type VideoMode,
} from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { readConsistently } from './consistent-read.ts';
import { findShot } from './episodes.ts';
import { ApiError } from './errors.ts';
import { findReference } from './routes/settings.ts';
import { type LineTakes, readLineTakes, voiceName } from './takes.ts';

export async function findSegment(db: Kysely<Database>, id: string): Promise<Segment> {
  const segment = await db
    .selectFrom('segments')
    .select(['id', 'blocking', 'video_model as videoModel', 'version', 'save_id as saveId'])
    .where('id', '=', id)
    .executeTakeFirst();
  if (!segment) throw new ApiError(404, 'not_found', '没有这个生成段');
  return segment;
}

export interface SegmentContent {
  id: string;
  workId: string;
  /** 作品默认的生成方式。模型可能没有这种方式。 */
  videoMode: VideoMode;
  /** 会用哪个模型：单独选的，或者作品默认的。 */
  videoModel: VideoModel;
  /** 这一段单独选的，没有另选时为 null；以及作品默认的。 */
  modelChoice: { own: string | null; workDefault: string };
  /** 这一段的镜头，按顺序。 */
  shots: Shot[];
  /**
   * 现在的内容，用来和候选生成时的比较。还没有定稿的造型和地点是空的，所以 ready 为 false 时
   * 不能拿去生成。
   */
  snapshot: SegmentSnapshot;
  ready: boolean;
  location: Origin;
  looks: Map<string, Origin>;
  /** 每句台词的配音候选。 */
  takes: Map<string, LineTakes>;
  /** 每句台词现在用哪次配音，能不能用，以及角色现在选的音色。 */
  speech: Map<string, LineSpeechState>;
  problems: string[];
  /** 还缺能用的配音。和 problems 分开，因为镜头本身已经填完了。 */
  speechProblems: string[];
  notes: string[];
  links: ProblemLink[];
}

export const readSegment = (db: Kysely<Database>, segmentId: string) =>
  readConsistently(db, (snapshot) => readSegmentIn(snapshot, segmentId));

/**
 * 收集生成一段视频所依据的全部内容。造型和地点只读当前定稿，不读正在改的内容。
 * 要在 readConsistently 里调用，平常用 readSegment。
 */
export async function readSegmentIn(
  db: Kysely<Database>,
  segmentId: string,
): Promise<SegmentContent> {
  const source = await db
    .selectFrom('segments')
    .innerJoin('scenes', 'scenes.id', 'segments.scene_id')
    .innerJoin('works', 'works.id', 'segments.work_id')
    .select([
      'segments.scene_id',
      'segments.blocking',
      'segments.video_model as own_video_model',
      'works.video_model',
      'works.video_mode',
      'scenes.time',
      'scenes.location_id',
      'works.id as work_id',
      'works.aspect_ratio',
      'works.style_type',
      'works.style_description',
    ])
    .where('segments.id', '=', segmentId)
    .executeTakeFirst();
  if (!source) throw new ApiError(404, 'not_found', '没有这个生成段');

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

  const sceneShots = await db
    .selectFrom('shots')
    .select(['id', 'segment_id'])
    .where('scene_id', '=', source.scene_id)
    .orderBy('position')
    .execute();
  const indexes = sceneShots.flatMap((shot, index) => (shot.segment_id === segmentId ? index : []));
  if (indexes.some((value, index) => index > 0 && value !== (indexes[index - 1] ?? 0) + 1)) {
    problems.push('同一个生成段里的镜头必须前后相连，现在中间隔着别的镜头');
  }
  const shots = [];
  for (const index of indexes) shots.push(await findShot(db, sceneShots[index]?.id ?? ''));

  const allCharacters = await db
    .selectFrom('characters')
    .select(['id', 'name', 'voice_id', 'disabled_at'])
    .where('work_id', '=', source.work_id)
    .execute();
  const nameOf = (id: string) => allCharacters.find((one) => one.id === id)?.name ?? '';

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
    const reference = await findReference(db, 'look', lookId);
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
  const speakers = new Set(shots.flatMap((shot) => shot.lines.map((line) => line.characterId)));
  for (const characterId of speakers) {
    if (looks.has(characterId)) continue;
    if (allCharacters.find(({ id }) => id === characterId)?.disabled_at) {
      notes.push(`角色“${nameOf(characterId)}”已停用，这个镜头里仍然有它的台词`);
    }
    characters.push({ characterId, name: nameOf(characterId), look: null });
  }

  const place = await findReference(db, 'location', source.location_id);
  const location = approvedOf(place, `地点“${place.name}”`);
  const voiceOf = (id: string) => allCharacters.find((one) => one.id === id)?.voice_id ?? null;
  const lines = shots.flatMap((shot) => shot.lines);
  const takes = await readLineTakes(
    db,
    lines.map(({ id, text, characterId }) => ({ id, text, voiceId: voiceOf(characterId) })),
  );
  /** 过期又没有确认的不能用：声音和提示词里的原文会对不上。 */
  const usable = (lineId: string) => {
    const current = takes.get(lineId)?.current;
    return current && !current.expired ? current : null;
  };
  const speechProblems = shots.flatMap(({ number, lines: own }) => {
    const waiting = own.filter((line) => !usable(line.id));
    const made = waiting.filter((line) => takes.get(line.id)?.current);
    // 选用的过期了，但已经有新的：重做没有用，要换上新的。
    const remade = made.filter((line) => takes.get(line.id)?.takes.some((take) => !take.expired));
    const expired = made.length - remade.length;
    const missing = waiting.length - made.length;
    return [
      ...(missing > 0 ? [`镜头 ${number} 有 ${missing} 句台词还没有配音`] : []),
      ...(expired > 0
        ? [`镜头 ${number} 有 ${expired} 句台词的配音可能过期，请在“配音”里确认继续用，或者重做`]
        : []),
      ...(remade.length > 0
        ? [`镜头 ${number} 有 ${remade.length} 句台词已经有新的配音，请在“配音”里选用它`]
        : []),
    ];
  });
  for (const text of speechProblems) links.push({ text, kind: 'speech', id: null });

  return {
    id: segmentId,
    workId: source.work_id,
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
    takes,
    speech: new Map(
      lines.map(({ id, characterId }) => {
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
    snapshot: {
      aspectRatio: source.aspect_ratio,
      style: { type: source.style_type, description: source.style_description },
      time: source.time,
      blocking: source.blocking,
      location,
      characters,
      shots: shots.map((shot) => ({
        id: shot.id,
        number: shot.number,
        durationMs: shot.durationMs,
        size: shot.size,
        cameraMove: shot.cameraMove,
        action: shot.action,
        cameraPosition: shot.cameraPosition,
        lens: shot.lens,
        composition: shot.composition,
        eyeline: shot.eyeline,
        focus: shot.focus,
        cast: shot.cast.map((member) => member.characterId),
        lines: shot.lines.map((line) => {
          const take = usable(line.id);
          return {
            ...line,
            // 还没有能用的配音时，时长按字数估计。
            durationMs: take?.result.durationMs ?? estimateSpeechMs(line.text),
            speech: take ? { jobId: take.jobId, mediaId: take.result.mediaId } : null,
          };
        }),
      })),
      names: await readNames(db, source.work_id),
    },
  };
}

/** 作品里全部角色现在的称呼和别名，以及历次定稿时用过的旧名：镜头里可能还写着旧名。 */
async function readNames(db: Kysely<Database>, workId: string): Promise<NameEntry[]> {
  const current = await db
    .selectFrom('characters')
    .select(['id', 'name', 'aliases'])
    .where('work_id', '=', workId)
    .orderBy('id')
    .execute();
  const approved = await db
    .selectFrom('approved_references as approved')
    .innerJoin('looks', 'looks.id', 'approved.look_id')
    .select(['looks.character_id', 'approved.character_name'])
    .distinct()
    .where('approved.work_id', '=', workId)
    .orderBy('looks.character_id')
    .orderBy('approved.character_name')
    .execute();
  const old = approved.flatMap(({ character_id, character_name }) => {
    if (!character_name) return [];
    const owner = current.find(({ id }) => id === character_id);
    const isOld = owner && ![owner.name, ...owner.aliases].includes(character_name);
    return isOld ? [{ name: character_name, characterId: character_id, current: false }] : [];
  });
  const names = current.flatMap(({ id, name, aliases }) => [
    { name, characterId: id, current: true },
    ...aliases.map((alias) => ({ name: alias, characterId: id, current: true, alias: true })),
  ]);
  return [...names, ...old];
}
