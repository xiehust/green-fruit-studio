import { z } from 'zod';
import {
  mentionFinder,
  SCENE_SETTING_LABELS,
  SCENE_SETTINGS,
  type SceneSetting,
  type ScriptSource,
  type Span,
} from './script.ts';
import { SETTING_NAME_MAX_LENGTH } from './settings.ts';
import { SCENE_TIME_MAX_LENGTH, SHOT_ACTION_MAX_LENGTH } from './shot-texts.ts';
import {
  CAMERA_MOVES,
  type CameraMove,
  EPISODE_TITLE_MAX_LENGTH,
  LINE_TONE_MAX_LENGTH,
  SHOT_DURATION_MAX_MS,
  SHOT_SIZES,
  type ShotSize,
} from './shots.ts';
import { estimateNeededMs } from './speech-timing.ts';
import { INTEGER_MAX, saveIdSchema, textSchema, versionSchema } from './text.ts';

/**
 * 拆分稿：把一集剧本拆成场和镜头，还没有经人确认。
 *
 * 台词只存在原文的哪一段、从哪里到哪里，不存文字，所以模型和编辑操作都改不了它。编号由
 * nextId 依次分配，同样的操作在界面和服务器上得到的结果完全一样。
 */

/** 镜头建议的长短。 */
export const DRAFT_SHOT_MIN_MS = 2000;
export const DRAFT_SHOT_MAX_MS = 5000;
/** 一集最多几个镜头、几场，只防止出错。 */
export const DRAFT_SHOTS_MAX = 500;
export const DRAFT_SCENES_MAX = 100;
export const DRAFT_CHARACTERS_MAX = 100;
export const DRAFT_PROPS_MAX = 50;
/** 一个角色最多记住几个旧称呼。 */
export const DRAFT_WRITTEN_MAX = 20;
/** 每一版都带着它，所以不能一直加。 */
export const DRAFT_DISMISSED_MAX = 1000;
/**
 * 一次保存最多几个操作、一共涉及几段原文。计算时锁着这份拆分稿，也挡着别的请求。
 * 一个问题的处理办法最多要二十来个操作，因为一个镜头最多 20 句台词。
 */
export const OPERATIONS_MAX = 50;
export const OPERATION_PARAGRAPHS_MAX = 1000;

export interface DraftLine extends Span {
  id: string;
  /** 第几段，从 1 开始。 */
  paragraph: number;
  /** 还不知道是谁说的时为 null。 */
  characterId: string | null;
  tone: string;
  offscreen: boolean;
}

export interface DraftShot {
  id: string;
  durationMs: number;
  size: ShotSize | null;
  cameraMove: CameraMove | null;
  action: string;
  /** 对应原文的哪几段，从小到大。一段可以拆给几个镜头。 */
  paragraphs: number[];
  /** 按原文的先后。 */
  lines: DraftLine[];
  /** 出场的角色。 */
  cast: string[];
  /** 主人自己改写过动作。改写过的，程序不再从里面去掉任何字。没有写时就是没有。 */
  isRewritten?: boolean;
  /** 已经拿走的原文里，动作可能还写着的那几段。拿不准所以没有去掉，提醒主人看一下。 */
  leftover?: number[];
}

export interface DraftScene {
  id: string;
  /** 地点的名称。同名的就是同一个地点。 */
  location: string;
  time: string;
  setting: SceneSetting | null;
  shots: DraftShot[];
}

export interface DraftAlias {
  name: string;
  /** false：模型说是同一个人，主人还没有确认。 */
  confirmed: boolean;
}

export interface DraftCharacter {
  id: string;
  name: string;
  aliases: DraftAlias[];
  /**
   * 原文里对他的写法，主人改过称呼之后留下的旧称呼。只用来认出原文说的是谁，不写成别名：
   * 作品里可能另有一个人叫这个名字。
   */
  written: string[];
  /** 主人选定的、作品里已有的造型。没有选时自动决定。 */
  lookId: string | null;
}

/** 一段原文为什么不用拍。 */
export const OMIT_REASONS = ['title', 'heading', 'cast', 'sound', 'note', 'unfilmable'] as const;
export type OmitReason = (typeof OMIT_REASONS)[number];
export const OMIT_REASON_LABELS: Record<OmitReason, string> = {
  title: '集名或剧名',
  heading: '场次标题',
  cast: '人物表',
  sound: '只有声音',
  note: '给剧组看的说明',
  unfilmable: '画面拍不出来',
};
export interface OmittedParagraph {
  paragraph: number;
  why: OmitReason;
}

