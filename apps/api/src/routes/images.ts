import { randomInt } from 'node:crypto';
import type { Database } from '@green-fruit/db';
import {
  imageInputOf,
  type NewImageJob,
  type NewImagePromptJob,
  type NewJob,
} from '@green-fruit/jobs';
import { cropImage, inspectImage, type MediaStore } from '@green-fruit/media';
import {
  beyondReach,
  type CurrentPrompt,
  directProblems,
  directSize,
  editPrompt,
  IMAGE_PROMPT_VERSION,
  type ImageEndpoint,
  type ImageInput,
  isSameBasis,
  joinDirect,
  joinPrompt,
  mergeAvoid,
  NO_FIXED_AVOID,
  promptProblems,
  SEED_MAX,
  sheetBase,
  sheetCells,
  type WaitingImageInput,
  withoutFixedAvoid,
} from '@green-fruit/models';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  IMAGE_SCENARIOS,
  IMAGE_TARGET_LABELS,
  type ImageGeneration,
  type ImagePurpose,
  type ImageTarget,
  imageChoiceSchema,
  imagePromptSubmissionSchema,
  imageSubmissionSchema,
  needsWriting,
  type PromptReach,
  PURPOSES_OF_TARGET,
  promptReachSchema,
  REFERENCE_KINDS,
  type Reference,
  type ReferenceKind,
  recolorSubmissionSchema,
  type Scenario,
  SHEET_SIZE,
  type SheetChoice,
  TARGETS_OF,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely, Transaction } from 'kysely';
import { currentUser } from '../access.ts';
import { readConsistently } from '../consistent-read.ts';
import { violatesUnique } from '../database-errors.ts';
import { ApiError } from '../errors.ts';
import {
  currentOf,
  guessedSheet,
  type ImageContext,
  layoutsOf,
  quoteRecolor,
  quoteTarget,
  quoteWriter,
  readImageContext,
  readImageGeneration,
  writingRequest,
} from '../image-generation.ts';
import { OWNER_COLUMNS, TABLES } from '../references.ts';
import { quoteChanged, submit, submitOnce } from '../submission.ts';
import { lockReference, placeImage } from './references.ts';
import { findReference, idParamsSchema } from './settings.ts';

/** recheck 锁住作品之后再报一次价：描述或模型刚好被改掉的，不照旧的出。 */
type ImageSubmitting = Pick<Parameters<typeof submit>[1], 'requestId' | 'recheck'>;

