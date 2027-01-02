import { z } from 'zod';
import { AUTO_LINE, type LineDelivery, lineDeliverySchema } from './delivery.ts';
import { type ShotEnglish, shotEnglishSchema } from './english.ts';
import type { SpendingByMode } from './jobs.ts';
import type { OpeningPreview } from './openings.ts';
import type { ApprovalStatus, ReferenceImage } from './settings.ts';
import {
  BLOCKING_MAX_LENGTH,
  SCENE_TIME_MAX_LENGTH,
  SHOT_ACTION_MAX_LENGTH,
  SHOT_DETAIL_MAX_LENGTH,
  SHOT_TEXT_LABELS,
  type ShotTextField,
} from './shot-texts.ts';
import { SPEECH_PAUSE_MAX_MS, SPEECH_PAUSE_MS } from './speech-timing.ts';
import { saveIdSchema, textSchema, versionSchema } from './text.ts';
import { type VideoMode, type VideoModeOption, videoModelSchema } from './video-models.ts';
import type { WorkKind } from './works.ts';

/** 景别，从远到近。 */
export const SHOT_SIZES = [
  'extreme_wide',
  'wide',
  'medium',
  'medium_close',
  'close',
  'extreme_close',
] as const;
export type ShotSize = (typeof SHOT_SIZES)[number];
export const SHOT_SIZE_LABELS: Record<ShotSize, string> = {
  extreme_wide: '大远景',
  wide: '全景',
  medium: '中景',
  medium_close: '近景',
  close: '特写',
  extreme_close: '大特写',
};

/** 运镜。一个镜头只有一个，叠加的运镜模型只会照做其中一个。 */
export const CAMERA_MOVES = [
  'static',
  'push_in',
  'pull_out',
  'zoom_in',
  'zoom_out',
  'pan_left',
  'pan_right',
  'tilt_up',
  'tilt_down',
  'truck_left',
  'truck_right',
  'pedestal_up',
  'pedestal_down',
  'tracking',
  'arc_left',
  'arc_right',
  'handheld',
] as const;
export type CameraMove = (typeof CAMERA_MOVES)[number];
export const CAMERA_MOVE_LABELS: Record<CameraMove, string> = {
  static: '固定',
  push_in: '推近',
  pull_out: '拉远',
  zoom_in: '变焦放大',
  zoom_out: '变焦缩小',
  pan_left: '左摇',
  pan_right: '右摇',
  tilt_up: '上摇',
  tilt_down: '下摇',
  truck_left: '左移',
  truck_right: '右移',
  pedestal_up: '升',
  pedestal_down: '降',
  tracking: '跟拍',
  arc_left: '向左环绕',
  arc_right: '向右环绕',
  handheld: '手持微晃',
};

export const EPISODE_TITLE_MAX_LENGTH = 100;
export const LINE_TEXT_MAX_LENGTH = 300;
export const LINE_TONE_MAX_LENGTH = 100;
export const SHOT_LINES_MAX = 20;
export const SHOT_CAST_MAX = 20;
export const DEFAULT_SHOT_DURATION_MS = 5000;
/** 只防止误填。视频模型允许的时长写在各自的能力表里。 */
export const SHOT_DURATION_MAX_MS = 10 * 60 * 1000;

const text = (label: string, max: number) => textSchema().max(max, `${label}最多 ${max} 个字符`);
const hasChanges = (input: object) => Object.keys(input).length > 2;
/** 只传要改的字段，加上版本号和保存编号。 */
const changesOf = <T extends z.ZodRawShape>(fields: T) =>
  z
    .strictObject({
      version: versionSchema,
      saveId: saveIdSchema,
      ...z.object(fields).partial().shape,
    })
    .refine(hasChanges, '没有要修改的内容');

const episodeFields = { title: text('标题', EPISODE_TITLE_MAX_LENGTH) };
export const newEpisodeInputSchema = z.strictObject({ requestId: z.uuid(), ...episodeFields });
export const episodeChangesSchema = changesOf(episodeFields);

const sceneFields = {
  locationId: z.uuid('请选择地点'),
  /** 时间和光线，例如“雨夜，站灯昏黄”。 */
  time: text('时间和光线', SCENE_TIME_MAX_LENGTH),
};
export const newSceneInputSchema = z.strictObject({ requestId: z.uuid(), ...sceneFields });
export const sceneChangesSchema = changesOf(sceneFields);

/** 新建时是空的镜头，内容在它自己的页面上填。 */
export const newShotInputSchema = z.strictObject({ requestId: z.uuid() });

