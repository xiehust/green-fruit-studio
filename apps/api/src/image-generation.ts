import type { Database } from '@green-fruit/db';
import {
  imageInputOf,
  isFreeJob,
  isWorkerRunning,
  readBudget,
  readJobs,
  readSeenImages,
} from '@green-fruit/jobs';
import {
  BASE_IMAGE_MAX_RATIO,
  describeBasis,
  guessSheet,
  type ImageBase,
  type ImageEndpoint,
  type ImageOperation,
  type ImagePromptBasis,
  type ImageReference,
  isSameBasis,
  REFERENCE_MAX_RATIO,
  recipeOf,
  sourceProblem,
  styleAsset,
} from '@green-fruit/models';
import { type ChosenImageModel, chooseImageModel } from '@green-fruit/models/images';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  type AspectRatio,
  IMAGE_PURPOSE_LABELS,
  type ImageCandidate,
  type ImageContentType,
  type ImageGeneration,
  type ImagePurpose,
  type ImageTarget,
  type Reference,
  type SheetChoice,
  type StyleType,
  TARGETS_OF,
} from '@green-fruit/shared';
import { type Expression, type Kysely, sql } from 'kysely';
import { anyOf } from './any-of.ts';
import { fingerprintOf } from './freshness.ts';
import { OWNER_COLUMNS } from './references.ts';

/** 出图要用到的全部内容，读一次，报价和提交都用它。 */
export interface ImageContext {
  reference: Reference;
  title: string;
  style: { type: StyleType; description: string };
  aspectRatio: AspectRatio;
  chosen: ChosenImageModel;
  basis: ImagePromptBasis;
  /** 照哪张底图。picked 是主人选的，没有选过为 null，这时用按描述选的 guessed。 */
  sheet: { picked: SheetChoice | null; guessed: SheetChoice };
  /** 照现在的描述拼好的内容。 */
  description: string;
  /** 看过哪些出图任务，写进指纹：别处又出过，或者有了结果之后，旧页面不能再提交。 */
  seen: string[];
  /** 不能出图的原因，和画什么无关。 */
  problem: string | null;
  sourceProblem: string | null;
}

export async function readImageContext(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  reference: Reference,
): Promise<ImageContext> {
  const workId = reference.work.id;
  const work = await db
    .selectFrom('works')
    .select(['style_type', 'style_description', 'aspect_ratio'])
    .where('id', '=', workId)
    .executeTakeFirstOrThrow();
  const chosen = await chooseImageModel(
    db,
    runtime,
    reference.kind === 'look' ? 'look_image' : 'location_image',
  );
  const style = { type: work.style_type, description: work.style_description };
  const basis: ImagePromptBasis = {
    appearance: reference.kind === 'look' ? (reference.characterAppearance ?? '') : null,
    description: reference.description,
    style,
  };
  const title = [reference.characterName, reference.name].filter(Boolean).join(' · ');
  return {
    reference,
    title,
    sheet: {
      picked: reference.kind === 'look' ? await readPickedSheet(db, reference.id) : null,
      guessed: guessSheet({ title, ...basis }),
    },
    style,
    aspectRatio: work.aspect_ratio,
    chosen,
    basis,
    description: describeBasis(basis),
    seen: await readSeenImages(db, { reference }),
    problem:
      chosen.problem ??
      (reference.disabledAt || reference.character?.disabledAt
        ? '已经停用，恢复使用后才能出图'
        : null),
    sourceProblem: sourceProblem(reference.kind, basis),
  };
}

/** 用哪个接口，要多少钱。这个图片模型做不了时为 null。 */
export function endpointOf(
  { chosen: { model } }: ImageContext,
  operation: ImageOperation | 'angle',
): ImageEndpoint | null {
  const endpoint = model.operations[operation];
  return endpoint && model.simulated ? { ...endpoint, label: `模拟 ${endpoint.label}` } : endpoint;
}

/** 照着哪张图画，以及给人看的说明。还缺图时说明原因。 */
type Based = { base: ImageBase; basis: string } | { problem: string };

