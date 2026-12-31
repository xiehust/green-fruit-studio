import type { Database } from '@green-fruit/db';
import {
  isPartialSplit,
  isWorkerRunning,
  readJobs,
  readSpendingByShot,
  readSpendingOfShots,
} from '@green-fruit/jobs';
import { modeOf, type SpeechModel, snapshotHash, type VideoModel } from '@green-fruit/models';
import {
  ACTIVE_STATUSES,
  applyRescript,
  type ChangeEffect,
  chooseLook,
  compareScripts,
  type EpisodeRescripts,
  episodeLabel,
  isPaused,
  type ModeCents,
  planRescript,
  proposeShots,
  type Rescript,
  type RescriptChange,
  type RescriptDecision,
  RescriptError,
  type RescriptPlan,
  type RescriptPreview,
  type RescriptShot,
  type RescriptSplit,
  type RescriptSummary,
  type ShotEdit,
  type SpendingByMode,
} from '@green-fruit/shared';
import { type Kysely, sql, type Transaction } from 'kysely';
import pg from 'pg';
import { anyOf } from './any-of.ts';
import { compareCandidates, listCandidates } from './candidates.ts';
import { readConsistently } from './consistent-read.ts';
import { isNameTaken, violatesForeignKey, violatesUnique } from './database-errors.ts';
import { ApiError } from './errors.ts';
import { fingerprintOf } from './freshness.ts';
import { describeTurnsReal } from './regroup.ts';
import { lockEpisode, type RescriptState, readRescriptState } from './rescript-state.ts';
import {
  type BeforeRescript,
  type EpisodeRows,
  findUndoTurnsReal,
  hashOf,
  readLinks,
  readPictureRows,
  readRows,
  readStageRows,
  restoreRows,
  whyNotUndo,
} from './rescript-undo.ts';
import { type Written, writeTarget } from './rescript-write.ts';
import { type Joining, readJoining, readSegments, type SegmentContent } from './segments.ts';
import { readSpeechModels } from './voices.ts';

const noSpending = (): SpendingByMode => ({
  simulated: { reservedCents: 0, settledCents: 0 },
  real: { reservedCents: 0, settledCents: 0 },
});
const noCents = (): ModeCents => ({ simulated: 0, real: 0 });
const addCents = (
  total: ModeCents,
  model: Pick<VideoModel, 'simulated'> & { free?: boolean },
  cents: number,
) => {
  if (model.simulated) total.simulated += cents;
  else if (model.free) total.free = true;
  else total.real += cents;
};

// ---- 对照 ----

/** 新旧两份剧本逐处对照，以及每一处的影响。只读，什么都不改。 */
export const readRescript = (
  db: Kysely<Database>,
  episodeId: string,
  scriptEpisodeId: string,
): Promise<Rescript> =>
  readConsistently(db, async (snapshot) => {
    const state = await readRescriptState(snapshot, episodeId, scriptEpisodeId);
    const plan = planRescript(state.input);
    const rows = await readRows(snapshot, episodeId);
    const { episode, known, limits } = state.input;
    const shots = episode.scenes.flatMap((scene) => scene.shots.map((shot) => ({ shot, scene })));
    const info = await readEpisodeInfo(snapshot, episodeId);
    const toScript = ({ importedAt, ...text }: RescriptState['old']) => ({
      ...text,
      importedAt: importedAt.toISOString(),
    });
    return {
      work: info.work,
      episode: info.episode,
      old: toScript(state.old),
      next: toScript(state.next),
      plan,
      fingerprint: seenOf(state, rows),
      effects: await readEffects(snapshot, state, plan.changes),
      scenes: episode.scenes.map(({ id, location, time }) => ({
        id,
        label: state.sceneLabels.get(id) ?? '',
        location,
        time,
      })),
      shots: shots.map(({ shot: { segmentId, version, source, ...shot }, scene }) => ({
        ...shot,
        sceneId: scene.id,
        mates: shots.flatMap(({ shot: other }) =>
          other.segmentId === segmentId && other.id !== shot.id ? other.number : [],
        ),
        paragraphs: source?.paragraphs ?? [],
      })),
      known,
      limits,
      split: await readSplit(snapshot, state, plan.changes),
      workerRunning: await isWorkerRunning(snapshot),
    };
  });

/** 对照时看到的内容：两份剧本，和这一集现在的样子。 */
const seenOf = ({ old, next }: RescriptState, rows: EpisodeRows) =>
  fingerprintOf([old.id, next.id, hashOf(rows)]);

