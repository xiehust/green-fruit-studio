import { setTimeout as sleep } from 'node:timers/promises';
import { describeSheet, VIDEO_MODELS, videoModelId } from '@green-fruit/models';
import {
  ACTIVE_STATUSES,
  type Allowance,
  type Approval,
  type ApprovalList,
  activityOf,
  BATCH_CANDIDATES_MAX,
  type BatchProgress,
  type BatchQuote,
  type BatchTotal,
  batchScopeSchema,
  describePaidItems,
  describeStall,
  IMAGE_TARGET_LABELS,
  IMAGES_AT_ONCE_MAX,
  type ImageGeneration,
  isPaidBatch,
  isPaidModel,
  isPaused,
  type Job,
  jobStatusLabel,
  OPENINGS_AT_ONCE_MAX,
  PICTURE_NOTE_MAX_LENGTH,
  PICTURE_PEOPLE_MAX,
  PLATE_SIDES,
  type Proposal,
  type Proposed,
  type ShotLink,
  type SoundItem,
  type SoundQuote,
  soundName,
  soundStateLabel,
  VIDEO_MODES,
  type WorkJobs,
} from '@green-fruit/shared';
import { z } from 'zod';
import { ApiError } from '../../errors.ts';
import { describePreviz, describeStart } from '../approval-items.ts';
import type { Call } from '../call.ts';
import {
  NO_OPENINGS,
  type PictureQuote,
  quotePictures,
  skippedOpening,
  submitPictures,
} from './pictures.ts';
import {
  type Activity,
  cut,
  pageOf,
  readTool,
  type Tool,
  type ToolAnswer,
  writeTool,
} from './tool.ts';

const WAIT_MAX_SECONDS = 50;
const CHECK_EVERY_MS = 1000;
const waitSchema = z.int().min(0).max(WAIT_MAX_SECONDS).default(0);

/** 例如“magi-2（MAGI-2，真的花钱）”。 */
const MODELS = [
  ...VIDEO_MODELS.filter(({ free }) => !free).map(
    (model) => `${videoModelId(model)}（${model.simulated ? '模拟，不花钱' : '真的花钱'}）`,
  ),
  `用主人自己的机器、不收钱的 ${VIDEO_MODELS.filter(({ free }) => free)
    .map(videoModelId)
    .join('、')}`,
];
/** 按三种范围分开写太长，合成一种，收的时候照样逐种核对。 */
const SHOWN_SCOPE = {
  type: 'object',
  properties: {
    kind: { enum: batchScopeSchema.options.map(({ shape }) => shape.kind.value) },
    id: { type: 'string' },
    ids: { type: 'array', items: { type: 'string' } },
  },
  required: ['kind'],
};
const SCOPE_TEXT =
  '给镜头做时填：episode 一集、scene 一场，填 id；segments 选中的几段，填 ids（segmentId）';
const fields = {
  scope: batchScopeSchema.optional(),
  speech: z.boolean().default(true).describe('补齐还没有的配音'),
  video: z.boolean().default(true).describe('补齐还没有的视频。照配音拍的先要有配音，可能分两次'),
  fromOpenings: z
    .boolean()
    .default(false)
    .describe('平常禁止，主人点名才填 true：只拍选好开场图的，拍过也再拍；false 不用开场图'),
  remakeExpired: z.boolean().default(false).describe('可能过期的也再做一个'),
  candidates: z.int().min(1).max(BATCH_CANDIDATES_MAX).default(1).describe('每段出几个候选'),
  videoModel: z
    .string()
    .nullable()
    .default(null)
    .describe(`只这一次统一用的视频模型：${MODELS.join('、')}。不填就用主人选好的`),
  mode: z
    .enum(VIDEO_MODES)
    .nullable()
    .default(null)
    .describe('只这一次用的生成方式：batch 批量，便宜，要等；realtime 实时。不填就用主人选好的'),
  images: z
    .array(
      z.strictObject({
        lookId: z.uuid().optional().describe('给这个造型出三视图'),
        locationId: z.uuid().optional().describe('给这个地点出全景'),
        sceneId: z.uuid().optional().describe('平常禁止，主人点名才填：这一场的空景或开场图'),
        plate: z.enum(PLATE_SIDES).optional(),
        shots: z.array(z.int().positive()).max(OPENINGS_AT_ONCE_MAX).default([]),
        note: z.string().max(PICTURE_NOTE_MAX_LENGTH).default(''),
        peopleCount: z
          .int()
          .min(1)
          .max(PICTURE_PEOPLE_MAX)
          .optional()
          .describe('开场图几个人，比舞台多才填，note 写明是谁'),
        count: z.int().min(1).max(IMAGES_AT_ONCE_MAX).default(1).describe('几张'),
      }),
    )
    .max(20)
    .default([])
    .describe('每一项只填 lookId、locationId 或 sceneId'),
  sound: z
    .enum(['missing', 'remake', 'revoice', 'revoice_all'])
    .optional()
    .describe(
      '只补声音：missing 做没有的现场声和环境声，remake 全部重做；revoice 照角色的标准音重说拍好的台词，revoice_all 全部重说',
    ),
};
type Options = z.output<z.ZodObject<typeof fields>>;
/** 每次对话都要带着全部说明，同样的参数不写两遍：generate 的说明里写了和 quote 一样。 */
const sameFields = Object.fromEntries(
  Object.entries(fields).map(([name, field]) => [name, field.meta({ description: undefined })]),
) as unknown as typeof fields;