/** 地点照着谁的画风：全景照着作品里已有的别的全景，其他角度照着自己的全景，这样全剧的画风才一致。 */
export async function findStyleBase(
  db: Kysely<Database>,
  { reference, style, chosen }: ImageContext,
  target: Exclude<ImageTarget, 'sheet'>,
): Promise<Based> {
  // 模拟的图不是真的画风，用真实的模型时不照着它画。
  const skipsSimulated = !chosen.model.simulated;
  if (target === 'other') {
    const own = reference.images.find(({ purpose }) => purpose === 'wide');
    if (!own) return { problem: '先放好全景，其他角度要照着它的画风画' };
    if (skipsSimulated && (await isSimulated(db, own.id))) {
      return {
        problem: '现在的全景是模拟的图，不能花钱照着它画。请先换成真实的，或者自己上传一张',
      };
    }
    if (isTooNarrow(own)) return { problem: '现在的全景太窄长，不能照着它画，请换一张' };
    return { base: { mediaId: own.id }, basis: '照着这个地点的全景的画风' };
  }
  const others = await db
    .selectFrom('reference_images as image')
    .innerJoin('locations', 'locations.id', 'image.location_id')
    .innerJoin('media_files as media', 'media.id', 'image.media_id')
    .select(['locations.name', 'media.id', 'media.width', 'media.height'])
    .select((eb) =>
      eb
        .exists(
          eb
            .selectFrom('standing_approvals')
            .select('standing_approvals.id')
            .whereRef('standing_approvals.location_id', '=', 'locations.id'),
        )
        .as('is_approved'),
    )
    .where('image.work_id', '=', reference.work.id)
    .where('image.purpose', '=', 'wide')
    .where('locations.id', '<>', reference.id)
    .where('locations.disabled_at', 'is', null)
    .$if(skipsSimulated, (query) =>
      query.where(({ not, exists }) => not(exists(simulatedJobOf(db, sql.ref('media.id'))))),
    )
    .orderBy('is_approved', 'desc')
    .orderBy('image.placed_at')
    .orderBy('media.id')
    .execute();
  const found = others.find(({ width, height }) => !isTooNarrow({ width, height }));
  if (found) {
    return { base: { mediaId: found.id }, basis: `照着“${found.name}”的画风` };
  }
  return { base: { asset: styleAsset(style.type) }, basis: '照着自带的画风图' };
}
/**
 * 换造型时，同一个角色已经定稿的脸和正面，带上它们才画得出同一个人。用最近定稿的那个别的造型。没有别的造型、图片模型
 * 不能多带图时为空。
 */
export async function findPeople(
  db: Kysely<Database>,
  { reference, chosen }: ImageContext,
): Promise<ImageReference[]> {
  if (chosen.model.referenceCents === null || !reference.character) return [];
  const rows = await db
    .selectFrom('standing_approvals as approved')
    .innerJoin('looks', 'looks.id', 'approved.look_id')
    .innerJoin('approved_reference_images as image', 'image.approved_id', 'approved.id')
    .innerJoin('media_files as media', 'media.id', 'image.media_id')
    .select(['approved.id', 'looks.name', 'image.purpose', 'image.media_id'])
    .select(['media.width', 'media.height'])
    .where('looks.character_id', '=', reference.character.id)
    .where('looks.id', '<>', reference.id)
    .where('looks.disabled_at', 'is', null)
    .where('image.purpose', 'in', ['face', 'front'])
    // 模拟的图里没有真的长相。
    .where(({ not, exists }) =>
      not(exists(simulatedJobOf(db, sql`any(array[media.id, media.derived_from])`))),
    )
    .orderBy('approved.created_at', 'desc')
    .orderBy('approved.id')
    .execute();
  const [latest] = rows;
  return (['face', 'front'] as const).flatMap((purpose) => {
    const found = rows.find((row) => row.id === latest?.id && row.purpose === purpose);
    return found && !isTooNarrow(found, REFERENCE_MAX_RATIO)
      ? [
          {
            mediaId: found.media_id,
            label: `“${found.name}”定稿的${IMAGE_PURPOSE_LABELS[purpose]}`,
          },
        ]
      : [];
  });
}

/** 这个文件是哪个模拟的出图任务画的。 */
const simulatedJobOf = (db: Kysely<Database>, mediaId: Expression<unknown>) =>
  db
    .selectFrom('job_files as made')
    .innerJoin('jobs as maker', 'maker.id', 'made.job_id')
    .select('maker.id')
    .where('made.role', '=', 'result')
    .where('maker.simulated', '=', true)
    .where(sql<boolean>`made.media_id = ${mediaId}`);
