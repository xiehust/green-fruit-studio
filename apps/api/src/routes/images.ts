import { randomInt } from 'node:crypto';
import type { Database } from '@green-fruit/db';
import { imageInputOf, type NewImageJob } from '@green-fruit/jobs';
import { cropImage, inspectImage, type MediaStore } from '@green-fruit/media';
import {
  editPrompt,
  type ImageEndpoint,
  type ImageInput,
  joinPrompt,
  markPictures,
  promptProblems,
  SEED_MAX,
  sheetBase,
  sheetCells,
  sizeOf,
} from '@green-fruit/models';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  IMAGE_SCENARIOS,
  IMAGE_TARGET_LABELS,
  type ImageGeneration,
  type ImagePurpose,
  type ImageTarget,
  imageChoiceSchema,
  imageSubmissionSchema,
  PURPOSES_OF_TARGET,
  REFERENCE_KINDS,
  type Reference,
  type ReferenceKind,
  recolorSubmissionSchema,
  type Scenario,
  SHEET_SIZE,
  type SheetChoice,
  sheetPickSchema,
  TARGETS_OF,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely, Transaction } from 'kysely';
import { currentUser } from '../access.ts';
import { readConsistently } from '../consistent-read.ts';
import { ApiError } from '../errors.ts';
import {
  type ImageContext,
  quoteRecolor,
  quoteTarget,
  readImageContext,
  readImageGeneration,
} from '../image-generation.ts';
import { OWNER_COLUMNS, TABLES } from '../references.ts';
import { quoteChanged, submit, submitOnce } from '../submission.ts';
import { lockReference, placeImage } from './references.ts';
import { findReference, idParamsSchema } from './settings.ts';

/** recheck 锁住作品之后再报一次价：描述或模型刚好被改掉的，不照旧的出。 */
type ImageSubmitting = Pick<Parameters<typeof submit>[1], 'requestId' | 'recheck'>;

