import type { Database } from '@green-fruit/db';
import { isWorkerRunning, readBudget, readJobs, readLastImage } from '@green-fruit/jobs';
import {
  BASE_IMAGE_MAX_RATIO,
  describeRetirement,
  describeSheet,
  estimateUsage,
  guessSheet,
  type ImageBase,
  type ImageEndpoint,
  type ImageInput,
  type ImageOperation,
  type ImagePromptBasis,
  type ImagePromptInput,
  isSameBasis,
  type NameEntry,
  readImagePrompt,
  recipeOf,
  sheetAsset,
  sourceProblem,
  styleAsset,
  type TextModelChoice,
  textCents,
  writeImagePromptRequest,
} from '@green-fruit/models';
import { type ChosenImageModel, chooseImageModel } from '@green-fruit/models/images';
import type { TextRuntime } from '@green-fruit/models/text';
import {
  type AspectRatio,
  type ImageCandidate,
  type ImageContentType,
  type ImageGeneration,
  type ImagePurpose,
  type ImageTarget,
  type Reference,
  type StyleType,
  TARGETS_OF,
} from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { fingerprintOf } from './freshness.ts';
import { OWNER_COLUMNS } from './references.ts';
import { chooseTextModel } from './text-model.ts';

/** 出图要用到的全部内容，读一次，报价和提交都用它。 */
export interface ImageContext {
  reference: Reference;
  title: string;
  style: { type: StyleType; description: string };
  aspectRatio: AspectRatio;
  chosen: ChosenImageModel;
  writer: (TextModelChoice & { problem: string | null }) | null;
  basis: ImagePromptBasis;
  names: NameEntry[];
  /** 最近一次出图，写进指纹：别处又出过之后，旧页面不能再提交。 */
  lastJobId: string | null;
  /** 不能出图的原因，和画什么无关。 */
  problem: string | null;
  sourceProblem: string | null;
}

export async function readImageContext(
  db: Kysely<Database>,
  runtime: TextRuntime,
  reference: Reference,
): Promise<ImageContext> {
  const workId = reference.work.id;
  const work = await db
    .selectFrom('works')
    .select(['style_type', 'style_description', 'aspect_ratio'])
    .where('id', '=', workId)
    .executeTakeFirstOrThrow();
  const characters = await db
    .selectFrom('characters')
    .select(['id', 'name', 'aliases'])
    .where('work_id', '=', workId)
    .execute();
  const chosen = await chooseImageModel(
    db,
    runtime,
    reference.kind === 'look' ? 'look_image' : 'location_image',
  );
  const text = await chooseTextModel(db, runtime, 'image_prompt');
  const style = { type: work.style_type, description: work.style_description };
  const basis: ImagePromptBasis = {
    appearance: reference.kind === 'look' ? (reference.characterAppearance ?? '') : null,
    description: reference.description,
    style,
  };
  return {
    reference,
    title: [reference.characterName, reference.name].filter(Boolean).join(' · '),
    style,
    aspectRatio: work.aspect_ratio,
    chosen,
    // 模拟的文字模型只会按格式拆剧本，写不了提示词。
    writer: text.simulated ? null : text,
    basis,
    names: characters.flatMap(({ id, name, aliases }) => [
      { name, characterId: id, current: true },
      ...aliases.map((alias) => ({ name: alias, characterId: id, current: true, alias: true })),
    ]),
    lastJobId: await readLastImage(db, { reference }),
    problem:
      chosen.problem ??
      (reference.disabledAt || reference.character?.disabledAt
        ? '已经停用，恢复使用后才能出图'
        : null),
    sourceProblem: sourceProblem(
      [basis.appearance, basis.description, style.description].join('\n'),
    ),
  };
}

/** 用哪个接口，要多少钱。这个图片模型做不了时为 null。 */
export function endpointOf(
  { chosen: { model } }: ImageContext,
  operation: ImageOperation,
): ImageEndpoint | null {
  const endpoint = model.operations[operation];
  return endpoint && model.simulated ? { ...endpoint, label: `模拟 ${endpoint.label}` } : endpoint;
}

