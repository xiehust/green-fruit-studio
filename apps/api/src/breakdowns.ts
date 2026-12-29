import type { Database } from '@green-fruit/db';
import { estimateEpisode, segmentLimitsOf } from '@green-fruit/models';
import {
  addedAliases,
  type Breakdown,
  type BreakdownContent,
  type ConfirmAdded,
  checkBreakdown,
  chooseLook,
  type DraftCharacter,
  type DraftScene,
  type DraftShot,
  findDamage,
  groupSegments,
  type KnownSettings,
  lineText,
  locationsOf,
  matchKnown,
  readSource,
  type ScriptSource,
  type SegmentLimits,
  type SourceLine,
  sceneTimeOf,
} from '@green-fruit/shared';
import { type Kysely, sql, type Transaction } from 'kysely';
import { readConsistently } from './consistent-read.ts';
import { isNameTaken, violatesForeignKey, violatesUnique } from './database-errors.ts';
import { ApiError } from './errors.ts';
import { nextPosition } from './ordering.ts';
import { readKnown } from './scripts.ts';
import { readVideoDefaults } from './video-models.ts';

/** 新角色的第一个造型。镜头要引用造型，所以先建一个，还没有定稿。 */
const DEFAULT_LOOK = '默认造型';

export const findBreakdown = (db: Kysely<Database>, id: string): Promise<Breakdown> =>
  readConsistently(db, (snapshot) => readBreakdown(snapshot, id));

async function readBreakdown(db: Kysely<Database>, id: string): Promise<Breakdown> {
  const row = await db
    .selectFrom('breakdowns as draft')
    .innerJoin('script_episodes as episode', 'episode.id', 'draft.script_episode_id')
    .innerJoin('scripts', 'scripts.id', 'episode.script_id')
    .innerJoin('works', 'works.id', 'draft.work_id')
    .innerJoin('jobs', 'jobs.id', 'draft.job_id')
    .leftJoin('users as confirmer', 'confirmer.id', 'draft.confirmed_by')
    .selectAll('draft')
    .select(['episode.position', 'episode.title', 'episode.paragraphs'])
    .select(['scripts.name as script_name', 'works.name as work_name'])
    .select(['jobs.model_label', 'jobs.simulated', 'confirmer.username as confirmer_name'])
    .where('draft.id', '=', id)
    .executeTakeFirst();
  if (!row) throw noBreakdown();
  const history = await db
    .selectFrom('breakdown_versions as version')
    .innerJoin('users', 'users.id', 'version.created_by')
    .select(['version.version', 'version.save_id', 'version.label', 'version.created_at'])
    .select('users.username')
    .where('breakdown_id', '=', id)
    .orderBy('version', 'desc')
    .execute();
  const other = await findOtherConfirmed(db, row);
  const content = await readContent(db, id, row.version);
  const source = readSource(row.paragraphs);
  const known = await readKnown(db, row.work_id);
  const defaults = await readVideoDefaults(db, row.work_id);
  const limits = segmentLimitsOf(defaults.videoModel);
  return {
    id: row.id,
    jobId: row.job_id,
    work: { id: row.work_id, name: row.work_name },
    scriptEpisode: {
      id: row.script_episode_id,
      order: row.position,
      title: row.title,
      scriptName: row.script_name,
    },
    modelLabel: row.model_label,
    simulated: row.simulated,
    createdAt: row.created_at.toISOString(),
    paragraphs: row.paragraphs,
    content,
    version: row.version,
    saveId: row.save_id,
    // 确认之后，角色和地点都已经在作品里，再核对没有意义。
    issues: row.episode_id ? [] : checkBreakdown({ source, content, known, limits }),
    known,
    limits,
    problems: row.problems,
    estimate: estimateEpisode(source, content, defaults),
    confirmed:
      row.episode_id && row.confirmed_at
        ? {
            episodeId: row.episode_id,
            at: row.confirmed_at.toISOString(),
            by: row.confirmer_name ?? '',
          }
        : null,
    otherEpisodeId: other?.episode_id ?? null,
    history: history.map(({ version, save_id, label, created_at, username }) => ({
      version,
      saveId: save_id,
      label,
      at: created_at.toISOString(),
      by: username,
    })),
  };
}

const noBreakdown = () => new ApiError(404, 'not_found', '没有这份拆分稿');

/** 同一集剧本的另一份拆分稿，已经确认过，那一集还在。 */
const findOtherConfirmed = (
  db: Kysely<Database>,
  { id, script_episode_id }: { id: string; script_episode_id: string },
) =>
  db
    .selectFrom('breakdowns')
    .select('episode_id')
    .where('script_episode_id', '=', script_episode_id)
    .where('id', '<>', id)
    .where('episode_id', 'is not', null)
    .orderBy('confirmed_at', 'desc')
    .executeTakeFirst();

