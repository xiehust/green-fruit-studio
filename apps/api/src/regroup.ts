import type { Database } from '@green-fruit/db';
import { isFreeJob, readPendingVideosOf } from '@green-fruit/jobs';
import {
  billedSeconds,
  checkMerged,
  findVideoModel,
  modeOf,
  resumesOnTopUp,
  type VideoModel,
} from '@green-fruit/models';
import {
  billingOf,
  isPaidModel,
  type Regrouped,
  type RegroupedPart,
  type RegroupInput,
  type RegroupPreview,
  type ShotLink,
  type Speaking,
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
  speaking: Speaking | null;
  model_from_merge: boolean;
  /** 作品默认的模型。 */
  work_model: string;
  /** 现在的镜头，按先后。 */
  shotIds: string[];
}
interface Group {
  shotIds: string[];
  /** 从哪几段来，按先后。 */
  from: Source[];
  /** 以前就是这样分的那一段，接着用它。 */
  earlier: Earlier | null;
  /** 开场站位只管第一帧，所以跟着第一个镜头走。 */
  blocking: string;
  videoModel: string | null;
  /** 拍的方式跟着模型一起定。 */
  speaking: Speaking | null;
  /** videoModel 是程序定的，见 chooseModel。 */
  modelFromMerge: boolean;
}
type Earlier = Pick<Source, 'id' | 'blocking' | 'video_model' | 'speaking' | 'model_from_merge'>;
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
    .innerJoin('works', 'works.id', 'segments.work_id')
    .select(['segments.id', 'segments.blocking', 'segments.video_model', 'segments.speaking'])
    .select(['segments.model_from_merge', 'works.video_model as work_model'])
    .where('segments.id', '=', anyOf(input.segments))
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
    .select(['id', 'blocking', 'video_model', 'speaking', 'model_from_merge', 'retired_shots'])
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
      return {
        shotIds: group,
        from,
        earlier,
        blocking: isStart ? (start?.blocking ?? '') : (earlier?.blocking ?? ''),
        ...chooseModel(from, earlier),
      };
    });
  return { ...nothing, sources, groups };
}

/**
 * 用哪个视频模型。合成一段：各段真正会用的都一样就照旧，不一样就用作品默认的，由程序定。
 * 拆开：原来各自选的都恢复；合着的时候人又选过模型的，以人后来选的为准。
 */
function chooseModel(
  from: readonly Source[],
  earlier: Earlier | null,
): Pick<Group, 'videoModel' | 'speaking' | 'modelFromMerge'> {
  const [start, ...others] = from;
  if (!start) return { videoModel: null, speaking: null, modelFromMerge: false };
  if (others.length === 0) {
    const kept = start.model_from_merge && earlier ? earlier : start;
    return {
      ...{ videoModel: kept.video_model, speaking: kept.speaking },
      modelFromMerge: kept.model_from_merge,
    };
  }
  const own = new Set(from.map((source) => source.video_model));
  const ways = new Set(from.map((source) => source.speaking));
  return {
    videoModel: own.size === 1 ? start.video_model : null,
    speaking: ways.size === 1 ? start.speaking : null,
    modelFromMerge: true,
  };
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
  const turnsReal: string[] = [];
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
    costs.push(...describeModel(group, content, inOrder, label));
    turnsReal.push(...findTurnsReal(group, content, inOrder, label));
    costs.push(...describeLength(content, label(group.shotIds)));
    if (merged.includes(group)) {
      const { cents, free } = toPart(content);
      const price = free ? '' : `，每个候选 ${(cents / 100).toFixed(2)} 元`;
      costs.push(`以后有一处不满意，要整段一起重做${price}`);
    }
  }
  costs.push(...(await describePrevizes(db, plan.groups, label)));
  return {
    before: inOrder.map(toPart),
    after: after.map(toPart),
    problems: await findProblems(db, plan, after),
    turnsReal,
    costs,
    gains,
  };
}

type LabelOf = (ids: readonly string[]) => string;