/** 照着哪张图画，以及给人看的说明。还缺图时说明原因。 */
type Based = { base: ImageBase; basis: string } | { problem: string };

/** 地点照着谁的画风：全景照着作品里已有的别的全景，其他角度照着自己的全景，这样全剧的画风才一致。 */
export async function findStyleBase(
  db: Kysely<Database>,
  { reference, style }: ImageContext,
  target: Exclude<ImageTarget, 'sheet'>,
): Promise<Based> {
  if (target === 'other') {
    const own = reference.images.find(({ purpose }) => purpose === 'wide');
    if (!own) return { problem: '先放好全景，其他角度要照着它的画风画' };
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
            .selectFrom('approved_references')
            .select('approved_references.id')
            .whereRef('approved_references.location_id', '=', 'locations.id'),
        )
        .as('is_approved'),
    )
    .where('image.work_id', '=', reference.work.id)
    .where('image.purpose', '=', 'wide')
    .where('locations.id', '<>', reference.id)
    .where('locations.disabled_at', 'is', null)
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
const isTooNarrow = ({ width, height }: { width: number | null; height: number | null }) =>
  Math.max(width ?? 0, height ?? 0) > Math.min(width ?? 1, height ?? 1) * BASE_IMAGE_MAX_RATIO;

/** 一种要画的图现在的报价，以及提交时要用的内容。 */
export async function quoteTarget(
  db: Kysely<Database>,
  context: ImageContext,
  target: ImageTarget,
) {
  const recipe = recipeOf(target, context.style.type);
  const endpoint = endpointOf(context, recipe.operation);
  const based = target === 'sheet' ? null : await findStyleBase(db, context, target);
  const problem =
    context.problem ??
    context.sourceProblem ??
    (endpoint ? null : `${context.chosen.model.label} 画不了这种图，请换一个图片模型`) ??
    (based && 'problem' in based ? based.problem : null);
  const cents = endpoint?.cents ?? 0;
  const { model, provider } = context.chosen;
  return {
    recipe,
    endpoint,
    based: based && 'base' in based ? based : null,
    problem,
    cents,
    fingerprint: fingerprintOf([
      ...[target, endpoint?.model, model.simulated, provider?.id, cents, based],
      context.lastJobId,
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
      context.lastJobId,
    ]),
  };
}

/** 照着哪张底图。 */
export const sheetBase = (
  sheet: NonNullable<NonNullable<ImageInput['written']>['sheet']>,
): Exclude<Based, { problem: string }> => ({
  base: { asset: sheetAsset(sheet) },
  basis: describeSheet(sheet),
});

/** 请文字模型整理一次要发什么、大约多少钱。没有选文字模型时为 null。 */
export function quoteWriter(
  { writer, reference, basis, names, title }: ImageContext,
  { note, current }: { note: string; current: { description: string; avoid: string } },
) {
  if (!writer?.id) return null;
  const { kind } = reference;
  const [target = 'wide'] = TARGETS_OF[kind];
  const fixed = new Set(phrases(recipeOf(target, basis.style.type).avoid));
  const request = writeImagePromptRequest(kind, {
    basis,
    note,
    // 固定的那几样由程序加，不用模型操心。
    current: {
      description: current.description,
      avoid: phrases(current.avoid)
        .filter((one) => !fixed.has(one))
        .join(', '),
    },
    names: names.map(({ name }) => name),
  });
  const { id, label, price, problem } = writer;
  return {
    id,
    writer,
    problem,
    cents: price && textCents(price, estimateUsage(request)),
    request,
    title,
    fingerprint: fingerprintOf([id, label, price, basis]),
  };
}

const phrases = (text: string) =>
  text
    .split(',')
    .map((one) => one.trim())
    .filter(Boolean);
/** 固定的不要出现的，加上模型另外写的，去掉重复。 */
const mergeAvoid = (fixed: string, more: string) =>
  [...new Set([...phrases(fixed), ...phrases(more)])].join(', ');

