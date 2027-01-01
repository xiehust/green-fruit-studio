import type { Database } from '@green-fruit/db';
import { isFreeJob } from '@green-fruit/jobs';
import {
  findVideoModel,
  type ImageInput,
  imageConsoleOf,
  MINIMAX,
  type PrevizSnapshot,
  type SoundInput,
  type SpeechInput,
  type VideoInput,
} from '@green-fruit/models';
import {
  type ApprovalDetails,
  type ApprovalItem,
  type ApprovalKind,
  type ApprovalPreviz,
  type BatchItem,
  type BatchQuote,
  describeDelivery,
  IMAGE_PURPOSE_LABELS,
  IMAGE_TARGET_LABELS,
  type ImageTarget,
  type Job,
  type ReferenceKind,
  type ShotLink,
  type SoundItem,
  type SoundQuote,
  soundName,
  VIDEO_MODE_LABELS,
} from '@green-fruit/shared';
import type { Kysely, Selectable } from 'kysely';
import { canAddField } from '../sounds.ts';
import { findVoice } from '../voices.ts';

/** 试做一遍时建出来的一个任务，买的到底是什么都从这里读。 */
export type RehearsedJob = Pick<
  Selectable<Database['jobs']>,
  | 'kind'
  | 'request_id'
  | 'model'
  | 'model_label'
  | 'simulated'
  | 'estimated_cents'
  | 'segment_id'
  | 'location_id'
  | 'opening_shot_id'
  | 'shot_id'
  | 'input'
  | 'prompt_job_id'
  | 'final_input'
>;
export const readRehearsed = (db: Kysely<Database>, approvalId: string): Promise<RehearsedJob[]> =>
  db
    .selectFrom('jobs')
    .select(['kind', 'request_id', 'model', 'model_label', 'simulated', 'estimated_cents'])
    .select(['segment_id', 'location_id', 'shot_id', 'input', 'prompt_job_id', 'final_input'])
    .select('opening_shot_id')
    .where('approval_id', '=', approvalId)
    .orderBy('id')
    .execute();

/** 一项，和点开看到的。 */
export type Entry = [ApprovalItem, ApprovalDetails | null];

export const shotsLabel = (shots: readonly Pick<ShotLink, 'number'>[]) =>
  `镜头 ${shots.map(({ number }) => number).join('、')}`;

export function shotEntries(
  quote: BatchQuote,
  jobs: readonly RehearsedJob[],
  /** 作品打开了“拍好自动补现场声”。 */
  { fillsSound = false } = {},
): Entry[] {
  return quote.items.flatMap((item) => {
    const base = {
      name: shotsLabel(item.shots),
      note: item.sceneLabel,
      warnings: item.warnings.map(({ text }) => text),
      target: item.shots[0] ? ({ page: 'shot', shotId: item.shots[0].id } as const) : null,
      hasDetails: true,
    };
    return [
      ...speechEntries(base, item, jobs),
      ...(item.video
        ? [
            videoEntry(
              fillsSound && canBeFilled(item, jobs)
                ? { ...base, warnings: [...base.warnings, FILLS] }
                : base,
              item,
              item.video,
              jobs,
            ),
          ]
        : []),
    ];
  });
}
const FILLS = '拍好、确定要用之后会自动补现场声，再用一次你的机器';
/** 锁着配音拍、之后补得了现场声的。 */
const canBeFilled = ({ segmentId }: BatchItem, jobs: readonly RehearsedJob[]) =>
  jobs.some(
    ({ kind, segment_id, model, simulated, input }) =>
      kind === 'video' &&
      segment_id === segmentId &&
      canAddField({ model, simulated, request: (input as VideoInput).request }),
  );
type Base = Pick<ApprovalItem, 'name' | 'note' | 'warnings' | 'target' | 'hasDetails'>;

/** 一段里可能有的人用模拟的音色，有的人用真实的，分开写。 */
function speechEntries(base: Base, item: BatchItem, jobs: readonly RehearsedJob[]): Entry[] {
  const own = jobs.filter(
    ({ kind, shot_id }) => kind === 'speech' && item.shots.some(({ id }) => id === shot_id),
  );
  const groups = [false, true].map((simulated) => own.filter((job) => job.simulated === simulated));
  return groups.flatMap((group) => (group.length > 0 ? [speechEntry(base, group)] : []));
}

