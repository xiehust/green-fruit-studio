import type { Database } from '@green-fruit/db';
import {
  imageInputOf,
  isWorkerRunning,
  readBudget,
  readJobs,
  readSeenImages,
} from '@green-fruit/jobs';
import {
  BASE_IMAGE_MAX_RATIO,
  briefRetirement,
  type CurrentPrompt,
  describeBasis,
  describeRetirement,
  directRecipe,
  estimateUsage,
  type FixedAvoid,
  guessSheet,
  type ImageBase,
  type ImageEndpoint,
  type ImageOperation,
  type ImagePromptBasis,
  type ImagePromptInput,
  type ImageReference,
  isRetirementUrgent,
  isSameBasis,
  mergeAvoid,
  type NameEntry,
  REFERENCE_MAX_RATIO,
  readImagePrompt,
  recipeOf,
  restBeyond,
  sourceProblem,
  styleAsset,
  type TextModelChoice,
  textCents,
  withoutFixedAvoid,
  writeImagePromptRequest,
} from '@green-fruit/models';
import { type ChosenImageModel, chooseImageModel } from '@green-fruit/models/images';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  type AspectRatio,
  type AutoPrompt,
  IMAGE_NOTE_MAX_LENGTH,
  IMAGE_PURPOSE_LABELS,
  type ImageCandidate,
  type ImageContentType,
  type ImageGeneration,
  type ImagePurpose,
  type ImageTarget,
  type Reference,
  type StyleType,
  TARGETS_OF,
} from '@green-fruit/shared';
import { type Expression, type Kysely, sql } from 'kysely';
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
  /** 最近一次只按描述整理好的英文。 */
  auto: SavedPrompt | null;
  /** 最近一次照着主人的要求改出来的，只在描述没有再改过时才有。 */
  requested: SavedPrompt | null;
  names: NameEntry[];
  /** 看过哪些出图任务，写进指纹：别处又出过，或者有了结果之后，旧页面不能再提交。 */
  seen: string[];
  /** 图片模型看得懂中文，直接用主人写的，不用先整理成英文。 */
  isDirect: boolean;
  /** 不能出图的原因，和画什么无关。 */
  problem: string | null;
  sourceProblem: string | null;
}

/** 自动整理好的英文。固定的不要出现的已经加上。 */
interface SavedPrompt extends AutoPrompt {
  jobId: string;
  notes: string[];
  source: ImagePromptBasis;
  /** 之后描述和画风都没有再改过。 */
  current: boolean;
}

/** 一种要画的图默认怎么写，用图片模型认得的那种语言。 */
export const recipeFor = (
  { style, isDirect }: Pick<ImageContext, 'style' | 'isDirect'>,
  target: ImageTarget,
) => (isDirect ? directRecipe : recipeOf)(target, style.type);

/** 固定的不要出现的，两种地点图都一样。 */
export const fixedAvoidOf = (context: Pick<ImageContext, 'reference' | 'style' | 'isDirect'>) =>
  recipeFor(context, TARGETS_OF[context.reference.kind][0] ?? 'wide').avoid;