async function readEpisodeInfo(db: Kysely<Database>, episodeId: string) {
  const row = await db
    .selectFrom('episodes')
    .innerJoin('works', 'works.id', 'episodes.work_id')
    .select(['works.id as work_id', 'works.name', 'episodes.title'])
    .select(
      sql<number>`(
        select count(*)::int from episodes as earlier
        where earlier.work_id = episodes.work_id and earlier.position <= episodes.position
      )`.as('order'),
    )
    .where('episodes.id', '=', episodeId)
    .executeTakeFirst();
  if (!row) throw new ApiError(404, 'not_found', '没有这一集');
  return {
    work: { id: row.work_id, name: row.name },
    episode: {
      id: episodeId,
      label: episodeLabel(row.order, row.title),
      order: row.order,
      title: row.title,
    },
  };
}

/** 模型只拆新加的几段，最近一次的结果。一段一段都在里面的那几处才有。 */
async function readSplit(
  db: Kysely<Database>,
  { next, input }: RescriptState,
  changes: readonly RescriptChange[],
): Promise<RescriptSplit> {
  const [job] = await readJobs(db, { scriptEpisodeId: next.id, isPartial: true });
  const rows = await db
    .selectFrom('partial_breakdowns')
    .innerJoin('jobs', 'jobs.id', 'partial_breakdowns.job_id')
    .select(['partial_breakdowns.paragraphs', 'partial_breakdowns.content'])
    .where('partial_breakdowns.script_episode_id', '=', next.id)
    .where(isPartialSplit, '=', true)
    .orderBy('jobs.created_at', 'desc')
    .orderBy('jobs.id', 'desc')
    .limit(20)
    .execute();
  const { known, limits } = input;
  const proposals: RescriptSplit['proposals'] = {};
  for (const change of changes) {
    if (change.kind !== 'added') continue;
    for (const { paragraphs, content } of rows) {
      const found = proposeShots(
        { content, paragraphs, text: next.paragraphs, known, limits },
        change,
      );
      if (!found) continue;
      proposals[change.key] = found;
      break;
    }
  }
  return { job: job ?? null, proposals };
}

// ---- 影响 ----

/** 这几段现在有哪些没有过期的候选和配音，选用了哪些。 */
interface Fresh {
  /** 任务的编号，和它属于哪一段、哪一句。 */
  candidates: Map<string, string>;
  takes: Map<string, string>;
  selected: Set<string>;
  contents: Map<string, SegmentContent>;
}

async function readFresh(db: Kysely<Database>, segmentIds: readonly string[]): Promise<Fresh> {
  const contents = await readSegments(db, segmentIds);
  const listed = await listCandidates(db, [...contents.keys()]);
  const candidates = new Map<string, string>();
  const selected = new Set<string>();
  const unsure: string[] = [];
  for (const [id, { jobIds, hashes, selection }] of listed) {
    const content = contents.get(id);
    if (!content) continue;
    if (selection) selected.add(selection.jobId);
    // 哈希一样，就一定没有过期，不用细看。
    const hash = snapshotHash(content.snapshot);
    for (const jobId of jobIds) {
      if (hashes.get(jobId) === hash) candidates.set(jobId, id);
      else unsure.push(jobId);
    }
  }
  const compared = await compareCandidates(db, contents, unsure);
  for (const [id, { jobIds }] of listed) {
    for (const jobId of jobIds) {
      if (compared.get(jobId)?.candidate.expired === false) candidates.set(jobId, id);
    }
  }
  const takes = new Map<string, string>();
  for (const content of contents.values()) {
    for (const [lineId, line] of content.takes) {
      if (line.selection) selected.add(line.selection.jobId);
      for (const take of line.takes) if (!take.expired) takes.set(take.jobId, lineId);
    }
  }
  return { candidates, takes, selected, contents };
}

/** 再生成一次大约多少钱，按现在的模型、默认的生成方式和时长算。 */
function videoCents({ videoModel, videoMode, snapshot, ready }: SegmentContent): number {
  const { minSeconds, maxSeconds } = videoModel.capabilities;
  const total = snapshot.shots.reduce((sum, shot) => sum + shot.durationMs, 0) / 1000;
  const seconds = Math.min(maxSeconds, Math.max(minSeconds, Math.ceil(total)));
  // 还缺定稿时拼不出请求，先不算参考图。
  const request = ready ? videoModel.prepare(snapshot).request : null;
  const images = request?.materials.filter((one) => one.kind === 'image').length ?? 0;
  return modeOf(videoModel, videoMode).cents({
    seconds: request?.durationSeconds ?? seconds,
    images,
  });
}
const speechCents = (model: SpeechModel, text: string) => model.cents(model.characters(text));