/** 真的配音写明用哪几个音色，模拟的不用写。 */
function describeVoices(own: readonly RehearsedJob[]): string {
  if (own[0]?.simulated !== false) return '';
  const names = own.map(({ input }) => findVoice((input as SpeechInput).voiceId)?.name ?? '');
  return `，音色：${[...new Set(names)].filter(Boolean).join('、')}`;
}

function speechEntry(base: Base, own: readonly RehearsedJob[]): Entry {
  const site = (own[0]?.input as Partial<SpeechInput> | undefined)?.site;
  return [
    {
      ...base,
      modelLabel: own[0]?.model_label ?? '',
      simulated: own[0]?.simulated ?? true,
      free: false,
      how: `${own.length} 句配音${describeVoices(own)}`,
      consoleUrl: site ? MINIMAX[site].consoleUrl : null,
      makes: { kind: 'speech', count: own.length },
      cents: own.reduce((sum, job) => sum + job.estimated_cents, 0),
      isPriceUnknown: false,
    },
    {
      references: [],
      lines: own.map(({ input }) => {
        const { text, voiceId, delivery } = input as SpeechInput;
        const how = delivery ? `（${describeDelivery(delivery, text)}）` : '';
        return { speaker: `${findVoice(voiceId)?.name ?? ''}${how}`, text };
      }),
      prompt: '',
      notes: [],
    },
  ];
}

/** 照着哪一版白模拍。有的模型要为它另外收费，写明多少。不带的为空。 */
export function describePreviz({
  previz,
  previzCents,
  candidates,
}: NonNullable<BatchItem['video']>): string {
  if (previz === null) return '';
  const each = candidates > 1 ? '每个候选' : '';
  return `照着白模第 ${previz} 版${previzCents > 0 ? `（${each}另收 ${yuan(previzCents)}）` : ''}`;
}

/** 从哪张开场图开始拍，见 ADR 0035。不是这样拍的为空。 */
export const describeStart = ({ opening }: NonNullable<BatchItem['video']>): string =>
  opening ? `从开场图第 ${opening.number} 张开始` : '';

function videoEntry(
  base: Base,
  { segmentId }: BatchItem,
  video: NonNullable<BatchItem['video']>,
  jobs: readonly RehearsedJob[],
): Entry {
  const job = jobs.find(({ kind, segment_id }) => kind === 'video' && segment_id === segmentId);
  const { modelLabel, simulated, free, modeLabel, seconds, images, candidates } = video;
  return [
    {
      ...base,
      ...{ modelLabel, simulated, free },
      how: [
        modeLabel,
        `${seconds} 秒`,
        images > 0 && `参考图 ${images} 张`,
        describePreviz(video),
        describeStart(video),
        `${candidates} 个候选`,
        // 照着新选的开场图再拍的，原来的不一定过期。
        video.remake && (video.opening ? '已经有候选，再拍' : '原来的可能过期，重做'),
      ]
        .filter(Boolean)
        .join(' · '),
      consoleUrl: simulated ? null : (findVideoModel(video.model)?.consoleUrl ?? null),
      makes: { kind: 'video', count: candidates },
      cents: video.cents * candidates,
      isPriceUnknown: false,
    },
    job ? videoDetails(job.input as VideoInput) : null,
  ];
}

function videoDetails({ snapshot, request }: VideoInput): ApprovalDetails {
  const nameOf = (id: string) =>
    snapshot.characters.find(({ characterId }) => characterId === id)?.name ?? '';
  const { opening } = snapshot;
  const own = opening
    ? [
        { mediaId: opening.mediaId, label: `开场图第 ${opening.number} 张，视频从它开始` },
        ...(opening.plate ? [{ mediaId: opening.plate, label: '同一处的空景' }] : []),
      ]
    : [];
  const approved = [
    { name: snapshot.location.name, images: snapshot.location.images },
    ...snapshot.characters.flatMap(({ name, look }) =>
      look ? [{ name: `${name} · ${look.name}`, images: look.images }] : [],
    ),
  ].flatMap(({ name, images }) =>
    images.map(({ id, purpose }) => ({
      mediaId: id,
      label: `${name} · ${IMAGE_PURPOSE_LABELS[purpose]}`,
    })),
  );
  return {
    references: request.imageIds.map(
      (id) =>
        [...own, ...approved].find(({ mediaId }) => mediaId === id) ?? {
          mediaId: id,
          label: '参考图',
        },
    ),
    lines: snapshot.shots.flatMap(({ lines }) =>
      lines.map(({ characterId, text }) => ({ speaker: nameOf(characterId), text })),
    ),
    ...(snapshot.previz && request.previzId
      ? { previz: toApproved(snapshot.previz, snapshot) }
      : {}),
    prompt: request.prompt,
    notes: request.audio ? ['带着配音一起发给模型'] : [],
  };
}

