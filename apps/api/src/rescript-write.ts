import type { Database } from '@green-fruit/db';
import {
  type CharacterRef,
  chooseLook,
  type RescriptScene,
  type RescriptShot,
  type RescriptTarget,
  type ShotEdit,
  sourceLinesOf,
  type TargetLine,
  type TargetShot,
} from '@green-fruit/shared';
import { sql, type Transaction } from 'kysely';
import { anyOf } from './any-of.ts';
import { type CastMember, createCharacter, createLocation, createLook } from './breakdowns.ts';
import { ApiError } from './errors.ts';
import type { RescriptState } from './rescript-state.ts';

/** 写好之后，新的编号都分配好了的镜头。 */
export interface WrittenShot {
  id: string;
  number: number;
  /** 新的在哪一段。 */
  segmentId: string;
  /** 内容改了什么。新镜头是 added，没有改的为空。先后变了的不在里面。 */
  edits: ShotEdit[];
}
export interface Written {
  scenes: { id: string; isNew: boolean; isChanged: boolean }[];
  shots: WrittenShot[];
  removed: RescriptShot[];
  /** 标题删掉了、镜头也都走了，去掉的场。 */
  removedScenes: RescriptScene[];
  newCharacters: string[];
  newLocations: string[];
}

type Resolved = Omit<TargetShot, 'cast' | 'lines'> & {
  cast: CastMember[];
  lines: (TargetLine & { id: string; characterId: string })[];
};

/**
 * 把改好的一集写进数据库，只写有变化的。内容改了的镜头和场，version 加 1，并换成新的 saveId，
 * 别处正在编辑的就会发现。先后变了的不改 version。
 */