/** 还没有结果的视频和配音，每段、每句各几个：正在生成的，和停着、等不到结果的。 */
async function readActive(
  db: Kysely<Database>,
  { segmentIds, lineIds }: { segmentIds: readonly string[]; lineIds: readonly string[] },
): Promise<{ active: Counts; held: Counts }> {
  const rows = await db
    .selectFrom('jobs')
    .select(['segment_id', 'line_id', 'status', 'provider_status'])
    // 补现场声时视频已经有了，不算。
    .where('kind', 'in', ['video', 'speech'])
    .where('status', 'in', [...ACTIVE_STATUSES])
    .where((eb) =>
      eb.or([eb('segment_id', '=', anyOf(segmentIds)), eb('line_id', '=', anyOf(lineIds))]),
    )
    .execute();
  const found = { active: new Map<string, number>(), held: new Map<string, number>() };
  for (const { segment_id, line_id, status, provider_status } of rows) {
    const id = segment_id ?? line_id ?? '';
    const count = isPaused({ status, providerStatus: provider_status }) ? found.held : found.active;
    count.set(id, (count.get(id) ?? 0) + 1);
  }
  return found;
}
type Counts = ReadonlyMap<string, number>;
const sumOf = (counts: Counts, ids: Iterable<string>) =>
  [...ids].reduce((sum, id) => sum + (counts.get(id) ?? 0), 0);

/** 一处一处单独看，照着改之后哪些会过期。几处在同一段里时，各自都会写上，合计以预览为准。 */
async function readEffects(
  db: Kysely<Database>,
  { input, workId }: RescriptState,
  changes: readonly RescriptChange[],
): Promise<Rescript['effects']> {
  const shots = new Map(
    input.episode.scenes.flatMap((scene) => scene.shots.map((shot) => [shot.id, shot] as const)),
  );
  const all = [...shots.values()];
  /** 照着改之后，会让哪些合成的一段分开。 */
  const brokenBy = (change: RescriptChange): string[] => {
    const matesOf = (id: string) => {
      const segmentId = shots.get(id)?.segmentId;
      return all.filter((shot) => shot.segmentId === segmentId);
    };
    const own = (ids: readonly string[]) =>
      ids.flatMap((id) => (matesOf(id).length > 1 ? (shots.get(id)?.segmentId ?? []) : []));
    if (change.kind === 'moved') return own(change.splits);
    if (change.kind === 'shot_gone') return own([change.shotId]);
    if (change.kind !== 'added') return [];
    const joins = new Set(change.joins);
    // 新镜头插在一段的中间。
    const at = all.findIndex((shot) => shot.id === change.place?.after);
    const isInside =
      at !== -1 &&
      change.draft.groups.some((group) => group.scene === null) &&
      all[at]?.segmentId === all[at + 1]?.segmentId;
    return [
      ...own(change.joins.filter((id) => matesOf(id).some((mate) => !joins.has(mate.id)))),
      ...(isInside ? own([all[at]?.id ?? '']) : []),
    ];
  };
  const segmentsOf = (change: RescriptChange): string[] => {
    const own = (ids: readonly string[]) => [
      ...new Set(ids.flatMap((id) => shots.get(id)?.segmentId ?? [])),
    ];
    switch (change.kind) {
      case 'title':
        return [];
      case 'added':
        return [...new Set([...own(change.joins), ...brokenBy(change)])];
      case 'scene':
        return own(
          input.episode.scenes
            .filter((scene) => scene.id === change.sceneId)
            .flatMap((scene) => scene.shots.map((shot) => shot.id)),
        );
      case 'moved': {
        const { to } = change;
        const target = input.episode.scenes.find(
          (scene) => to && 'sceneId' in to && scene.id === to.sceneId,
        );
        // 地点和时间都会发给模型。
        const isElsewhere = (id: string) => {
          const from = input.episode.scenes.find((scene) =>
            scene.shots.some((shot) => shot.id === id),
          );
          return target && (from?.locationId !== target.locationId || from.time !== target.time);
        };
        return own([...change.splits, ...change.shotIds.filter(isElsewhere)]);
      }
      default:
        return own([change.shotId]);
    }
  };
  const segmentIds = [...new Set(changes.flatMap(segmentsOf))];
  if (segmentIds.length === 0) return {};
  const { candidates, takes, selected, contents } = await readFresh(db, segmentIds);
  const unfinished = await readActive(db, {
    segmentIds,
    lineIds: changes.flatMap((change) => {
      if (change.kind === 'shot_gone') {
        return shots.get(change.shotId)?.lines.map((line) => line.id) ?? [];
      }
      return change.kind === 'line' ? change.lineId : [];
    }),
  });
  const gone = changes.flatMap((change) =>
    change.kind === 'shot_gone' ? (shots.get(change.shotId) ?? []) : [],
  );
  const spending = await readSpendingByShot(db, gone);
  // 换成了原来不在镜头里的人，照着改会让他出场，参考图也跟着多。
  const joining = await readJoining(db, joinsOf(changes, shots, input.known.characters));
  const voices = new Map(
    (
      await db
        .selectFrom('characters')
        .select(['id', 'voice_id'])
        .where('work_id', '=', workId)
        .execute()
    ).map((one) => [one.id, one.voice_id]),
  );
  const speechOf = await readSpeechModels(db, workId);
  // 配音只看台词和音色。换了人、音色一样的，原来的还能用。
  const voiceOf = (id: string) => voices.get(id) ?? null;

  const effects: Rescript['effects'] = {};
  for (const change of changes) {
    const own = segmentsOf(change);
    // 单独一段的镜头删掉之后，候选留在生成记录里，不算过期。
    const isAlone =
      change.kind === 'shot_gone' && own.every((id) => (contents.get(id)?.shots.length ?? 0) <= 1);
    const segments = isAlone ? [] : own;
    const isRespoken =
      change.kind === 'line' &&
      (change.after.text !== change.before.text ||
        voiceOf(change.after.characterId) !== voiceOf(change.before.characterId));
    const broken = new Set(brokenBy(change));
    const videosOf = (ids: readonly string[]) =>
      [...candidates].flatMap(([jobId, id]) => (ids.includes(id) ? jobId : []));
    const videos = videosOf(segments.filter((id) => !broken.has(id)));
    const unusable = videosOf([...broken]);
    const speeches = [...takes].flatMap(([jobId, id]) =>
      isRespoken && change.lineId === id ? jobId : [],
    );
    const redo = noCents();
    for (const id of segments) {
      const content = contents.get(id);
      const hasVideo = [...candidates.values()].includes(id);
      if (content && hasVideo) {
        const after = joining.get(change.key) ?? content;
        addCents(redo, after.videoModel, videoCents(after));
      }
    }
    if (isRespoken && speeches.length > 0) {
      const model = speechOf(change.after.characterId);
      addCents(redo, model, speechCents(model, change.after.text));
    }
    // 要删掉的镜头还没有结果的也算上：钱已经占着，做完之后只在生成记录里。
    const touched = [
      ...own,
      ...(isRespoken ? [change.lineId] : []),
      ...(change.kind === 'shot_gone'
        ? (shots.get(change.shotId)?.lines.map((line) => line.id) ?? [])
        : []),
    ];
    const effect: ChangeEffect = {
      takes: speeches.length,
      candidates: videos.length,
      selected: [...videos, ...unusable, ...speeches].filter((id) => selected.has(id)).length,
      unusable: unusable.length,
      active: sumOf(unfinished.active, touched),
      held: sumOf(unfinished.held, touched),
      redo,
      spent: change.kind === 'shot_gone' ? (spending.get(change.shotId) ?? noSpending()) : null,
    };
    effects[change.key] = effect;
  }
  return effects;
}