const toApproved = (
  { id, number, trackId, beats, people, shots }: PrevizSnapshot,
  { aspectRatio }: Pick<VideoInput['snapshot'], 'aspectRatio'>,
): ApprovalPreviz => ({
  ...{ id, number, trackId, beats, people, aspectRatio },
  durationMs: shots.at(-1)?.endMs ?? 0,
});

/** 给一个造型或地点出的几张图。 */
export function imageEntry(
  {
    kind,
    id,
    target,
    where,
    uploadNote,
  }: {
    kind: ReferenceKind;
    id: string;
    target: ImageTarget;
    /** 用哪家的哪个区域。 */
    where: string | null;
    /** 内容会发给谁、保留多久。模拟的为 null。 */
    uploadNote: string | null;
  },
  images: readonly RehearsedJob[],
): Entry {
  const [image] = images;
  if (!image) throw new Error('试做的时候没有出图');
  const { title, basis, written } = image.input as ImageInput;
  const details = imageDetails(image);
  return [
    {
      name: title,
      note: where ?? '',
      modelLabel: image.model_label,
      simulated: image.simulated,
      free: isFreeJob(image),
      how: [
        IMAGE_TARGET_LABELS[target],
        `${images.length} 张`,
        ...(details.references.length > 0 ? [`参考图 ${details.references.length} 张`] : []),
        // 自动选的可能选错，主人批准之前要看得到。
        ...(target === 'sheet' ? [`${basis}（${written.picked ? '你选的' : '自动选的'}）`] : []),
      ].join(' · '),
      consoleUrl: image.simulated ? null : imageConsoleOf(image.model_label),
      makes: { kind: 'image', count: images.length },
      cents: images.reduce((sum, job) => sum + job.estimated_cents, 0),
      isPriceUnknown: false,
      warnings: uploadNote ? [uploadNote] : [],
      target: { page: kind, id },
      hasDetails: true,
    },
    details,
  ];
}

/** 给一场出的空景，或者给一个镜头出的开场图。 */
export function pictureEntry(
  { sceneId, where }: { sceneId: string; where: string | null },
  images: readonly RehearsedJob[],
): Entry {
  const [image] = images;
  if (!image) throw new Error('试做的时候没有出图');
  const { title, basis, opening, peopleCount } = image.input as ImageInput;
  const details = imageDetails(image);
  const people = opening?.people.map(({ name }) => name) ?? [];
  return [
    {
      name: title,
      note: where ?? '',
      modelLabel: image.model_label,
      simulated: image.simulated,
      free: isFreeJob(image),
      how: [
        `${images.length} 张`,
        ...(opening ? [people.length > 0 ? `画${people.join('、')}` : '画面里没有人'] : []),
        ...(peopleCount ? [`一共 ${peopleCount} 个人`] : []),
        basis,
      ].join(' · '),
      consoleUrl: null,
      makes: { kind: 'image', count: images.length },
      cents: images.reduce((sum, job) => sum + job.estimated_cents, 0),
      isPriceUnknown: false,
      warnings: [],
      target: { page: 'stage', id: sceneId },
      hasDetails: true,
    },
    details,
  ];
}

function imageDetails(job: RehearsedJob): ApprovalDetails {
  const { base, basis, references = [], prompt } = job.input as ImageInput;
  return {
    references: [
      'mediaId' in base ? [{ mediaId: base.mediaId, label: basis }] : [],
      references,
    ].flat(),
    lines: [],
    prompt,
    notes: [basis],
  };
}

/** 补的现场声和地点的环境声，一条一项。 */
export function soundEntries(quote: SoundQuote, jobs: readonly RehearsedJob[]): Entry[] {
  return quote.items.flatMap((item): Entry[] => {
    const { id, kind, shots } = item;
    const own = jobs.filter((one) => (kind === 'bed' ? one.location_id : one.segment_id) === id);
    const [job] = own;
    if (!item.included || !job) return [];
    if (kind === 'voice') return [voiceEntry(item, own)];
    const { prompt, imageIds, durationSeconds } = (job.input as SoundInput).request;
    const [first] = shots;
    return [
      [
        {
          name: soundName(item),
          note: kind === 'bed' ? `垫在${shotsLabel(shots.slice(0, 12))} 下面` : '画面不变',
          modelLabel: job.model_label,
          simulated: job.simulated,
          free: isFreeJob(job),
          how: `${Math.round(durationSeconds * 10) / 10} 秒${item.mediaId ? ' · 已经有了，重做' : ''}`,
          consoleUrl: null,
          makes: { kind: 'sound', count: 1 },
          cents: job.estimated_cents,
          isPriceUnknown: false,
          warnings: [],
          target:
            kind === 'bed'
              ? { page: 'location', id }
              : first
                ? { page: 'shot', shotId: first.id }
                : null,
          hasDetails: true,
        },
        {
          references: imageIds.map((mediaId) => ({ mediaId, label: '参考图' })),
          lines: [],
          prompt,
          notes: [
            kind === 'bed'
              ? '拍一段没有人的空镜头，只用它的声音'
              : '把拍好的视频交给机器，只重做没有人说话的地方的声音',
          ],
        },
      ],
    ];
  });
}