/** 给造型和地点出图：整理提示词，提交，换颜色，把候选放进图位。实际出图在后台任务进程里。 */
export function imageRoutes(
  app: FastifyInstance,
  { db, media, runtime }: { db: Kysely<Database>; media: MediaStore; runtime: ModelRuntime },
) {
  /** 主人自己写的英文里，图片模型可能看不到的几样。只是数一数，什么都不保存。 */
  app.post(
    '/api/prompt-reach',
    async (request): Promise<PromptReach> => beyondReach(promptReachSchema.parse(request.body)),
  );

  for (const kind of REFERENCE_KINDS) {
    const url = `/api/${TABLES[kind]}/:id`;
    const readState = (id: string): Promise<ImageGeneration> =>
      readConsistently(db, async (snapshot) =>
        readImageGeneration(snapshot, runtime, await findReference(snapshot, kind, id)),
      );
    const readContext = async (id: string, from: Kysely<Database> = db) =>
      readImageContext(from, runtime, await findReference(from, kind, id));
    /** 正在保存的，等它存完再读；之后才来保存的，等这一次提交完。 */
    const readLocked = async (trx: Transaction<Database>, id: string) => {
      await lockReference(trx, kind, id);
      return readContext(id, trx);
    };

    app.get(`${url}/image-generation`, async (request): Promise<ImageGeneration> => {
      return readState(idParamsSchema.parse(request.params).id);
    });

    /** 只整理英文，先看看，不出图。 */
    app.post(`${url}/image-prompts`, async (request, reply): Promise<ImageGeneration> => {
      const { id } = idParamsSchema.parse(request.params);
      const input = imagePromptSubmissionSchema.parse(request.body);
      const isNew = await submitOnce(db, input.requestId, async () => {
        const context = await readContext(id);
        const quote = quoteWriter(context);
        if (!quote) throw noWriter();
        if (quote.fingerprint !== input.fingerprint) throw quoteChanged();
        await submitFor(
          request,
          context,
          {
            requestId: input.requestId,
            recheck: async (trx) =>
              quoteWriter(await readLocked(trx, id))?.fingerprint === input.fingerprint,
          },
          [promptJob(context, { current: currentOf(context) })],
        );
      });
      reply.code(isNew ? 201 : 200);
      return readState(id);
    });

    /**
     * 出图。英文还没有整理过、描述后来改过，或者主人说了要改哪里时，把整理和出图一起提交：图片等整理好
     * 才开始，没有整理成就一起结束。所以只报一次价、只确认一次，关掉页面也不影响。
     */
    app.post(`${url}/generated-images`, async (request, reply): Promise<ImageGeneration> => {
      const { id } = idParamsSchema.parse(request.params);
      const input = imageSubmissionSchema.parse(request.body);
      requireScenario(input.scenario);
      const { target, manual, revise, carry, sheet, without, count, scenario } = input;
      if (!TARGETS_OF[kind].includes(target)) throw invalid('不能给它画这种图');
      if (target !== 'sheet' && sheet) throw invalid('地点不用底图');
      const isNew = await submitOnce(db, input.requestId, async () => {
        const context = await readContext(id);
        const quote = await quoteTarget(db, context, target);
        if (quote.problem) throw notReady(quote.problem);
        if (quote.fingerprint !== input.fingerprint) throw quoteChanged();
        const { recipe, endpoint, based, referenceCents } = quote;
        const references = quote.references.filter(({ mediaId }) => !without.includes(mediaId));
        const { isDirect } = context;
        const submission: ImageSubmitting = {
          requestId: input.requestId,
          recheck: async (trx) =>
            (await quoteTarget(trx, await readLocked(trx, id), target)).fingerprint ===
            input.fingerprint,
        };
        if (!endpoint || (target !== 'sheet' && !based)) throw notReady('还缺要照着画的图');
        const { auto, requested, basis, chosen } = context;
        if (carry && carry !== requested?.jobId) throw quoteChanged();
        /** 这一次用的自动整理好的英文。带着上次的要求时，那一份也是按现在的描述写的。 */
        const ready = carry ? requested : auto?.current ? auto : null;
        const { simulated } = chosen.model;
        if (revise && simulated) throw notReady('模拟的图不会照着要求改，请先选真实的图片模型');
        const from = revise && (await findCandidate(db, kind, id, revise.jobId));
        if (from && from.target !== target) throw invalid('要照着同一种图改');
        const common = {
          title: `${context.title} · ${IMAGE_TARGET_LABELS[target]}`,
          operation: recipe.operation,
          note: revise?.note ?? null,
          recolored: [],
          strength: recipe.strength,
          stylePreset: recipe.stylePreset,
          aspectRatio: target === 'sheet' ? null : context.aspectRatio,
          search: null,
          scenario,
        };
        if (isDirect && from) {
          const { written } = from.input;
          const note = revise?.note ?? '';
          const problems = directProblems([note]);
          if (problems.length > 0) throw invalid(problems.join('；'));
          const images = imageJobs(
            context,
            { target, count, endpoint: quote.edit ?? endpoint },
            {
              ...common,
              operation: 'edit',
              written: { ...written, notes: [...written.notes, note], manual: false },
              prompt: editPrompt(target, note),
              avoid: '',
              base: { mediaId: from.mediaId },
              basis: '在另一张上改',
              size: directSize(target, context.aspectRatio),
            },
          );
          return submitFor(request, context, submission, images);
        }
        const isWriting = needsWriting({
          simulated,
          manual: manual !== null,
          revising: revise !== null,
          current: ready !== null,
        });
        if (isWriting) {
          const last = from?.input.written;
          const isManual = last?.manual ?? false;
          const notes = revise ? [...(last?.notes ?? []), revise.note] : [];
          const waiting: Omit<WaitingImageInput, 'seed'> = {
            ...common,
            waiting: {
              layouts: recipe.layouts,
              layout: last && isManual ? last.layout : null,
              finish: last && isManual ? last.finish : recipe.finish,
              avoid: isManual ? NO_FIXED_AVOID : recipe.avoid,
              notes,
              sheet,
              based,
              manual: isManual,
              source: basis,
            },
          };
          const writing = promptJob(context, {
            note: revise?.note ?? '',
            notes,
            manual: isManual,
            layout: last && isManual ? last.layout : null,
            current:
              from && last?.description
                ? {
                    description: last.description,
                    avoid: isManual ? last.avoid : withoutFixedAvoid(recipe.avoid, last.avoid),
                    outdated: !isSameBasis(last.source, basis),
                    recolored: from.input.recolored,
                  }
                : currentOf(context),
          });
          const images = imageJobs(context, { target, count, endpoint }, waiting, from?.input.seed);
          return submitFor(request, context, submission, [writing, ...images]);
        }
        if (manual) {
          const { description, layout, finish, avoid } = manual;
          const texts = [description, layout, finish, avoid];
          const problems = isDirect ? directProblems(texts) : promptProblems(texts, context.names);
          if (problems.length > 0) throw invalid(problems.join('；'));
        }
        const chosenSheet =
          target === 'sheet' ? (sheet ?? ready?.sheet ?? guessedSheet(context)) : null;
        // 模拟的图不看提示词，没有整理过也能走通流程。
        const text = manual ?? ready ?? { description: '', avoid: mergeAvoid(recipe.avoid, '') };
        const finish = manual?.finish ?? recipe.finish;
        const notes = manual ? [] : (ready?.notes ?? []);
        const layout = manual?.layout ?? recipe.layouts[chosenSheet?.figure ?? 'woman'];
        const { description, avoid } = text;
        const complete: Omit<ImageInput, 'seed'> = {
          ...common,
          written: {
            ...{ description, layout, finish, avoid, notes },
            ...{ sheet: chosenSheet, picked: sheet !== null },
            ...{ manual: manual !== null, source: basis },
          },
          ...(isDirect
            ? {
                prompt: joinDirect({ layout, description, finish, avoid }, references.length),
                avoid: '',
                references,
                size: directSize(target, context.aspectRatio),
              }
            : { prompt: joinPrompt(layout, description, finish), avoid }),
          ...(based ?? sheetBase(chosenSheet as SheetChoice)),
        };
        const cents = quote.cents - referenceCents * (quote.references.length - references.length);
        const images = imageJobs(
          context,
          { target, count, endpoint: { ...endpoint, cents } },
          complete,
        );
        return submitFor(request, context, submission, images);
      });
      reply.code(isNew ? 201 : 200);
      return readState(id);
    });

    app.post(`${url}/recolored-images`, async (request, reply): Promise<ImageGeneration> => {
      const { id } = idParamsSchema.parse(request.params);
      const input = recolorSubmissionSchema.parse(request.body);
      requireScenario(input.scenario);
      const isNew = await submitOnce(db, input.requestId, async () => {
        const { thing, color, count, scenario } = input;
        const context = await readContext(id);
        const quote = quoteRecolor(context);
        if (!quote) throw notReady('现在的图片模型不能换颜色');
        if (quote.problem) throw notReady(quote.problem);
        if (quote.fingerprint !== input.fingerprint) throw quoteChanged();
        const problems = context.isDirect
          ? directProblems([thing, color])
          : promptProblems([thing, color], context.names);
        if (problems.length > 0) throw invalid(problems.join('；'));
        const candidate = await findCandidate(db, kind, id, input.jobId);
        const { target, input: from } = candidate;
        const images = imageJobs(
          context,
          { target, count, endpoint: quote.endpoint },
          {
            title: `${context.title} · ${IMAGE_TARGET_LABELS[candidate.target]}`,
            operation: 'recolor',
            written: from.written,
            note: null,
            recolored: [...from.recolored, `${color} ${thing}`],
            prompt: context.isDirect
              ? editPrompt(target, `把 ${thing} 的颜色换成 ${color}，形状和质感不变`)
              : `${color} ${thing}`,
            size: context.isDirect ? directSize(target, context.aspectRatio) : null,
            avoid: '',
            base: { mediaId: candidate.mediaId },
            basis: `在另一张上换颜色：${thing} → ${color}`,
            strength: null,
            stylePreset: null,
            aspectRatio: null,
            search: thing,
            scenario,
          },
        );
        await submitFor(
          request,
          context,
          {
            requestId: input.requestId,
            recheck: async (trx) =>
              quoteRecolor(await readLocked(trx, id))?.fingerprint === input.fingerprint,
          },
          images,
        );
      });
      reply.code(isNew ? 201 : 200);
      return readState(id);
    });

    /** 把一张候选放进图位。三视图到这时才裁开。换下来的候选都还在，随时能换回来。 */
    app.post(`${url}/chosen-images`, async (request): Promise<Reference> => {
      const { id } = idParamsSchema.parse(request.params);
      const { jobId, slots } = imageChoiceSchema.parse(request.body);
      const candidate = await findCandidate(db, kind, id, jobId);
      if (slots.some(({ purpose }) => !PURPOSES_OF_TARGET[candidate.target].includes(purpose))) {
        throw invalid('这张图不能放进那个图位');
      }
      const placed: { purpose: ImagePurpose; replaces: string | undefined; mediaId: string }[] = [];
      for (const { purpose, replaces } of slots) {
        const mediaId =
          candidate.target === 'sheet'
            ? await cutCell(db, media, candidate, purpose)
            : candidate.mediaId;
        placed.push({ purpose, replaces, mediaId });
      }
      await db.transaction().execute(async (trx) => {
        await lockReference(trx, kind, id);
        for (const slot of placed) await placeImage(trx, kind, id, slot);
      });
      return findReference(db, kind, id);
    });
  }

  const submitFor = (
    request: Parameters<typeof currentUser>[0],
    { reference }: ImageContext,
    submission: ImageSubmitting,
    jobs: NewJob[],
  ) =>
    submit(db, {
      ...submission,
      workId: reference.work.id,
      userId: currentUser(request).id,
      agent: request.agent,
      jobs,
    }).catch((error) => {
      if (!violatesUnique(error, 'jobs_one_pending_image_prompt')) throw error;
      throw notReady('正在整理提示词，等它写好再试');
    });
}