export interface BreakdownContent {
  title: string;
  nextId: number;
  scenes: DraftScene[];
  characters: DraftCharacter[];
  /** 反复出现的道具。现在还没有对应的表，先留在拆分稿里。 */
  props: string[];
  /** 主人标成“不要”的段落。 */
  skipped: number[];
  /** 模型写明不用拍的段落，和为什么。合成一条提醒，由主人决定。 */
  withoutShot: OmittedParagraph[];
  /** 模型写明里面的话（或者剩下的字）不是台词的段落。 */
  notDialogue: number[];
  /** 主人看过、决定不用处理的问题。 */
  dismissed: string[];
}

// ---- 编辑操作 ----

const text = (label: string, max: number) => textSchema().max(max, `${label}最多 ${max} 个字符`);
const idSchema = z.string().regex(/^[a-z]+\d{1,9}$/, '编号不正确');
const paragraphSchema = z.int().positive().max(INTEGER_MAX);
const offsetSchema = z.int().min(0).max(INTEGER_MAX);
const nameSchema = text('名称', SETTING_NAME_MAX_LENGTH).min(1, '请填写名称');
const afterSchema = idSchema.nullable();
const changesOf = <T extends z.ZodRawShape>(fields: T) =>
  z
    .strictObject(fields)
    .partial()
    .refine((changes) => Object.keys(changes).length > 0, '没有要修改的内容');

const op = <T extends string, S extends z.ZodRawShape>(type: T, fields: S) =>
  z.strictObject({ type: z.literal(type), ...fields });

/** 编号里最长的是类型、两个编号和一个名称。 */
const DISMISS_KEY_MAX_LENGTH = SETTING_NAME_MAX_LENGTH + 100;

/** after 为 null 表示放到最前。 */
export const breakdownOperationSchema = z.discriminatedUnion('type', [
  op('edit_title', { title: text('标题', EPISODE_TITLE_MAX_LENGTH) }),

  op('add_scene', { after: afterSchema, location: text('地点', SETTING_NAME_MAX_LENGTH) }),
  op('edit_scene', {
    sceneId: idSchema,
    changes: changesOf({
      location: text('地点', SETTING_NAME_MAX_LENGTH),
      time: text('时间和光线', SCENE_TIME_MAX_LENGTH),
      setting: z.enum(SCENE_SETTINGS).nullable(),
    }),
  }),
  /** 从这个镜头起另成一场。 */
  op('split_scene', { shotId: idSchema }),
  /** 和下一场合并，地点和时间用前一场的。 */
  op('merge_scene', { sceneId: idSchema }),
  op('move_scene', { sceneId: idSchema, after: afterSchema }),
  op('remove_scene', { sceneId: idSchema }),
  /** 全部同名的地点一起改名。 */
  op('rename_location', { from: nameSchema, to: nameSchema }),

  op('add_shot', {
    sceneId: idSchema,
    after: afterSchema,
    /** 新镜头对应的原文。空数组就是空的镜头。 */
    paragraphs: z.array(paragraphSchema).max(1000),
  }),
  op('edit_shot', {
    shotId: idSchema,
    changes: changesOf({
      durationMs: z
        .int('时长必须是数字')
        .min(100, '时长至少 0.1 秒')
        .max(SHOT_DURATION_MAX_MS, '时长过长')
        .multipleOf(100, '时长最多一位小数'),
      size: z.enum(SHOT_SIZES).nullable(),
      cameraMove: z.enum(CAMERA_MOVES).nullable(),
      action: text('动作', SHOT_ACTION_MAX_LENGTH),
      cast: z.array(idSchema).max(DRAFT_CHARACTERS_MAX),
    }),
  }),
  /** 从原文的这个位置拆成两个镜头。 */
  op('split_shot', { shotId: idSchema, paragraph: paragraphSchema, at: offsetSchema }),
  /** 和同一场的下一个镜头合并。 */
  op('merge_shot', { shotId: idSchema }),
  op('move_shot', { shotId: idSchema, sceneId: idSchema, after: afterSchema }),
  op('remove_shot', { shotId: idSchema }),

  /** 把原文放进镜头，里面认得出的台词也一起放进去。 */
  op('place_paragraphs', {
    paragraphs: z.array(paragraphSchema).min(1).max(1000),
    shotId: idSchema,
  }),
  op('unplace_paragraph', { paragraph: paragraphSchema, shotId: idSchema }),
  /** 标成“不要”，或者恢复。 */
  op('skip_paragraphs', {
    paragraphs: z.array(paragraphSchema).min(1).max(1000),
    skipped: z.boolean(),
  }),

  /** 原文的这一部分是台词。 */
  op('add_line', {
    shotId: idSchema,
    paragraph: paragraphSchema,
    start: offsetSchema,
    end: offsetSchema,
    characterId: idSchema.nullable(),
  }),
  op('edit_line', {
    lineId: idSchema,
    changes: changesOf({
      characterId: idSchema.nullable(),
      tone: text('语气', LINE_TONE_MAX_LENGTH),
      offscreen: z.boolean(),
    }),
  }),
  op('move_line', { lineId: idSchema, shotId: idSchema }),
  op('remove_line', { lineId: idSchema }),

  op('add_character', { name: nameSchema }),
  op('rename_character', { characterId: idSchema, name: nameSchema }),
  op('choose_look', { characterId: idSchema, lookId: z.uuid().nullable() }),
  /** from 其实就是 into，它的称呼记成别名。 */
  op('merge_characters', { from: idSchema, into: idSchema }),
  /** 确认是别名，或者新加一个别名。 */
  op('add_alias', { characterId: idSchema, alias: nameSchema }),
  /** 不是同一个人：这个叫法另成一个角色。 */
  op('separate_alias', { characterId: idSchema, alias: nameSchema }),
  op('remove_character', { characterId: idSchema }),

  op('edit_props', { props: z.array(nameSchema).max(DRAFT_PROPS_MAX) }),
  /** 看过了，不用处理。 */
  op('dismiss', { key: textSchema().min(1).max(DISMISS_KEY_MAX_LENGTH) }),
]);
export type BreakdownOperation = z.infer<typeof breakdownOperationSchema>;
export type OperationType = BreakdownOperation['type'];

