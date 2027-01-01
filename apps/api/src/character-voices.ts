import type { Database } from '@green-fruit/db';
import { findVideoModel, VIDEO_MODELS } from '@green-fruit/models';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import type { SpeakerVoice, WorkVoices } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { readApprovedVoices, readVoiceStates } from './reference-voices.ts';
import { findVoice, readAuditions } from './voices.ts';

/*
 * 一部作品里说话的人，各自的声音能不能用了。照标准音说的镜头，说话的人都要有定稿的标准音才拍得了，所以它和定稿的造型、
 * 地点一样，是设定里要做好的一件事，见 ADR 0032。设定页、顶栏、首页、画布和给 agent 的都从这里读。
 */

/** 一个说话的人。shots 是等着他的声音才能拍的镜头，不用等的不算。 */
interface Speaker {
  workId: string;
  characterId: string;
  name: string;
  voiceId: string | null;
  shots: Set<string>;
  lines: number;
}

/** 接上了能照标准音说话的机器。停用的不算。 */
async function canSpeak(db: Kysely<Database>): Promise<boolean> {
  const protocols = VIDEO_MODELS.filter(({ speaks }) => speaks).map(({ protocol }) => protocol);
  const found = await db
    .selectFrom('providers')
    .select('id')
    .where('protocol', 'in', protocols)
    .where('disabled_at', 'is', null)
    .limit(1)
    .executeTakeFirst();
  return found !== undefined;
}

/**
 * 全部有台词的人，按角色新建的先后。不写 workId 是没有归档的全部作品。
 *
 * 要等标准音的：选的是照标准音说；用的模型能这样说，或者选好了开场图，那只能换成能这样说的模型来拍。配音都配好了的，照配音
 * 也拍得了，不用等，除非正要从开场图开始。withoutOpenings 是给 agent 看的：它平常不用开场图。
 */
async function readSpeakers(
  db: Kysely<Database>,
  workId: string | null,
  withoutOpenings: boolean,
): Promise<Map<string, Speaker[]>> {
  const { rows } = await sql<{
    work_id: string;
    character_id: string;
    name: string;
    voice_id: string | null;
    shot_id: string;
    segment_id: string;
    speaking: string;
    video_model: string;
    is_dubbed: boolean;
    opens: boolean;
  }>`
    select lines.work_id, lines.character_id, characters.name, characters.voice_id,
      shots.id as shot_id, shots.segment_id,
      coalesce(segments.speaking, works.speaking) as speaking,
      coalesce(segments.video_model, works.video_model) as video_model,
      exists (
        select from jobs where jobs.line_id = lines.id and jobs.kind = 'speech'
          and jobs.status = 'succeeded' and jobs.input ->> 'text' = lines.text
      ) as is_dubbed,
      shots.from_opening and (
        select job_id from picture_choices where picture_choices.shot_id = shots.id
          order by created_at desc, id desc limit 1
      ) is not null as opens
    from lines
    join shots on shots.id = lines.shot_id
    join segments on segments.id = shots.segment_id
    join works on works.id = lines.work_id
    join characters on characters.id = lines.character_id
    where ${workId === null ? sql`works.archived_at is null` : sql`works.id = ${workId}::uuid`}
    order by characters.created_at, characters.id`.execute(db);
  const waiting = new Set(
    [...Map.groupBy(rows, (row) => row.segment_id)].flatMap(([id, own]) => {
      const [first] = own;
      if (first?.speaking !== 'own') return [];
      const isDubbed = own.every((row) => row.is_dubbed);
      const opens = !withoutOpenings && own.some((row) => row.opens);
      const speaks = findVideoModel(first.video_model)?.speaks === true;
      return (speaks ? opens || !isDubbed : opens && !isDubbed) ? [id] : [];
    }),
  );
  const speakers = new Map<string, Speaker>();
  for (const row of rows) {
    const found = speakers.get(row.character_id) ?? {
      ...{ workId: row.work_id, characterId: row.character_id, name: row.name },
      ...{ voiceId: row.voice_id, shots: new Set<string>(), lines: 0 },
    };
    speakers.set(row.character_id, found);
    found.lines += 1;
    if (waiting.has(row.segment_id)) found.shots.add(row.shot_id);
  }
  return Map.groupBy(speakers.values(), (one) => one.workId);
}

/** 还差声音的人，和等着他们的镜头有几个。 */
export interface MissingVoices {
  names: string[];
  shots: number;
}
/**
 * 每部作品里还没有定稿的标准音、又挡着镜头的人。都好了的、用不到标准音的作品不在里面。顶栏每一页都要读，所以没有接机器时
 * 只查一次。
 */
export async function readMissingVoices(
  db: Kysely<Database>,
  workId: string | null = null,
  { withoutOpenings = false }: { withoutOpenings?: boolean } = {},
): Promise<Map<string, MissingVoices>> {
  if (!(await canSpeak(db))) return new Map();
  const byWork = await readSpeakers(db, workId, withoutOpenings);
  const waiting = [...byWork.values()].flat().filter(({ shots }) => shots.size > 0);
  const approved = await readApprovedVoices(
    db,
    waiting.map(({ characterId }) => characterId),
  );
  const missing = waiting.filter(({ characterId }) => !approved.has(characterId));
  return new Map(
    [...Map.groupBy(missing, (one) => one.workId)].map(([id, own]) => [
      id,
      {
        names: own.map(({ name }) => name),
        shots: new Set(own.flatMap(({ shots }) => [...shots])).size,
      },
    ]),
  );
}

/** 设定页的“角色的声音”。没有接能照标准音说的机器，或者没有人说话时是 null。 */
export async function readWorkVoices(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  workId: string,
  { withoutOpenings = false }: { withoutOpenings?: boolean } = {},
): Promise<WorkVoices | null> {
  if (!(await canSpeak(db))) return null;
  const speakers = (await readSpeakers(db, workId, withoutOpenings)).get(workId) ?? [];
  if (speakers.length === 0) return null;
  const states = await readVoiceStates(
    db,
    speakers.map(({ characterId, voiceId }) => ({ id: characterId, voice_id: voiceId })),
  );
  const auditions = await readAuditions(
    db,
    runtime,
    [...states.values()].flatMap(({ isRealVoice, sample, voiceId }) =>
      isRealVoice && !sample && voiceId ? [voiceId] : [],
    ),
  );
  return {
    isNeeded: speakers.some(({ shots }) => shots.size > 0),
    people: speakers.flatMap(({ characterId, name, voiceId, shots, lines }): SpeakerVoice[] => {
      const state = states.get(characterId);
      const voice = voiceId === null ? undefined : findVoice(voiceId);
      if (!state) return [];
      const audition = (!state.sample && auditions.get(voiceId ?? '')) || null;
      const voiceName = voice?.name ?? null;
      return [{ ...state, name, voiceName, shots: shots.size, lines, audition }];
    }),
  };
}