/** 请语言模型整理一次英文。不能整理时说明原因。 */
function promptJob(
  context: ImageContext,
  {
    note = '',
    notes = [],
    current,
    manual = false,
    layout = null,
  }: {
    note?: string;
    /** 写好之后一共带着主人的哪几句要求。 */
    notes?: string[];
    current: CurrentPrompt | null;
    manual?: boolean;
    /** 照着主人改过的英文再改时，排在前面的是主人自己的那一段。 */
    layout?: string | null;
  },
): NewImagePromptJob {
  const quote = quoteWriter(context);
  if (!quote) throw noWriter();
  const problem = context.sourceProblem ?? quote.problem;
  if (problem) throw notReady(problem);
  const { reference, title, basis, names } = context;
  const { kind, id } = reference;
  const { writer, cents } = quote;
  const layouts =
    layout === null ? layoutsOf(context) : { woman: layout, man: layout, child: layout };
  return {
    item: 'prompt',
    kind: 'image_prompt',
    model: writer,
    reference: { kind, id },
    textModelId: quote.id,
    estimatedCents: cents ?? 0,
    input: {
      ...{ title, kind, basis, note, notes, manual, names, layouts },
      promptVersion: IMAGE_PROMPT_VERSION,
      request: writingRequest(context, { note, current, layouts }),
      price: writer.price,
    },
  };
}

