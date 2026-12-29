import type { Database } from '@green-fruit/db';
import { readPendingVideosOf } from '@green-fruit/jobs';
import { billedSeconds, checkMerged, modeOf } from '@green-fruit/models';
import {
  type Regrouped,
  type RegroupedPart,
  type RegroupInput,
  type RegroupPreview,
  type ShotLink,
  seconds,
} from '@green-fruit/shared';
import { type Kysely, sql, type Transaction } from 'kysely';
import { anyOf } from './any-of.ts';
import { ApiError } from './errors.ts';
import { readSelections } from './freshness.ts';
import { readRegrouped, readSegments, type SegmentContent } from './segments.ts';

/**
 * 几个镜头合成一段，或者拆开。候选和选用都挂在段上，所以原来的段不删，只写明它拍的是哪几个镜头
 * （retired_shots）；又分回原来的样子时，接着用那一段，它的候选和选用都还在。见 ADR 0016。
 */

interface Source {
  id: string;
  blocking: string;
  video_model: string | null;
  /** 现在的镜头，按先后。 */
  shotIds: string[];
}
interface Group {
  shotIds: string[];
  /** 从哪几段来，按先后。 */
  from: Source[];
  /** 以前就是这样分的那一段，接着用它。 */
  earlier: { id: string; blocking: string } | null;
  /** 开场站位只管第一帧，所以跟着第一个镜头走。 */
  blocking: string;
  /** 来的各段选得一样就照旧，不一样就用作品默认的。 */
  videoModel: string | null;
}
interface Plan {
  sceneId: string;
  numbers: ReadonlyMap<string, number>;
  /** 要变的段。已经和想要的一样的不在里面。 */
  sources: Source[];
  groups: Group[];
  /** 全部想要的分法，包括不用变的。 */
  wanted: string[][];
}

const same = (one: readonly string[], other: readonly string[]) => one.join() === other.join();
const changedElsewhere = () =>
  new ApiError(409, 'version_conflict', '这几个镜头刚在别处改过分法或先后，没有改。请刷新后再试');