/** 白模是照着整段的镜头做的，不能带到新的一段去。留在原来那一段，分回去就还在。 */
async function describePrevizes(
  db: Kysely<Database>,
  groups: readonly Group[],
  label: LabelOf,
): Promise<string[]> {
  const changed = groups.flatMap(({ from, earlier }) => (earlier ? [] : from));
  if (changed.length === 0) return [];
  const rows = await db
    .selectFrom('previzes')
    .select('segment_id')
    .where('in_use', '=', true)
    .where('segment_id', '=', anyOf(changed.map(({ id }) => id)))
    .execute();
  const made = new Set(rows.map((row) => row.segment_id));
  const segments = new Map(changed.map((one) => [one.id, one]));
  return [...segments.values()]
    .filter(({ id }) => made.has(id))
    .map(
      ({ shotIds }) => `${label(shotIds)}的白模留在原来的分法上，改了之后要重新做；分回去就还在`,
    );
}

/** 前面接中文时，英文的名称空一格。 */
const named = ({ label }: { label: string }) => (/^[\x21-\x7e]/.test(label) ? ` ${label}` : label);

/** 换了模型的写明：原来各用哪个，改了之后用哪个。 */
function describeModel(
  { from, earlier, videoModel }: Group,
  content: SegmentContent,
  before: readonly SegmentContent[],
  label: LabelOf,
): string[] {
  const now = content.videoModel;
  const [start] = from;
  const old = earlier && start && findVideoModel(earlier.video_model ?? start.work_model);
  if (from.length === 1 && old && old !== now) {
    const which = label(content.shots.map((shot) => shot.id));
    return [`${which}以前用${named(old)}，合成一段之后又选了${named(now)}，拆开之后用后来选的`];
  }
  const changed = from.flatMap(({ id, shotIds }) => {
    const old = before.find((one) => one.id === id)?.videoModel;
    return old && old !== now ? `${label(shotIds)}现在用${named(old)}` : [];
  });
  if (changed.length === 0) return [];
  const which = videoModel === null ? '作品默认的' : '';
  return [
    from.length > 1
      ? `各段用的视频模型不同，${changed.join('，')}。合起来之后都用${which}${named(now)}`
      : `${changed.join('，')}，改了之后${label(content.shots.map((shot) => shot.id))}用${which}${named(now)}`,
  ];
}

/** 原来不花钱的，改了之后变成真的花钱。 */
const findTurnsReal = (
  { from, shotIds }: Group,
  content: SegmentContent,
  before: readonly SegmentContent[],
  label: LabelOf,
): string[] =>
  describeTurnsReal(
    from.flatMap(({ id, shotIds: own }) => {
      const old = before.find((one) => one.id === id)?.videoModel;
      return old ? [{ ids: own.filter((shot) => shotIds.includes(shot)), old }] : [];
    }),
    content.videoModel,
    label,
  );

const NOT_PAID = [
  ['simulated', '现在用模拟的，不花钱'],
  ['free', '现在用自己部署的，不另外计费'],
] as const;
/** 分法变了，模型也跟着变，例如换回以前用的：哪些镜头从不花钱变成真的花钱。换剧本和撤销时也用。 */
export function describeTurnsReal(
  groups: readonly { ids: readonly string[]; old: VideoModel }[],
  now: VideoModel,
  label: LabelOf,
  when = '改了之后',
): string[] {
  if (!isPaidModel(now)) return [];
  return NOT_PAID.flatMap(([billing, text]) => {
    const ids = groups.flatMap((one) => (billingOf(one.old) === billing ? one.ids : []));
    if (ids.length === 0) return [];
    return [`${label(ids)}${text}。${when}用${named(now)}，生成视频会真的花钱`];
  });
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
    modelLabel: videoModel.label,
    simulated: videoModel.simulated,
    free: videoModel.free,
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
): Promise<Obstacle[]> {
  const busy = await findBusy(
    db,
    plan.sources.map(({ id, shotIds }) => ({ id, label: labelOf(plan, shotIds) })),
    '改',
  );
  const over = plan.groups.flatMap((group, index) => {
    const content = after[index];
    // 拆开只会变少，原来就超过的也要能拆。
    if (!content || group.from.length < 2) return [];
    return [...checkMerged(content.videoModel, content.snapshot), ...findTwoLooks(content)];
  });
  return [...busy, ...over.map((text) => ({ text, place: null }))];
}