export const generateTools: Tool[] = [
  readTool({
    name: 'quote',
    title: '报价',
    description:
      '生成之前先报价：能做几个、多少钱、是模拟的还是真的花钱、哪些还不能做和为什么。只算，不提交。给镜头报价填 scope，给造型和地点的图报价填 images，可以一起填。',
    input: z.strictObject(fields),
    shown: { scope: { description: SCOPE_TEXT, ...SHOWN_SCOPE } },
    run: async ({ call }, options) => {
      const sounds = await readSounds(call, options);
      if (sounds) {
        // 用着的不用管，放在后面，放不下时先看得到要处理的。
        const sorted = sounds.items.toSorted(
          (a, b) => Number(a.state === 'done') - Number(b.state === 'done'),
        );
        const { items, next } = pageOf(sorted.map(describeSound), 1);
        return {
          text: `${describeSounds(sounds)}${next === null ? '' : `只列了 ${items.length} 条，还有 ${sounds.items.length - items.length} 条没有列，scope 填 scene 一场一场地看。`}${sounds.fingerprint ? (sounds.free ? NEXT_FREE : NEXT_PAID) : ''}`,
          data: { items },
        };
      }
      const { shots, images, pictures } = await readQuotes(call, options);
      const texts = [
        describeSkipped(shots),
        ...(shots ? [describeShots(shots)] : []),
        ...images.map(({ name, state, target, count, problem }) =>
          problem
            ? `${name}现在不能出图：${problem}。`
            : state.model.simulated
              ? `${name}的 ${count} 张图是模拟的，不花钱。`
              : state.model.free
                ? `${name}的 ${count} 张图用主人自己的机器画，不收钱${describeBase(state, target)}。`
                : `${name}的 ${count} 张图会真的花钱，每张 ${yuan(target.cents)}${describeBase(state, target)}。`,
        ),
        ...(pictures.length > 0 || options.fromOpenings ? [`${NO_OPENINGS}。`] : []),
        ...pictures.map(({ name, problem, proposal, isPaid }) =>
          problem
            ? `${name}现在不能出：${problem}。`
            : `${name}，每样 ${proposal.count} 张，${isPaid ? '会真的花钱' : '用主人自己的机器画，不收钱'}。`,
        ),
      ];
      const isReal =
        (shots?.real.jobs ?? 0) > 0 ||
        images.some(({ state }) => !state.model.simulated) ||
        pictures.some(({ problem }) => !problem);
      const paid = describePaid({ shots, images, pictures });
      const next = paid
        ? `${describeNoBudget(paid, { shots, images })}${NEXT_PAID}`
        : isReal
          ? NEXT_FREE
          : NEXT_SIMULATED;
      return {
        text: `${texts.join('')}${next}`,
        data: {
          ...(shots ? summarize(shots) : {}),
          ...(images.length > 0
            ? {
                images: images.map(({ name, state, target, count, id }) => ({
                  ...{ id, name, count },
                  what: IMAGE_TARGET_LABELS[target.target],
                  model: state.model.label,
                  simulated: state.model.simulated,
                  each: yuan(target.cents),
                  sheet: sheetOf(state, target),
                  existing: state.candidates.length,
                })),
              }
            : {}),
          ...(pictures.length > 0 ? { pictures: pictures.map(({ data }) => data) } : {}),
        },
      };
    },
  }),

  writeTool({
    name: 'generate',
    title: '提交生成',
    description:
      '提交配音、视频和图片，参数和 quote 时一样，先看过报价再用。全部不收费的（模拟的、用主人自己机器的）直接提交，不用预算、额度和批准。有一个收费的，整份都照收费的来：主人给过额度、够付整笔的，直接从额度里花，回答写还剩多少；不然变成“等主人批准”：什么都没有提交，把网址和金额原样告诉主人，等他在网页上点。收费的尽量一次提全，不收费的分开提。',
    input: z.strictObject(sameFields),
    // 每一项怎样填，quote 里写过了。
    shown: { scope: SHOWN_SCOPE, images: { type: 'array', items: { type: 'object' } } },
    run: async ({ call, quote: words }, options) => {
      const sounds = await readSounds(call, options);
      if (sounds) {
        if (!sounds.fingerprint) throw new ApiError(409, 'not_ready', describeSounds(sounds));
        requireWords(words);
        return sounds.free
          ? submitSounds(call, options, sounds)
          : propose(call, { kind: 'submit', sounds: toSoundOptions(options) });
      }
      const quotes = await readQuotes(call, options);
      const { shots, images, pictures } = quotes;
      const stopped = [...images, ...pictures].find(({ problem }) => problem);
      if (stopped) {
        throw new ApiError(409, 'not_ready', `${stopped.name}现在不能出图：${stopped.problem}`);
      }
      const isReal =
        (shots?.real.jobs ?? 0) > 0 ||
        images.some(({ state }) => !state.model.simulated) ||
        pictures.length > 0;
      if (isReal) requireWords(words);
      // 有一个收费的，整份都要主人批准。真的收不收费，由 submitJobs 照建出来的任务再认一遍。
      if (describePaid(quotes)) {
        const { images: wanted, sound, ...own } = toBatch(options);
        const proposed = await propose(call, {
          kind: 'submit',
          ...(own.scope ? { shots: { ...own, scope: own.scope } } : {}),
          images: images.map(({ kind, id, count }) => ({ kind, id, count })),
          pictures: pictures.map(({ proposal }) => proposal),
        });
        return { ...proposed, text: `${describeSkipped(shots)}${proposed.text}` };
      }
      if (shots && (!shots.fingerprint || shots.simulated.jobs + shots.real.jobs === 0)) {
        throw new ApiError(409, 'not_ready', `没有能做的。${describeBlocked(shots)}`);
      }
      const { made, outdated } = await withOutdated(call, async () => {
        const batch = shots && (await submitShots(call, options, shots));
        const jobs: Job[] = [];
        for (const image of images) jobs.push(...(await submitImage(call, image)));
        for (const own of pictures) jobs.push(...(await submitPictures(call, own)));
        return { batch, jobs };
      });
      const { batch, jobs } = made;
      const workId = batch?.workId ?? jobs[0]?.workId ?? null;
      const what = [
        batch && batch.speech > 0 && `${batch.speech} 句配音`,
        batch && batch.video > 0 && `${batch.video} 个视频`,
        jobs.length > 0 && `${jobs.length} 张图`,
      ].filter(Boolean);
      const later = shots?.items.filter((item) => item.included && item.videoLater).length ?? 0;
      const [only] = images;
      const onOwn = (shots?.real.jobs ?? 0) + jobs.filter(({ simulated }) => !simulated).length;
      const isMixed = onOwn > 0 && onOwn < jobs.length + (batch?.jobs ?? 0);
      return {
        text: [
          describeSkipped(shots),
          `提交了${what.join('、')}，`,
          onOwn === 0
            ? '都是模拟的。'
            : `${isMixed ? `${onOwn} 个用主人自己的机器，别的是模拟的` : '用主人自己的机器'}，都不收费，不用批准。`,
          '用 check_jobs 等结果。',
          later > 0 ? `有 ${later} 段这次只做配音，配音好了之后再提交一次，才会做视频。` : '',
          tellOutdated(outdated),
        ].join(''),
        data: {
          ...(batch ? { batchId: batch.requestId, jobs: batch.jobs } : {}),
          ...(jobs.length > 0 ? { jobIds: jobs.map(({ id }) => id) } : {}),
          ...listOutdated(outdated),
        },
        activity: {
          workId,
          summary: `提交了${what.join('、')}（${onOwn === 0 ? '模拟，没有花钱' : isMixed ? '自己的机器和模拟的，没有花钱' : '用自己的机器，没有花钱'}）${noteOutdated(outdated)}`,
          ...(only && !batch && pictures.length === 0
            ? { target: { page: only.kind, id: only.id } }
            : workId
              ? { target: { page: 'jobs' as const, workId } }
              : {}),
        },
      };
    },
  }),

  writeTool({
    name: 'change_jobs',
    title: '取消任务，或者接着交',
    description:
      '取消还没有做完的，或者让余额不足停下、又变了的接着交。不收费的直接取消；里面有收费的，整份变成“等主人批准”。写着“状态不明”的，只能由主人在网页上处理。',
    input: z.strictObject({
      do: z.enum(['cancel', 'resume']).describe('cancel 填 jobIds 或 batchId；resume 填 workId'),
      jobIds: z.array(z.uuid()).max(100).default([]),
      batchId: z.uuid().optional(),
      workId: z.uuid().optional(),
    }),
    run: async ({ call, quote: words }, { do: action, jobIds, batchId, workId }) => {
      if (action === 'resume') {
        if (!workId) throw new ApiError(400, 'invalid_input', '接着交要填 workId');
        requireWords(words);
        return propose(call, { kind: 'resume', workId });
      }
      const jobs = await findJobs(call, { jobIds, batchId });
      if (jobs.some(({ simulated }) => !simulated)) requireWords(words);
      // 收不收费，取消的接口自己再认一遍。
      if (jobs.some(isPaidModel)) {
        return propose(call, { kind: action, jobIds: jobs.map(({ id }) => id) });
      }
      return cancelFree(call, jobs);
    },
  }),

  readTool({
    name: 'check_approval',
    title: '看主人批准了没有',
    description:
      '看一份“等主人批准”的结果。waitSeconds 填要等几秒，最多 50，有结果就马上回来。主人还没有批准时，结束这一轮等他说话，不要一直反复问。',
    input: z.strictObject({ approvalId: z.uuid(), waitSeconds: waitSchema }),
    run: async ({ call }, { approvalId, waitSeconds }) => {
      const deadline = Date.now() + waitSeconds * 1000;
      for (;;) {
        const approval = await call<Approval>('GET', `/api/approvals/${approvalId}`).catch(
          orMaybeRestored('这一份'),
        );
        const isWaiting =
          approval.status === 'pending' && !approval.isExpired && approval.changes.length === 0;
        if (!isWaiting || Date.now() >= deadline) return describeApproval(approval);
        await sleep(CHECK_EVERY_MS);
      }
    },
  }),

  writeTool({
    name: 'withdraw_approval',
    title: '撤回等批准的一份',
    description: '主人还没有批准，又不要做了时，撤回你提的那一份。',
    input: z.strictObject({ approvalId: z.uuid() }),
    run: async ({ call }, { approvalId }) => {
      const approval = await call<Approval>('POST', `/api/approvals/${approvalId}/withdraw`);
      return {
        text: '撤回了，没有提交，也没有花钱。',
        activity: {
          workId: approval.work.id,
          summary: `撤回了等你批准的一份：${approval.what}`,
          target: { page: 'approval', id: approval.id },
        },
      };
    },
  }),

  readTool({
    name: 'check_jobs',
    title: '看进度，等结果',
    description:
      '看生成做到哪里。填 batchId（generate 或 check_approval 返回的）、jobIds，或者 workId 看整部作品最近的。waitSeconds 填要等几秒，最多 50，有结果就马上回来；还没有好的，告诉主人在等什么，不要一直反复问。',
    input: z.strictObject({
      batchId: z.uuid().optional(),
      jobIds: z.array(z.uuid()).max(20).optional(),
      workId: z.uuid().optional(),
      waitSeconds: waitSchema,
    }),
    run: async ({ call }, { batchId, jobIds, workId, waitSeconds }) => {
      const deadline = Date.now() + waitSeconds * 1000;
      for (;;) {
        const state = await readJobs(call, { batchId, jobIds, workId }).catch(
          orMaybeRestored('这些任务'),
        );
        if (state.unfinished === 0 || Date.now() >= deadline) {
          return {
            text:
              state.unfinished > 0
                ? `还有 ${state.unfinished} 个没有做完。${state.note}`
                : state.failed > 0
                  ? `都有结果了，${state.failed} 个没有成功，原因见下面。`
                  : state.done,
            data: state.data,
          };
        }
        await sleep(CHECK_EVERY_MS);
      }
    },
  }),
];