/** 核对看到的和现在的一样，算出哪些段要变。 */
async function planRegroup(db: Kysely<Database>, input: RegroupInput): Promise<Plan> {
  const shotIds = input.groups.flat();
  const first = await db
    .selectFrom('shots')
    .select('scene_id')
    .where('id', '=', shotIds[0] ?? '')
    .executeTakeFirst();
  if (!first) throw changedElsewhere();
  const sceneId = first.scene_id;
  const shots = await db
    .selectFrom('shots')
    .select(['id', 'number', 'segment_id'])
    .where('scene_id', '=', sceneId)
    .orderBy('position')
    .execute();
  const order = new Map(shots.map(({ id }, index) => [id, index]));
  const numbers = new Map(shots.map(({ id, number }) => [id, number]));
  const now = Map.groupBy(shots, (shot) => shot.segment_id);
  const isNow = (group: readonly string[]) =>
    [...now.values()].some((own) =>
      same(
        own.map(({ id }) => id),
        group,
      ),
    );
  const nothing = { sceneId, numbers, wanted: input.groups };
  // 没收到回答又再试时，其实已经分好了。
  if (input.groups.every(isNow)) return { ...nothing, sources: [], groups: [] };

  if (shotIds.some((id) => !order.has(id))) {
    throw new ApiError(400, 'invalid_input', '只有同一场里的镜头能合成一段');
  }
  const seen = shots.filter((shot) => input.segments.includes(shot.segment_id));
  const isSame =
    input.segments.every((id) => now.has(id)) &&
    same(
      seen.map(({ id }) => id),
      shotIds,
    );
  if (!isSame) throw changedElsewhere();
  const isTogether = (group: string[]) =>
    group.every(
      (id, index) => index === 0 || order.get(id) === mustGet(order, group[index - 1]) + 1,
    );
  if (!input.groups.every(isTogether)) {
    throw new ApiError(400, 'invalid_input', '只有挨着的镜头能合成一段');
  }

  const rows = await db
    .selectFrom('segments')
    .select(['id', 'blocking', 'video_model'])
    .where('id', '=', anyOf(input.segments))
    .execute();
  const sources = input.segments.flatMap((id): Source[] => {
    const row = rows.find((one) => one.id === id);
    const own = now.get(id)?.map((shot) => shot.id) ?? [];
    // 不用变的，不去动它。
    if (!row || input.groups.some((group) => same(group, own))) return [];
    return [{ ...row, shotIds: own }];
  });
  const retired = await db
    .selectFrom('segments')
    .select(['id', 'blocking', 'retired_shots'])
    .where('scene_id', '=', sceneId)
    .where('retired_shots', 'is not', null)
    .orderBy('updated_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  const groups = input.groups
    .filter((group) => !isNow(group))
    .map((group): Group => {
      const from = sources.filter((source) => source.shotIds.some((id) => group.includes(id)));
      const earlier = retired.find((one) => same(one.retired_shots ?? [], group)) ?? null;
      const [start] = from;
      const isStart = start?.shotIds[0] === group[0];
      const models = new Set(from.map((source) => source.video_model));
      return {
        shotIds: group,
        from,
        earlier,
        blocking: isStart ? (start?.blocking ?? '') : (earlier?.blocking ?? ''),
        videoModel: models.size === 1 ? (start?.video_model ?? null) : null,
      };
    });
  return { ...nothing, sources, groups };
}

function mustGet<K, V>(map: ReadonlyMap<K, V>, key: K | undefined): V {
  const value = key === undefined ? undefined : map.get(key);
  if (value === undefined) throw new Error('镜头不在这一场里');
  return value;
}

/** 先给人看：省多少，有什么代价，能不能这样分。要在 readConsistently 里调用。 */
export async function previewRegroup(
  db: Kysely<Database>,
  input: RegroupInput,
): Promise<RegroupPreview> {
  const plan = await planRegroup(db, input);
  const label = (ids: readonly string[]) => labelOf(plan, ids);
  const sourceIds = plan.sources.map(({ id }) => id);
  const before = [...(await readSegments(db, sourceIds)).values()];
  const inOrder = plan.sources.flatMap(({ id }) => before.find((one) => one.id === id) ?? []);
  const after = await readGroups(db, plan);
  const made = await countCandidates(db, [
    ...sourceIds,
    ...plan.groups.flatMap(({ earlier }) => earlier?.id ?? []),
  ]);

  const costs: string[] = [];
  const gains: string[] = [];
  const merged = plan.groups.filter(({ from }) => from.length > 1);
  for (const { id, shotIds } of plan.sources) {
    const { count = 0, selected = false } = made.get(id) ?? {};
    if (count === 0) continue;
    const back = shotIds.length > 1 ? '合回去' : '拆开';
    costs.push(
      `${label(shotIds)}的 ${count} 个候选不能再选用${selected ? '，包括现在选用的那个' : ''}，因为它们只拍了${label(shotIds).trim()}。不会删除，${back}之后又能选`,
    );
  }
  for (const [index, group] of plan.groups.entries()) {
    const content = after[index];
    if (!content) continue;
    const { count = 0 } = made.get(group.earlier?.id ?? '') ?? {};
    if (count > 0)
      gains.push(`${label(group.shotIds)}以前这样分的时候做过 ${count} 个候选，又能选了`);
    const lost = group.from.slice(1).filter(({ blocking }) => blocking !== '');
    for (const source of lost) {
      costs.push(
        `${label(source.shotIds)}写的开场站位用不上了：站位只管一段开头的第一帧。拆开之后还在`,
      );
    }
    if (new Set(group.from.map((source) => source.video_model)).size > 1) {
      costs.push(`各段选的视频模型不同，合起来之后用作品默认的 ${content.videoModel.label}`);
    }
    costs.push(...describeLength(content, label(group.shotIds)));
    if (merged.includes(group)) {
      const { cents } = toPart(content);
      costs.push(`以后有一处不满意，要整段一起重做，每个候选 ${(cents / 100).toFixed(2)} 元`);
    }
  }
  const used = [...inOrder, ...after].map(({ videoModel }) => videoModel);
  const labels = new Set(used.map((model) => model.label));
  return {
    before: inOrder.map(toPart),
    after: after.map(toPart),
    modelLabel: labels.size === 1 ? ([...labels][0] ?? '') : '',
    simulated: used.every((model) => model.simulated),
    problems: await findProblems(db, plan, after),
    costs,
    gains,
  };
}

/** 时长还不合适的，分好之后要先改时长。 */
function describeLength({ videoModel, shots }: SegmentContent, label: string): string[] {
  const total = shots.reduce((sum, shot) => sum + shot.durationMs, 0);
  const { minSeconds, maxSeconds } = videoModel.capabilities;
  if (total > maxSeconds * 1000) return [];
  if (total < minSeconds * 1000) {
    return [
      `${label}只有 ${seconds(total)} 秒，${videoModel.label} 一次最少 ${minSeconds} 秒：生成之前要把时长改成 ${minSeconds} 秒，多出的部分以后裁掉`,
    ];
  }
  return total % 1000 === 0
    ? []
    : [`${label}一共 ${seconds(total)} 秒，生成之前要把总时长改成整数秒`];
}

const readGroups = (db: Kysely<Database>, { sources, groups }: Plan) =>
  readRegrouped(
    db,
    sources.map(({ id }) => id),
    groups,
  );

/** 每出一个候选多少钱。时长、定稿还没弄好时，按最接近的估计。 */
function toPart({ shots, videoModel, videoMode, snapshot }: SegmentContent): RegroupedPart {
  const length = billedSeconds(
    videoModel,
    shots.reduce((sum, shot) => sum + shot.durationMs, 0),
  );
  const { materials } = videoModel.prepare(snapshot).request;
  const images = materials.filter(({ kind }) => kind === 'image').length;
  return {
    shots: shots.map(({ id, number }) => ({ id, number })),
    seconds: length,
    cents: modeOf(videoModel, videoMode).cents({ seconds: length, images }),
  };
}

/** 后面接着写字，所以末尾留一个空格。 */
const labelOf = ({ numbers }: Plan, ids: readonly string[]) =>
  `镜头 ${ids.map((id) => numbers.get(id) ?? '?').join('、')} `;

/** 不能这样分的原因：正在生成的，以及合起来超过模型上限的。 */
async function findProblems(
  db: Kysely<Database>,
  plan: Plan,
  after: readonly SegmentContent[],
): Promise<string[]> {
  const pending = await readPendingVideosOf(
    db,
    plan.sources.map(({ id }) => id),
    'all',
  );
  const busy = plan.sources.flatMap(({ id, shotIds }) => {
    const { waiting = [], paid = [] } = pending.get(id) ?? {};
    if (waiting.length + paid.length === 0) return [];
    const label = labelOf(plan, shotIds);
    if (waiting.some(({ status }) => ['queued', 'submitting', 'submitted'].includes(status))) {
      return `${label}正在生成视频，等它有了结果再改，不然做好了也不能选用`;
    }
    return waiting.length > 0
      ? `${label}上一次生成可能还会扣费，先到生成记录里处理好`
      : `${label}有已经付费、还没有下载好的视频，先处理好它`;
  });
  const over = plan.groups.flatMap((group, index) => {
    const content = after[index];
    // 拆开只会变少，原来就超过的也要能拆。
    if (!content || group.from.length < 2) return [];
    return [...checkMerged(content.videoModel, content.snapshot), ...findTwoLooks(content)];
  });
  return [...busy, ...over];
}

/** 同一个人在一段里只能有一个造型。 */
function findTwoLooks({ shots, snapshot }: SegmentContent): string[] {
  const looks = Map.groupBy(
    shots.flatMap((shot) => shot.cast),
    (member) => member.characterId,
  );
  return [...looks].flatMap(([characterId, own]) => {
    if (new Set(own.map(({ lookId }) => lookId)).size < 2) return [];
    const name = snapshot.characters.find((one) => one.characterId === characterId)?.name ?? '';
    return `${name}在这几个镜头里的造型不同，一段里只能有一个`;
  });
}

/** 每段有几个候选，有没有选用。 */
async function countCandidates(db: Kysely<Database>, segmentIds: string[]) {
  const rows = await db
    .selectFrom('jobs')
    .select(['segment_id', sql<number>`count(*)::int`.as('count')])
    .where('segment_id', '=', anyOf(segmentIds))
    .where('kind', '=', 'video')
    .where('status', '=', 'succeeded')
    .groupBy('segment_id')
    .execute();
  const selections = await readSelections(db, 'segment_id', segmentIds);
  return new Map(
    rows.map(({ segment_id, count }) => [
      segment_id ?? '',
      { count, selected: selections.has(segment_id ?? '') },
    ]),
  );
}

// ---- 真的去改 ----

/** 合成一段、拆开、调序、新建和删除镜头，都先锁住这一场，一个一个来。 */
export async function lockScene(trx: Transaction<Database>, sceneId: string) {
  await trx.selectFrom('scenes').select('id').where('id', '=', sceneId).forNoKeyUpdate().execute();
}

/** 一段现在的镜头，按先后。 */
export async function readShotIds(
  trx: Transaction<Database>,
  segmentId: string,
): Promise<string[]> {
  const rows = await trx
    .selectFrom('shots')
    .select('id')
    .where('segment_id', '=', segmentId)
    .orderBy('position')
    .execute();
  return rows.map(({ id }) => id);
}

/** 重新分组。不花钱，也不删除任何候选。重复提交没有关系。 */
export async function regroup(db: Kysely<Database>, input: RegroupInput): Promise<Regrouped> {
  return db.transaction().execute(async (trx) => {
    const scene = await trx
      .selectFrom('shots')
      .select(['scene_id', 'work_id'])
      .where('id', '=', input.groups[0]?.[0] ?? '')
      .executeTakeFirst();
    if (!scene) throw changedElsewhere();
    await lockScene(trx, scene.scene_id);
    const plan = await planRegroup(trx, input);
    const problems = await findProblems(trx, plan, await readGroups(trx, plan));
    if (problems.length > 0) {
      throw new ApiError(409, 'not_ready', `没有改：${problems.join('；')}`);
    }
    for (const group of plan.groups) await putInUse(trx, scene, group);
    for (const { id, shotIds } of plan.sources) await retire(trx, id, shotIds);
    return { segments: await readParts(trx, plan) };
  });
}

/** 让这几个镜头成为一段：接着用以前的，没有就新建。版本加 1，还开着的旧页面就不会盖掉站位。 */
async function putInUse(
  trx: Transaction<Database>,
  { scene_id, work_id }: { scene_id: string; work_id: string },
  group: Pick<Group, 'shotIds' | 'earlier' | 'blocking' | 'videoModel'>,
) {
  const content = {
    blocking: group.blocking,
    video_model: group.videoModel,
    save_id: crypto.randomUUID(),
  };
  const { id } = group.earlier
    ? await trx
        .updateTable('segments')
        .set({ ...content, retired_shots: null })
        .set((eb) => ({ version: eb('version', '+', 1) }))
        .where('id', '=', group.earlier.id)
        .returning('id')
        .executeTakeFirstOrThrow()
    : await trx
        .insertInto('segments')
        .values({ ...content, work_id, scene_id })
        .returning('id')
        .executeTakeFirstOrThrow();
  await trx
    .updateTable('shots')
    .set({ segment_id: id })
    .where('id', '=', anyOf(group.shotIds))
    .execute();
}

const retire = (trx: Transaction<Database>, id: string, shotIds: string[]) =>
  trx.updateTable('segments').set({ retired_shots: shotIds }).where('id', '=', id).execute();

async function readParts(db: Kysely<Database>, { wanted }: Plan): Promise<Regrouped['segments']> {
  const rows = await db
    .selectFrom('shots')
    .select(['id', 'number', 'segment_id'])
    .where('id', '=', anyOf(wanted.flat()))
    .orderBy('position')
    .execute();
  return [...Map.groupBy(rows, (row) => row.segment_id)].map(([id, own]) => ({
    id,
    shots: own.map((row): ShotLink => ({ id: row.id, number: row.number })),
  }));
}

/**
 * 删掉一个镜头之后。段里没有镜头了就一起删；剩下的镜头以前自己就是一段时，换回那一段，它的候选又能选。
 * 不再用的段，镜头全都删掉了才删，候选仍在作品的生成记录里。
 */
export async function tidySegments(
  trx: Transaction<Database>,
  {
    segment_id: segmentId,
    scene_id,
    before,
  }: {
    segment_id: string;
    scene_id: string;
    /** 删之前的镜头。 */
    before: string[];
  },
) {
  const left = await readShotIds(trx, segmentId);
  if (left.length === 0) {
    await trx.deleteFrom('segments').where('id', '=', segmentId).execute();
  } else {
    const current = await trx
      .selectFrom('segments')
      .select(['work_id', 'blocking', 'video_model'])
      .where('id', '=', segmentId)
      .executeTakeFirstOrThrow();
    const earlier = await trx
      .selectFrom('segments')
      .select(['id', 'blocking'])
      .where('scene_id', '=', scene_id)
      .where('retired_shots', '=', sql<string[]>`${left}::uuid[]`)
      .orderBy('updated_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    const pending = (await readPendingVideosOf(trx, [segmentId], 'all')).get(segmentId);
    // 还在生成的，做好了要能选，先不换。
    const isIdle = pending?.waiting.length === 0 && pending.paid.length === 0;
    if (earlier && isIdle) {
      const isStart = before[0] === left[0];
      await putInUse(
        trx,
        { scene_id, work_id: current.work_id },
        {
          shotIds: left,
          earlier,
          blocking: isStart ? current.blocking : earlier.blocking,
          videoModel: current.video_model,
        },
      );
      await retire(trx, segmentId, before);
    }
  }
  await trx
    .deleteFrom('segments')
    .where('scene_id', '=', scene_id)
    .where('retired_shots', 'is not', null)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('shots')
            .select('shots.id')
            .where('shots.id', '=', sql<string>`any(segments.retired_shots)`),
        ),
      ),
    )
    .execute();
}