export async function writeTarget(
  trx: Transaction<Database>,
  { workId, episodeId, input, next }: RescriptState,
  target: RescriptTarget,
): Promise<Written> {
  const saveId = crypto.randomUUID();
  const base = { work_id: workId, save_id: saveId };
  // 段和里面的镜头一起换场，都改好之后再检查。
  await sql`set constraints shots_work_id_scene_id_segment_id_fkey deferred`.execute(trx);

  const people = new CharacterWriter(trx, workId, input.known);
  const places = new Map(input.known.locations.map((one) => [one.name, one]));
  const newLocations: string[] = [];
  const locate = async (name: string) => {
    const existing = places.get(name);
    if (existing?.disabled) {
      throw new ApiError(409, 'disabled', `地点“${name}”已停用，请先恢复或换一个`);
    }
    if (existing) return existing.id;
    const id = await createLocation(trx, workId, name);
    places.set(name, { id, name, disabled: false });
    newLocations.push(name);
    return id;
  };

  const { episode } = input;
  const oldScenes = new Map(episode.scenes.map((scene) => [scene.id, scene]));
  const oldShots = new Map(
    episode.scenes.flatMap((scene) =>
      scene.shots.map((shot) => [shot.id, { shot, scene }] as const),
    ),
  );
  const written: Written = {
    scenes: [],
    shots: [],
    removed: [],
    removedScenes: [],
    newCharacters: people.created,
    newLocations,
  };

  // ---- 集和场 ----

  await trx
    .updateTable('episodes')
    .set({ script_episode_id: next.id })
    .$if(target.title !== episode.title, (query) =>
      query
        .set({ title: target.title, save_id: saveId })
        .set((eb) => ({ version: eb('version', '+', 1) })),
    )
    .where('id', '=', episodeId)
    .execute();
  const last = await trx
    .selectFrom('scenes')
    .select((eb) => eb.fn.max('position').as('position'))
    .where('episode_id', '=', episodeId)
    .executeTakeFirst();
  let position = last?.position ?? 0;
  for (const scene of target.scenes) {
    const old: RescriptScene | undefined = scene.id ? oldScenes.get(scene.id) : undefined;
    if (old) {
      const isMoved = scene.location !== old.location;
      const isChanged = isMoved || scene.time !== old.time;
      if (isChanged) {
        const locationId = isMoved ? await locate(scene.location) : old.locationId;
        await trx
          .updateTable('scenes')
          .set({ location_id: locationId, time: scene.time, save_id: saveId })
          .set((eb) => ({ version: eb('version', '+', 1) }))
          .where('id', '=', old.id)
          .execute();
      }
      written.scenes.push({ id: old.id, isNew: false, isChanged });
      continue;
    }
    position += 1;
    const { id } = await trx
      .insertInto('scenes')
      .values({
        ...base,
        request_id: crypto.randomUUID(),
        episode_id: episodeId,
        location_id: await locate(scene.location),
        position,
        time: scene.time,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    written.scenes.push({ id, isNew: true, isChanged: true });
  }
  await reorder(
    trx,
    'scenes',
    written.scenes.map((scene) => scene.id),
  );

  // ---- 生成段 ----

  const segments = new Map<string, string>();
  for (const [index, scene] of target.scenes.entries()) {
    const sceneId = written.scenes[index]?.id ?? '';
    for (const shot of scene.shots) {
      const key = shot.segmentId;
      if (segments.has(key)) continue;
      const old = shot.id ? oldShots.get(shot.id) : undefined;
      if (!key.startsWith('new:')) {
        segments.set(key, key);
        if (old?.scene.id !== sceneId) {
          await trx
            .updateTable('segments')
            .set({ scene_id: sceneId })
            .where('id', '=', key)
            .execute();
        }
        continue;
      }
      // 从合成的一段里分出来的，沿用那一段另选的视频模型。
      const from = old
        ? await trx
            .selectFrom('segments')
            .select('video_model')
            .where('id', '=', old.shot.segmentId)
            .executeTakeFirst()
        : undefined;
      const { id } = await trx
        .insertInto('segments')
        .values({ ...base, scene_id: sceneId, video_model: from?.video_model ?? null })
        .returning('id')
        .executeTakeFirstOrThrow();
      segments.set(key, id);
    }
  }

  // ---- 镜头 ----

  const kept = new Set(
    target.scenes.flatMap((scene) => scene.shots.flatMap((shot) => shot.id ?? [])),
  );
  written.removed = [...oldShots.values()].flatMap(({ shot }) => (kept.has(shot.id) ? [] : shot));
  const removedIds = written.removed.map((shot) => shot.id);
  await trx.deleteFrom('shots').where('id', '=', anyOf(removedIds)).execute();
  const sources = await trx
    .deleteFrom('shot_sources')
    .where('shot_id', '=', anyOf([...kept]))
    .returning(['shot_id', 'breakdown_id'])
    .execute();
  const draftOf = new Map(sources.map((row) => [row.shot_id, row.breakdown_id]));

  for (const [index, scene] of target.scenes.entries()) {
    const sceneId = written.scenes[index]?.id ?? '';
    const ids: string[] = [];
    for (const [at, shot] of scene.shots.entries()) {
      const resolved: Resolved = {
        ...shot,
        segmentId: segments.get(shot.segmentId) ?? '',
        cast: await people.toCast(shot.cast),
        lines: [],
      };
      for (const line of shot.lines) {
        const characterId = await people.idOf(line.character);
        resolved.lines.push({ ...line, id: line.id ?? crypto.randomUUID(), characterId });
      }
      const old = shot.id ? oldShots.get(shot.id)?.shot : undefined;
      const one = old
        ? await updateShot(trx, base, old, resolved, sceneId)
        : await insertShot(trx, base, resolved, { sceneId, position: at + 1 });
      await writeSource(trx, workId, one.id, resolved, draftOf.get(one.id) ?? null);
      ids.push(one.id);
      written.shots.push(one);
    }
    await reorder(trx, 'shots', ids);
  }
  // 里面的镜头都删掉、挪走了的段。
  await trx
    .deleteFrom('segments')
    .where('scene_id', '=', anyOf([...oldScenes.keys()]))
    .where(({ not, exists, selectFrom }) =>
      not(exists(selectFrom('shots').select('id').whereRef('segment_id', '=', 'segments.id'))),
    )
    .execute();
  await sql`set constraints shots_work_id_scene_id_segment_id_fkey immediate`.execute(trx);
  const left = new Set(written.scenes.map((scene) => scene.id));
  written.removedScenes = episode.scenes.filter((scene) => !left.has(scene.id));
  await trx
    .deleteFrom('scenes')
    .where('id', '=', anyOf(written.removedScenes.map((scene) => scene.id)))
    .execute();
  return written;
}

async function insertShot(
  trx: Transaction<Database>,
  base: { work_id: string; save_id: string },
  shot: Resolved,
  { sceneId, position }: { sceneId: string; position: number },
): Promise<WrittenShot> {
  const { last_shot_number: number } = await trx
    .updateTable('works')
    .set((eb) => ({ last_shot_number: eb('last_shot_number', '+', 1) }))
    .where('id', '=', base.work_id)
    .returning('last_shot_number')
    .executeTakeFirstOrThrow();
  const { id } = await trx
    .insertInto('shots')
    .values({
      ...base,
      request_id: crypto.randomUUID(),
      scene_id: sceneId,
      segment_id: shot.segmentId,
      number,
      position,
      duration_ms: shot.durationMs,
      size: shot.size,
      camera_move: shot.cameraMove,
      action: shot.action,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await writeCast(trx, base.work_id, id, shot.cast);
  await writeLines(trx, base.work_id, id, shot.lines);
  return { id, number, segmentId: shot.segmentId, edits: ['added'] };
}

async function updateShot(
  trx: Transaction<Database>,
  base: { work_id: string; save_id: string },
  old: RescriptShot,
  shot: Resolved,
  sceneId: string,
): Promise<WrittenShot> {
  const toWords = ({ id, characterId, text, tone, offscreen }: RescriptShot['lines'][number]) => [
    ...[id, characterId, text, tone, offscreen],
  ];
  const toLook = ({ characterId, lookId }: CastMember) => [characterId, lookId];
  const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const edits: ShotEdit[] = [
    ...(isSame(old.lines.map(toWords), shot.lines.map(toWords)) ? [] : (['lines'] as const)),
    ...(old.action === shot.action ? [] : (['action'] as const)),
    ...(isSame(old.cast.map(toLook), shot.cast.map(toLook)) ? [] : (['cast'] as const)),
  ];
  await trx
    .updateTable('shots')
    .set({ scene_id: sceneId, segment_id: shot.segmentId })
    .$if(edits.length > 0, (query) =>
      query
        .set({ action: shot.action, save_id: base.save_id })
        .set((eb) => ({ version: eb('version', '+', 1) })),
    )
    .where('id', '=', old.id)
    .where((eb) =>
      eb.or([
        eb.lit(edits.length > 0),
        eb('scene_id', '<>', sceneId),
        eb('segment_id', '<>', shot.segmentId),
      ]),
    )
    .execute();
  if (edits.includes('cast')) {
    await trx.deleteFrom('shot_cast').where('shot_id', '=', old.id).execute();
    await writeCast(trx, base.work_id, old.id, shot.cast);
  }
  if (edits.includes('lines')) {
    const kept = shot.lines.map((line) => line.id);
    await trx
      .deleteFrom('lines')
      .where('shot_id', '=', old.id)
      .where('id', '<>', sql<string>`all(${kept}::uuid[])`)
      .execute();
    await writeLines(trx, base.work_id, old.id, shot.lines);
  }
  return { id: old.id, number: old.number, segmentId: shot.segmentId, edits };
}

async function writeCast(
  trx: Transaction<Database>,
  workId: string,
  shotId: string,
  cast: readonly CastMember[],
) {
  if (cast.length === 0) return;
  await trx
    .insertInto('shot_cast')
    .values(
      cast.map(({ characterId, lookId }, index) => ({
        shot_id: shotId,
        work_id: workId,
        character_id: characterId,
        look_id: lookId,
        position: index + 1,
      })),
    )
    .execute();
}

/** 编号不变的仍是同一句，它的配音不会断开。 */
async function writeLines(
  trx: Transaction<Database>,
  workId: string,
  shotId: string,
  lines: Resolved['lines'],
) {
  if (lines.length === 0) return;
  await trx
    .insertInto('lines')
    .values(
      lines.map(({ id, characterId, text, tone, offscreen }, index) => ({
        id,
        work_id: workId,
        shot_id: shotId,
        character_id: characterId,
        position: index + 1,
        text,
        tone,
        offscreen,
      })),
    )
    .onConflict((conflict) =>
      conflict.column('id').doUpdateSet((eb) => ({
        character_id: eb.ref('excluded.character_id'),
        position: eb.ref('excluded.position'),
        text: eb.ref('excluded.text'),
        tone: eb.ref('excluded.tone'),
        offscreen: eb.ref('excluded.offscreen'),
      })),
    )
    .execute();
}

/** 出处不能改，所以先整条删掉，再写成新剧本里的。手工加的镜头没有出处。 */
async function writeSource(
  trx: Transaction<Database>,
  workId: string,
  shotId: string,
  shot: Resolved,
  breakdownId: string | null,
) {
  if (!shot.source) return;
  const { paragraphs, action, former } = shot.source;
  await trx
    .insertInto('shot_sources')
    .values({
      shot_id: shotId,
      work_id: workId,
      breakdown_id: breakdownId,
      paragraphs,
      lines: JSON.stringify(sourceLinesOf(shot.lines)),
      action,
      former: JSON.stringify(former),
    })
    .execute();
}

/** 按这个先后排好。位置没有变的不改。 */
async function reorder(trx: Transaction<Database>, table: 'scenes' | 'shots', ids: string[]) {
  await sql`
    update ${sql.table(table)} as item set position = ordered.position
    from unnest(${ids}::uuid[]) with ordinality as ordered (id, position)
    where item.id = ordered.id and item.position <> ordered.position`.execute(trx);
}

/** 找到或新建台词和出场用到的角色。同一个称呼只建一次。 */
class CharacterWriter {
  readonly created: string[] = [];
  private readonly trx: Transaction<Database>;
  private readonly workId: string;
  private readonly known: RescriptState['input']['known'];
  private readonly made = new Map<string, CastMember>();
  private readonly looks = new Map<string, string>();

  constructor(trx: Transaction<Database>, workId: string, known: RescriptState['input']['known']) {
    this.trx = trx;
    this.workId = workId;
    this.known = known;
  }

  /** 新写的称呼其实已经有了，就是同一个人。 */
  private find(ref: CharacterRef) {
    const found = this.known.characters.find((one) =>
      'id' in ref ? one.id === ref.id : [one.name, ...one.aliases].includes(ref.name),
    );
    if ('id' in ref && !found) {
      throw new ApiError(400, 'invalid_input', '选择的角色已经不在了，请重新选择');
    }
    return found;
  }

  async idOf(ref: CharacterRef): Promise<string> {
    const found = this.find(ref);
    return found?.id ?? (await this.make(ref)).characterId;
  }

  private async make(ref: CharacterRef): Promise<CastMember> {
    const name = 'name' in ref ? ref.name : '';
    const existing = this.made.get(name);
    if (existing) return existing;
    const member = await createCharacter(this.trx, this.workId, name);
    this.made.set(name, member);
    this.created.push(name);
    return member;
  }

  /** 已经选好造型的不动；新加进来的用最早的、没有停用的造型。 */
  async toCast(cast: TargetShot['cast']): Promise<CastMember[]> {
    const members = new Map<string, CastMember>();
    for (const { character, lookId } of cast) {
      const found = this.find(character);
      const member = found
        ? { characterId: found.id, lookId: lookId ?? (await this.lookOf(found)) }
        : await this.make(character);
      if (!members.has(member.characterId)) members.set(member.characterId, member);
    }
    return [...members.values()];
  }

  private async lookOf(character: RescriptState['input']['known']['characters'][number]) {
    if (character.disabled) {
      throw new ApiError(409, 'disabled', `角色“${character.name}”已停用，请先恢复或换一个`);
    }
    const existing = chooseLook({ lookId: null }, character)?.id ?? this.looks.get(character.id);
    if (existing) return existing;
    const taken = character.looks.map(({ name }) => name);
    const id = await createLook(this.trx, this.workId, character.id, taken);
    this.looks.set(character.id, id);
    return id;
  }
}