export const breakdownChangesSchema = z.strictObject({
  version: versionSchema,
  saveId: saveIdSchema,
  operations: z
    .array(breakdownOperationSchema)
    .min(1, '没有要修改的内容')
    .max(OPERATIONS_MAX, `一次最多保存 ${OPERATIONS_MAX} 处修改，请分几次保存`)
    .refine(
      (operations) =>
        operations.reduce(
          (sum, one) => sum + ('paragraphs' in one ? one.paragraphs.length : 0),
          0,
        ) <= OPERATION_PARAGRAPHS_MAX,
      `一次最多处理 ${OPERATION_PARAGRAPHS_MAX} 段原文，请分几次保存`,
    ),
});
export const breakdownRevertSchema = z.strictObject({
  version: versionSchema,
  saveId: saveIdSchema,
  /** 退回到哪一版。 */
  to: versionSchema,
});
export const breakdownConfirmSchema = z.strictObject({
  requestId: z.uuid(),
  version: versionSchema,
  /** 这一集的另一份拆分稿已经确认过，仍然要再加一集。 */
  again: z.boolean().default(false),
});

// ---- 读取 ----

export const shotsOf = (content: BreakdownContent): DraftShot[] =>
  content.scenes.flatMap((scene) => scene.shots);
export const linesOf = (content: BreakdownContent): DraftLine[] =>
  shotsOf(content).flatMap((shot) => shot.lines);

/** 台词的文字，永远取自原文。 */
export const lineText = ({ paragraphs }: ScriptSource, line: Span & { paragraph: number }) =>
  (paragraphs[line.paragraph - 1] ?? '').slice(line.start, line.end);

type Place = Pick<DraftLine, 'paragraph' | 'start'>;
export const comparePlaces = (a: Place, b: Place) => a.paragraph - b.paragraph || a.start - b.start;

export const namesOf = ({ name, aliases }: DraftCharacter): string[] => [
  name,
  ...aliases.map((alias) => alias.name),
];
export const findByName = (content: BreakdownContent, name: string) =>
  content.characters.find((character) => namesOf(character).includes(name));
/** 原文里写的这个称呼是谁。现在的称呼优先于改名前的。 */
export const findWritten = (content: BreakdownContent, name: string) =>
  findByName(content, name) ?? content.characters.find(({ written }) => written.includes(name));
/** 在原文里可能怎么写他。 */
export const writtenNamesOf = (character: DraftCharacter): string[] => [
  ...namesOf(character),
  ...character.written,
];