/** 换了说话的人、那个人原来又不出场的，照着改之后镜头里会多一个人。造型和写库时选的一样。 */
function joinsOf(
  changes: readonly RescriptChange[],
  shots: ReadonlyMap<string, RescriptShot>,
  characters: RescriptState['input']['known']['characters'],
): Joining[] {
  return changes.flatMap((change) => {
    if (change.kind !== 'line' && change.kind !== 'line_added') return [];
    const shot = shots.get(change.shotId);
    const { characterId, offscreen } = change.after;
    if (!shot || offscreen || shot.cast.some((one) => one.characterId === characterId)) return [];
    const character = characters.find((one) => one.id === characterId);
    const look = character && chooseLook({ lookId: null }, character);
    if (!look) return [];
    const member = { characterId, lookId: look.id };
    return [{ key: change.key, segmentId: shot.segmentId, shotId: shot.id, member }];
  });
}

// ---- 预览和确认 ----

interface RescriptRequest {
  episodeId: string;
  scriptEpisodeId: string;
  decisions: RescriptDecision[];
  /** 预览时，决定的人看的那份对照。确认时核对的是预览的指纹，里面也有这一集的内容。 */
  seen?: string | undefined;
}
interface Applied extends RescriptPreview {
  state: RescriptState;
  before: BeforeRescript;
  omitted: string[];
}

/**
 * 真的改一遍，再看哪些过期了，所以预览和确认的结果不会不一样。预览时由调用的人撤回。
 */
