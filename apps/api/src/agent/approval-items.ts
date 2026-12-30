import type { Database } from '@green-fruit/db';
import { imageInputOf } from '@green-fruit/jobs';
import {
  findVideoModel,
  type ImageInput,
  imageConsoleOf,
  MINIMAX,
  type SpeechInput,
  type VideoInput,
  type WaitingImageInput,
} from '@green-fruit/models';
import {
  type ApprovalDetails,
  type ApprovalItem,
  type ApprovalKind,
  type BatchItem,
  type BatchQuote,
  IMAGE_PURPOSE_LABELS,
  IMAGE_TARGET_LABELS,
  type ImageTarget,
  type Job,
  type ReferenceKind,
  type ShotLink,
  VIDEO_MODE_LABELS,
} from '@green-fruit/shared';
import type { Kysely, Selectable } from 'kysely';
import { findVoice } from '../voices.ts';

/** 试做一遍时建出来的一个任务，买的到底是什么都从这里读。 */
export type RehearsedJob = Pick<
  Selectable<Database['jobs']>,
  | 'kind'
  | 'request_id'
  | 'model_label'
  | 'simulated'
  | 'estimated_cents'
  | 'segment_id'
  | 'shot_id'
  | 'input'
  | 'prompt_job_id'
  | 'final_input'
>;
export const readRehearsed = (db: Kysely<Database>, approvalId: string): Promise<RehearsedJob[]> =>
  db
    .selectFrom('jobs')
    .select(['kind', 'request_id', 'model_label', 'simulated', 'estimated_cents'])
    .select(['segment_id', 'shot_id', 'input', 'prompt_job_id', 'final_input'])
    .where('approval_id', '=', approvalId)
    .orderBy('id')
    .execute();

/** 一项，和点开看到的。 */
export type Entry = [ApprovalItem, ApprovalDetails | null];

export const shotsLabel = (shots: readonly Pick<ShotLink, 'number'>[]) =>
  `镜头 ${shots.map(({ number }) => number).join('、')}`;

export function shotEntries(quote: BatchQuote, jobs: readonly RehearsedJob[]): Entry[] {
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
      ...(item.video ? [videoEntry(base, item, item.video, jobs)] : []),
    ];
  });
}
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
        const { text, voiceId } = input as SpeechInput;
        return { speaker: findVoice(voiceId)?.name ?? '', text };
      }),
      prompt: '',
      notes: [],
    },
  ];
}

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
        `${candidates} 个候选`,
        video.remake && '原来的可能过期，重做',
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
  const known = [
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
      (id) => known.find(({ mediaId }) => mediaId === id) ?? { mediaId: id, label: '参考图' },
    ),
    lines: snapshot.shots.flatMap(({ lines }) =>
      lines.map(({ characterId, text }) => ({ speaker: nameOf(characterId), text })),
    ),
    prompt: request.prompt,
    notes: request.audio ? ['带着配音一起发给模型'] : [],
  };
}

/** 给一个造型或地点出的几张图，要先整理提示词的，那一份钱也算在里面。 */
export function imageEntry(
  {
    kind,
    id,
    target,
    where,
    uploadNote,
    priceUnknown,
  }: {
    kind: ReferenceKind;
    id: string;
    target: ImageTarget;
    /** 用哪家的哪个区域。 */
    where: string | null;
    /** 内容会发给谁、保留多久。模拟的为 null。 */
    uploadNote: string | null;
    /** 整理提示词的模型没有填单价，算不出要多少钱。 */
    priceUnknown: boolean;
  },
  jobs: readonly RehearsedJob[],
): Entry {
  const images = jobs.filter((job) => job.kind === 'image');
  const writing = jobs.find((job) => job.kind === 'image_prompt');
  const [image] = images;
  if (!image) throw new Error('试做的时候没有出图');
  const { title } = image.input as Pick<ImageInput, 'title'>;
  const details = imageDetails(image);
  return [
    {
      name: title,
      note: where ?? '',
      modelLabel: image.model_label,
      simulated: image.simulated,
      free: false,
      how: [
        IMAGE_TARGET_LABELS[target],
        `${images.length} 张`,
        details.references.length > 0 && `参考图 ${details.references.length} 张`,
        writing &&
          `先请 ${writing.model_label} 整理提示词${priceUnknown ? '' : `（${yuan(writing.estimated_cents)}）`}`,
      ]
        .filter(Boolean)
        .join(' · '),
      consoleUrl: image.simulated ? null : imageConsoleOf(image.model_label),
      makes: { kind: 'image', count: images.length },
      cents: jobs.reduce((sum, job) => sum + job.estimated_cents, 0),
      isPriceUnknown: writing !== undefined && priceUnknown,
      warnings: [
        writing &&
          priceUnknown &&
          '整理提示词的语言模型没有填单价，这一份的钱没有算进去，一般是几分钱',
        uploadNote,
      ].filter((text) => typeof text === 'string'),
      target: { page: kind, id },
      hasDetails: true,
    },
    details,
  ];
}

function imageDetails(job: RehearsedJob): ApprovalDetails {
  const input = imageInputOf(job);
  if (input) {
    const { base, basis, references = [], prompt, avoid } = input;
    return {
      references: [
        ...('mediaId' in base ? [{ mediaId: base.mediaId, label: basis }] : []),
        ...references,
      ],
      lines: [],
      prompt,
      notes: [basis, avoid && `不要出现：${avoid}`].filter(Boolean),
    };
  }
  const { based, source } = (job.input as WaitingImageInput).waiting;
  return {
    references:
      based && 'mediaId' in based.base ? [{ mediaId: based.base.mediaId, label: based.basis }] : [],
    lines: [],
    prompt: '',
    notes: [
      '提交之后，先把下面的描述整理成英文提示词，再照着画',
      ...[source.appearance, source.description].flatMap((text) => (text?.trim() ? [text] : [])),
      ...(source.style.description.trim() ? [`画风：${source.style.description}`] : []),
    ],
  };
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

const UNITS = { video: '个视频', speech: '句配音', image: '张图', job: '个任务' } as const;
const VERBS: Record<Exclude<ApprovalKind, 'submit'>, string> = {
  retry: '再试',
  resume: '接着交',
  cancel: '取消',
};
/** 一句话说这一份做什么，例如“做 2 个视频、4 张图”。 */
export function describeWhat(kind: ApprovalKind, items: readonly ApprovalItem[]): string {
  const counts = (['speech', 'video', 'image', 'job'] as const).flatMap((what) => {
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
