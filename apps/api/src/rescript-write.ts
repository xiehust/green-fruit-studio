import type { Database } from '@green-fruit/db';
import {
  type CharacterRef,
  chooseLook,
  type Line,
  type LineWords,
  moveSounds,
  type RescriptEpisode,
  type RescriptScene,
  type RescriptShot,
  type RescriptTarget,
  type ShotEdit,
  type Speaking,
  sourceLinesOf,
  storedDelivery,
  type TargetLine,
  type TargetShot,
} from '@green-fruit/shared';
import { sql, type Transaction } from 'kysely';
import { anyOf } from './any-of.ts';
import { type CastMember, createCharacter, createLocation, createLook } from './breakdowns.ts';
import { ApiError } from './errors.ts';
import { findBusy, notIdle, putInUse, retire } from './regroup.ts';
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
  scenes: { id: string; location: string; isNew: boolean; isChanged: boolean }[];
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
      written.scenes.push({ id: old.id, location: scene.location, isNew: false, isChanged });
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
    written.scenes.push({ id, location: scene.location, isNew: true, isChanged: true });
  }
  await reorder(
    trx,
    'scenes',
    written.scenes.map((scene) => scene.id),
  );

  // ---- 生成段 ----

  const groups = target.scenes.flatMap((scene, index) => {
    const sceneId = written.scenes[index]?.id ?? '';
    const own = Map.groupBy(scene.shots, (shot) => shot.segmentId);
    return [...own].map(([key, shots]) => ({ key, shots, sceneId }));
  });
  const splitter = await SegmentSplitter.start(trx, workId, episode, target);
  const segments = new Map<string, string>();
  for (const { key, shots, sceneId } of groups) {
    const old = shots[0]?.id ? oldShots.get(shots[0].id) : undefined;
    if (!key.startsWith('new:')) {
      segments.set(key, key);
      if (old?.scene.id !== sceneId) {
        await trx
          .updateTable('segments')
          .set({ scene_id: sceneId })
          .where('id', '=', key)
          .execute();
      }
    } else if (old) {
      const shotIds = shots.flatMap((shot) => shot.id ?? []);
      segments.set(key, await splitter.split(old.shot.segmentId, shotIds, sceneId));
    } else {
      const { id } = await trx
        .insertInto('segments')
        .values({ ...base, scene_id: sceneId })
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
  await splitter.finish(
    new Map(
      groups.flatMap(({ shots, sceneId }) =>
        shots.flatMap((shot) => (shot.id ? [[shot.id, sceneId] as const] : [])),
      ),
    ),
  );
  // 里面的镜头都删掉了的段。不再用的段另外处理，它们本来就没有镜头。
  await trx
    .deleteFrom('segments')
    .where('scene_id', '=', anyOf([...oldScenes.keys()]))
    .where('retired_shots', 'is', null)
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

/**
 * 合成一段的几个镜头被隔开、或者少了一个时，各自换成别的段，原来的那一段不再用，和“拆开”一样
 * （ADR 0016）：它的候选拍的是原来那几个镜头，合回去之后又能选。以前就是这样分的，接着用以前的那一段。
 */
class SegmentSplitter {
  private readonly trx: Transaction<Database>;
  private readonly workId: string;
  private readonly rows: SegmentRow[];
  /** 每一段原来的镜头，按先后。 */
  private readonly before: ReadonlyMap<string, string[]>;
  private readonly broken = new Set<string>();

  private constructor(
    trx: Transaction<Database>,
    workId: string,
    rows: SegmentRow[],
    before: ReadonlyMap<string, string[]>,
  ) {
    this.trx = trx;
    this.workId = workId;
    this.rows = rows;
    this.before = before;
  }

  /** 要分开的段还在生成、或者付了钱还没拿到结果时，不能改，否则做好了也不能选用。 */
  static async start(
    trx: Transaction<Database>,
    workId: string,
    episode: RescriptEpisode,
    target: RescriptTarget,
  ): Promise<SegmentSplitter> {
    const rows = await trx
      .selectFrom('segments')
      .select([
        'id',
        'scene_id',
        'blocking',
        'video_model',
        'speaking',
        'model_from_merge',
        'retired_shots',
      ])
      .where('scene_id', '=', anyOf(episode.scenes.map((scene) => scene.id)))
      .orderBy('updated_at', 'desc')
      .orderBy('id', 'desc')
      .execute();
    const shots = episode.scenes.flatMap((scene) => scene.shots);
    const own = Map.groupBy(shots, (shot) => shot.segmentId);
    const kept = new Set(
      target.scenes.flatMap((scene) => scene.shots.map((shot) => shot.segmentId)),
    );
    const broken = [...own].flatMap(([id, inside]) =>
      inside.length > 1 && !kept.has(id)
        ? { id, label: `镜头 ${inside.map((shot) => shot.number).join('、')} 合成了一段，` }
        : [],
    );
    const [busy] = await findBusy(trx, broken, '改');
    if (busy) throw notIdle(busy);
    const before = new Map(
      [...own].map(([id, inside]) => [id, inside.map((shot) => shot.id)] as const),
    );
    return new SegmentSplitter(trx, workId, rows, before);
  }

  async split(from: string, shotIds: string[], sceneId: string): Promise<string> {
    const source = this.rows.find((row) => row.id === from);
    if (!source) throw new Error('没有原来的那一段');
    this.broken.add(from);
    const earlier = this.rows.find((row) => row.retired_shots?.join() === shotIds.join()) ?? null;
    if (earlier) {
      this.rows.splice(this.rows.indexOf(earlier), 1);
      await this.moveTo(earlier.id, sceneId);
    }
    // 开场站位只管第一帧，跟着第一个镜头走；模型和“拆开”时一样定。
    const isStart = this.before.get(from)?.[0] === shotIds[0];
    const model = source.model_from_merge && earlier ? earlier : source;
    return putInUse(
      this.trx,
      { scene_id: sceneId, work_id: this.workId },
      {
        shotIds,
        earlier,
        blocking: isStart ? source.blocking : (earlier?.blocking ?? ''),
        videoModel: model.video_model,
        speaking: model.speaking,
        modelFromMerge: model.model_from_merge,
      },
    );
  }

  /** 不再用的段，镜头都没有了才删；还有的，跟着镜头换场。 */
  async finish(sceneOf: ReadonlyMap<string, string>) {
    for (const row of this.rows) {
      const shotIds = this.broken.has(row.id) ? this.before.get(row.id) : row.retired_shots;
      if (!shotIds) continue;
      const sceneId = shotIds.flatMap((id) => sceneOf.get(id) ?? [])[0];
      if (sceneId === undefined) {
        await this.trx.deleteFrom('segments').where('id', '=', row.id).execute();
        continue;
      }
      if (this.broken.has(row.id)) await retire(this.trx, row.id, shotIds);
      if (sceneId !== row.scene_id) await this.moveTo(row.id, sceneId);
    }
  }

  private moveTo = (id: string, sceneId: string) =>
    this.trx.updateTable('segments').set({ scene_id: sceneId }).where('id', '=', id).execute();
}
interface SegmentRow {
  id: string;
  scene_id: string;
  blocking: string;
  video_model: string | null;
  speaking: Speaking | null;
  model_from_merge: boolean;
  retired_shots: string[] | null;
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
  const toWords = ({ id, characterId, text, tone, offscreen }: LineWords & { id: string }) => [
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
    await writeLines(trx, base.work_id, old.id, shot.lines, old.lines);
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
  before: readonly Line[] = [],
) {
  if (lines.length === 0) return;
  // 怎么念照旧。台词改了字的，插在里面的声音跟着挪。
  const deliveryOf = ({ id, text }: { id: string; text: string }) => {
    const old = before.find((line) => line.id === id);
    if (!old) return '{}';
    const sounds = moveSounds(old.text, text, old.delivery.sounds);
    return JSON.stringify(storedDelivery({ ...old.delivery, sounds }));
  };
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
        delivery: deliveryOf({ id, text }),
      })),
    )
    .onConflict((conflict) =>
      conflict.column('id').doUpdateSet((eb) => ({
        character_id: eb.ref('excluded.character_id'),
        position: eb.ref('excluded.position'),
        text: eb.ref('excluded.text'),
        tone: eb.ref('excluded.tone'),
        offscreen: eb.ref('excluded.offscreen'),
        delivery: eb.ref('excluded.delivery'),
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