export type Obstacle = RegroupPreview['problems'][number];
const HOUR_MS = 60 * 60 * 1000;

/** 因为还有视频没有结果而拒绝。能去处理的，写明去哪里。 */
export const notIdle = ({ text, place }: Obstacle) =>
  new ApiError(409, 'not_ready', text, place ? { place } : {});

/** 模拟的，或者用自己部署的模型做的。 */
const isUnpaid = (job: { model: string; simulated: boolean }) => job.simulated || isFreeJob(job);

/** 还有视频没有结果、或者付了钱还没拿到的段，不能动：动了之后，做好的就不能选用了。 */
export async function findBusy(
  db: Kysely<Database>,
  segments: readonly { id: string; label: string }[],
  action: '改' | '删' | '撤销',
): Promise<Obstacle[]> {
  const pending = await readPendingVideosOf(
    db,
    segments.map(({ id }) => id),
    'all',
  );
  return segments.flatMap(({ id, label }): Obstacle | Obstacle[] => {
    const { waiting = [], paid = [] } = pending.get(id) ?? {};
    if (waiting.length + paid.length === 0) return [];
    const paused = waiting.filter((row) => row.provider_status === 'paused');
    // 停着的等不到结果，要先说怎么办。
    const held = paused.filter(({ status }) => status === 'queued');
    if (held.some((row) => row.confirm_reasons !== null)) {
      const text = `${label}有视频停着，还没有交给供应商，等你确认要不要接着交。先确认或取消它，再${action}`;
      return { text, place: 'held' };
    }
    if (held.length > 0) {
      const text = `${label}有视频因为余额不足停着，还没有交给供应商，等是等不到的。先取消它，或者充值、确认之后等它做好，再${action}`;
      return { text, place: 'held' };
    }
    const atVendor = paused.find(({ status }) => status === 'submitted');
    if (atVendor) {
      const when = resumesOnTopUp(atVendor.problem) ? '充值后' : '恢复后';
      const text = `${label}的视频已经交给供应商，被它暂停着，不能取消。${when}它会接着做，等有了结果，或者到期没有做完，再${action}`;
      return { text, place: 'records' };
    }
    if (waiting.some(({ status }) => ['queued', 'submitting', 'submitted'].includes(status))) {
      const text = `${label}正在生成视频，等它有了结果再${action}，不然做好了也不能选用`;
      return { text, place: null };
    }
    if (waiting.some(({ status }) => status === 'unknown')) {
      const text = `${label}上一次生成有没有成功还不知道，先到生成记录里处理好`;
      return { text, place: 'records' };
    }
    // 由人结束的，供应商可能还在做。没有要人处理的，只能等。
    const until = Math.max(...waiting.map((row) => row.overdue_at?.getTime() ?? 0));
    if (waiting.length > 0) {
      const hours = Math.max(1, Math.ceil((until - Date.now()) / HOUR_MS));
      const text = `${label}上一次生成虽然不再等了，供应商可能还在做，做完会扣费。大约再过 ${hours} 小时就不会了，到时再${action}`;
      return { text, place: null };
    }
    const what = paid.every(isUnpaid) ? '生成好' : '付费';
    const text = `${label}有已经${what}、还没有下载好的视频，先到生成记录里处理好`;
    return { text, place: 'records' };
  });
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
      { count, selected: selections.get(segment_id ?? '') != null },
    ]),
  );
}

// ---- 真的去改 ----

/**
 * 会改生成段里有哪些镜头的操作（合成一段、拆开、新建和删除镜头），都先用它锁住：先是作品，再是场，最后是
 * 场里的各段。锁住之后再读、再核对。
 *
 * 提交任务时锁的是作品，所以要先锁它，否则会一边改分法，一边为原来的段花钱。段也要锁，否则正在保存的站位和
 * 正在换的模型会留在不再用的段上。先后都要一样，不然会互相等。
 */