async function apply(
  trx: Transaction<Database>,
  { episodeId, scriptEpisodeId, decisions, seen }: RescriptRequest,
): Promise<Applied> {
  await lockEpisode(trx, episodeId);
  const state = await readRescriptState(trx, episodeId, scriptEpisodeId);
  if (state.old.id === state.next.id) {
    throw new ApiError(409, 'not_ready', '这一集已经在用这份剧本');
  }
  const rows = await readRows(trx, episodeId);
  // 对照页打开之后，别处可能刚存好别的内容。照着旧的决定改，会把它盖掉。
  if (seen !== undefined && seen !== seenOf(state, rows)) throw changed();
  const plan = compareScripts(state.input);
  const target = applyRescript(state.input, decisions, plan);
  const segmentIds = rows.segments.flatMap(({ id, retired_shots }) => (retired_shots ? [] : id));
  const fresh = await readFresh(trx, segmentIds);
  const unfinished = await readActive(trx, {
    segmentIds,
    lineIds: rows.lines.map((line) => line.id),
  });

  const { scenes } = state.input.episode;
  const oldShots = scenes.flatMap((scene) => scene.shots);
  const segmentOf = new Map(oldShots.map((shot) => [shot.id, shot.segmentId]));
  // 删掉之后就查不到了，所以先记下。
  const kept = new Set(
    target.scenes.flatMap((scene) => scene.shots.flatMap((one) => one.id ?? [])),
  );
  const removedShots = oldShots.filter((shot) => !kept.has(shot.id));
  const keptLines = new Set(
    target.scenes.flatMap((scene) =>
      scene.shots.flatMap((shot) => shot.lines.flatMap((line) => line.id ?? [])),
    ),
  );
  const links = await readLinks(trx, {
    shotIds: removedShots.map((shot) => shot.id),
    // 一个镜头都不剩的段会删掉，包括不再用的。
    segmentIds: rows.segments.flatMap(({ id, retired_shots }) => {
      const own = (retired_shots as string[] | null) ?? [];
      const isLeft =
        own.some((shotId) => kept.has(shotId)) ||
        oldShots.some((shot) => shot.segmentId === id && kept.has(shot.id));
      return isLeft ? [] : id;
    }),
    lineIds: rows.lines.flatMap((line) => (keptLines.has(line.id) ? [] : line.id)),
  });
  const stages = await readStageRows(trx, state.episodeId);
  const pictures = await readPictureRows(trx, state.episodeId);
  const removed = await readSpendingOfShots(trx, withoutSharedSegments(removedShots, oldShots));

  const actions = target.scenes.flatMap((scene) =>
    scene.shots.flatMap(({ id, action: after }) => {
      const own = plan.changes.filter((one) => one.kind === 'action' && one.shotId === id);
      const made = own.filter((one) =>
        decisions.some(({ key, choice }) => key === one.key && choice !== 'keep'),
      );
      const shot = oldShots.find((one) => one.id === id);
      if (!shot || made.length < 2) return [];
      return [{ shotId: shot.id, number: shot.number, before: shot.action, after }];
    }),
  );
  const written = await writeTarget(trx, state, target);
  const now = await readFresh(trx, [...new Set(written.shots.map((shot) => shot.segmentId))]);
  const speechOf = await readSpeechModels(trx, state.workId);
  const seenShots = { fresh, now, unfinished, segmentOf, removed, speechOf };
  const summary = summarize({ state, plan, decisions, written, ...seenShots });
  return {
    state,
    omitted: target.omitted,
    before: { ...rows, ...links, stages, pictures },
    summary,
    actions,
    fingerprint: fingerprintOf([
      state.old.id,
      state.next.id,
      hashOf(rows),
      decisions,
      // 新镜头的编号每次都重新分配，预览的那一次已经撤回了。
      { ...summary, shots: summary.shots.map(({ number, what }) => [number, what]) },
    ]),
  };
}

/** 视频的花费算在整段上。段里还有别的镜头留着时，那一段的不算进删掉的。 */
const withoutSharedSegments = (removed: readonly RescriptShot[], all: readonly RescriptShot[]) =>
  removed.map(({ id, segmentId }) => {
    const isShared = all.some((shot) => shot.segmentId === segmentId && !removed.includes(shot));
    return { id, segmentId: isShared ? id : segmentId };
  });