/** 这几张里，哪些是模拟的图，或者从模拟的图里裁出来的。 */
export async function findSimulated(
  db: Kysely<Database>,
  mediaIds: readonly string[],
): Promise<Set<string>> {
  const rows = await db
    .selectFrom('media_files as media')
    .select('media.id')
    .where('media.id', '=', anyOf([...new Set(mediaIds)]))
    .where(({ exists }) =>
      exists(simulatedJobOf(db, sql`any(array[media.id, media.derived_from])`)),
    )
    .execute();
  return new Set(rows.map(({ id }) => id));
}
const isSimulated = async (db: Kysely<Database>, mediaId: string) =>
  (await simulatedJobOf(db, sql`${mediaId}::uuid`).executeTakeFirst()) !== undefined;
const isTooNarrow = (
  { width, height }: { width: number | null; height: number | null },
  maxRatio = BASE_IMAGE_MAX_RATIO,
) => Math.max(width ?? 0, height ?? 0) > Math.min(width ?? 1, height ?? 1) * maxRatio;

/** 一种要画的图现在的报价，以及提交时要用的内容。描述改过就是另一份。 */
export async function quoteTarget(
  db: Kysely<Database>,
  context: ImageContext,
  target: ImageTarget,
) {
  const { reference, basis } = context;
  const recipe = recipeOf(target, context.style);
  const endpoint = endpointOf(context, target === 'other' ? 'angle' : recipe.operation);
  const based = target === 'sheet' ? null : await findStyleBase(db, context, target);
  const references = target === 'sheet' ? await findPeople(db, context) : [];
  const problem =
    context.problem ??
    context.sourceProblem ??
    (endpoint ? null : `${context.chosen.model.label} 画不了这种图，请换一个图片模型`) ??
    (based && 'problem' in based ? based.problem : null) ??
    (!basis.description.trim() && !basis.appearance?.trim()
      ? `先写${reference.kind === 'look' ? '外观描述' : '描述'}，才能出图`
      : null);
  const { model, provider } = context.chosen;
  const cents = (endpoint?.cents ?? 0) + (model.referenceCents ?? 0) * references.length;
  // 不能直接在图上改的，是照着那一张的提示词重新画。
  const edit = endpointOf(context, 'edit');
  return {
    recipe,
    endpoint,
    references,
    referenceCents: model.referenceCents ?? 0,
    based: based && 'base' in based ? based : null,
    problem,
    cents,
    edit,
    reviseCents: (edit ?? endpoint)?.cents ?? 0,
    fingerprint: fingerprintOf([
      ...[target, endpoint?.model, endpoint?.label, model.simulated, provider?.id, cents, based],
      ...[basis, references, model.referenceCents, edit?.cents, context.seen],
      target === 'sheet' ? context.sheet : null,
    ]),
  };
}

export function quoteRecolor(context: ImageContext) {
  const endpoint = endpointOf(context, 'recolor');
  if (!endpoint) return null;
  const { model, provider } = context.chosen;
  const { cents } = endpoint;
  return {
    endpoint,
    cents,
    problem: context.problem,
    fingerprint: fingerprintOf([
      ...['recolor', endpoint.model, model.simulated, provider?.id, cents],
      context.seen,
    ]),
  };
}

/** 主人给这个造型选的底图。 */
export async function readPickedSheet(
  db: Kysely<Database>,
  lookId: string,
): Promise<SheetChoice | null> {
  const look = await db
    .selectFrom('looks')
    .select('picked_sheet')
    .where('id', '=', lookId)
    .executeTakeFirst();
  return look?.picked_sheet ?? null;
}