/** 几张图各是一个任务，只有种子不同。照着某一张改时，第一张用它的种子，尽量只变要改的地方。 */
function imageJobs(
  { reference, chosen, seen }: ImageContext,
  { target, count, endpoint }: { target: ImageTarget; count: number; endpoint: ImageEndpoint },
  input: Omit<ImageInput, 'seed'> | Omit<WaitingImageInput, 'seed'>,
  firstSeed?: number,
): NewImageJob[] {
  return Array.from({ length: count }, (_, index) => ({
    item: String(index + 1),
    kind: 'image',
    model: { ...endpoint, simulated: chosen.model.simulated },
    providerId: chosen.provider?.id ?? null,
    reference: { kind: reference.kind, id: reference.id },
    target,
    seen,
    estimatedCents: endpoint.cents,
    input: { ...input, seed: (index === 0 && firstSeed) || randomInt(1, SEED_MAX) },
  }));
}

const invalid = (message: string) => new ApiError(400, 'invalid_input', message);
const notReady = (message: string) => new ApiError(409, 'not_ready', message);
const noWriter = () =>
  notReady('还没有选语言模型。请先在“模型”页选一个，或者打开“提示词”自己写英文');
function requireScenario(scenario: Scenario | undefined) {
  if (!scenario || !IMAGE_SCENARIOS.includes(scenario)) throw invalid('出图不能模拟这种情况');
}

