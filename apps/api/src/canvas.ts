import type { Database } from '@green-fruit/db';
import { isWorkerRunning, readJobs } from '@green-fruit/jobs';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  type CanvasPreviz,
  type CanvasReference,
  describeMismatch,
  type Episode,
  type EpisodeCanvas,
  type EpisodeJobs,
  type Reference,
  toPrevizShots,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { anyOf } from './any-of.ts';
import { readConsistently } from './consistent-read.ts';
import { findEpisode } from './episodes.ts';
import { readEpisodeProgressIn, readUnfinishedIds } from './progress.ts';
import { readReferences } from './references.ts';
import { findVoice } from './voices.ts';
import { readSongState } from './work-summary.ts';

/** 剧本的卡片上写开头这么多字。 */
const EXCERPT_LENGTH = 80;

/** 画布上的全部内容。查询的次数和镜头多少无关。 */
export const readCanvas = (
  db: Kysely<Database>,
  runtime: ModelRuntime,
  episodeId: string,
): Promise<EpisodeCanvas> =>
  readConsistently(db, async (snapshot) => {
    const episode = await findEpisode(snapshot, episodeId);
    const work = await snapshot
      .selectFrom('works')
      .select('aspect_ratio')
      .where('id', '=', episode.work.id)
      .executeTakeFirstOrThrow();
    return {
      episode,
      aspectRatio: work.aspect_ratio,
      references: await readUsedReferences(snapshot, episode),
      script: await readScript(snapshot, episodeId),
      ...(episode.work.kind === 'mv'
        ? { song: await readSongState(snapshot, episode.work.id) }
        : {}),
      progress: await readEpisodeProgressIn(snapshot, runtime, episodeId),
      previzes: await readPrevizes(snapshot, episode),
    };
  });

async function readUsedReferences(
  db: Kysely<Database>,
  { scenes }: Episode,
): Promise<CanvasReference[]> {
  const lookIds = [...new Set(scenes.flatMap(({ shots }) => shots.flatMap((one) => one.lookIds)))];
  const locationIds = [...new Set(scenes.map(({ locationId }) => locationId))];
  const looks = await readReferences(db, 'look', { ids: lookIds });
  const locations = await readReferences(db, 'location', { ids: locationIds });
  const characters = await db
    .selectFrom('characters')
    .select(['id', 'voice_id'])
    .where('id', '=', anyOf(looks.flatMap(({ character }) => character?.id ?? [])))
    .execute();
  const voiceOf = new Map(characters.map(({ id, voice_id }) => [id, findVoice(voice_id)?.name]));
  const inOrder = (ids: string[], found: Reference[]) =>
    ids.flatMap((id) => found.find((one) => one.id === id) ?? []);
  return [...inOrder(lookIds, looks), ...inOrder(locationIds, locations)].map((one) => ({
    kind: one.kind,
    id: one.id,
    name: one.characterName ? `${one.characterName} · ${one.name}` : one.name,
    status: one.status,
    approvedNumber: one.approved[0]?.number ?? null,
    images: (one.approved[0] ?? one).images.map(({ id, purpose }) => ({ id, purpose })),
    voice: voiceOf.get(one.character?.id ?? '') ?? null,
  }));
}

/** 只读照着哪几个镜头做的。代码很长，画布用不到。 */
async function readPrevizes(db: Kysely<Database>, { scenes }: Episode): Promise<CanvasPreviz[]> {
  const segments = Map.groupBy(
    scenes.flatMap(({ shots }) => shots),
    ({ segmentId }) => segmentId,
  );
  const rows = await db
    .selectFrom('previzes')
    .select(['segment_id', 'shots'])
    .where('segment_id', '=', anyOf([...segments.keys()]))
    .where('in_use', '=', true)
    .execute();
  const madeFor = new Map(rows.map(({ segment_id, shots }) => [segment_id, shots]));
  return [...segments].flatMap(([segmentId, shots]) => {
    const made = madeFor.get(segmentId);
    return made ? { segmentId, mismatch: describeMismatch(made, toPrevizShots(shots)) } : [];
  });
}

async function readScript(db: Kysely<Database>, episodeId: string) {
  const row = await db
    .selectFrom('episodes')
    .innerJoin('script_episodes as script', 'script.id', 'episodes.script_episode_id')
    .select(['script.id', 'script.paragraphs'])
    // 从第一个镜头拍的那一段写起，前面是集和场的标题、人物表，看不出讲什么。
    .select((eb) =>
      eb
        .selectFrom('shot_sources as source')
        .innerJoin('shots', 'shots.id', 'source.shot_id')
        .innerJoin('scenes', 'scenes.id', 'shots.scene_id')
        .select('source.paragraphs')
        .where('scenes.episode_id', '=', episodeId)
        .where(sql<boolean>`cardinality(source.paragraphs) > 0`)
        .orderBy('scenes.position')
        .orderBy('shots.position')
        .limit(1)
        .as('first_paragraphs'),
    )
    .where('episodes.id', '=', episodeId)
    .executeTakeFirst();
  if (!row) return null;
  // 段落从 1 数起。镜头都删掉了时，从头写。
  const first = row.first_paragraphs?.[0] ?? 1;
  const text = row.paragraphs
    .slice(first - 1)
    .join(' ')
    .trim();
  const excerpt = text.slice(0, EXCERPT_LENGTH);
  return { id: row.id, excerpt: excerpt === text ? text : `${excerpt}……` };
}

/** 一集里还没有结束、或者等人处理的任务。 */
export const readEpisodeJobs = (db: Kysely<Database>, episodeId: string): Promise<EpisodeJobs> =>
  readConsistently(db, async (snapshot) => {
    const { id } = await findEpisode(snapshot, episodeId);
    return {
      jobs: await readJobs(snapshot, { ids: await readUnfinishedIds(snapshot, id) }),
      workerRunning: await isWorkerRunning(snapshot),
    };
  });
