import type { Database } from '@green-fruit/db';
import { isStuck, type NewJob, readBudget, readPendingVideosOf } from '@green-fruit/jobs';
import {
  findVideoModel,
  isEnglishProblem,
  isLateStartNote,
  isPrevizProblem,
  isPrevizWarning,
  previzOf,
  SIMULATED_SPEECH,
  usageOf,
  VIDEO_MODELS,
  type VideoModel,
  videoModelId,
  videoModelOf,
  withSeed,
} from '@green-fruit/models';
import { checkVideoModel, type ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  BATCH_JOBS_MAX,
  BATCH_SEGMENTS_MAX,
  type BatchBlocked,
  type BatchItem,
  type BatchPlace,
  type BatchProgress,
  type BatchQuote,
  type BatchReason,
  type BatchScope,
  type BatchSpeech,
  type BatchTotal,
  type BatchWarning,
  type Budget,
  type batchQuoteSchema,
  type SegmentPreview,
  type ShotLink,
  sceneLabel,
  spentCents,
  unrecordedWarning,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import type { z } from 'zod';
import { anyOf } from './any-of.ts';
import { compareCandidates } from './candidates.ts';
import { readSectionOf } from './episodes.ts';
import { ApiError } from './errors.ts';
import { fingerprintOf } from './freshness.ts';
import {
  assembleQuote,
  isOpeningWarning,
  isSoundNote,
  quoteLines,
  type SpeechQuote,
  summarizePending,
  type VideoQuote,
} from './quotes.ts';
import { openedOf, readSegments, type SegmentContent } from './segments.ts';
import { readMadeStages, type SegmentStage } from './stages.ts';

type Options = z.output<typeof batchQuoteSchema>;

interface ScopeSegment {
  segmentId: string;
  sceneId: string;
  sceneLabel: string;
  shots: ShotLink[];
}

/** 报价，和照着它提交时要建的任务。两样一起算出，所以看到的就是提交的。 */
export interface PlannedBatch {
  quote: BatchQuote;
  jobs: NewJob[];
  /** 报价时看过各段的哪些视频任务，见 readPendingVideosOf 的 seen。 */
  pending: { segmentId: string; seen: string[] }[];
}

/**
 * 逐段看这一次要做什么、多少钱、什么不能做。要在 readConsistently 里调用。
 * 不管几段，查询的次数都一样。
 */
export async function planBatch(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  options: Options,
): Promise<PlannedBatch> {
  if (options.videoModel && !findVideoModel(options.videoModel)) {
    throw new ApiError(400, 'invalid_input', '没有这个视频模型，请重新选择');
  }
  const { workId, segments } = await readScope(db, options.scope);
  if (segments.length > BATCH_SEGMENTS_MAX) {
    const message = `一次最多 ${BATCH_SEGMENTS_MAX} 段，这里有 ${segments.length} 段。请一场一场地做`;
    throw new ApiError(400, 'invalid_input', message);
  }
  const ids = segments.map(({ segmentId }) => segmentId);
  const { videoModel, withoutOpenings } = options;
  const contents = await readSegments(db, ids, { videoModel, withoutOpenings });
  const lines = await quoteLines(
    db,
    runtime,
    workId,
    [...contents.values()].flatMap(({ shots }) => shots),
  );
  const stages = await readMadeStages(db, contents);
  const pending = await readPendingVideosOf(db, ids, 'all');
  const unfinished = await readUnfinished(db, workId, ids, lines);
  const accesses = new Map<VideoModel, Awaited<ReturnType<typeof checkVideoModel>>>();
  // 没有用到的也查，这样换了选项，basis 也不变。模型只有几个。
  for (const model of VIDEO_MODELS) {
    accesses.set(model, await checkVideoModel(db, runtime, model));
  }

  const filmed = await readFilmed(db, contents);

  const planner = new Planner(options, runtime, {
    filmed,
    lines: new Map(lines.map((line) => [line.lineId, line])),
    stages,
    pending,
    unfinished,
    workId,
    accesses,
  });
  const planned = segments.flatMap((segment) => {
    const content = contents.get(segment.segmentId);
    return content ? [planner.plan(segment, content)] : [];
  });
  const ownModels = await readOwnModels(db, ids);
  const chosen = planned.filter(({ item }) => item?.included);
  const jobs = toJobs(chosen, options.candidates);
  if (jobs.length > BATCH_JOBS_MAX) {
    const message = `一次最多提交 ${BATCH_JOBS_MAX} 个任务，这里有 ${jobs.length} 个。请分几次做`;
    throw new ApiError(400, 'invalid_input', message);
  }
  const budget = await readBudget(db, workId);
  return {
    jobs,
    pending: chosen.flatMap(({ item, seen }) =>
      item?.video ? [{ segmentId: item.segmentId, seen }] : [],
    ),
    quote: {
      workId,
      items: planned.flatMap(({ item }) => item ?? []),
      blocked: planned.flatMap(({ blocked }) => blocked ?? []),
      skippedOpenings: planned.flatMap(({ item, blocked }) => {
        const own = item ?? blocked;
        return own && contents.get(own.segmentId)?.opening?.isSkipped ? own.shots : [];
      }),
      basis: segments.flatMap(({ segmentId, shots }) => {
        const content = contents.get(segmentId);
        const model = ownModels.get(segmentId);
        if (!content || !model) return [];
        return [
          {
            ...{ segmentId, shots },
            modelLabel: findVideoModel(model)?.label ?? '已经没有的模型',
            mode: content.videoMode,
            fingerprint: fingerprintOf(planner.basisOf(content)),
            contentFingerprint: fingerprintOf(writtenOf(content.snapshot)),
          },
        ];
      }),
      done: planned.filter(({ item, blocked, isExpired }) => !item && !blocked && !isExpired)
        .length,
      expired: planned.filter(({ isExpired }) => isExpired).length,
      ...toTotals(chosen, budget),
      budget,
      submitMinutes: minutesOf(chosen, options.candidates),
      fingerprint:
        jobs.length === 0
          ? null
          : fingerprintOf([options.candidates, chosen.map(({ basis }) => basis)]),
      recent: await readRecent(db, ids, lines),
      queued: await readQueued(db, ids, lines),
    },
  };
}

// ---- 有哪些段 ----

/** 这一次的全部段，按先后，以及它们属于哪部作品。 */
export async function readScope(
  db: Kysely<Database>,
  scope: BatchScope,
): Promise<{ workId: string; segments: ScopeSegment[] }> {
  const rows = await db
    .selectFrom('shots')
    .innerJoin('scenes', 'scenes.id', 'shots.scene_id')
    .innerJoin('locations', 'locations.id', 'scenes.location_id')
    .innerJoin('works', 'works.id', 'shots.work_id')
    .select(['shots.id', 'shots.number', 'shots.segment_id', 'shots.scene_id', 'shots.work_id'])
    .select(['scenes.time', 'locations.name as location', 'works.work_kind'])
    .select('scenes.episode_id')
    .select(
      sql<number>`(
        select count(*)::int from scenes as earlier
        where earlier.episode_id = scenes.episode_id and earlier.position <= scenes.position
      )`.as('scene_order'),
    )
    .$if(scope.kind === 'episode', (query) =>
      query.where('scenes.episode_id', '=', scope.kind === 'episode' ? scope.id : ''),
    )
    .$if(scope.kind === 'scene', (query) =>
      query.where('scenes.id', '=', scope.kind === 'scene' ? scope.id : ''),
    )
    .$if(scope.kind === 'segments', (query) =>
      query.where('shots.segment_id', '=', anyOf(scope.kind === 'segments' ? scope.ids : [])),
    )
    .orderBy('scenes.episode_id')
    .orderBy('scenes.position')
    .orderBy('shots.position')
    .execute();
  const [one] = rows;
  // MV 的一个镜头独占一场，按歌的段落分组，不说第几场。
  const groups = one?.work_kind === 'mv' ? await readSectionOf(db, one.episode_id) : null;
  const segments = [...Map.groupBy(rows, (row) => row.segment_id)].map(
    ([segmentId, own]): ScopeSegment => {
      const [first] = own as [(typeof own)[number]];
      return {
        segmentId,
        sceneId: first.scene_id,
        sceneLabel: sceneLabel(first.scene_order, first.location, first.time),
        ...groups?.get(first.scene_id),
        shots: own.map(({ id, number }) => ({ id, number })),
      };
    },
  );
  if (scope.kind === 'segments') {
    if (segments.length !== new Set(scope.ids).size) {
      throw new ApiError(404, 'not_found', '有一段已经不在了，请刷新');
    }
    // 预算按作品算，所以一次只能做一部的。
    if (new Set(rows.map((row) => row.work_id)).size > 1) {
      throw new ApiError(400, 'invalid_input', '一次只能选同一部作品里的镜头');
    }
  }
  const workId = rows[0]?.work_id ?? (await findOwner(db, scope));
  if (!workId) {
    const what = scope.kind === 'scene' ? '这一场' : '这一集';
    throw new ApiError(404, 'not_found', `没有${what}`);
  }
  return { workId, segments };
}

/** 还没有镜头时，从场或集找到作品。 */
async function findOwner(db: Kysely<Database>, scope: BatchScope): Promise<string | undefined> {
  if (scope.kind === 'segments') return undefined;
  const row = await db
    .selectFrom(scope.kind === 'scene' ? 'scenes' : 'episodes')
    .select('work_id')
    .where('id', '=', scope.id)
    .executeTakeFirst();
  return row?.work_id;
}

/** 每段自己用的视频模型，没有另选时是作品默认的。选项里统一换了模型时，读到的内容里就没有它了。 */
async function readOwnModels(
  db: Kysely<Database>,
  segmentIds: readonly string[],
): Promise<Map<string, string>> {
  const rows = await db
    .selectFrom('segments')
    .innerJoin('works', 'works.id', 'segments.work_id')
    .select((eb) => [
      'segments.id',
      eb.fn.coalesce('segments.video_model', 'works.video_model').as('model'),
    ])
    .where('segments.id', '=', anyOf(segmentIds))
    .execute();
  return new Map(rows.map(({ id, model }) => [id, model]));
}

// ---- 逐段看要做什么 ----

/** 还没有写明是哪个镜头。 */
type Reason = Omit<BatchReason, 'shotId'> & { shotId?: string };
interface Unfinished {
  id: string;
  needsPerson: boolean;
  /** 余额不足停在队里，还没有交给供应商。 */
  isHeld: boolean;
  /** 在自己部署的机器上，不收钱。 */
  isFree: boolean;
}
interface Known {
  /** 选好的开场图之后变了什么，按镜头。 */
  /** 已经照现在选的那张开场图拍过的段，拍好的里面有没有还没过期的。 */
  filmed: ReadonlyMap<string, 'fresh' | 'expired'>;
  workId: string;
  lines: ReadonlyMap<string, SpeechQuote>;
  stages: ReadonlyMap<string, SegmentStage>;
  pending: Awaited<ReturnType<typeof readPendingVideosOf>>;
  unfinished: { videos: ReadonlyMap<string, Unfinished>; lines: ReadonlyMap<string, Unfinished> };
  accesses: ReadonlyMap<VideoModel, Awaited<ReturnType<typeof checkVideoModel>>>;
}
interface Planned {
  item: BatchItem | null;
  blocked: BatchBlocked | null;
  /** 有候选，但可能过期，这一次不做。 */
  isExpired: boolean;
  speech: SpeechQuote[];
  video: { quote: VideoQuote; model: VideoModel } | null;
  seen: string[];
  /** 写进指纹的内容。 */
  basis: unknown;
}

const centsOf = (lines: readonly SpeechQuote[]) => lines.reduce((sum, line) => sum + line.cents, 0);
function describeSpeech(todo: readonly SpeechQuote[]): BatchSpeech {
  const real = todo.filter((line) => !line.simulated);
  return {
    lines: todo.length,
    characters: todo.reduce(
      (sum, { job }) => sum + SIMULATED_SPEECH.characters(job?.input.text ?? ''),
      0,
    ),
    cents: centsOf(todo),
    real: {
      ...{ lines: real.length, cents: centsOf(real) },
      voices: [...new Set(real.flatMap(({ voice }) => voice?.name ?? []))],
    },
  };
}

class Planner {
  readonly #options: Options;
  readonly #excluded: ReadonlySet<string>;
  readonly #runtime: ModelRuntime;
  readonly #known: Known;

  constructor(options: Options, runtime: ModelRuntime, known: Known) {
    this.#options = options;
    this.#excluded = new Set(options.exclude);
    this.#runtime = runtime;
    this.#known = known;
  }

  plan(segment: ScopeSegment, content: SegmentContent): Planned {
    const speech = this.#planSpeech(content);
    const video = this.#planVideo(content, speech.todo);
    const reasons = [
      ...speech.reasons,
      ...video.reasons.map((reason) => ({ shotId: segment.shots[0]?.id ?? '', ...reason })),
    ];
    const { todo } = speech;
    const seen = this.#known.pending.get(content.id)?.seen ?? [];
    const speechCents = centsOf(todo);
    const videoCents = (video.item?.cents ?? 0) * this.#options.candidates;
    const item: BatchItem | null =
      todo.length > 0 || video.item
        ? {
            ...segment,
            included: !this.#excluded.has(segment.segmentId),
            speech: todo.length > 0 ? describeSpeech(todo) : null,
            video: video.item,
            videoLater: video.isLater,
            cents: speechCents + videoCents,
            warnings: [...speech.warnings, ...video.warnings],
          }
        : null;
    return {
      item,
      blocked: reasons.length > 0 ? { ...segment, reasons } : null,
      isExpired: video.isExpired,
      speech: todo,
      video: video.quote ? { quote: video.quote, model: content.videoModel } : null,
      seen,
      basis: [
        segment.segmentId,
        todo.map((line) => line.fingerprint),
        video.item && [video.quote?.preview.quote?.fingerprint, seen],
      ],
    };
  }

  /**
   * 不管选项怎么选，这一段能不能做、要多少钱，都由这里面的内容决定，所以不能看 #options。只写结果，不写原因和
   * 文字：别处改了几个字、价格和能不能做都没有变时，不用打断主人。
   */
  basisOf(content: SegmentContent): unknown {
    const lines = content.shots.flatMap((shot) =>
      shot.lines.flatMap(({ id, characterId }) => {
        const line = this.#known.lines.get(id);
        if (!line || line.take) return [];
        const canSpeak = [false, true].map(
          (remake) => this.#whyNotSpeak({ ...line, characterId }, remake) === null,
        );
        return [[id, canSpeak, canSpeak.includes(true) && [line.cents, line.voice?.id]]];
      }),
    );
    const stage = this.#known.stages.get(content.id)?.stage;
    const isDone = (stage && stage !== 'expired') || this.#whyWait(content.id);
    const { opening } = content;
    const filmed = this.#known.filmed.get(content.id) ?? null;
    // 有候选了，只拍开场图时仍然可能要拍，所以这时也要算。
    if (isDone && (!opening || filmed === 'fresh')) return [lines, null];
    const isSpoken = content.speechProblems.length === 0;
    const contentKey = fingerprintOf([content.snapshot, ...(opening ? [opening] : [])]);
    const canOpen = opening?.use.fromOpening === true && content.shots.length === 1;
    const offers = VIDEO_MODELS.map((model) => {
      const access = this.#known.accesses.get(model);
      if (!content.ready || !access || 'problem' in access) return null;
      const size =
        opening && canOpen && model.opensFrom
          ? sizeOf(
              model,
              openedOf(content.spoken ?? content.snapshot, opening),
              `${contentKey} 开场图`,
            )
          : sizeOf(model, content.snapshot, contentKey);
      if (!size) return null;
      return [size.seconds, model.modes.map((spec) => [spec.mode, spec.cents(size)])];
    });
    // 照标准音说的不用配音。和用哪个模型有没有关系，由上面的报价说。
    const { own, workDefault, missing } = content.speaking;
    const canSpeak = (own ?? workDefault) === 'own' && missing.length === 0;
    return [
      lines,
      [stage === 'expired', isSpoken, offers, ...(canSpeak ? ['own'] : [])],
      ...(opening ? [[canOpen, filmed, Boolean(isDone)]] : []),
    ];
  }

  /** 没有能用的配音的台词：能配的，和不能配的原因。 */
  #planSpeech({ shots, speaking, opening, sung }: SegmentContent) {
    const todo: SpeechQuote[] = [];
    const reasons: BatchReason[] = [];
    // 照标准音说的用不到配音，不替主人花这份钱；还差东西的，由视频那边说差什么。
    const isLater = this.#options.fromOpenings || opening?.isUsed;
    if (!this.#options.speech || speaking.isUsed || speaking.isStuck || isLater) {
      return { todo, reasons, warnings: [] };
    }
    let replaced = 0;
    for (const shot of shots) {
      const waiting = shot.lines.flatMap(({ id, characterId }) => {
        const line = this.#known.lines.get(id);
        return line && !line.take && !sung.has(id) ? [{ ...line, characterId }] : [];
      });
      const byReason = Map.groupBy(waiting, (line) => {
        const reason = this.#whyNotSpeak(line, this.#options.remakeExpired);
        return reason && JSON.stringify([reason.text, reason.place]);
      });
      for (const [key, own] of byReason) {
        if (key === null) {
          todo.push(...own);
          replaced += own.filter((line) => line.selection).length;
          continue;
        }
        const [text, place] = JSON.parse(key) as [string, BatchPlace];
        reasons.push({
          text: `镜头 ${shot.number} 有 ${own.length} 句台词${text}`,
          place,
          shotId: shot.id,
        });
      }
    }
    const warnings =
      replaced > 0
        ? [plainly(`有 ${replaced} 句选用过旧的配音，新的做好之后，要在“配音”里换上`)]
        : [];
    return { todo, reasons, warnings };
  }

  #whyNotSpeak(line: SpeechQuote & { characterId: string }, remakeExpired: boolean): Reason | null {
    const speech: BatchPlace = { kind: 'speech', id: null };
    const job = this.#known.unfinished.lines.get(line.lineId);
    if (line.pending) {
      const place: BatchPlace = job ? { kind: 'job', id: job.id } : speech;
      return job?.needsPerson
        ? { text: '的上一次配音还等你处理，先处理它，免得再花一次钱', place }
        : { text: '正在配音', place };
    }
    if (line.takes.some((take) => take.uploaded)) {
      return {
        text: '用的是自己的录音，可能过期。请听一下再确认继续用，或者重新录',
        place: speech,
      };
    }
    if (line.takes.some((take) => !take.expired)) {
      return { text: '已经有新的配音，请选用它', place: speech };
    }
    if (line.takes.length > 0 && !remakeExpired) {
      return { text: '的配音可能过期，请确认继续用，或者重做', place: speech };
    }
    if (line.problem) {
      return {
        text: `不能配：${line.problem}`,
        place: { kind: 'character', id: line.characterId },
      };
    }
    return null;
  }

  /** 还没有候选的段，以及选了重做时可能过期的段。 */
  #planVideo(content: SegmentContent, speaking: readonly SpeechQuote[]) {
    const nothing = {
      item: null,
      quote: null,
      isLater: false,
      isExpired: false,
      reasons: [] as Reason[],
      warnings: [] as BatchWarning[],
    };
    if (!this.#options.video) return nothing;
    const stage = this.#known.stages.get(content.id)?.stage;
    const { opening } = content;
    const { fromOpenings, remakeExpired } = this.#options;
    if (fromOpenings) {
      if (!opening) return nothing;
      if (!opening.isUsed) {
        const text = opening.why || '选的是照老办法拍，不从开场图开始';
        const place: BatchPlace = { kind: 'shot', id: null };
        return { ...nothing, reasons: [{ text, place, shotId: opening.shotId }] };
      }
    }
    // 只看照现在这张拍的：照别的图、照老办法拍的过没过期，都不算。
    const filmed = this.#known.filmed.get(content.id);
    const isExpired = fromOpenings ? filmed === 'expired' : stage === 'expired';
    if (isExpired ? !remakeExpired : fromOpenings ? filmed : stage)
      return { ...nothing, isExpired };

    const going = this.#whyWait(content.id);
    if (going) return { ...nothing, reasons: [going] };

    const { videoModel } = content;
    const access = this.#known.accesses.get(videoModel) ?? { problem: '现在不能用这个模型' };
    const pending = this.#known.pending.get(content.id) ?? { waiting: [], paid: [], seen: [] };
    const quote = assembleQuote(
      this.#runtime,
      { ...content, videoMode: this.#options.mode ?? content.videoMode },
      {
        ...{ access, pending: summarizePending(pending) },
      },
    );
    const { preview, unfilled, unspoken } = quote;
    const toReason = (text: string): Reason => {
      const link = content.links.find((one) => one.text === text);
      // 平常用的模型不看英文时，写英文的那一块藏着，所以要直接到那里，不能只到镜头页。
      if (link?.kind === 'english' || isEnglishProblem(text)) {
        return { text, place: { kind: 'english', id: null }, ...(link ? { shotId: link.id } : {}) };
      }
      if (isPrevizProblem(text)) return { text, place: { kind: 'previz', id: null } };
      if (!link) return { text, place: { kind: 'shot', id: null } };
      // 台词在哪个镜头，就去哪个镜头，不一定是这一段的第一个。
      return link.kind === 'speech'
        ? { text, place: { kind: 'speech', id: null }, shotId: link.id }
        : { text, place: { kind: link.kind, id: link.id } };
    };
    const reasons = unfilled.map(toReason);
    if ('problem' in access) {
      reasons.push({ text: access.problem, place: { kind: 'models', id: null } });
    }
    if (unspoken.length > 0) {
      // 这一次在配的，不用再说一遍没有配音；不能配的，前面已经写了原因。
      if (!this.#options.speech) {
        reasons.push(...unspoken.map(toReason));
      }
      return { ...nothing, reasons, isLater: speaking.length > 0 };
    }
    const offer = preview.offers.find(({ mode }) => mode === preview.quote?.mode);
    if (!quote.job || !offer || !preview.request) return { ...nothing, reasons };

    const { durationSeconds: seconds, materials } = preview.request;
    const { images, videoSeconds = 0 } = usageOf(seconds, materials);
    const spec = videoModel.modes.find(({ mode }) => mode === offer.mode) ?? videoModel.modes[0];
    const lengthCents = spec.cents({ seconds, images: 0 });
    const previzCents = spec.cents({ seconds, images: 0, videoSeconds }) - lengthCents;
    return {
      ...nothing,
      quote,
      warnings: [
        ...(preview.simulatedSpeech
          ? [plainly('配音是模拟的提示音，不是人在说话。现在生成要花钱，但对白和口型都不能用')]
          : []),
        ...preview.notes
          .filter(
            (note) =>
              isSoundNote(note) ||
              isLateStartNote(note) ||
              isPrevizWarning(note) ||
              isOpeningWarning(note),
          )
          .map(plainly),
        ...describeUnrecorded(preview),
        ...(preview.quietSpeech && !videoModel.simulated
          ? [plainly('用的录音里有几乎听不到声音的，可能没有录上，请先听一遍')]
          : []),
      ],
      item: {
        model: videoModelId(videoModel),
        modelLabel: videoModel.label,
        simulated: videoModel.simulated,
        free: videoModel.free,
        mode: offer.mode,
        modeLabel: offer.label,
        seconds,
        images,
        previz: previzOf(materials).previzId ? (content.snapshot.previz?.number ?? null) : null,
        opening: preview.opening?.isUsed ? { number: preview.opening.number } : null,
        candidates: this.#options.candidates,
        cents: offer.cents,
        lengthCents,
        previzCents,
        imageCents: offer.cents - lengthCents - previzCents,
        priceNote: offer.priceNote,
        remake: stage !== undefined,
      },
    };
  }

  /** 这一段已经有一个视频任务，先等它，或者先处理它，免得付两次钱。 */
  #whyWait(segmentId: string): Reason | null {
    const job = this.#known.unfinished.videos.get(segmentId);
    if (job?.isHeld) {
      const text =
        '上一次的因为余额不足停着，还没有交给供应商。先取消它，或者充值、确认之后等它做好，免得付两次钱';
      return { text, place: { kind: 'held', id: this.#known.workId } };
    }
    if (job) {
      const text = job.needsPerson
        ? `上一次生成还等你处理，先处理它${job.isFree ? '' : '，免得付两次钱'}`
        : '正在生成视频';
      return { text, place: { kind: 'job', id: job.id } };
    }
    const [stopped] = this.#known.pending.get(segmentId)?.waiting ?? [];
    if (!stopped) return null;
    const text =
      '上一次生成虽然不再等了，供应商可能还在做，做完仍会扣费。要再做，请到镜头页单独提交';
    return { text, place: { kind: 'job', id: stopped.id } };
  }
}

const plainly = (text: string): BatchWarning => ({ text, speechShotId: null });

/** 一段里有的有录音、有的没有时，录音也用不上。写明是哪几句，去哪里补。 */
function describeUnrecorded(preview: SegmentPreview): BatchWarning[] {
  const [first] = preview.unrecorded;
  return first ? [{ text: unrecordedWarning(preview), speechShotId: first.shotId }] : [];
}

/** 主人写的内容。配音做好了、改了时长，不算改了画面和台词。 */
const writtenOf = ({ shots, ...rest }: SegmentContent['snapshot']) => [
  rest,
  shots.map(({ durationMs, lines, ...shot }) => [
    shot,
    lines.map(({ durationMs: _, speech, ...line }) => line),
  ]),
];

type VideoSize = { seconds: number; images: number } | null;
/**
 * 每份内容拼成请求之后多长、几张图，不能做的是 null。每段对每个模型都要拼一遍，几百段要半秒，而换选项时内容
 * 都没有变，所以按内容记住。记满了就从头来。
 */
const sizes = new Map<string, VideoSize>();
const SIZES_MAX = 10_000;

function sizeOf(
  { model, prepare }: VideoModel,
  snapshot: SegmentContent['snapshot'],
  contentKey: string,
): VideoSize {
  // 模拟的和真实的是同一份规格，所以只看 model。
  const key = `${model} ${contentKey}`;
  const known = sizes.get(key);
  if (known !== undefined) return known;
  const { problems, request } = prepare(snapshot);
  const size = problems.length > 0 ? null : usageOf(request.durationSeconds, request.materials);
  if (sizes.size >= SIZES_MAX) sizes.clear();
  sizes.set(key, size);
  return size;
}

/** 哪几段已经照现在选好的那张开场图拍过，拍好的还对不对得上现在的内容。 */
async function readFilmed(
  db: Kysely<Database>,
  contents: ReadonlyMap<string, SegmentContent>,
): Promise<Map<string, 'fresh' | 'expired'>> {
  const wanted = new Map(
    [...contents].flatMap(([id, { opening }]) => (opening ? [[id, opening.mediaId]] : [])),
  );
  if (wanted.size === 0) return new Map();
  const rows = await db
    .selectFrom('jobs')
    .select(['id', 'segment_id'])
    .select(sql<string | null>`input #>> '{request,openingId}'`.as('opening_id'))
    .where('kind', '=', 'video')
    .where('status', '=', 'succeeded')
    .where('segment_id', '=', anyOf([...wanted.keys()]))
    .execute();
  const own = rows.flatMap(({ id, segment_id, opening_id }) =>
    segment_id && opening_id === wanted.get(segment_id) ? [{ id, segmentId: segment_id }] : [],
  );
  const compared = await compareCandidates(
    db,
    contents,
    own.map(({ id }) => id),
  );
  const isFresh = ({ id }: { id: string }) => compared.get(id)?.candidate.expired === false;
  return new Map(
    [...Map.groupBy(own, ({ segmentId }) => segmentId)].map(([segmentId, made]) => [
      segmentId,
      made.some(isFresh) ? 'fresh' : 'expired',
    ]),
  );
}

const UNFINISHED = [
  'queued',
  'submitting',
  'submitted',
  'unknown',
  'downloading',
  'download_failed',
] as const;

/** 每段视频、每句配音还没有结束的任务。有几个时，先说要人处理的。 */
async function readUnfinished(
  db: Kysely<Database>,
  workId: string,
  segmentIds: string[],
  lines: readonly SpeechQuote[],
): Promise<Known['unfinished']> {
  const rows = await db
    .selectFrom('jobs')
    .select(['id', 'kind', 'segment_id', 'line_id', 'status', 'attempts', 'overdue_at'])
    .select(['provider_status', 'stall', 'model', 'simulated'])
    .where('work_id', '=', workId)
    .where('status', 'in', [...UNFINISHED])
    .where(ofSegments(segmentIds, lines))
    .orderBy('id')
    .execute();
  const videos = new Map<string, Unfinished>();
  const speech = new Map<string, Unfinished>();
  for (const row of rows) {
    const needsPerson =
      row.status === 'unknown' ||
      row.status === 'download_failed' ||
      row.provider_status === 'paused' ||
      isStuck(row);
    const isHeld = row.status === 'queued' && row.provider_status === 'paused';
    const [target, key] = row.kind === 'video' ? [videos, row.segment_id] : [speech, row.line_id];
    if (!key) continue;
    if (!target.has(key) || needsPerson) {
      const isFree = videoModelOf(row)?.free ?? false;
      target.set(key, { id: row.id, needsPerson, isHeld, isFree });
    }
  }
  return { videos, lines: speech };
}

/** 这几段的视频，或者这几句的配音。 */
const ofSegments = (segmentIds: readonly string[], lines: readonly { lineId: string }[]) =>
  sql<boolean>`(segment_id = ${anyOf(segmentIds)} or line_id = ${anyOf(lines.map(({ lineId }) => lineId))})`;

// ---- 合计 ----

/** 先配音，再按先后每段出一个，然后才是第二个、第三个，这样每段都能早点看到一个。 */
function toJobs(chosen: readonly Planned[], candidates: number): NewJob[] {
  const speech = chosen.flatMap((one) =>
    one.speech.flatMap(({ job }): NewJob[] =>
      job
        ? [{ ...job, item: `speech:${job.item}`, input: { ...job.input, scenario: 'success' } }]
        : [],
    ),
  );
  const videos = Array.from({ length: candidates }, (_, index) =>
    chosen.flatMap(({ item, video }): NewJob[] => {
      const job = video?.quote.job;
      if (!item?.video || !video || !job) return [];
      return [
        {
          item: `video:${item.segmentId}:${index + 1}`,
          model: video.model,
          providerId: job.providerId,
          kind: 'video',
          segmentId: item.segmentId,
          shotId: job.shot.id,
          lineId: null,
          shotNumber: job.shot.number,
          input: withSeed(video.model, { ...job.input, scenario: 'success' }),
          estimatedCents: item.video.cents,
          videoMode: item.video.mode,
        },
      ];
    }),
  ).flat();
  return [...speech, ...videos];
}

function toTotals(chosen: readonly Planned[], { limitCents, spending }: Budget) {
  const totalOf = (simulated: boolean): BatchTotal => {
    const items = chosen.flatMap(({ item }) => item ?? []);
    const speech = items.flatMap(({ speech: own }) => {
      if (!own) return [];
      const { lines, cents, real } = own;
      return simulated ? { lines: lines - real.lines, cents: cents - real.cents } : real;
    });
    const videos = items.flatMap((item) => (item.video?.simulated === simulated ? item.video : []));
    const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
    const speechCents = sum(speech.map(({ cents }) => cents));
    const videoCents = sum(videos.map(({ cents, candidates }) => cents * candidates));
    const cents = speechCents + videoCents;
    const used = spentCents(simulated ? spending.simulated : spending.real);
    return {
      jobs: sum(speech.map(({ lines }) => lines)) + sum(videos.map(({ candidates }) => candidates)),
      speechCents,
      videoCents,
      imageCents: sum(videos.map(({ imageCents, candidates }) => imageCents * candidates)),
      cents,
      leftCents: limitCents === null ? null : limitCents - used - cents,
    };
  };
  return { simulated: totalOf(true), real: totalOf(false) };
}

/**
 * 交给供应商要多少分钟。提交和上传各有上限，按多的那个算：参考图每张只传一次，整段配音每个任务一份。
 * 以前传过的图不用再传，所以实际可能更快。
 */
function minutesOf(chosen: readonly Planned[], candidates: number): number | null {
  // 上限按账户算，同一家的几个模型合在一起。
  const byVendor = Map.groupBy(
    chosen.flatMap(({ video }) => video ?? []),
    ({ model }) => model.protocol,
  );
  const minutes = [...byVendor.values()].flatMap((own) => {
    const submitsPerMinute = own[0]?.model.submitsPerMinute ?? null;
    if (submitsPerMinute === null) return [];
    const requests = own.flatMap(({ quote }) => quote.job?.input.request ?? []);
    const images = new Set(requests.flatMap(({ imageIds }) => imageIds)).size;
    const audios = requests.filter(({ audio }) => audio).length * candidates;
    const most = Math.max(requests.length * candidates, images + audios);
    return Math.max(1, Math.ceil(most / submitsPerMinute));
  });
  return minutes.length > 0 ? Math.max(...minutes) : null;
}

// ---- 提交之后 ----

/** 认出没收到回答的那次够用就行，不用把以前的都列出来。 */
const RECENT_MAX = 200;

async function readRecent(
  db: Kysely<Database>,
  segmentIds: readonly string[],
  lines: readonly SpeechQuote[],
): Promise<BatchQuote['recent']> {
  const rows = await db
    .selectFrom('jobs')
    .select('request_id')
    .where(ofSegments(segmentIds, lines))
    .groupBy('request_id')
    .orderBy((eb) => eb.fn.max('created_at'), 'desc')
    .limit(RECENT_MAX)
    .execute();
  return rows.map((row) => ({ requestId: row.request_id }));
}

async function readQueued(
  db: Kysely<Database>,
  segmentIds: readonly string[],
  lines: readonly SpeechQuote[],
): Promise<BatchProgress[]> {
  const rows = await db
    .selectFrom('jobs')
    .select('request_id')
    .distinct()
    .where('status', '=', 'queued')
    .where(ofSegments(segmentIds, lines))
    .execute();
  return readBatches(
    db,
    rows.map((row) => row.request_id),
  );
}

export async function findBatch(db: Kysely<Database>, requestId: string): Promise<BatchProgress> {
  const [batch] = await readBatches(db, [requestId]);
  if (!batch) throw new ApiError(404, 'not_found', '没有这一次提交');
  return batch;
}

/** 几次提交各做到哪里，新的在前。只看配音、视频和现场声。 */
async function readBatches(
  db: Kysely<Database>,
  requestIds: readonly string[],
): Promise<BatchProgress[]> {
  const count = (condition: ReturnType<typeof sql>) =>
    sql<number>`(count(*) filter (where ${condition}))::int`;
  const rows = await db
    .selectFrom('jobs')
    .select((eb) => [
      'request_id as requestId',
      // 一次提交只属于一部作品。
      sql<string>`min(work_id::text)`.as('workId'),
      eb.fn.min('created_at').as('createdAt'),
      sql<number>`count(*)::int`.as('jobs'),
      count(sql`kind = 'speech'`).as('speech'),
      count(sql`kind = 'video'`).as('video'),
      count(sql`kind = 'sound'`).as('sound'),
      sql<boolean>`bool_and(simulated)`.as('simulated'),
      sql<string[]>`coalesce(array_agg(distinct model) filter (where not simulated), '{}')`.as(
        'realModels',
      ),
      count(sql`status = 'queued'`).as('queued'),
      count(sql`status in ('submitting', 'submitted', 'downloading')`).as('submitted'),
      count(sql`status = 'succeeded'`).as('succeeded'),
      count(sql`status = 'failed'`).as('failed'),
      count(sql`status = 'cancelled'`).as('cancelled'),
      count(sql`status in ('unknown', 'download_failed')`).as('attention'),
      sql<string>`coalesce(max(problem) filter (where status = 'queued'), '')`.as('problem'),
      sql<number>`sum(cost_cents)::float8`.as('costCents'),
    ])
    .where('request_id', '=', anyOf(requestIds))
    .where('kind', 'in', ['speech', 'video', 'sound'])
    .groupBy('request_id')
    .orderBy((eb) => eb.fn.min('created_at'), 'desc')
    .orderBy('request_id')
    .execute();
  return rows.map(({ realModels, ...row }) => ({
    ...row,
    free:
      realModels.length > 0 &&
      realModels.every((model) => videoModelOf({ model, simulated: false })?.free),
    createdAt: row.createdAt.toISOString(),
  }));
}