function summarize({
  state,
  plan,
  decisions,
  written,
  fresh,
  now,
  unfinished,
  segmentOf,
  removed,
  speechOf,
}: {
  state: RescriptState;
  plan: RescriptPlan;
  decisions: readonly RescriptDecision[];
  written: Written;
  fresh: Fresh;
  now: Fresh;
  unfinished: Awaited<ReturnType<typeof readActive>>;
  segmentOf: ReadonlyMap<string, string>;
  removed: SpendingByMode;
  speechOf: (characterId: string) => SpeechModel;
}): RescriptSummary {
  const { input } = state;
  const choiceOf = new Map(decisions.map((one) => [one.key, one.choice]));
  const choices = plan.changes.map(({ key, preset }) => choiceOf.get(key) ?? preset);
  const count = (choice: RescriptDecision['choice']) =>
    choices.filter((one) => one === choice).length;

  const moved = new Set(
    plan.changes.flatMap((change) => {
      const isMade = !['keep', undefined].includes(choiceOf.get(change.key));
      if (change.kind === 'added') return isMade ? change.joins : [];
      return change.kind === 'moved' && isMade ? change.shotIds : [];
    }),
  );
  const shots = written.shots.flatMap(({ id, number, segmentId, edits }) => {
    const before = segmentOf.get(id);
    const what: ShotEdit[] = [
      ...edits,
      ...(moved.has(id) ? (['moved'] as const) : []),
      ...(before !== undefined && before !== segmentId ? (['separated'] as const) : []),
    ];
    return what.length > 0 ? [{ shotId: id, number, what }] : [];
  });

  // 删掉的镜头和台词，结果留在生成记录里，不算过期。
  const lost = (before: ReadonlyMap<string, string>, after: Fresh['takes'], has: Set<string>) =>
    [...before].filter(([jobId, owner]) => has.has(owner) && !after.has(jobId));
  const lines = new Set([...now.contents.values()].flatMap((one) => [...one.takes.keys()]));
  const videos = lost(fresh.candidates, now.candidates, new Set(now.contents.keys()));
  const speeches = lost(fresh.takes, now.takes, lines);
  const redo = noCents();
  // 分开了的段：原来的候选不能再选用，分出来的各段都要重做。
  const parts = Map.groupBy(
    written.shots.filter(({ id, segmentId }) => {
      const before = segmentOf.get(id);
      return before !== undefined && before !== segmentId;
    }),
    (shot) => segmentOf.get(shot.id) ?? '',
  );
  const unusable = [...fresh.candidates].filter(([, id]) => parts.has(id));
  const again = new Set([
    ...videos.map(([, id]) => id),
    ...unusable.flatMap(([, id]) => parts.get(id)?.map((shot) => shot.segmentId) ?? []),
  ]);
  for (const id of again) {
    const content = now.contents.get(id);
    if (content) addCents(redo, content.videoModel, videoCents(content));
  }
  // 分开之后换回以前各自的模型，那时可能选的是要花钱的。
  const numberOf = new Map(written.shots.map(({ id, number }) => [id, number]));
  const turnsReal = [...parts].flatMap(([from, own]) => {
    const old = fresh.contents.get(from)?.videoModel;
    const groups = Map.groupBy(own, (shot) => shot.segmentId);
    return [...groups].flatMap(([id, inside]) => {
      const content = now.contents.get(id);
      if (!old || !content) return [];
      return describeTurnsReal(
        [{ ids: inside.map((shot) => shot.id), old }],
        content.videoModel,
        (ids) => `镜头 ${ids.map((one) => numberOf.get(one) ?? '?').join('、')} `,
      );
    });
  });
  const lineOf = new Map(
    [...now.contents.values()].flatMap(({ shots: own }) =>
      own.flatMap((shot) => shot.lines.map((line) => [line.id, line] as const)),
    ),
  );
  const respoken = new Set(speeches.map(([, id]) => id));
  for (const id of respoken) {
    const line = lineOf.get(id);
    if (!line) continue;
    const model = speechOf(line.characterId);
    addCents(redo, model, speechCents(model, line.text));
  }
  const create = noCents();
  const added = written.shots.filter((shot) => shot.edits.includes('added'));
  for (const id of new Set(added.map((shot) => shot.segmentId))) {
    const content = now.contents.get(id);
    if (!content) continue;
    addCents(create, content.videoModel, videoCents(content));
    for (const line of content.shots.flatMap((shot) => shot.lines)) {
      const model = speechOf(line.characterId);
      addCents(create, model, speechCents(model, line.text));
    }
  }
  const touched = new Set([
    ...again,
    ...respoken,
    ...written.shots.flatMap(({ id, edits }) =>
      edits.length > 0 ? (segmentOf.get(id) ?? []) : [],
    ),
  ]);
  // 删掉的镜头正在生成的，钱已经占着，也写出来。
  const lostIds = written.removed.flatMap(({ segmentId, lines: own }) => [
    segmentId,
    ...own.map((line) => line.id),
  ]);
  return {
    followed: count('follow'),
    written: count('own'),
    kept: count('keep'),
    title: titleChange(plan.changes, decisions),
    scenes: [
      ...written.scenes.flatMap((scene) => {
        const old = input.episode.scenes.find((one) => one.id === scene.id);
        const label = state.sceneLabels.get(scene.id) ?? '';
        if (old && !scene.isChanged) return [];
        return [
          {
            label: scene.isNew ? `新的一场 · ${scene.location}` : label,
            what: [scene.isNew ? '新加' : '改了地点或时间'],
          },
        ];
      }),
      ...written.removedScenes.map((scene) => ({
        label: state.sceneLabels.get(scene.id) ?? '',
        what: ['标题删掉了，里面也没有镜头了，去掉'],
      })),
    ],
    shots: [
      ...shots,
      ...written.removed.map(({ number }) => ({
        shotId: null,
        number,
        what: ['removed' as const],
      })),
    ],
    newCharacters: written.newCharacters,
    newLocations: written.newLocations,
    expiring: {
      takes: speeches.length,
      candidates: videos.length,
      selected: [...videos, ...speeches].filter(([jobId]) => fresh.selected.has(jobId)).length,
      active: sumOf(unfinished.active, new Set([...touched, ...lostIds])),
      held: sumOf(unfinished.held, new Set([...touched, ...lostIds])),
    },
    unusable: {
      candidates: unusable.length,
      selected: unusable.filter(([jobId]) => fresh.selected.has(jobId)).length,
    },
    ...(turnsReal.length > 0 ? { turnsReal } : {}),
    redo,
    create,
    removed,
  };
}