/** 给造型和地点出图：提交，换颜色，把候选放进图位。实际出图在后台任务进程里。 */
export function imageRoutes(
  app: FastifyInstance,
  { db, media, runtime }: { db: Kysely<Database>; media: MediaStore; runtime: ModelRuntime },
) {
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

    if (kind === 'look') {
      /** 选底图，或者改回自动选的。不算改了造型的内容，已经出好的图也不变。 */
      app.post(`${url}/sheet`, async (request): Promise<ImageGeneration> => {
        const { id } = idParamsSchema.parse(request.params);
        const { sheet } = sheetPickSchema.parse(request.body);
        await db.transaction().execute(async (trx) => {
          // 正在出图的，等它提交完再换。
          await lockReference(trx, kind, id);
          await trx
            .updateTable('looks')
            .set({ picked_sheet: sheet && JSON.stringify(sheet) })
            .where('id', '=', id)
            .execute();
        });
        return readState(id);
      });
    }

    /** 出图，或者照着出好的一张改。 */
    app.post(`${url}/generated-images`, async (request, reply): Promise<ImageGeneration> => {
      const { id } = idParamsSchema.parse(request.params);
      const input = imageSubmissionSchema.parse(request.body);
      requireScenario(input.scenario);
      const { target, manual, revise, without, count, scenario } = input;
      if (!TARGETS_OF[kind].includes(target)) throw invalid('不能给它画这种图');
      const isNew = await submitOnce(db, input.requestId, async () => {
        const context = await readContext(id);
        const quote = await quoteTarget(db, context, target);
        if (quote.problem) throw notReady(quote.problem);
        if (quote.fingerprint !== input.fingerprint) throw quoteChanged();
        const { recipe, endpoint, based, referenceCents } = quote;
        const references = quote.references.filter(({ mediaId }) => !without.includes(mediaId));
        const submission: ImageSubmitting = {
          requestId: input.requestId,
          recheck: async (trx) =>
            (await quoteTarget(trx, await readLocked(trx, id), target)).fingerprint ===
            input.fingerprint,
        };
        if (!endpoint || (target !== 'sheet' && !based)) throw notReady('还缺要照着画的图');
        const { basis, chosen } = context;
        if (revise && chosen.model.simulated) {
          throw notReady('模拟的图不会照着要求改，请先选真实的图片模型');
        }
        const from = revise && (await findCandidate(db, kind, id, revise.jobId));
        if (from && from.target !== target) throw invalid('要照着同一种图改');
        const common = {
          title: `${context.title} · ${IMAGE_TARGET_LABELS[target]}`,
          operation: recipe.operation,
          note: revise?.note ?? null,
          avoid: '',
          size: sizeOf(target, context.aspectRatio),
          aspectRatio: target === 'sheet' ? null : context.aspectRatio,
          scenario,
        };
        if (revise && from) {
          const problems = promptProblems([revise.note]);
          if (problems.length > 0) throw invalid(problems.join('；'));
          const images = imageJobs(
            context,
            { target, count, endpoint: quote.edit ?? endpoint },
            {
              ...common,
              operation: 'edit',
              written: { ...from.input.written, manual: false },
              prompt: editPrompt(target, revise.note),
              base: { mediaId: from.mediaId },
              basis: '在另一张上改',
            },
          );
          return submitFor(request, context, submission, images);
        }
        if (manual) {
          const { description, layout, finish, avoid } = manual;
          const problems = promptProblems([description, layout, finish, avoid]);
          if (problems.length > 0) throw invalid(problems.join('；'));
        }
        const { picked, guessed } = context.sheet;
        const chosenSheet = target === 'sheet' ? (picked ?? guessed) : null;
        const text = manual ?? {
          description: context.description,
          layout: recipe.layouts[chosenSheet?.figure ?? 'woman'],
          finish: recipe.finish,
          avoid: recipe.avoid,
        };
        const complete: Omit<ImageInput, 'seed'> = {
          ...common,
          written: {
            ...text,
            ...{ sheet: chosenSheet, picked: picked !== null },
            ...{ manual: manual !== null, source: basis },
          },
          prompt: joinPrompt(text, references.length),
          references,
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
        const problems = promptProblems([thing, color]);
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
            prompt: editPrompt(target, `把${thing}的颜色换成${color}，形状和质感不变`),
            size: sizeOf(target, context.aspectRatio),
            avoid: '',
            base: { mediaId: candidate.mediaId },
            basis: `在另一张上换颜色：${thing} → ${color}`,
            aspectRatio: null,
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
    jobs: NewImageJob[],
  ) =>
    submit(db, {
      ...submission,
      workId: reference.work.id,
      userId: currentUser(request).id,
      agent: request.agent,
      jobs,
    });
}

/** 几张图各是一个任务，只有种子不同。 */
function imageJobs(
  { reference, chosen, seen }: ImageContext,
  { target, count, endpoint }: { target: ImageTarget; count: number; endpoint: ImageEndpoint },
  input: Omit<ImageInput, 'seed'>,
): NewImageJob[] {
  const prompt = markPictures(chosen.model, input.prompt, 1 + (input.references?.length ?? 0));
  return Array.from({ length: count }, (_, index) => ({
    item: String(index + 1),
    kind: 'image',
    model: { ...endpoint, simulated: chosen.model.simulated },
    providerId: chosen.provider?.id ?? null,
    reference: { kind: reference.kind, id: reference.id },
    target,
    seen,
    estimatedCents: endpoint.cents,
    input: { ...input, prompt, seed: randomInt(1, SEED_MAX) },
  }));
}

const invalid = (message: string) => new ApiError(400, 'invalid_input', message);
const notReady = (message: string) => new ApiError(409, 'not_ready', message);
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
  const { work_id: workId, id: mediaId, width, height } = row;
  const target = row.image_target as ImageTarget;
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