/** 只补声音时才有。 */
const readSounds = async (call: Call, options: Options): Promise<SoundQuote | null> =>
  options.sound ? call('POST', '/api/sounds/quote', toSoundOptions(options)) : null;
function toSoundOptions({ scope, sound }: Options) {
  if (!scope) throw new ApiError(400, 'invalid_input', '补声音要填 scope');
  const voices = sound === 'revoice' || sound === 'revoice_all';
  return {
    ...{ scope, voices, fields: !voices, beds: !voices },
    remake: sound === 'remake' || sound === 'revoice_all',
  };
}
const describeSound = (item: SoundItem) => ({
  ...{ id: item.id, name: soundName(item), state: soundStateLabel(item) },
  ...(item.included ? { willMake: true } : {}),
  ...(item.problem ? { why: item.problem } : {}),
  ...(item.details ? { heard: item.details.map((one) => cut(one, 200)) } : {}),
});
/** 地点的名称是作品里的内容，所以只写个数，哪几条在 data 里。 */
function describeSounds({ items, problem, modelLabel, free: isFree }: SoundQuote): string {
  if (problem) return `现在不能补声音：${problem}。`;
  const cost = isFree ? '不收钱' : '会真的花钱';
  const count = (kind: SoundItem['kind']) =>
    items.filter((item) => item.kind === kind && item.included).length;
  const what = [
    count('field') > 0 && `${count('field')} 段的现场声`,
    count('bed') > 0 && `${count('bed')} 个地点的环境声`,
  ].filter(Boolean);
  const voices = count('voice');
  const isSpeech = items.some(({ kind }) => kind === 'voice');
  const doubtful = items.filter(({ state }) => state === 'doubtful' || state === 'unchecked');
  const playing = doubtful.filter(({ isPlaying }) => isPlaying).length;
  const unsure = doubtful.length - playing;
  const partial = items.filter(({ isPartial }) => isPartial).length;
  const stuck = items.filter((item) => item.state === 'blocked').length;
  return [
    what.length > 0
      ? `能补${what.join('、')}，用${modelLabel}，每条比拍一段快一些，${cost}。`
      : voices > 0
        ? `能把 ${voices} 段的台词照角色的标准音重说，用${modelLabel}，一段里几个人说话就做几条，每条和拍一段差不多久，${cost}。`
        : isSpeech
          ? '没有要重说的。'
          : '没有要补的。',
    unsure > 0 &&
      `有 ${unsure} 段说好了还没有用，请主人在成片页放一遍，他说对，用 edit_final 把 voice 改成 revoiced；不对就再说一遍。`,
    playing > 0 &&
      `有 ${playing} 段核对没有过或者没有核对，没有别的声音能放，成片里先放着，请主人在成片页听一遍，他说对，用 edit_final 把 voice 改成 revoiced；不对就再说一遍。`,
    partial > 0 &&
      `有 ${partial} 段照标准音拍好了，里面还有人没有照自己的标准音说，要重说才接得上，不用配音。`,
    stuck > 0 && `有 ${stuck} 条做不了，原因见 why，能做的先做。`,
  ]
    .filter(Boolean)
    .join('');
}