interface FoundCandidate {
  workId: string;
  target: ImageTarget;
  mediaId: string;
  width: number;
  height: number;
  input: ImageInput;
}

/** 只认这个造型或地点自己出成功的图。 */
async function findCandidate(
  db: Kysely<Database>,
  kind: ReferenceKind,
  id: string,
  jobId: string,
): Promise<FoundCandidate> {
  const row = await db
    .selectFrom('jobs')
    .innerJoin('job_files as file', 'file.job_id', 'jobs.id')
    .innerJoin('media_files as media', 'media.id', 'file.media_id')
    .select(['jobs.work_id', 'jobs.image_target', 'media.id', 'media.width', 'media.height'])
    .select(['jobs.prompt_job_id', 'jobs.input', 'jobs.final_input'])
    .where('jobs.id', '=', jobId)
    .where('jobs.kind', '=', 'image')
    .where('jobs.status', '=', 'succeeded')
    .where(`jobs.${OWNER_COLUMNS[kind]}`, '=', id)
    .where('file.role', '=', 'result')
    .executeTakeFirst();
  const input = row ? imageInputOf(row) : null;
  if (!row?.image_target || !row.width || !row.height || !input) {
    throw new ApiError(404, 'not_found', '没有这张图');
  }
  const { work_id: workId, image_target: target, id: mediaId, width, height } = row;
  return { workId, target, mediaId, width, height, input };
}

/** 从三视图里裁出一格，另存一份。同一格只裁一次，所以换回来时还是同一张图。 */
async function cutCell(
  db: Kysely<Database>,
  media: MediaStore,
  { workId, mediaId, width, height }: FoundCandidate,
  purpose: ImagePurpose,
): Promise<string> {
  // 供应商没有照要求的尺寸画，按固定的位置裁会裁错。
  const ratio = SHEET_SIZE.width / SHEET_SIZE.height;
  if (Math.abs(width / height / ratio - 1) > 0.05) {
    throw notReady('这一套的长宽不对，裁不成三格。请再出一套，或者自己裁好再上传');
  }
  const derivedAs = `sheet-${purpose}`;
  const find = () =>
    db
      .selectFrom('media_files')
      .select('id')
      .where('derived_from', '=', mediaId)
      .where('derived_as', '=', derivedAs)
      .executeTakeFirst();
  const existing = await find();
  if (existing) return existing.id;
  const cell = sheetCells(width, height).find((one) => one.purpose === purpose);
  if (!cell) throw invalid('三视图里没有这一格');
  const { purpose: _purpose, ...region } = cell;
  const bytes = await cropImage(media.localPath(mediaId), region);
  const info = await inspectImage(bytes);
  const id = crypto.randomUUID();
  await media.write(id, bytes);
  await db
    .insertInto('media_files')
    .values({
      id,
      request_id: crypto.randomUUID(),
      work_id: workId,
      content_type: info.contentType,
      byte_size: info.byteSize,
      width: info.width,
      height: info.height,
      derived_from: mediaId,
      derived_as: derivedAs,
    })
    .onConflict((conflict) => conflict.constraint('media_files_derived_unique').doNothing())
    .execute();
  return (await find())?.id ?? id;
}