/** 照标准音重说的一段，几个人说话就是几条。 */
function voiceEntry(item: SoundItem, jobs: readonly RehearsedJob[]): Entry {
  const [job] = jobs as [RehearsedJob];
  const inputs = jobs.map(({ input }) => input as SoundInput);
  const [first] = item.shots;
  const lines = inputs[0]?.voice?.lines ?? [];
  return [
    {
      name: soundName(item),
      note: inputs.map(({ title }) => title).join('、'),
      modelLabel: job.model_label,
      simulated: job.simulated,
      free: isFreeJob(job),
      how: `画面不变，做 ${jobs.length} 条${item.mediaId ? ' · 已经有了，重做' : ''}`,
      consoleUrl: null,
      makes: { kind: 'sound', count: jobs.length },
      cents: jobs.reduce((sum, one) => sum + one.estimated_cents, 0),
      isPriceUnknown: false,
      warnings: [],
      target: first ? { page: 'shot', shotId: first.id } : null,
      hasDetails: true,
    },
    {
      references: [],
      lines: [],
      prompt: inputs.map(({ request }) => request.prompt).join('\n\n----\n\n'),
      notes: [
        `把拍好的视频交给机器，画面不动，${lines.length} 句台词照角色定稿的标准音重说一遍，现场声一起做出来。原来的配音和声音都留着`,
        '做完自动听写核对，没有过的会换一个种子自动再做一次，最多一次',
      ],
    },
  ];
}

/** 已经有的一个任务：再试、接着交，或者取消。 */
export function jobEntry(
  job: Job,
  { how, cents, warnings = [] }: { how: string; cents: number; warnings?: string[] },
): Entry {
  return [
    {
      name:
        job.shotNumbers.length > 0
          ? shotsLabel(job.shotNumbers.map((number) => ({ number })))
          : job.text,
      note: job.kind === 'speech' ? job.text : '',
      modelLabel: job.modelLabel,
      simulated: job.simulated,
      free: job.free,
      how: [job.mode && VIDEO_MODE_LABELS[job.mode], how].filter(Boolean).join(' · '),
      consoleUrl:
        job.consoleUrl ??
        (job.kind === 'image' && !job.simulated ? imageConsoleOf(job.modelLabel) : null),
      makes: { kind: 'job', count: 1 },
      cents,
      isPriceUnknown: false,
      warnings,
      target: { page: 'jobs', workId: job.workId },
      hasDetails: false,
    },
    null,
  ];
}

const UNITS = {
  video: '个视频',
  speech: '句配音',
  image: '张图',
  sound: '条声音',
  job: '个任务',
} as const;
const VERBS: Record<Exclude<ApprovalKind, 'submit'>, string> = {
  retry: '再试',
  resume: '接着交',
  cancel: '取消',
};
/** 一句话说这一份做什么，例如“做 2 个视频、4 张图”。 */
export function describeWhat(kind: ApprovalKind, items: readonly ApprovalItem[]): string {
  const counts = (['speech', 'video', 'sound', 'image', 'job'] as const).flatMap((what) => {
    const count = items.reduce(
      (sum, { makes }) => sum + (makes.kind === what ? makes.count : 0),
      0,
    );
    return count > 0 ? [`${count} ${UNITS[what]}`] : [];
  });
  return `${kind === 'submit' ? '做' : VERBS[kind]} ${counts.join('、')}`;
}

/** 全部都不收钱：用自己部署的模型，或者只是取消。 */
export const isFreeApproval = (kind: ApprovalKind, items: readonly ApprovalItem[]) =>
  kind === 'cancel' || items.every(({ simulated, free }) => simulated || free);

export const yuan = (cents: number) => `${(cents / 100).toFixed(2)} 元`;