const NEXT_SIMULATED = '参数不变，用 generate 提交。';
const NEXT_FREE =
  '都不收费，不用预算、额度，也不用主人在网页上批准。告诉他要做几个、用他的哪台机器，他说要做，再用 generate（参数不变），直接就提交。';
const NEXT_PAID =
  '里面有收费的，整份都要主人同意：把模型和金额告诉他，他说要做，再用 generate（参数不变）。额度够的直接提交，不够的由他在网页上批准。不收费的现在就分开提，不用跟着等；混着提了再单独提，原来那一份就不能批准了。';
const NEEDS_WORDS =
  '真的生成或者取消，要主人先说过。把要做几个、用什么模型和金额告诉他，等他说了，把原话填进 owner_words 再来。这一次什么都没有做，也没有花钱';
function requireWords(words: string) {
  if (!/[\p{L}\p{N}]/u.test(words)) throw new ApiError(400, 'invalid_input', NEEDS_WORDS);
}

/** 恢复过备份，之后提的、做的整个都没有了。可能已经花过钱，不能让它当作没有做过、直接重来。 */
const orMaybeRestored =
  (what: string) =>
  (error: unknown): never => {
    if (!(error instanceof ApiError) || error.code !== 'not_found') throw error;
    const message = `没有${what}。编号可能不对，作品可能已经删掉了，也可能是恢复过备份：先不要重新提，请主人到供应商的控制台核对有没有花过钱，再决定要不要重新做`;
    throw new ApiError(404, 'not_found', message);
  };

// ---- 等主人批准 ----

async function propose(
  call: Call,
  proposal: Proposal,
): Promise<ToolAnswer & { activity: Activity }> {
  const proposed = await call<Proposed>('POST', '/api/approvals', proposal);
  const { approval, url, replaced, allowance, why } = proposed;
  const cost = describeCost(approval);
  const again =
    replaced.length > 0
      ? `之前提的${replaced.map((what) => `“${what}”`).join('、')}里有重复的，已经作废，也告诉他。`
      : '';
  if (approval.fromAllowance) {
    return {
      text: `从主人给的额度里花的，已经提交：${approval.what}，${cost}。${describeAllowance(allowance)}把花了多少、还剩多少告诉主人。用 check_jobs 等结果。${again}`,
      data: {
        approvalId: approval.id,
        batchId: approval.batchId,
        jobIds: approval.jobs.slice(0, 20).map(({ id }) => id),
        spent: yuan(approval.cents),
        allowanceLeft: allowance && yuan(allowance.leftCents),
        items: listItems(approval),
      },
      activity: {
        workId: approval.work.id,
        summary: `从额度里花的：${approval.what}，${cost}。${describeAllowance(allowance)}`,
        target: { page: 'approval', id: approval.id },
      },
    };
  }
  return {
    text: [
      `提了一份等主人批准：${approval.what}，${cost}。现在什么都没有提交，也没有花钱。`,
      why ? `有额度，但是${why}，所以整份都要他批准，把这个原因也告诉他。` : '',
      `把做什么、用什么模型、多少钱和这个网址原样告诉主人，请他打开看过再点批准：${url}`,
      '。然后结束这一轮等他。他说批准了，用 check_approval 看结果。',
      again,
      describeRepeats(approval),
    ].join(''),
    data: {
      approvalId: approval.id,
      url,
      total: yuan(approval.cents),
      left: approval.leftCents === null ? null : yuan(approval.leftCents),
      items: listItems(approval),
      expiresAt: approval.expiresAt,
    },
    activity: {
      workId: approval.work.id,
      summary: `提了一份等你批准：${approval.what}，${cost}`,
      target: { page: 'approval', id: approval.id },
    },
  };
}

