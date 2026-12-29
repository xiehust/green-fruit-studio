import { randomInt } from 'node:crypto';
import type { Database } from '@green-fruit/db';
import type { NewImageJob } from '@green-fruit/jobs';
import { cropImage, inspectImage, type MediaStore } from '@green-fruit/media';
import {
  IMAGE_PROMPT_VERSION,
  type ImageEndpoint,
  type ImageInput,
  joinPrompt,
  promptProblems,
  SEED_MAX,
  sheetCells,
} from '@green-fruit/models';
import type { TextRuntime } from '@green-fruit/models/text';
import {
  IMAGE_SCENARIOS,
  IMAGE_TARGET_LABELS,
  type ImageGeneration,
  type ImagePurpose,
  type ImageTarget,
  imageChoiceSchema,
  imagePromptSubmissionSchema,
  imageSubmissionSchema,
  PURPOSES_OF_TARGET,
  REFERENCE_KINDS,
  type Reference,
  type ReferenceKind,
  recolorSubmissionSchema,
  type Scenario,
  TARGETS_OF,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { currentUser } from '../access.ts';
import { readConsistently } from '../consistent-read.ts';
import { violatesUnique } from '../database-errors.ts';
import { ApiError } from '../errors.ts';
import {
  type ImageContext,
  quoteRecolor,
  quoteTarget,
  quoteWriter,
  readImageContext,
  readImageGeneration,
  sheetBase,
} from '../image-generation.ts';
import { OWNER_COLUMNS, TABLES } from '../references.ts';
import { quoteChanged, submit, submitOnce } from '../submission.ts';
import { lockReference, placeImage } from './references.ts';
import { findReference, idParamsSchema } from './settings.ts';

/** 给造型和地点出图：整理提示词，提交，换颜色，把候选放进图位。实际出图在后台任务进程里。 */
export function imageRoutes(
  app: FastifyInstance,
  { db, media, runtime }: { db: Kysely<Database>; media: MediaStore; runtime: TextRuntime },
) {
  for (const kind of REFERENCE_KINDS) {
    const url = `/api/${TABLES[kind]}/:id`;
    const readState = (id: string): Promise<ImageGeneration> =>
      readConsistently(db, async (snapshot) =>
        readImageGeneration(snapshot, runtime, await findReference(snapshot, kind, id)),
      );
    const readContext = async (id: string) =>
      readImageContext(db, runtime, await findReference(db, kind, id));

    app.get(`${url}/image-generation`, async (request): Promise<ImageGeneration> => {
      return readState(idParamsSchema.parse(request.params).id);
    });

    app.post(`${url}/image-prompts`, async (request, reply): Promise<ImageGeneration> => {
      const { id } = idParamsSchema.parse(request.params);
      const input = imagePromptSubmissionSchema.parse(request.body);
      const isNew = await submitOnce(db, input.requestId, async () => {
        const context = await readContext(id);
        const quote = quoteWriter(context, input);
        if (!quote) throw notReady('还没有选语言模型，请自己写英文，或者先在“模型”页设置');
        if (quote.fingerprint !== input.fingerprint) throw quoteChanged();
        const problem = context.sourceProblem ?? quote.problem;
        if (problem) throw notReady(problem);
        const { reference, basis, title } = context;
        const { request: prompt, writer, cents } = quote;
        await submit(db, {
          requestId: input.requestId,
          workId: reference.work.id,
          userId: currentUser(request).id,
          jobs: [
            {
              model: writer,
              item: '',
              kind: 'image_prompt',
              reference: { kind, id },
              textModelId: quote.id,
              estimatedCents: cents ?? 0,
              input: {
                title,
                kind,
                basis,
                note: input.note,
                promptVersion: IMAGE_PROMPT_VERSION,
                request: prompt,
                price: writer.price,
              },
            },
          ],
        }).catch((error) => {
          if (!violatesUnique(error, 'jobs_one_pending_image_prompt')) throw error;
          throw notReady('正在整理提示词，等它写好再试');
        });
      });
      reply.code(isNew ? 201 : 200);
      return readState(id);
    });

    app.post(`${url}/generated-images`, async (request, reply): Promise<ImageGeneration> => {
      const { id } = idParamsSchema.parse(request.params);
      const input = imageSubmissionSchema.parse(request.body);
      requireScenario(input.scenario);
      const isNew = await submitOnce(db, input.requestId, async () => {
        const { target, description, layout, avoid, sheet, count, scenario } = input;
        if (!TARGETS_OF[kind].includes(target)) throw invalid('不能给它画这种图');
        if ((target === 'sheet') !== (sheet !== null)) throw invalid('请选择底图');
        const context = await readContext(id);
        const quote = await quoteTarget(db, context, target);
        if (quote.problem) throw notReady(quote.problem);
        if (quote.fingerprint !== input.fingerprint) throw quoteChanged();
        const problems = promptProblems([description, layout, avoid], context.names);
        if (problems.length > 0) throw invalid(problems.join('；'));
        const based = sheet ? sheetBase(sheet) : quote.based;
        if (!based || !quote.endpoint) throw notReady('还缺要照着画的图');
        const { recipe } = quote;
        await submitImages(request, context, {
          ...{ requestId: input.requestId, target, count },
          endpoint: quote.endpoint,
          input: {
            title: `${context.title} · ${IMAGE_TARGET_LABELS[target]}`,
            operation: recipe.operation,
            written: { description, layout, avoid, sheet },
            prompt: joinPrompt(layout, description),
            avoid,
            ...based,
            strength: recipe.strength,
            stylePreset: recipe.stylePreset,
            aspectRatio: target === 'sheet' ? null : context.aspectRatio,
            search: null,
            scenario,
          },
        });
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
        const problems = promptProblems([thing, color], context.names);
        if (problems.length > 0) throw invalid(problems.join('；'));
        const candidate = await findCandidate(db, kind, id, input.jobId);
        await submitImages(request, context, {
          ...{ requestId: input.requestId, target: candidate.target, count },
          endpoint: quote.endpoint,
          input: {
            title: `${context.title} · ${IMAGE_TARGET_LABELS[candidate.target]}`,
            operation: 'recolor',
            written: null,
            prompt: `${color} ${thing}`,
            avoid: '',
            base: { mediaId: candidate.mediaId },
            basis: `在另一张上换颜色：${thing} → ${color}`,
            strength: null,
            stylePreset: null,
            aspectRatio: null,
            search: thing,
            scenario,
          },
        });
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

  /** 几张图各是一个任务，只有种子不同。一起提交，或者都不提交。 */
  async function submitImages(
    request: Parameters<typeof currentUser>[0],
    { reference, chosen, lastJobId }: ImageContext,
    {
      requestId,
      target,
      count,
      endpoint,
      input,
    }: {
      requestId: string;
      target: ImageTarget;
      count: number;
      endpoint: ImageEndpoint;
      input: Omit<ImageInput, 'seed'>;
    },
  ) {
    await submit(db, {
      requestId,
      workId: reference.work.id,
      userId: currentUser(request).id,
      jobs: Array.from(
        { length: count },
        (_, index): NewImageJob => ({
          item: String(index + 1),
          model: { ...endpoint, simulated: chosen.model.simulated },
          providerId: chosen.provider?.id ?? null,
          kind: 'image',
          reference: { kind: reference.kind, id: reference.id },
          target,
          lastJobId,
          estimatedCents: endpoint.cents,
          input: { ...input, seed: randomInt(1, SEED_MAX) },
        }),
      ),
    });
  }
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
    .where('jobs.id', '=', jobId)
    .where('jobs.kind', '=', 'image')
    .where('jobs.status', '=', 'succeeded')
    .where(`jobs.${OWNER_COLUMNS[kind]}`, '=', id)
    .where('file.role', '=', 'result')
    .executeTakeFirst();
  if (!row?.image_target || !row.width || !row.height) {
    throw new ApiError(404, 'not_found', '没有这张图');
  }
  const { work_id: workId, image_target: target, id: mediaId, width, height } = row;
  return { workId, target, mediaId, width, height };
}

/** 从三视图里裁出一格，另存一份。同一格只裁一次，所以换回来时还是同一张图。 */
async function cutCell(
  db: Kysely<Database>,
  media: MediaStore,
  { workId, mediaId, width, height }: FoundCandidate,
  purpose: ImagePurpose,
): Promise<string> {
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