/** 说之前停多久。要等一拍的写长一点，抢话的写 0。 */
export const pauseSchema = z
  .int('停顿必须是数字')
  .min(0, '停顿不能是负的')
  .max(SPEECH_PAUSE_MAX_MS, `说之前最多停 ${SPEECH_PAUSE_MAX_MS / 1000} 秒`)
  .multipleOf(100, '停顿最多一位小数');
const lineSchema = z.strictObject({
  /** 由界面生成，永久不变。配音和字幕都指向它。 */
  id: z.uuid(),
  characterId: z.uuid('请选择说话的角色'),
  /** 台词原文，会逐字写进提示词。 */
  text: text('台词', LINE_TEXT_MAX_LENGTH)
    .min(1, '台词不能为空')
    .refine((value) => !/[\r\n]/.test(value), '一句台词不能换行，请拆成两句'),
  tone: text('语气', LINE_TONE_MAX_LENGTH),
  /** 画外音：说话时嘴不动，或者人不在画面里。 */
  offscreen: z.boolean(),
  pauseMs: pauseSchema.default(SPEECH_PAUSE_MS),
  delivery: lineDeliverySchema.default(AUTO_LINE),
});
const castSchema = z.strictObject({
  characterId: z.uuid('请选择角色'),
  lookId: z.uuid('请选择造型'),
});
const isUnique = (values: string[]) => new Set(values).size === values.length;

const shotFields = {
  durationMs: z
    .int('时长必须是数字')
    .min(100, '时长至少 0.1 秒')
    .max(SHOT_DURATION_MAX_MS, '时长过长')
    .multipleOf(100, '时长最多一位小数'),
  size: z.enum(SHOT_SIZES).nullable(),
  cameraMove: z.enum(CAMERA_MOVES).nullable(),
  action: text(SHOT_TEXT_LABELS.action, SHOT_ACTION_MAX_LENGTH),
  cameraPosition: text(SHOT_TEXT_LABELS.cameraPosition, SHOT_DETAIL_MAX_LENGTH),
  lens: text(SHOT_TEXT_LABELS.lens, SHOT_DETAIL_MAX_LENGTH),
  composition: text(SHOT_TEXT_LABELS.composition, SHOT_DETAIL_MAX_LENGTH),
  eyeline: text(SHOT_TEXT_LABELS.eyeline, SHOT_DETAIL_MAX_LENGTH),
  focus: text(SHOT_TEXT_LABELS.focus, SHOT_DETAIL_MAX_LENGTH),
  /** 给模型看的英文，见 english.ts。null 是没有写。 */
  english: shotEnglishSchema,
  /** 出场角色和各自的造型，按顺序。 */
  cast: z
    .array(castSchema)
    .max(SHOT_CAST_MAX, `一个镜头最多 ${SHOT_CAST_MAX} 个角色`)
    .refine(
      (cast) => isUnique(cast.map((member) => member.characterId)),
      '同一个角色在一个镜头里只能出场一次',
    ),
  /** 台词，按说话的先后。 */
  lines: z
    .array(lineSchema)
    .max(SHOT_LINES_MAX, `一个镜头最多 ${SHOT_LINES_MAX} 句台词`)
    .refine((lines) => isUnique(lines.map((line) => line.id)), '台词的编号重复'),
};
export const shotChangesSchema = changesOf(shotFields);
/** 照歌切时新加的镜头。时长照切点，词在歌里，所以这两样不写。number 是撤销时把删掉的放回来用的原来的编号。 */
const { durationMs: _, lines: __, ...newShotFields } = shotFields;
export const newShotContentSchema = z
  .strictObject({ ...newShotFields, number: z.int().positive(), time: sceneFields.time })
  .partial();
export type NewShotContent = z.input<typeof newShotContentSchema>;

export const segmentChangesSchema = changesOf({
  /** 开场站位：谁在左、谁在右、朝向、间距。 */
  blocking: text('开场站位', BLOCKING_MAX_LENGTH),
});

/**
 * 给生成段另选视频模型，null 表示用作品的默认模型。和文字分开，不改 version，所以不会和正在写的站位冲突。
 * replaces 是看到的现在的选择，对不上说明刚被别处改过。
 */
export const videoModelChoiceSchema = z.strictObject({
  videoModel: videoModelSchema.nullable(),
  replaces: videoModelSchema.nullable(),
});

/**
 * 有台词的镜头怎么拍，见 ADR 0032。own：不用先配音，画面和声音一次拍出来，照角色的标准音说。dubbed：先配好音，视频照着它
 * 对口型。
 */