export async function readImageGeneration(
  db: Kysely<Database>,
  runtime: TextRuntime,
  reference: Reference,
): Promise<ImageGeneration> {
  const context = await readImageContext(db, runtime, reference);
  const { chosen, basis, style } = context;
  const { model, provider } = chosen;
  const owner = OWNER_COLUMNS[reference.kind];
  const rows = await db
    .selectFrom('jobs')
    .leftJoin('job_answers as answer', 'answer.job_id', 'jobs.id')
    .leftJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .leftJoin('media_files as media', 'media.id', 'file.media_id')
    .select(['jobs.id', 'jobs.kind', 'jobs.status', 'jobs.input', 'jobs.image_target'])
    .select(['jobs.model_label', 'jobs.simulated', 'jobs.cost_cents', 'jobs.created_at'])
    .select(['answer.value', 'media.id as media_id', 'media.content_type', 'media.byte_size'])
    .select(['media.width', 'media.height'])
    .where(`jobs.${owner}`, '=', reference.id)
    .where('jobs.kind', 'in', ['image', 'image_prompt'])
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
    if (row.kind !== 'image' || row.status !== 'succeeded' || !row.media_id) return [];
    const input = row.input as ImageInput;
    const { media_id: id } = row;
    return [
      {
        jobId: row.id,
        target: row.image_target ?? 'wide',
        image: {
          id,
          contentType: row.content_type as ImageContentType,
          byteSize: row.byte_size ?? 0,
          width: row.width ?? 0,
          height: row.height ?? 0,
        },
        modelLabel: row.model_label,
        simulated: row.simulated,
        costCents: row.cost_cents,
        createdAt: row.created_at.toISOString(),
        prompt: input.prompt,
        avoid: input.avoid,
        seed: input.seed,
        basis: input.basis,
        placed: placedRows
          .filter((image) => image.id === id || image.derived_from === id)
          .map(({ purpose }): ImagePurpose => purpose),
      },
    ];
  });

  const targets = await Promise.all(
    TARGETS_OF[reference.kind].map(async (target) => {
      const { recipe, based, problem, cents, fingerprint } = await quoteTarget(db, context, target);
      return {
        ...{ target, problem, cents, fingerprint },
        layouts: recipe.layouts,
        basis: based?.basis ?? null,
      };
    }),
  );
  const [first = 'wide'] = TARGETS_OF[reference.kind];
  const fixedAvoid = recipeOf(first, style.type).avoid;
  const draft = readDraft();
  const writer = quoteWriter(context, { note: '', current: draft });
  const recolor = quoteRecolor(context);
  return {
    model: {
      label: model.label,
      simulated: model.simulated,
      where: provider && `${provider.name} · ${model.region}`,
      priceNote: model.priceNote,
      notice: chosen.problem ? null : describeRetirement(model, new Date()),
    },
    writer: writer && {
      label: writer.writer.label,
      cents: writer.cents,
      problem: writer.problem,
      fingerprint: writer.fingerprint,
    },
    sourceProblem: context.sourceProblem,
    draft,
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

  /** 接着最近一次的英文写：整理好的，或者上次出图时用的。都没有时按描述先选一张底图。 */
  function readDraft(): ImageGeneration['draft'] {
    const guessed = guessSheet([context.title, basis.appearance, basis.description].join('\n'));
    const lastPrompt = rows.find(
      (row) => row.kind === 'image_prompt' && row.status === 'succeeded',
    );
    const outdated =
      lastPrompt !== undefined && !isSameBasis((lastPrompt.input as ImagePromptInput).basis, basis);
    for (const row of rows) {
      if (row.kind === 'image') {
        const { written } = row.input as ImageInput;
        if (!written) continue;
        const { description, avoid, sheet } = written;
        return { description, avoid, sheet: sheet ?? guessed, jobId: row.id, outdated };
      }
      if (row.status !== 'succeeded' || row.value === null) continue;
      const read = readImagePrompt(reference.kind, JSON.parse(row.value));
      if ('problem' in read) continue;
      const avoid = mergeAvoid(fixedAvoid, read.avoid);
      const { description, sheet } = read;
      return { description, avoid, sheet: sheet ?? guessed, jobId: row.id, outdated };
    }
    return { description: '', avoid: fixedAvoid, sheet: guessed, jobId: null, outdated: false };
  }
}