async function readContent(
  db: Kysely<Database>,
  id: string,
  version: number,
): Promise<BreakdownContent> {
  const row = await db
    .selectFrom('breakdown_versions')
    .select('content')
    .where('breakdown_id', '=', id)
    .where('version', '=', version)
    .executeTakeFirst();
  if (!row) throw new ApiError(400, 'invalid_input', `没有第 ${version} 版`);
  return row.content;
}

// ---- 修改 ----

/**
 * 在现在这一版上改出新的一版。先锁住再核对版本，所以同时保存只有一个成功；改完再检查一遍
 * 完整性，不合格就不写入。
 */
export async function reviseBreakdown(
  db: Kysely<Database>,
  { id, version, saveId, userId }: { id: string; version: number; saveId: string; userId: string },
  revise: (current: {
    source: ScriptSource;
    content: BreakdownContent;
    readVersion: (version: number) => Promise<BreakdownContent>;
  }) => Promise<{ content: BreakdownContent; label: string }>,
): Promise<Breakdown> {
  const saved = await db.transaction().execute(async (trx) => {
    const row = await lockBreakdown(trx, id);
    if (row.episode_id) {
      throw new ApiError(409, 'already_confirmed', '这份拆分稿已经确认，不能再改。请直接改镜头', {
        episodeId: row.episode_id,
      });
    }
    if (row.version !== version) return false;
    const source = readSource(row.paragraphs);
    const { content, label } = await revise({
      source,
      content: await readContent(trx, id, version),
      readVersion: (wanted) => readContent(trx, id, wanted),
    });
    requireSound(source, content);
    const next = version + 1;
    await trx
      .insertInto('breakdown_versions')
      .values({
        breakdown_id: id,
        work_id: row.work_id,
        version: next,
        save_id: saveId,
        label,
        content: JSON.stringify(content),
        created_by: userId,
      })
      .execute();
    await trx
      .updateTable('breakdowns')
      .set({ version: next, save_id: saveId })
      .where('id', '=', id)
      .execute();
    return true;
  });
  const latest = await findBreakdown(db, id);
  if (!saved) throw changed(latest);
  return latest;
}

const changed = (latest: Breakdown) =>
  new ApiError(409, 'version_conflict', '这份拆分稿刚在别处改过，你的修改还没有保存', { latest });

function requireSound(source: ScriptSource, content: BreakdownContent) {
  const damage = findDamage(source, content);
  if (damage.length > 0) throw new ApiError(400, 'invalid_input', damage.join('；'));
}

async function lockBreakdown(trx: Transaction<Database>, id: string) {
  const row = await trx
    .selectFrom('breakdowns')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw noBreakdown();
  const { paragraphs } = await trx
    .selectFrom('script_episodes')
    .select('paragraphs')
    .where('id', '=', row.script_episode_id)
    .executeTakeFirstOrThrow();
  return { ...row, paragraphs };
}

// ---- 确认 ----

/**
 * 把拆分稿变成正式的集、场、镜头和台词，返回新的那一集。全部在一个事务里，中途断电就什么都
 * 没有写。只新增，不改已有的集和镜头；同一份拆分稿只会建一次，不管提交几次。
 */