const describeAllowance = (allowance: Allowance | null): string =>
  allowance ? `额度还剩 ${yuan(allowance.leftCents)}（一共 ${yuan(allowance.limitCents)}）。` : '';
const consolesOf = ({ items }: Approval) => [
  ...new Set(items.flatMap(({ consoleUrl }) => consoleUrl ?? [])),
];
/** 去哪里核对。自己部署的不收钱，没有控制台。 */
const describeCheck = (approval: Approval): string =>
  approval.free
    ? '请主人看看机器上有没有做过'
    : `请主人先到供应商的控制台核对有没有扣过费${consolesOf(approval)
        .map((url) => ` ${url} `)
        .join('、')}`;
/** 恢复备份之前提过一样的，可能已经花过钱。 */
const describeRepeats = (approval: Approval): string =>
  approval.mayRepeat.length > 0
    ? `注意：恢复备份之前提过一样的（${approval.mayRepeat.map(({ what }) => what).join('、')}），不确定做没做过${approval.free ? '' : '、有没有花过钱'}。告诉主人，${describeCheck(approval)}，核对过再批准，不然可能重复。`
    : '';

function describeCost({ kind, cents, free, items }: Approval): string {
  if (kind === 'cancel') return '不花钱';
  if (free) return '用自己的机器，不另外收费';
  const simulated = items
    .filter((item) => item.simulated)
    .map(({ name, how }) => `${name} 的 ${how}`);
  const note =
    simulated.length > 0 ? `。里面${cut(simulated.join('、'), 100)}是模拟的，不花钱` : '';
  return `一共 ${yuan(cents)}，真的花钱${note}`;
}

const listItems = ({ items }: Approval) =>
  pageOf(
    items.map(({ name, modelLabel, simulated, free, how, cents, warnings }) => ({
      ...{ name, how },
      model: modelLabel,
      cost: simulated ? '模拟，不花钱' : free ? '不另外收费' : yuan(cents),
      ...(warnings.length > 0 ? { warnings: warnings.map((text) => cut(text, 100)) } : {}),
    })),
    1,
    4000,
  ).items;

function describeApproval(approval: Approval): ToolAnswer {
  const { status, isExpired, changes, reason, what, batchId, jobs, limitCents, leftCents } =
    approval;
  const left =
    limitCents === null || leftCents === null
      ? ''
      : `这部作品的预算还能花 ${yuan(leftCents)}（上限 ${yuan(limitCents)}）。`;
  const again = '要做的话，重新报价、告诉主人，再提一份。';
  const text = (() => {
    switch (status) {
      case 'approved':
        return `${approval.fromAllowance ? '从额度里花的' : '主人批准了'}，已经提交：${what}。用 check_jobs 等结果。${left}`;
      case 'declined':
        return reason
          ? '主人没有批准，没有花钱。为什么见 reason，照他的意思改好，再问他要不要重新提。'
          : '主人没有批准，没有花钱。问他想怎么改，不要原样再提。';
      case 'withdrawn':
        return `这一份已经撤回，没有花钱。${again}`;
      case 'void':
        if (approval.maybeDone && approval.kind === 'cancel') {
          return `恢复了备份，这一份作废了，不确定有没有取消过。先用 check_jobs 看现在怎么样，再告诉主人。`;
        }
        if (approval.maybeDone) {
          return `恢复了备份，这一份作废了。备份之后主人可能已经批准过，不确定做没做过${approval.free ? '' : '、有没有花过钱'}，生成记录里也看不到。现在不要重新提：把这些告诉主人，${describeCheck(approval)}。他核对过，说要重新做，再提。`;
        }
        return `这一份作废了，没有提交，没有花钱。为什么见 reason。${again}`;
      default:
        if (isExpired) return `过了 24 小时没有批准，作废了，没有花钱。${again}`;
        return changes.length > 0
          ? `提出来之后内容或价格变了（见 changes），主人已经不能批准这一份。${again}`
          : `主人还没有批准，什么都没有提交。结束这一轮等他，不要催。${describeRepeats(approval)}`;
    }
  })();
  return {
    text,
    data: {
      status,
      ...(reason ? { reason: cut(reason, 500) } : {}),
      ...(changes.length > 0 ? { changes: changes.slice(0, 20).map((one) => cut(one, 200)) } : {}),
      ...(status === 'approved'
        ? { batchId, jobIds: jobs.slice(0, 20).map(({ id }) => id), jobs: jobs.length }
        : { items: listItems(approval) }),
    },
  };
}

/**
 * 直接提交的这几个，等主人批准的里面可能也有：提交之后那一份就对不上了，主人点了也没有用。提交前还好好的、提交后变
 * 了的就是，要当场说清楚，不能等主人点了才发现。
 */
async function withOutdated<T>(
  call: Call,
  submit: () => Promise<T>,
): Promise<{ made: T; outdated: Approval[] }> {
  const { pending } = await call<ApprovalList>('GET', '/api/approvals');
  const read = async (ids: readonly string[]) => {
    const all: Approval[] = [];
    for (const id of ids) all.push(await call<Approval>('GET', `/api/approvals/${id}`));
    return all;
  };
  const usable = (await read(pending.map(({ id }) => id))).filter(
    ({ changes }) => changes.length === 0,
  );
  const made = await submit();
  const now = await read(usable.map(({ id }) => id));
  return { made, outdated: now.filter(({ changes }) => changes.length > 0) };
}
const namesOf = (approvals: readonly Approval[]) =>
  approvals.map(({ what }) => `“${what}”`).join('、');