async function readSavedPrompt(
  db: Kysely<Database>,
  { kind, id }: Pick<Reference, 'kind' | 'id'>,
  basis: ImagePromptBasis,
  fixedAvoid: FixedAvoid,
  /** 要带着主人要求的，还是只按描述的。 */
  isRequested: boolean,
): Promise<SavedPrompt | null> {
  const row = await db
    .selectFrom('jobs')
    .innerJoin('job_answers as answer', 'answer.job_id', 'jobs.id')
    .select(['jobs.id', 'jobs.input', 'answer.value'])
    .where('jobs.kind', '=', 'image_prompt')
    .where('jobs.status', '=', 'succeeded')
    .where(`jobs.${OWNER_COLUMNS[kind]}`, '=', id)
    // 照着主人自己改过的英文改出来的，仍然算主人的。
    .where(sql<boolean>`not (jobs.input->>'manual')::boolean`)
    .where(sql<boolean>`(jobs.input->'notes' <> '[]'::jsonb) = ${isRequested}`)
    .orderBy('jobs.created_at', 'desc')
    .orderBy('jobs.id', 'desc')
    .limit(1)
    .executeTakeFirst();
  const written = row?.value ? readImagePrompt(kind, JSON.parse(row.value)) : null;
  if (!row || !written || 'problem' in written) return null;
  const { basis: source, notes, layouts } = row.input as ImagePromptInput;
  const { description, sheet, assumedOrigin } = written;
  return {
    jobId: row.id,
    ...{ description, sheet, assumedOrigin, notes, source },
    avoid: mergeAvoid(fixedAvoid, written.avoid),
    faint: restBeyond(layouts, written),
    current: isSameBasis(source, basis),
  };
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
  const isDirect = chosen.model.language === 'zh';
  const text = isDirect ? null : await chooseTextModel(db, runtime, 'image_prompt');
  const style = { type: work.style_type, description: work.style_description };
  const basis: ImagePromptBasis = {
    appearance: reference.kind === 'look' ? (reference.characterAppearance ?? '') : null,
    description: reference.description,
    style,
  };
  const fixedAvoid = fixedAvoidOf({ reference, style, isDirect });
  const title = [reference.characterName, reference.name].filter(Boolean).join(' · ');
  const requested = isDirect ? null : await readSavedPrompt(db, reference, basis, fixedAvoid, true);
  return {
    reference,
    title,
    isDirect,
    style,
    aspectRatio: work.aspect_ratio,
    chosen,
    // 模拟的文字模型只会按格式拆剧本，写不了提示词。
    writer: text === null || text.simulated ? null : text,
    basis,
    auto: isDirect
      ? directPrompt({ title, basis }, fixedAvoid)
      : await readSavedPrompt(db, reference, basis, fixedAvoid, false),
    requested: requested?.current ? requested : null,
    names: characters.flatMap(({ id, name, aliases }) => [
      { name, characterId: id, current: true },
      ...aliases.map((alias) => ({ name: alias, characterId: id, current: true, alias: true })),
    ]),
    seen: await readSeenImages(db, { reference }),
    problem:
      chosen.problem ??
      (reference.disabledAt || reference.character?.disabledAt
        ? '已经停用，恢复使用后才能出图'
        : null),
    sourceProblem: sourceProblem(reference.kind, basis),
  };
}

/** 直接用中文写的，随时照现在的描述拼，不用整理也不花钱。 */
const directPrompt = (
  context: Pick<ImageContext, 'title' | 'basis'>,
  fixedAvoid: FixedAvoid,
): SavedPrompt => ({
  jobId: '',
  description: describeBasis(context.basis),
  avoid: mergeAvoid(fixedAvoid, ''),
  sheet: context.basis.appearance === null ? null : guessedSheet(context),
  ...{ assumedOrigin: false, faint: [], notes: [], source: context.basis, current: true },
});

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
const isSimulated = async (db: Kysely<Database>, mediaId: string) =>
  (await simulatedJobOf(db, sql`${mediaId}::uuid`).executeTakeFirst()) !== undefined;
const isTooNarrow = (
  { width, height }: { width: number | null; height: number | null },
  maxRatio = BASE_IMAGE_MAX_RATIO,
) => Math.max(width ?? 0, height ?? 0) > Math.min(width ?? 1, height ?? 1) * maxRatio;