export const SPEAKINGS = ['own', 'dubbed'] as const;
export type Speaking = (typeof SPEAKINGS)[number];
export const SPEAKING_LABELS: Record<Speaking, string> = {
  own: '照标准音说',
  dubbed: '照配音拍',
};
/** 一段另选怎么拍，null 表示照作品的。和选模型一样，不改 version。 */
export const speakingChoiceSchema = z.strictObject({
  speaking: z.enum(SPEAKINGS).nullable(),
  replaces: z.enum(SPEAKINGS).nullable(),
});

/** 移到同一级的哪一个后面。null 表示移到最前。重复执行结果不变。 */
export const moveInputSchema = z.strictObject({ after: z.uuid().nullable() });

interface Versioned {
  version: number;
  saveId: string;
}

export interface CastMember {
  characterId: string;
  lookId: string;
}

export interface Line {
  id: string;
  characterId: string;
  text: string;
  tone: string;
  offscreen: boolean;
  /** 说之前停多久。 */
  pauseMs: number;
  /** 怎么念。只影响配音。 */
  delivery: LineDelivery;
}

/** 镜头的画面内容。顺序和编号不在里面。 */
export interface ShotContent extends Record<ShotTextField, string> {
  durationMs: number;
  size: ShotSize | null;
  cameraMove: CameraMove | null;
  cast: CastMember[];
  lines: Line[];
}

export interface Shot extends ShotContent, Versioned {
  id: string;
  english: ShotEnglish | null;
  /** 给人看的编号，作品内唯一，永久不变，删除后也不会再用。先后顺序另外保存。 */
  number: number;
  work: { id: string; name: string; kind: WorkKind };
  episode: { id: string; label: string };
  scene: { id: string; label: string; time: string };
  /** 同一集里的上一个和下一个镜头，可以在别的场。 */
  previous: ShotLink | null;
  next: ShotLink | null;
  segment: Segment;
  /** 同一场里前后各一段。没有时为 null。 */
  neighbors: { before: NeighborSegment | null; after: NeighborSegment | null };
}

export type ShotLink = Pick<Shot, 'id' | 'number'>;

/** 生成段：一次视频请求覆盖的连续镜头。每个镜头都属于一个生成段，新建时各自一段。 */
/** 一场在哪一集、第一个镜头是哪一个。还没有镜头时为 null。 */
export interface ScenePlace {
  episodeId: string;
  shotId: string | null;
}

export interface Segment extends Versioned {
  id: string;
  blocking: string;
  /** 单独选的视频模型。null 表示用作品的默认模型。 */
  videoModel: string | null;
  /** 单独选的拍法。null 表示照作品的。 */
  speaking: Speaking | null;
  /** 这一段的镜头，按先后。多于一个时一起生成。 */
  shots: ShotLink[];
}

/** 同一场里挨着的一段，可以和它合成一段。 */
export interface NeighborSegment {
  id: string;
  shots: ShotLink[];
}

export type ShotSummary = Pick<Shot, 'id' | 'number' | 'durationMs' | 'size' | 'action'> & {
  /** 同一个生成段的镜头一起生成。 */
  segmentId: string;
  /** 出场角色的称呼，和各自的造型，先后相同。 */
  cast: string[];
  lookIds: string[];
  lineCount: number;
  /** 合成一段的，每个镜头写的都是整段的视频，不能相加。 */
  spending: SpendingByMode;
  /** 整个生成段一共的，包括段里每个镜头的配音。各段的可以相加：拆开之前一起花的，只算在前面那一段里。 */
  segmentSpending: SpendingByMode;
  /** 合成一组显示时才写：这个镜头在哪里，见 bySection。 */
  locationId?: string;
};

export interface Scene extends Versioned {
  id: string;
  locationId: string;
  location: { name: string; status: ApprovalStatus; disabledAt: string | null };
  time: string;
  shots: ShotSummary[];
  /** MV 按歌的段落合成的一组才有，见 bySection：写的是“副歌”，里面的镜头在哪几个地点。 */
  section?: string;
  locationIds?: string[];
}

export interface Episode extends Versioned {
  id: string;
  work: { id: string; name: string; kind: WorkKind };
  /** 第几集，随顺序变化。 */
  order: number;
  title: string;
  scenes: Scene[];
  /** MV 才有：歌的每一段里是哪几场，按先后。一场正好一个镜头。 */
  sections?: { label: string; sceneIds: string[] }[];
}

export interface EpisodeSummary {
  id: string;
  title: string;
  scenes: number;
  shots: number;
  durationMs: number;
}