export async function lockSegments(trx: Transaction<Database>, sceneId: string): Promise<void> {
  const scene = await trx
    .selectFrom('scenes')
    .select('work_id')
    .where('id', '=', sceneId)
    .executeTakeFirst();
  // 没有这一场时，由后面的步骤说明。
  if (!scene) return;
  const lock = (table: 'works' | 'scenes', id: string) =>
    trx.selectFrom(table).select('id').where('id', '=', id).forNoKeyUpdate().execute();
  await lock('works', scene.work_id);
  await lock('scenes', sceneId);
  await trx
    .selectFrom('segments')
    .select('id')
    .where('scene_id', '=', sceneId)
    .orderBy('id')
    .forNoKeyUpdate()
    .execute();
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
    await lockSegments(trx, scene.scene_id);
    const plan = await planRegroup(trx, input);
    const problems = await findProblems(trx, plan, await readGroups(trx, plan));
    if (problems.length > 0) {
      throw new ApiError(
        409,
        'not_ready',
        `没有改：${problems.map(({ text }) => text).join('；')}`,
      );
    }
    for (const group of plan.groups) await putInUse(trx, scene, group);
    for (const { id, shotIds } of plan.sources) await retire(trx, id, shotIds);
    return { segments: await readParts(trx, plan) };
  });
}

/** 让这几个镜头成为一段：接着用以前的，没有就新建。版本加 1，还开着的旧页面就不会盖掉站位。 */
export async function putInUse(
  trx: Transaction<Database>,
  { scene_id, work_id }: { scene_id: string; work_id: string },
  group: Pick<
    Group,
    'shotIds' | 'earlier' | 'blocking' | 'videoModel' | 'speaking' | 'modelFromMerge'
  >,
): Promise<string> {
  const content = {
    blocking: group.blocking,
    video_model: group.videoModel,
    speaking: group.speaking,
    model_from_merge: group.modelFromMerge,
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
  // 站位是舞台写的，换到新的一段也还是舞台写的，以后才跟着换。
  await sql`
    update stages set blockings = blockings || jsonb_build_object(${id}::text, ${group.blocking}::text)
      where scene_id = ${scene_id} and ${group.blocking} = blockings ->> (
        select segment_id::text from shots where id = ${group.shotIds[0] ?? null}
      )`.execute(trx);
  await trx
    .updateTable('shots')
    .set({ segment_id: id })
    .where('id', '=', anyOf(group.shotIds))
    .execute();
  return id;
}

/** 不再用了，写明它拍的是哪几个镜头。 */
export const retire = (trx: Transaction<Database>, id: string, shotIds: string[]) =>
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

/** 和别的镜头合成一段、那一段还没有结果时，不能删其中一个。 */
export async function requireIdle(
  trx: Transaction<Database>,
  segmentId: string,
  shotIds: string[],
) {
  if (shotIds.length < 2) return;
  const rows = await trx
    .selectFrom('shots')
    .select('number')
    .where('id', '=', anyOf(shotIds))
    .orderBy('position')
    .execute();
  const label = `镜头 ${rows.map(({ number }) => number).join('、')} 合成了一段，`;
  const [busy] = await findBusy(trx, [{ id: segmentId, label }], '删');
  if (busy) throw notIdle(busy);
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
      .select(['work_id', 'blocking', 'video_model', 'speaking', 'model_from_merge'])
      .where('id', '=', segmentId)
      .executeTakeFirstOrThrow();
    const earlier = await trx
      .selectFrom('segments')
      .select(['id', 'blocking', 'video_model', 'speaking', 'model_from_merge'])
      .where('scene_id', '=', scene_id)
      .where('retired_shots', '=', sql<string[]>`${left}::uuid[]`)
      .orderBy('updated_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (earlier) {
      const isStart = before[0] === left[0];
      const kept = current.model_from_merge ? earlier : current;
      await putInUse(
        trx,
        { scene_id, work_id: current.work_id },
        {
          shotIds: left,
          earlier,
          blocking: isStart ? current.blocking : earlier.blocking,
          videoModel: kept.video_model,
          speaking: kept.speaking,
          modelFromMerge: kept.model_from_merge,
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