function titleChange(
  changes: readonly RescriptChange[],
  decisions: readonly RescriptDecision[],
): RescriptSummary['title'] {
  const change = changes.find((one) => one.kind === 'title');
  const decision = decisions.find((one) => one.key === 'title');
  if (!change || !decision || decision.choice === 'keep') return null;
  const own = decision.own && 'title' in decision.own ? decision.own.title : change.after;
  return { before: change.before, after: decision.choice === 'own' ? own : change.after };
}

/** 只用来撤回预览，不是错误。 */
class Rollback extends Error {
  readonly preview: RescriptPreview;
  constructor({ summary, actions, fingerprint }: RescriptPreview) {
    super('撤回');
    this.preview = { summary, actions, fingerprint };
  }
}

/** 按这些决定改，会改哪些、多少结果会过期、大约多少钱。什么都不会写下来。 */
export async function previewRescript(
  db: Kysely<Database>,
  request: RescriptRequest,
): Promise<RescriptPreview> {
  return inTransaction(db, async (trx) => {
    throw new Rollback(await apply(trx, request));
  }).catch((error) => {
    if (error instanceof Rollback) return error.preview;
    throw error;
  });
}

/**
 * 一个事务里全部改好，或者一处都不改。看到的预览之后，这一集、候选或选用又变过，就停下来。同一个请求
 * 编号只执行一次，重复提交返回第一次的结果。
 */
export async function confirmRescript(
  db: Kysely<Database>,
  {
    requestId,
    fingerprint,
    userId,
    ...request
  }: {
    requestId: string;
    fingerprint: string;
    userId: string;
    episodeId: string;
    scriptEpisodeId: string;
    decisions: RescriptDecision[];
  },
): Promise<{ created: boolean }> {
  const { episodeId } = request;
  if (await findDone(db, requestId, episodeId)) return { created: false };
  try {
    await inTransaction(db, async (trx) => {
      const { state, summary, before, omitted, fingerprint: now } = await apply(trx, request);
      if (now !== fingerprint) throw changed();
      await trx
        .insertInto('rescripts')
        .values({
          request_id: requestId,
          work_id: state.workId,
          episode_id: episodeId,
          from_script_episode_id: state.old.id,
          to_script_episode_id: state.next.id,
          summary: JSON.stringify(summary),
          omitted,
          before: JSON.stringify(before),
          after_hash: hashOf(await readRows(trx, episodeId)),
          created_by: userId,
        })
        .execute();
    });
    return { created: true };
  } catch (error) {
    // 同一个请求同时到了两次，前一次已经改好了，后一次看到的就不一样。
    if (await findDone(db, requestId, episodeId)) return { created: false };
    if (violatesUnique(error, 'rescripts_request_id_key')) return { created: false };
    // 同样的决定预览过，那时是成立的。
    if (error instanceof ApiError && error.code === 'invalid_input') throw changed();
    throw error;
  }
}

const changed = () =>
  new ApiError(
    409,
    'version_conflict',
    '你看过之后，这一集或者它的候选又变过，一处都没有改。请看过最新的再确认',
  );

async function findDone(db: Kysely<Database>, requestId: string, episodeId: string) {
  const row = await db
    .selectFrom('rescripts')
    .select('episode_id')
    .where('request_id', '=', requestId)
    .executeTakeFirst();
  if (row && row.episode_id !== episodeId) {
    throw new ApiError(409, 'request_reused', '这个请求编号已经用在另一集上，没有改。请再确认一次');
  }
  return row !== undefined;
}

const RETRIES = 3;
/** 和别的保存互相等着的时候，数据库会停掉其中一个。什么都还没有写，所以可以直接再来一次。 */
async function inTransaction<T>(
  db: Kysely<Database>,
  run: (trx: Transaction<Database>) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await db.transaction().execute(run);
    } catch (error) {
      if (error instanceof RescriptError) throw new ApiError(400, 'invalid_input', error.message);
      if (error instanceof pg.DatabaseError && error.code === '40P01') {
        if (attempt < RETRIES) continue;
        throw new ApiError(409, 'busy', '这一集正在别处修改，没有改。请过一会儿再试');
      }
      // 读过之后、写入之前，角色或地点刚好在别处新建、改名或删除了。
      if (isNameTaken(error) || violatesForeignKey(error)) throw changed();
      throw error;
    }
  }
}