const tellOutdated = (outdated: readonly Approval[]): string =>
  outdated.length > 0
    ? `注意：等主人批准的${namesOf(outdated)}里也有这几个，现在对不上了，他已经不能批准。把这个告诉主人；里面别的还要做，就重新报价再提一份，不要了用 withdraw_approval 撤回。`
    : '';
const listOutdated = (outdated: readonly Approval[]) =>
  outdated.length > 0 ? { outdatedApprovals: outdated.map(({ id }) => id) } : {};
/** 写给主人看的。 */
const noteOutdated = (outdated: readonly Approval[]): string =>
  outdated.length > 0 ? `。等你批准的${namesOf(outdated)}里也有这几个，不能再批准了，要重新提` : '';

/** 补声音用主人自己的机器，不收费，直接提交。 */
async function submitSounds(
  call: Call,
  options: Options,
  { fingerprint }: SoundQuote,
): Promise<ToolAnswer & { activity: Activity }> {
  const { made: batch, outdated } = await withOutdated(call, () =>
    call<BatchProgress>('POST', '/api/sounds', {
      ...toSoundOptions(options),
      ...{ requestId: crypto.randomUUID(), fingerprint },
    }),
  );
  const what = `${batch.jobs} 条声音`;
  return {
    text: `提交了 ${what}，用主人自己的机器，不收费，不用批准。用 check_jobs 等结果。${tellOutdated(outdated)}`,
    data: { batchId: batch.requestId, jobs: batch.jobs, ...listOutdated(outdated) },
    activity: {
      workId: batch.workId,
      summary: `提交了 ${what}（用自己的机器，没有花钱）${noteOutdated(outdated)}`,
      target: { page: 'jobs', workId: batch.workId },
    },
  };
}

// ---- 报价 ----

interface Quotes {
  shots: BatchQuote | null;
  images: ImageQuote[];
  pictures: PictureQuote[];
}
/** 收费的是哪几样，照服务器给的报价认。都不收费时为空。 */
const describePaid = ({ shots, images, pictures }: Quotes): string =>
  [
    shots && isPaidBatch(shots) && describePaidItems(shots),
    ...images.map(
      ({ name, state }) => isPaidModel(state.model) && `${name}的图（${state.model.label}）`,
    ),
    ...pictures.map(({ name, isPaid, problem }) => isPaid && !problem && name),
  ]
    .filter(Boolean)
    .join('，');
/** 有收费的，又没有预算上限。 */
function describeNoBudget(paid: string, { shots, images }: Omit<Quotes, 'pictures'>): string {
  const budget = shots?.budget ?? images[0]?.state.budget;
  return budget?.limitCents === null
    ? `${paid}是收费的，这部作品还没有预算上限，所以整份都不能提交。要做收费的，用 show_owner 带主人去作品设置填；或者换成不收费的。`
    : '';
}

interface ImageQuote {
  kind: 'look' | 'location';
  id: string;
  count: number;
  /** 例如“这个造型”。 */
  name: string;
  state: ImageGeneration;
  target: ImageGeneration['targets'][number];
  problem: string | null;
}

async function readQuotes(call: Call, { images: wanted, ...options }: Options): Promise<Quotes> {
  if (!options.scope && wanted.length === 0) {
    throw new ApiError(400, 'invalid_input', '给镜头做要填 scope，出图要填 images');
  }
  const images: ImageQuote[] = [];
  const pictures: PictureQuote[] = [];
  for (const { lookId, locationId, sceneId, count, ...own } of wanted) {
    const id = lookId ?? locationId;
    if ([lookId, locationId, sceneId].filter(Boolean).length !== 1) {
      throw new ApiError(400, 'invalid_input', 'images 的每一项只填 lookId、locationId 或 sceneId');
    }
    if (sceneId) pictures.push(await quotePictures(call, { ...own, sceneId, count }));
    if (!id) continue;
    const kind = lookId ? 'look' : 'location';
    const state = await call<ImageGeneration>('GET', `${imageUrl(kind, id)}/image-generation`);
    const target = state.targets.find((one) => one.target === (lookId ? 'sheet' : 'wide'));
    if (!target) throw new ApiError(409, 'not_ready', '现在不能给它出图');
    images.push({
      ...{ kind, id, count, state, target },
      name: `第 ${images.length + 1} 个${lookId ? '造型' : '地点'}`,
      problem: state.sourceProblem ?? target.problem,
    });
  }
  const shots = options.scope
    ? await call<BatchQuote>('POST', '/api/batches/quote', toBatch(options))
    : null;
  return { shots, images, pictures };
}
/** 三视图照哪张底图画，是谁选的。地点没有。 */
const sheetOf = ({ draft }: ImageGeneration, { target }: ImageGeneration['targets'][number]) =>
  target === 'sheet'
    ? `${describeSheet(draft.picked ?? draft.sheet)}（${draft.picked ? '主人选的' : '自动选的'}）`
    : undefined;
function describeBase(state: ImageGeneration, target: ImageGeneration['targets'][number]) {
  const sheet = sheetOf(state, target);
  if (!sheet) return '';
  const check = '。和角色对不上的话先告诉主人，请他在网页上换一张底图，你再提';
  return `，用的是${sheet}${state.draft.picked ? '' : check}`;
}
const imageUrl = (kind: ImageQuote['kind'], id: string) => `/api/${kind}s/${id}`;

const submitShots = (call: Call, { images, ...options }: Options, quote: BatchQuote) =>
  call<BatchProgress>('POST', '/api/batches', {
    ...toBatch(options),
    requestId: crypto.randomUUID(),
    fingerprint: quote.fingerprint,
  });