export async function confirmBreakdown(
  db: Kysely<Database>,
  {
    id,
    requestId,
    version,
    again,
    userId,
  }: { id: string; requestId: string; version: number; again: boolean; userId: string },
): Promise<{ episodeId: string; created: boolean; added: ConfirmAdded }> {
  const added: ConfirmAdded = { characters: [], looks: [], locations: [], aliases: [] };
  return db
    .transaction()
    .execute(async (trx) => {
      const draft = await lockBreakdown(trx, id);
      if (draft.episode_id) return { episodeId: draft.episode_id, created: false, added };
      if (draft.confirm_request_id === requestId) {
        throw new ApiError(404, 'not_found', '这份拆分稿建好的那一集已经删除了');
      }
      if (draft.version !== version) throw changed(await readBreakdown(trx, id));
      const workId = draft.work_id;
      // 从这里开始锁住作品，同一部作品的确认一个一个来。
      const position = await nextPosition(trx, 'episodes', workId);
      const other = await findOtherConfirmed(trx, draft);
      if (other && !again) {
        const message = '这一集剧本的另一份拆分稿已经确认过。再确认会多出一集，不会改动原来的';
        throw new ApiError(409, 'already_confirmed', message, { episodeId: other.episode_id });
      }

      const source = readSource(draft.paragraphs);
      const content = await readContent(trx, id, version);
      requireSound(source, content);
      // 锁住已有的角色，加别名时不会盖掉别处刚保存的修改。
      await trx
        .selectFrom('characters')
        .select('id')
        .where('work_id', '=', workId)
        .orderBy('id')
        .forUpdate()
        .execute();
      const known = await readKnown(trx, workId);
      const limits = segmentLimitsOf((await readVideoDefaults(trx, workId)).videoModel);
      const blocking = checkBreakdown({ source, content, known, limits }).filter(
        (issue) => issue.blocking,
      );
      if (blocking.length > 0) {
        const reasons = blocking.map((issue) => issue.title).join('；');
        throw new ApiError(409, 'not_ready', `还不能确认：${reasons}`, {
          latest: await readBreakdown(trx, id),
        });
      }

      const cast = new Map<string, CastMember>();
      for (const character of content.characters) {
        cast.set(character.id, await createOrMatchCharacter(trx, workId, character, known, added));
      }
      const locations = await createLocations(trx, workId, content, known, added);
      const saveId = crypto.randomUUID();
      const { id: episodeId } = await trx
        .insertInto('episodes')
        .values({
          request_id: crypto.randomUUID(),
          save_id: saveId,
          work_id: workId,
          position,
          title: content.title,
          script_episode_id: draft.script_episode_id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const target = { trx, workId, episodeId, breakdownId: id, saveId, source, cast, limits };
      for (const [index, scene] of content.scenes.entries()) {
        const locationId = locations.get(scene.location);
        if (!locationId) throw new Error('场的地点没有建好');
        await createScene(target, scene, { position: index + 1, locationId });
      }
      await trx
        .updateTable('breakdowns')
        .set({
          episode_id: episodeId,
          confirm_request_id: requestId,
          confirmed_by: userId,
          confirmed_at: sql<Date>`now()`,
        })
        .where('id', '=', id)
        .execute();
      return { episodeId, created: true, added };
    })
    .catch(async (error) => {
      if (violatesUnique(error, 'breakdowns_confirm_request_id_key')) {
        const message = '这个请求编号已经用来确认过另一份拆分稿，这一份没有确认。请再确认一次';
        throw new ApiError(409, 'request_reused', message);
      }
      // 检查之后、写入之前，角色、造型或地点刚好在别处新建、改名或删除了。
      if (!isNameTaken(error) && !violatesForeignKey(error)) throw error;
      const message = '作品里的角色或地点刚被改过，还没有确认。请看过最新的情况再试';
      throw new ApiError(409, 'version_conflict', message, {
        latest: await findBreakdown(db, id),
      });
    });
}

export interface CastMember {
  characterId: string;
  lookId: string;
}

/** 作品里已经有的就用它，把新的叫法加进别名；没有就新建，带一个默认造型。 */
async function createOrMatchCharacter(
  trx: Transaction<Database>,
  workId: string,
  character: DraftCharacter,
  known: KnownSettings,
  added: ConfirmAdded,
): Promise<CastMember> {
  const saveId = crypto.randomUUID();
  const [match] = matchKnown(known, character);
  if (match) {
    const aliases = addedAliases(character, match);
    if (aliases.length > 0) {
      const { save_id: beforeSaveId } = await trx
        .selectFrom('characters')
        .select('save_id')
        .where('id', '=', match.id)
        .executeTakeFirstOrThrow();
      // 两个角色可能对上同一个人，所以加在现有的后面，不整个替换。
      await trx
        .updateTable('characters')
        .set((eb) => ({
          aliases: sql<string[]>`aliases || ${aliases}::text[]`,
          version: eb('version', '+', 1),
          save_id: saveId,
        }))
        .where('id', '=', match.id)
        .execute();
      added.aliases.push({ characterId: match.id, names: aliases, saveId, beforeSaveId });
    }
    const look = chooseLook(character, match);
    if (look) return { characterId: match.id, lookId: look.id };
    const taken = match.looks.map(({ name }) => name);
    const lookId = await createLook(trx, workId, match.id, taken);
    added.looks.push(lookId);
    return { characterId: match.id, lookId };
  }
  const { name, aliases } = character;
  const member = await createCharacter(trx, workId, name, {
    aliases: aliases.map((alias) => alias.name),
  });
  added.characters.push(member.characterId);
  return member;
}

/** 新角色带一个还没有定稿的默认造型。 */
export async function createCharacter(
  trx: Transaction<Database>,
  workId: string,
  name: string,
  { aliases = [] }: { aliases?: string[] } = {},
): Promise<CastMember> {
  const { id } = await trx
    .insertInto('characters')
    .values({
      request_id: crypto.randomUUID(),
      save_id: crypto.randomUUID(),
      work_id: workId,
      name,
      aliases,
      appearance: '',
      voice_id: null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { characterId: id, lookId: await createLook(trx, workId, id, []) };
}

export async function createLook(
  trx: Transaction<Database>,
  workId: string,
  characterId: string,
  taken: string[],
): Promise<string> {
  let name = DEFAULT_LOOK;
  for (let number = 2; taken.includes(name); number += 1) name = `${DEFAULT_LOOK} ${number}`;
  const { id } = await trx
    .insertInto('looks')
    .values({
      request_id: crypto.randomUUID(),
      save_id: crypto.randomUUID(),
      work_id: workId,
      character_id: characterId,
      name,
      description: '',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return id;
}

async function createLocations(
  trx: Transaction<Database>,
  workId: string,
  content: BreakdownContent,
  known: KnownSettings,
  added: ConfirmAdded,
): Promise<Map<string, string>> {
  const ids = new Map(known.locations.map(({ name, id }) => [name, id]));
  for (const name of locationsOf(content)) {
    if (ids.has(name)) continue;
    const id = await createLocation(trx, workId, name);
    added.locations.push(id);
    ids.set(name, id);
  }
  return ids;
}

export async function createLocation(
  trx: Transaction<Database>,
  workId: string,
  name: string,
): Promise<string> {
  const { id } = await trx
    .insertInto('locations')
    .values({
      request_id: crypto.randomUUID(),
      save_id: crypto.randomUUID(),
      work_id: workId,
      name,
      description: '',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return id;
}

interface Target {
  trx: Transaction<Database>;
  workId: string;
  episodeId: string;
  breakdownId: string;
  saveId: string;
  source: ScriptSource;
  cast: Map<string, CastMember>;
  /** 作品默认的视频模型，一次最短和最长能生成多久。 */
  limits: SegmentLimits;
}

async function createScene(
  target: Target,
  scene: DraftScene,
  { position, locationId }: { position: number; locationId: string },
) {
  const { trx, workId, episodeId, saveId, limits } = target;
  const { id: sceneId } = await trx
    .insertInto('scenes')
    .values({
      request_id: crypto.randomUUID(),
      save_id: saveId,
      work_id: workId,
      episode_id: episodeId,
      location_id: locationId,
      position,
      time: sceneTimeOf(scene),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  let shotPosition = 0;
  for (const shots of groupSegments(scene.shots, limits)) {
    const { id: segmentId } = await trx
      .insertInto('segments')
      .values({ work_id: workId, scene_id: sceneId, save_id: saveId })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (const shot of shots) {
      shotPosition += 1;
      await createShot(target, shot, { sceneId, segmentId, position: shotPosition });
    }
  }
}

async function createShot(
  { trx, workId, breakdownId, saveId, source, cast }: Target,
  shot: DraftShot,
  { sceneId, segmentId, position }: { sceneId: string; segmentId: string; position: number },
) {
  const { last_shot_number } = await trx
    .updateTable('works')
    .set((eb) => ({ last_shot_number: eb('last_shot_number', '+', 1) }))
    .where('id', '=', workId)
    .returning('last_shot_number')
    .executeTakeFirstOrThrow();
  const { id: shotId } = await trx
    .insertInto('shots')
    .values({
      request_id: crypto.randomUUID(),
      save_id: saveId,
      work_id: workId,
      scene_id: sceneId,
      segment_id: segmentId,
      number: last_shot_number,
      position,
      duration_ms: shot.durationMs,
      size: shot.size,
      camera_move: shot.cameraMove,
      action: shot.action,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  // 两个角色对上了同一个人时，只出场一次。
  const members = new Map(
    shot.cast.flatMap((id) => {
      const member = cast.get(id);
      return member ? [[member.characterId, member.lookId] as const] : [];
    }),
  );
  if (members.size > 0) {
    await trx
      .insertInto('shot_cast')
      .values(
        [...members].map(([characterId, lookId], index) => ({
          shot_id: shotId,
          work_id: workId,
          character_id: characterId,
          look_id: lookId,
          position: index + 1,
        })),
      )
      .execute();
  }

  const lines = shot.lines.map((line, index) => {
    const character = cast.get(line.characterId ?? '');
    if (!character) throw new Error('台词的角色没有建好');
    return {
      id: crypto.randomUUID(),
      work_id: workId,
      shot_id: shotId,
      character_id: character.characterId,
      position: index + 1,
      text: lineText(source, line),
      tone: line.tone,
      offscreen: line.offscreen,
    };
  });
  if (lines.length > 0) await trx.insertInto('lines').values(lines).execute();
  const places = shot.lines.map(
    ({ paragraph, start, end }, index): SourceLine => ({
      lineId: lines[index]?.id ?? '',
      paragraph,
      start,
      end,
    }),
  );
  await trx
    .insertInto('shot_sources')
    .values({
      shot_id: shotId,
      work_id: workId,
      breakdown_id: breakdownId,
      paragraphs: shot.paragraphs,
      lines: JSON.stringify(places),
      action: shot.isRewritten ? null : shot.action,
    })
    .execute();
}