/** 一种要画的图现在的报价，以及提交时要用的内容。整理提示词的钱和依据也写进指纹，因为是一起提交的。 */
export async function quoteTarget(
  db: Kysely<Database>,
  context: ImageContext,
  target: ImageTarget,
) {
  const { reference, basis } = context;
  const recipe = recipeFor(context, target);
  const endpoint = endpointOf(context, recipe.operation);
  const based = target === 'sheet' ? null : await findStyleBase(db, context, target);
  const references = target === 'sheet' ? await findPeople(db, context) : [];
  const problem =
    context.problem ??
    context.sourceProblem ??
    (endpoint ? null : `${context.chosen.model.label} 画不了这种图，请换一个图片模型`) ??
    (based && 'problem' in based ? based.problem : null) ??
    // 别的模型要先整理成英文，没有写的在那时就会说。
    (context.isDirect && !context.auto?.description.replaceAll(/画风：.*/gs, '').trim()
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
      ...[target, endpoint?.model, model.simulated, provider?.id, cents, based],
      // 直接用中文的，描述改过就是另一份。
      ...(context.isDirect
        ? [endpoint?.label, basis, references, model.referenceCents, edit?.cents]
        : []),
      ...[context.seen, context.auto?.jobId, context.requested?.jobId],
      quoteWriter(context)?.fingerprint,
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

/** 整理一次大约多少钱。没有选语言模型时为 null。要求写多长都按最长的估，所以看到的和占用的一样。 */
export function quoteWriter(context: ImageContext) {
  const { writer, basis, auto, reference } = context;
  if (!writer?.id) return null;
  const { id, label, price } = writer;
  const request = writingRequest(context, {
    note: '字'.repeat(IMAGE_NOTE_MAX_LENGTH),
    // 现在的英文有多长不算进去，不然每整理一次价格就差一分，付费按钮会无缘无故地停住。
    current: { description: 'x'.repeat(600), avoid: '', outdated: true, recolored: [] },
  });
  const nothing = !basis.description.trim() && !basis.appearance?.trim();
  return {
    id,
    writer,
    cents: price && textCents(price, estimateUsage(request)),
    problem:
      writer.problem ??
      (nothing ? `先写${reference.kind === 'look' ? '外观描述' : '描述'}，才能整理成英文` : null),
    fingerprint: fingerprintOf([id, label, price, basis, auto?.jobId]),
  };
}

/** 请语言模型整理一次要发的全部内容。current 为空就从头写。 */
export const writingRequest = (
  context: ImageContext,
  {
    note,
    current,
    layouts = layoutsOf(context),
  }: {
    note: string;
    current: CurrentPrompt | null;
    layouts?: ImagePromptInput['layouts'];
  },
) =>
  writeImagePromptRequest(context.reference.kind, {
    ...{ basis: context.basis, note, current, layouts },
    names: context.names.map(({ name }) => name),
  });
/** 数长度时用的。两种地点图用同一份英文，所以按长的那一种。 */
export const layoutsOf = (context: Pick<ImageContext, 'reference' | 'style' | 'isDirect'>) =>
  recipeFor(context, TARGETS_OF[context.reference.kind].at(-1) ?? 'other').layouts;

/** 描述改过之后重新整理时，照着上一次的改，没有改的地方才不会换一种写法。从来没有整理过时为 null。 */
export const currentOf = (context: ImageContext): CurrentPrompt | null =>
  context.auto && {
    description: context.auto.description,
    avoid: withoutFixedAvoid(fixedAvoidOf(context), context.auto.avoid),
    outdated: !context.auto.current,
    recolored: [],
  };

/** 还没有整理过时，按中文的描述先选一张底图。 */
export const guessedSheet = ({ title, basis }: Pick<ImageContext, 'title' | 'basis'>) =>
  guessSheet([title, basis.appearance, basis.description].join('\n'));

export async function readImageGeneration(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  reference: Reference,
): Promise<ImageGeneration> {
  const context = await readImageContext(db, runtime, reference);
  const { chosen, basis } = context;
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
  const writer = quoteWriter(context);
  const recolor = quoteRecolor(context);
  return {
    model: {
      label: model.label,
      simulated: model.simulated,
      where: provider && `${provider.name} · ${model.region}`,
      priceNote: model.priceNote,
      language: model.language,
      uploadNote: model.uploadNote,
      notice: chosen.problem ? null : noticeOf(model),
    },
    writer: writer && {
      label: writer.writer.label,
      cents: writer.cents,
      problem: writer.problem,
      fingerprint: writer.fingerprint,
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

  /** 出图时会用哪一份英文和底图。主人自己改过的，接着用，直到主人改回自动的。 */
  function readDraft(): ImageGeneration['draft'] {
    const { auto, requested } = context;
    const drawn = rows
      .map(imageInputOf)
      .filter((input) => input !== null && input.operation !== 'recolor');
    // 照着别的图改出来的，不算主人把自己改过的英文换掉了。
    const latest = drawn.find((input) => input?.note === null || input?.written.manual);
    // 换了一种语言的图片模型，以前自己写的就不接着用：英文的分段和“图1、图2”的写法对不上。只有直接用中文的写明了尺寸。
    const isSameLanguage = Boolean(latest?.size) === context.isDirect;
    const last = isSameLanguage ? latest?.written : undefined;
    return {
      auto: auto && { ...shownPrompt(auto), current: auto.current },
      requested: requested && {
        ...{ ...shownPrompt(requested), jobId: requested.jobId, notes: requested.notes },
      },
      manual: last?.manual
        ? {
            ...{ description: last.description, layout: last.layout },
            ...{ finish: last.finish, avoid: last.avoid },
            outdated: !isSameBasis(last.source, basis),
          }
        : null,
      sheet: (auto?.current && auto.sheet) || guessedSheet(context),
      picked: drawn[0]?.written.picked ? drawn[0].written.sheet : null,
      avoid: mergeAvoid(fixedAvoidOf(context), ''),
    };
  }
}

const shownPrompt = ({
  description,
  avoid,
  sheet,
  assumedOrigin,
  faint,
}: SavedPrompt): AutoPrompt => ({ description, avoid, sheet, assumedOrigin, faint });

function noticeOf(model: ChosenImageModel['model']): ImageGeneration['model']['notice'] {
  const now = new Date();
  const text = describeRetirement(model, now);
  if (text === null) return null;
  const urgent = isRetirementUrgent(model, now);
  return { text: urgent ? text : briefRetirement(model), urgent };
}