export async function readImageGeneration(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  reference: Reference,
): Promise<ImageGeneration> {
  const context = await readImageContext(db, runtime, reference);
  const { chosen, basis, description, sheet } = context;
  const { model, provider } = chosen;
  const owner = OWNER_COLUMNS[reference.kind];
  const rows = await db
    .selectFrom('jobs')
    .leftJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .leftJoin('media_files as media', 'media.id', 'file.media_id')
    .select(['jobs.id', 'jobs.kind', 'jobs.status', 'jobs.input', 'jobs.final_input'])
    .select([
      'jobs.image_target',
      'jobs.prompt_job_id',
      'jobs.revised_prompt',
      'jobs.model',
      'jobs.model_label',
      'jobs.simulated',
      'jobs.cost_cents',
      'jobs.created_at',
    ])
    .select(['media.id as media_id', 'media.content_type', 'media.byte_size'])
    .select(['media.width', 'media.height'])
    .where(`jobs.${owner}`, '=', reference.id)
    .where('jobs.kind', '=', 'image')
    .orderBy('jobs.created_at', 'desc')
    .orderBy('jobs.id', 'desc')
    .execute();
  const placedRows = await db
    .selectFrom('reference_images as image')
    .innerJoin('media_files as media', 'media.id', 'image.media_id')
    .select(['image.purpose', 'media.id', 'media.derived_from'])
    .where(`image.${owner}`, '=', reference.id)
    .execute();

  const candidates = rows.flatMap((row): ImageCandidate[] => {
    const input = imageInputOf(row);
    if (row.status !== 'succeeded' || !row.media_id || !input) return [];
    const { media_id: id } = row;
    return [
      {
        jobId: row.id,
        // 造型和地点的任务里只有这几种。
        target: (row.image_target as ImageTarget | null) ?? 'wide',
        image: {
          id,
          contentType: row.content_type as ImageContentType,
          byteSize: row.byte_size ?? 0,
          width: row.width ?? 0,
          height: row.height ?? 0,
        },
        modelLabel: row.model_label,
        simulated: row.simulated,
        free: isFreeJob(row),
        costCents: row.cost_cents,
        createdAt: row.created_at.toISOString(),
        prompt: input.prompt,
        avoid: input.avoid,
        seed: input.seed,
        basis: input.basis,
        references: (input.references ?? []).map(({ label }) => label),
        revisedPrompt: row.revised_prompt,
        note: input.note,
        manual: input.written.manual,
        placed: placedRows
          .filter((image) => image.id === id || image.derived_from === id)
          .map(({ purpose }): ImagePurpose => purpose),
      },
    ];
  });

  const targets = await Promise.all(
    TARGETS_OF[reference.kind].map(async (target) => {
      const quote = await quoteTarget(db, context, target);
      const { recipe, based, problem, fingerprint, references } = quote;
      const { cents, reviseCents, referenceCents } = quote;
      return {
        ...{ target, problem, cents, reviseCents, fingerprint },
        layouts: recipe.layouts,
        finish: recipe.finish,
        basis: based?.basis ?? null,
        ...{ references, referenceCents },
      };
    }),
  );
  const recolor = quoteRecolor(context);
  return {
    model: {
      id: model.id,
      label: model.label,
      simulated: model.simulated,
      free: model.free,
      where: provider && `${provider.name} · ${model.region}`,
      priceNote: model.priceNote,
      uploadNote: model.uploadNote,
      missing: chosen.missing,
    },
    sourceProblem: context.sourceProblem,
    draft: readDraft(),
    targets,
    recolor: recolor && {
      cents: recolor.cents,
      problem: recolor.problem,
      fingerprint: recolor.fingerprint,
    },
    candidates,
    jobs: await readJobs(db, { reference }),
    budget: await readBudget(db, reference.work.id),
    workerRunning: await isWorkerRunning(db),
  };

  /** 出图时会用哪一份提示词和底图。主人自己改过的，接着用，直到主人改回自动的。 */
  function readDraft(): ImageGeneration['draft'] {
    const drawn = rows
      .map(imageInputOf)
      .filter((input) => input !== null && input.operation !== 'recolor');
    // 照着别的图改出来的，不算主人把自己改过的提示词换掉了。
    const latest = drawn.find((input) => input?.note === null || input?.written.manual);
    // 以前给 Bedrock 写的英文不接着用：分段和“图1、图2”的写法对不上。只有现在的写法写明了尺寸。
    const last = latest?.size ? latest.written : undefined;
    return {
      description,
      manual: last?.manual
        ? {
            ...{ description: last.description, layout: last.layout },
            ...{ finish: last.finish, avoid: last.avoid },
            outdated: !isSameBasis(last.source, basis),
          }
        : null,
      sheet: sheet.guessed,
      picked: sheet.picked,
      avoid: recipeOf(TARGETS_OF[reference.kind][0] ?? 'wide', context.style).avoid,
    };
  }
}