// ---- 记录和撤销 ----

const LATER = { text: '之后又换过剧本，要先撤销后面的', place: null };

export const readRescripts = (db: Kysely<Database>, episodeId: string): Promise<EpisodeRescripts> =>
  readConsistently(db, async (snapshot) => {
    const { episode } = await readEpisodeInfo(snapshot, episodeId);
    const rows = await snapshot
      .selectFrom('rescripts as one')
      .innerJoin('users', 'users.id', 'one.created_by')
      .leftJoin('users as undoer', 'undoer.id', 'one.undone_by')
      .innerJoin('script_episodes as old', 'old.id', 'one.from_script_episode_id')
      .innerJoin('scripts as from', 'from.id', 'old.script_id')
      .innerJoin('script_episodes as new', 'new.id', 'one.to_script_episode_id')
      .innerJoin('scripts as to', 'to.id', 'new.script_id')
      .select(['one.id', 'one.request_id', 'one.summary', 'one.created_at'])
      .select(['one.from_script_episode_id', 'one.to_script_episode_id', 'one.undone_at'])
      .select(['users.username', 'undoer.username as undoer', 'from.name as from', 'to.name as to'])
      .where('one.episode_id', '=', episodeId)
      .orderBy('one.created_at', 'desc')
      .orderBy('one.id', 'desc')
      .execute();
    const last = rows.find((row) => row.undone_at === null);
    const why = last && (await whyNotUndo(snapshot, episodeId, last.id));
    const turnsReal = last && !why ? await findUndoTurnsReal(snapshot, episodeId, last.id) : [];
    return {
      episode,
      records: rows.map((row) => ({
        id: row.id,
        requestId: row.request_id,
        from: row.from,
        to: row.to,
        fromScriptEpisodeId: row.from_script_episode_id,
        toScriptEpisodeId: row.to_script_episode_id,
        at: row.created_at.toISOString(),
        by: row.username,
        summary: row.summary,
        undone: row.undone_at && { at: row.undone_at.toISOString(), by: row.undoer ?? '' },
        undo: row.undone_at
          ? null
          : row !== last
            ? { can: false, why: LATER.text, place: null, turnsReal: [] }
            : { can: !why, why: why?.text ?? '', place: why?.place ?? null, turnsReal },
      })),
    };
  });

/** 整个撤销。之后又改过这一集、或者新镜头又生成过的不能撤销。重复提交没有影响。 */
export async function undoRescript(
  db: Kysely<Database>,
  { id, userId }: { id: string; userId: string },
): Promise<string> {
  const record = await db
    .selectFrom('rescripts')
    .select('episode_id')
    .where('id', '=', id)
    .executeTakeFirst();
  if (!record) throw new ApiError(404, 'not_found', '没有这次记录');
  const { episode_id: episodeId } = record;
  await inTransaction(db, async (trx) => {
    await lockEpisode(trx, episodeId);
    const all = await trx
      .selectFrom('rescripts')
      .select(['id', 'after_hash', 'before', 'undone_at'])
      .where('episode_id', '=', episodeId)
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .execute();
    const found = all.find((row) => row.id === id);
    if (!found || found.undone_at) return;
    const isLast = all.find((row) => row.undone_at === null) === found;
    const why = isLast ? await whyNotUndo(trx, episodeId, id) : LATER;
    if (why) {
      const place = why.place ? { place: why.place } : {};
      throw new ApiError(409, 'version_conflict', why.text, place);
    }
    const { links, selections, previzes, stages, pictures, ...before } =
      found.before as BeforeRescript;
    await restoreRows(trx, episodeId, {
      ...before,
      links,
      selections,
      ...(previzes ? { previzes } : {}),
      ...(stages ? { stages } : {}),
      ...(pictures ? { pictures } : {}),
    });
    // 前一次换剧本之后没有改过的，现在又回到了那时的样子，仍然能接着撤销。
    const previous = all.find((row) => row.undone_at === null && row.id !== id);
    if (previous?.after_hash === hashOf(before)) {
      await trx
        .updateTable('rescripts')
        .set({ after_hash: hashOf(await readRows(trx, episodeId)) })
        .where('id', '=', previous.id)
        .execute();
    }
    await trx
      .updateTable('rescripts')
      .set({ undone_by: userId, undone_at: sql<Date>`now()` })
      .where('id', '=', id)
      .execute();
  });
  return episodeId;
}