export interface WorkEpisodes {
  work: { id: string; name: string; kind: WorkKind };
  episodes: EpisodeSummary[];
}

/** MV 只有一集，不写“第 1 集”。 */
export const episodeLabel = (order: number, title: string, kind: WorkKind = 'series') =>
  kind === 'mv' ? 'MV' : `第 ${order} 集${title ? ` · ${title}` : ''}`;
export const sceneLabel = (order: number, location: string, time: string) =>
  `第 ${order} 场 · ${location}${time ? ` · ${time}` : ''}`;

/**
 * 一集的镜头怎样分组给人看：漫剧按场；MV 的一场只有一个镜头，所以按歌的段落合起来，编号用里面第一场的。只用来显示，合过的不能
 * 拿去改场。
 */
export function bySection(episode: Episode): Episode {
  const { sections, scenes } = episode;
  if (!sections) return episode;
  return {
    ...episode,
    scenes: sections.flatMap(({ label, sceneIds }) => {
      const own = scenes.filter(({ id }) => sceneIds.includes(id));
      const [first] = own;
      if (!first) return [];
      return [
        {
          ...first,
          section: label,
          locationIds: [...new Set(own.map(({ locationId }) => locationId))],
          shots: own.flatMap((scene) =>
            scene.shots.map((shot) => ({ ...shot, locationId: scene.locationId })),
          ),
        },
      ];
    }),
  };
}

/** 毫秒写成秒，例如 4500 写成 4.5。 */
export const seconds = (ms: number) => String(Math.round(ms / 100) / 10);

/** 发给视频模型的一份参考素材，按发送的顺序。整段配音在提交时才合成，所以没有编号。 */
export type RequestMaterial =
  /** opening：视频从这一张开始，见 ADR 0035。 */
  | { kind: 'image'; mediaId: string; label: string; opening?: true }
  /** 白模画成的视频。提交之后才画好也不要紧，所以写的是哪一版。 */
  | { kind: 'video'; previzId: string; label: string }
  /**
   * clips：只参考一个人的音色时，用他的哪几句配音接成一段。没有写的是按时间排好的整段配音。locked：整段配音
   * 原样留在视频里，不当作参考。
   */
  | {
      kind: 'audio';
      label: string;
      clips?: string[];
      locked?: true;
      silent?: true;
      /** 角色的标准音，只照它的音色说。 */
      voice?: true;
    };

/** 由程序拼好的一次视频请求。 */
export interface VideoRequest {
  durationSeconds: number;
  prompt: string;
  materials: RequestMaterial[];
}

/** 提示词里把一个角色名换成了什么，以及换在哪几处，供人核对。 */
export interface NameReplacement {
  name: string;
  identity: string;
  count: number;
  /** 同一句里换了几次只列一次，positions 是名字在这句里的各个开始位置。 */
  places: { where: string; sentence: string; positions: number[] }[];
}

/**
 * 一条问题或提醒要去哪里处理。speech 是镜头页的配音，previz 是白模，english 是给模型看的英文，这几种 id 是镜头的编号。voice
 * 是角色的标准音，在设定页一起做，id 是作品的编号。
 */
export interface ProblemLink {
  text: string;
  kind: 'look' | 'location' | 'speech' | 'previz' | 'voice' | 'english';
  id: string;
}

/** 生成段带上的一份当前定稿：出场的人各自的造型，和地点。 */
export interface SegmentReference {
  kind: 'look' | 'location';
  /** 造型或地点的编号。 */
  id: string;
  /** 造型属于谁。地点为空。 */
  characterName: string;
  name: string;
  /** 第几版。还没有定稿时为 null，也没有图。 */
  number: number | null;
  images: Pick<ReferenceImage, 'id' | 'purpose' | 'width' | 'height'>[];
}

/** 生成段现在会发出什么。缺定稿之类的问题没有解决时，拼不出请求，request 为 null。 */
/** 用一种生成方式要多少钱、等多久。 */
export interface VideoOffer extends VideoModeOption {
  cents: number;
  fingerprint: string;
}

/** 单个生成和补齐用同一句话。 */
export function unrecordedWarning({
  unrecorded: lines,
  silentWithoutVoice,
}: Pick<SegmentPreview, 'unrecorded' | 'silentWithoutVoice'>): string {
  const shown = lines.slice(0, 3).map(({ shotNumber, text }) => `镜头 ${shotNumber} 的“${text}”`);
  const more = lines.length > shown.length ? ` 等 ${lines.length} 句` : '';
  const result = silentWithoutVoice
    ? '这一段做出来没有声音，也没有环境声'
    : '这一段的台词全部由模型自己念';
  return `${shown.join('、')}${more}没有真的声音，只有模拟的提示音。这样提交，${result}，已经有的真的声音也用不上；都补上录音或真的配音，才会照着对口型`;
}