/** 念完这个镜头的台词至少要多长。 */
export const neededMs = (source: ScriptSource, { lines }: Pick<DraftShot, 'lines'>) =>
  estimateNeededMs(lines.map((line) => lineText(source, line)));

/**
 * 按台词和动作的长短建议时长，在 2–5 秒之间。台词念不完时仍是 5 秒，由核对列出来。
 * 取整秒，因为视频模型只能生成整秒，半秒的段确认之后还要再改。
 */
export function suggestDurationMs(
  source: ScriptSource,
  shot: Pick<DraftShot, 'lines' | 'action'>,
): number {
  const length = [...shot.action].length;
  const forAction =
    length === 0 ? DRAFT_SHOT_MIN_MS : length <= 12 ? 3000 : length <= 30 ? 4000 : 5000;
  const wanted = Math.max(forAction, Math.ceil(neededMs(source, shot) / 1000) * 1000);
  return Math.min(DRAFT_SHOT_MAX_MS, Math.max(DRAFT_SHOT_MIN_MS, wanted));
}

/** 这个镜头对应的原文里，提到了哪些角色。 */
export function mentionedIn(
  content: BreakdownContent,
  source: ScriptSource,
  shot: DraftShot,
): Set<string> {
  const find = mentionFinder(content.characters.flatMap(writtenNamesOf));
  return new Set(
    shot.paragraphs.flatMap((number) => [...find(source.paragraphs[number - 1] ?? '')]),
  );
}

/** 生成段的上下限，从视频模型的能力表取。 */
export interface SegmentLimits {
  minMs: number;
  maxMs: number;
  /** 总时长必须是它的整数倍。 */
  stepMs: number;
}

/**
 * 把一场的镜头分成生成段。够长的各自一段；太短的和后面的合成一段，最后剩下的并进前一段。
 * 整场都不够长时只有一段，生成时会补足再裁掉。
 */
export function groupSegments<T extends Pick<DraftShot, 'durationMs'>>(
  shots: readonly T[],
  { minMs, maxMs }: Pick<SegmentLimits, 'minMs' | 'maxMs'>,
) {
  const lengthOf = (group: T[]) => group.reduce((sum, shot) => sum + shot.durationMs, 0);
  const groups: T[][] = [];
  for (const shot of shots) {
    const last = groups.at(-1);
    const canJoin = last && lengthOf(last) < minMs && lengthOf(last) + shot.durationMs <= maxMs;
    if (canJoin) last.push(shot);
    else groups.push([shot]);
  }
  const last = groups.at(-1);
  const before = groups.at(-2);
  if (last && before && lengthOf(last) < minMs && lengthOf(before) + lengthOf(last) <= maxMs) {
    before.push(...last);
    groups.pop();
  }
  return groups;
}

/** 正式的场没有内外景这一项，写进时间和光线。 */
export const sceneTimeOf = ({ time, setting }: Pick<DraftScene, 'time' | 'setting'>) =>
  [time, setting && SCENE_SETTING_LABELS[setting]]
    .filter(Boolean)
    .join('，')
    .slice(0, SCENE_TIME_MAX_LENGTH);

export interface CharacterSummary {
  characterId: string;
  name: string;
  shots: number;
  lines: number;
  /** 写明是心声的。 */
  innerLines: number;
  /** 其余不在画面里说的，例如画外音和旁白。 */
  offscreenLines: number;
}
const INNER_VOICE = /心声|心聲|内心|內心|心里|心裡|心想|(?:^|[^a-z])o\.?s(?:$|[^a-z])/i;

/** “9 个镜头 · 3 句台词，1 句心声”。 */
export function summarizeCharacters(content: BreakdownContent): CharacterSummary[] {
  const shots = shotsOf(content);
  const lines = linesOf(content);
  return content.characters.map(({ id, name }) => {
    const own = lines.filter((line) => line.characterId === id);
    const offscreen = own.filter((line) => line.offscreen);
    const innerLines = offscreen.filter((line) => INNER_VOICE.test(line.tone)).length;
    return {
      characterId: id,
      name,
      shots: shots.filter((shot) => shot.cast.includes(id)).length,
      lines: own.length - offscreen.length,
      innerLines,
      offscreenLines: offscreen.length - innerLines,
    };
  });
}

/** 不重复的地点，按出现的先后。 */
export const locationsOf = (content: BreakdownContent): string[] => [
  ...new Set(content.scenes.map((scene) => scene.location).filter(Boolean)),
];