/** 接口给的是新的在前，换成编号的先后。 */
async function submitImage(call: Call, { kind, id, count, target }: ImageQuote): Promise<Job[]> {
  const requestId = crypto.randomUUID();
  const { jobs } = await call<ImageGeneration>('POST', `${imageUrl(kind, id)}/generated-images`, {
    ...{ requestId, count },
    fingerprint: target.fingerprint,
    target: target.target,
    ...{ manual: null, revise: null },
  });
  return jobs.filter((job) => job.requestId === requestId).toReversed();
}

const yuan = (cents: number) => `${(cents / 100).toFixed(2)} 元`;
const numbersOf = (shots: readonly ShotLink[]) => shots.map(({ number }) => number).join('、');

function describeShots(quote: BatchQuote): string {
  const { real, simulated, items } = quote;
  if (real.jobs + simulated.jobs === 0) return `镜头没有能做的。${describeBlocked(quote)}`;
  const isShort = [real, simulated].some(
    ({ cents, leftCents }) => cents > 0 && leftCents !== null && leftCents < 0,
  );
  const onOwn = items.reduce(
    (sum, { included, video }) =>
      included && video?.free && !video.simulated ? sum + video.candidates : sum,
    0,
  );
  const later = items.filter((item) => item.included && item.videoLater).length;
  const previzCents = items.reduce(
    (sum, { included, video }) =>
      included && video ? sum + video.previzCents * video.candidates : sum,
    0,
  );
  return [
    real.jobs > onOwn && `${real.jobs - onOwn} 个会真的花钱，共 ${yuan(real.cents)}。`,
    onOwn > 0 && `${onOwn} 个用主人自己的机器做，不收费。`,
    previzCents > 0 && `里面有 ${yuan(previzCents)}是为带着的白模另收的，告诉主人。`,
    simulated.jobs > 0 && `${simulated.jobs} 个是模拟的，不花钱。`,
    real.jobs > 0 &&
      later > 0 &&
      `有 ${later} 段要先配音：先用 video: false 单独提交配音，做好之后再一起提视频${isPaidBatch(quote) ? '，主人只用批准一次' : ''}。`,
    isShort && '超过了作品的预算上限，请主人改上限，或者少做几个。',
  ]
    .filter(Boolean)
    .join('');
}

/** 主人没有点名要从开场图开始的，都不用它：他选过的那张留着，这一次照老办法拍。 */
const toBatch = <Fields extends { fromOpenings: boolean }>(options: Fields) => ({
  ...options,
  withoutOpenings: !options.fromOpenings,
});
const describeSkipped = (shots: BatchQuote | null): string =>
  shots && shots.skippedOpenings.length > 0
    ? `${skippedOpening(numbersOf(shots.skippedOpenings))}。`
    : '';

const describeBlocked = ({ blocked, done }: BatchQuote): string =>
  [
    done > 0 && `${done} 段已经有了。`,
    ...blocked
      .slice(0, 5)
      .map(
        ({ shots, reasons }) =>
          `镜头 ${numbersOf(shots)}：${reasons.map(({ text }) => text).join('，')}。`,
      ),
    blocked.length > 5 && `另有 ${blocked.length - 5} 段。`,
  ]
    .filter(Boolean)
    .join('');

function summarize(quote: BatchQuote) {
  const total = ({ jobs, cents }: BatchTotal) => ({ jobs, total: yuan(cents) });
  const items = pageOf(
    quote.items.map((item) => ({
      shots: numbersOf(item.shots),
      segmentId: item.segmentId,
      speechLines: item.speech?.lines ?? 0,
      videos: item.video?.candidates ?? 0,
      model: item.video?.modelLabel,
      ...(item.video?.previz ? { previz: describePreviz(item.video) } : {}),
      ...(item.video?.opening ? { start: describeStart(item.video) } : {}),
      ...(item.videoLater ? { videoLater: true } : {}),
      ...(item.warnings.length > 0
        ? { warnings: item.warnings.map(({ text }) => cut(text, 100)) }
        : {}),
    })),
    1,
    3000,
  );
  const blocked = pageOf(
    quote.blocked.map(({ shots, reasons }) => ({
      shots: numbersOf(shots),
      why: reasons.slice(0, 4).map(({ text }) => cut(text, 100)),
    })),
    1,
    2500,
  );
  return {
    simulated: total(quote.simulated),
    real: total(quote.real),
    canDo: items.items,
    moreCanDo: quote.items.length - items.items.length,
    blocked: blocked.items,
    moreBlocked: quote.blocked.length - blocked.items.length,
    alreadyDone: quote.done,
    expired: quote.expired,
  };
}

// ---- 取消 ----

/** 不收费的直接取消。刚好做完、状态不明的取消不了，别的照样取消，都写明白。 */
async function cancelFree(
  call: Call,
  jobs: readonly Job[],
): Promise<ToolAnswer & { activity: Activity }> {
  const done: Job[] = [];
  const stuck: string[] = [];
  for (const { id, status } of jobs) {
    if (status === 'unknown') {
      stuck.push('“状态不明”的只能由主人在网页上处理');
      continue;
    }
    try {
      done.push(await call<Job>('POST', `/api/jobs/${id}/cancel`));
    } catch (error) {
      if (!(error instanceof ApiError) || error.status >= 500) throw error;
      stuck.push(error.message);
    }
  }
  const reasons = [...new Set(stuck)].join('；');
  // 已经在机器上的，要等机器答应。
  const asked = done.filter(({ status }) => status !== 'cancelled').length;
  const isSimulated = jobs.every(({ simulated }) => simulated);
  // 几部作品的一起取消时，每一部里都要看得到是谁取消的。
  const byWork = [...Map.groupBy(done, ({ workId }) => workId)];
  const [own, ...others] = byWork.map(([workId, cancelled]) => ({
    workId,
    summary: `取消了 ${cancelled.length} 个还没有做完的${cancelled.every(({ simulated }) => simulated) ? '模拟' : '不收费的'}任务`,
    target: { page: 'jobs' as const, workId },
  }));
  if (!own) throw new ApiError(409, 'not_ready', `一个都没有取消到：${reasons}`);
  return {
    text: [
      `取消了 ${done.length} 个${isSimulated ? '模拟的' : '不收费的'}任务${byWork.length > 1 ? `，分在 ${byWork.length} 部作品里` : ''}。`,
      asked > 0 && `其中 ${asked} 个已经交给机器，正在请它停下。`,
      stuck.length > 0 && `有 ${stuck.length} 个没有取消到：${reasons}。`,
    ]
      .filter(Boolean)
      .join(''),
    activity: { ...own, others },
  };
}