/** 只有模拟的提示音、还没有录音的一句台词。 */
export interface UnrecordedLine {
  shotId: string;
  shotNumber: number;
  text: string;
}

/**
 * 现在拍的话，开场谁站哪里靠什么告诉视频模型：
 * - opening：从选好的开场图开始拍，照那张图。
 * - previz：照着白模拍。
 * - text：“开场站位”那句话写进提示词。
 * - textAndEnglish：那句话和英文的拍摄说明都发。
 * - english：写了“开场站位”，可是这一次的提示词只能有英文，那句话不发，照英文的拍摄说明。
 * - englishOnly：“开场站位”是空的，照英文的拍摄说明。不能劝人去填：填了英文就对不上，不拿去拍了。
 * - empty：“开场站位”是空的，也没有用上英文，什么都没有告诉它。
 */
export type StandingSource =
  'opening' | 'previz' | 'text' | 'textAndEnglish' | 'english' | 'englishOnly' | 'empty';
/** 打开一个镜头时看到的，多一项站位靠什么告诉模型。 */
export interface OpenedSegmentPreview extends SegmentPreview {
  standing: StandingSource;
}

export interface SegmentPreview {
  /** 这一段的镜头和各自的时长，和报价是同一时刻读的。 */
  shots: { id: string; number: number; durationMs: number }[];
  request: VideoRequest | null;
  /** 现在的定稿，先是人、后是地点。和候选放在一起比。 */
  references: SegmentReference[];
  /** 会用哪个视频模型：生成段单独选的，或者作品默认的。 */
  videoModel: string;
  /** 怎么选到它的。own 为 null 表示这一段没有另选，用作品的默认模型。 */
  modelChoice: { own: string | null; workDefault: string; usualMode: VideoMode };
  modelLabel: string;
  /** 不解决就不能提交的问题。 */
  problems: string[];
  /** 不影响提交，但要让人知道的事。 */
  notes: string[];
  /** 上面的问题和提醒里，要去别处处理的。 */
  links: ProblemLink[];
  replacements: NameReplacement[];
  /** 有没有哪句台词还没有配音，时长是按字数估计的。 */
  estimated: boolean;
  /** 没有问题时的报价。提交时带上指纹，证明提交的就是看到的。 */
  quote: (Pick<VideoOffer, 'mode' | 'cents' | 'fingerprint'> & { simulated: boolean }) | null;
  /**
   * 这一段的真实任务，免得再付一次。count 是还没有结果的，包括人不再等、但供应商可能还在做的；
   * paid 是已经付费、还没有下载下来的。free 是两样里各有几个在
   * 自己部署的机器上，它们不会扣费。
   */
  pending: {
    count: number;
    modes: VideoMode[];
    paid: number;
    free: { count: number; paid: number };
  };
  /** 会真的花钱，但配音只是模拟的提示音，对白和口型都不能用。 */
  simulatedSpeech: boolean;
  /**
   * 有的台词是真的录音，有的只有模拟的提示音，而这个模型不收提示音：整段的录音都用不上。写的是还没有录音的几句，
   * 补齐了才会用录音。没有这种情况时为空。
   */
  unrecorded: UnrecordedLine[];
  /** 没有真的声音时，这个模型做出来的没有声音，不会自己念台词。 */
  silentWithoutVoice: boolean;
  /** 会用的模型看英文的拍摄说明，见 english.ts。 */
  readsEnglish: boolean;
  /** 现在的提示词里，哪几个镜头用的是英文。写了但是对不上、不能用的不在里面。 */
  inEnglish: string[];
  /**
   * 有台词、用的模型又能照标准音说时才有：选的哪一种，own 是这一段另选的；isUsed 是这一次真的照标准音说。选了却做不到
   * 时，missing 写明还差什么。
   */
  speaking: {
    own: Speaking | null;
    workDefault: Speaking;
    isUsed: boolean;
    missing: string[];
  } | null;
  /** 选好了开场图的才有。 */
  opening: OpeningPreview | null;
  /** 用着的录音里，有几乎听不到声音的，可能没有录上。 */
  quietSpeech: boolean;
  /** 没有问题时，每种生成方式的报价，默认的在前。quote 是其中默认的那个。 */
  offers: VideoOffer[];
}