/** 要动的几个任务。填 batchId 时，是那一次里还能动的全部。 */
async function findJobs(
  call: Call,
  { jobIds, batchId }: { jobIds: string[]; batchId: string | undefined },
): Promise<Job[]> {
  if (!batchId) {
    if (jobIds.length === 0) throw new ApiError(400, 'invalid_input', '请填 jobIds 或者 batchId');
    const jobs: Job[] = [];
    for (const id of jobIds) jobs.push(await call<Job>('GET', `/api/jobs/${id}`));
    return jobs;
  }
  const { workId } = await call<BatchProgress>('GET', `/api/batches/${batchId}`);
  const { jobs } = await call<WorkJobs>('GET', `/api/works/${workId}/jobs`);
  const own = jobs.filter((job) => job.requestId === batchId && job.canCancel);
  if (own.length === 0) {
    throw new ApiError(409, 'not_ready', '这一次里没有能取消的，都已经交出去或者有结果了');
  }
  return own;
}

// ---- 进度 ----

const FINISHED: ReadonlySet<Job['status']> = new Set(['succeeded', 'failed', 'cancelled']);
interface JobsState {
  unfinished: number;
  failed: number;
  /** 等的时候要知道的，例如机器没有开。 */
  note: string;
  /** 都做好了之后怎么办。 */
  done: string;
  data: object;
}

const VIEW_NEXT = '都做好了。用 view_candidates 看候选，或者用 read_episode 看整集。';
const SOUNDS_DONE =
  '都做好了，听过没有问题的，成片里自动用上，不用选；主人选过放别的声音的，还是放他选的。过一会儿再用 quote 的 sound（和刚才一样）看有没有问题、没有用的，再请主人在成片页放一遍。';

async function readJobs(
  call: Call,
  {
    batchId,
    jobIds,
    workId,
  }: { batchId?: string | undefined; jobIds?: string[] | undefined; workId?: string | undefined },
): Promise<JobsState> {
  if (batchId) {
    const batch = await call<BatchProgress>('GET', `/api/batches/${batchId}`);
    const { queued, submitted, attention, failed, succeeded, cancelled, problem } = batch;
    const own =
      batch.simulated || queued + submitted === 0
        ? []
        : (await call<WorkJobs>('GET', `/api/works/${batch.workId}/jobs`)).jobs.filter(
            ({ requestId }) => requestId === batchId,
          );
    return {
      unfinished: queued + submitted,
      failed: failed + attention,
      note: noteOf(own),
      done: batch.sound === batch.jobs ? SOUNDS_DONE : VIEW_NEXT,
      data: {
        ...{ queued, running: submitted, succeeded, failed, cancelled, attention, problem },
        cost: batch.simulated
          ? '模拟，没有花钱'
          : batch.free
            ? '不另外收费'
            : yuan(batch.costCents),
      },
    };
  }
  let jobs: Job[];
  if (jobIds && jobIds.length > 0) {
    jobs = [];
    for (const id of jobIds) jobs.push(await call<Job>('GET', `/api/jobs/${id}`));
  } else {
    if (!workId) throw new ApiError(400, 'invalid_input', '请填 batchId、jobIds 或者 workId');
    jobs = (await call<WorkJobs>('GET', `/api/works/${workId}/jobs`)).jobs.slice(0, 20);
  }
  return {
    unfinished: jobs.filter(({ status }) => !FINISHED.has(status)).length,
    failed: jobs.filter(({ status }) => status === 'failed').length,
    note: noteOf(jobs),
    done: jobs.length > 0 && jobs.every(({ kind }) => kind === 'sound') ? SOUNDS_DONE : VIEW_NEXT,
    data: {
      jobs: pageOf(
        jobs.map((job) => ({
          jobId: job.id,
          kind: job.kind,
          state: stateOf(job),
          cost: job.simulated
            ? '模拟，不花钱'
            : job.free
              ? '用主人自己的机器，不收钱'
              : yuan(job.costCents),
          ...(job.shotNumber === null ? {} : { shot: job.shotNumber }),
          ...(job.text ? { about: cut(job.text, 60) } : {}),
          ...(job.problem ? { problem: cut(job.problem, 150) } : {}),
        })),
        1,
      ).items,
    },
  };
}

/** 和网页上的说法一样：停着的、机器没有开的，不能说成正在做。 */
function stateOf(job: Job): string {
  if (isPaused(job)) return job.confirmReasons.length > 0 ? '停着，要主人确认' : '停着，余额不足';
  if (job.stall) return describeStall(job.stall);
  if (job.free && job.status === 'submitted') return '机器正在做';
  return jobStatusLabel(job);
}

function noteOf(jobs: readonly Job[]): string {
  const active = jobs.filter(({ status }) => ACTIVE_STATUSES.includes(status));
  switch (activityOf(active)) {
    case 'off':
      return '主人自己的机器没有开，开了才会接着做。告诉主人，不用一直等。';
    case 'stalled':
      return '主人自己的机器查不到进展，原因见 problem。告诉主人，不用一直等。';
    case 'paused':
      return '都停着，充值或者主人确认之后才会接着做。告诉主人，不用一直等。';
    case 'waiting':
      return '批量的可能要等几个小时，不用一直等。';
    default:
      return '';
  }
}
