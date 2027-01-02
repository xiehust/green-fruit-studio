import { z } from 'zod';
import { MUSIC_NAME_MAX_LENGTH, type Music } from './final-cut.ts';
import type { Job } from './jobs.ts';
import type { Protocol } from './providers.ts';
import { textSchema } from './text.ts';

/*
 * 在 studio 里做音乐，见 ADR 0040：歌有人唱，配乐没有。都是生成任务，一首一个；选好的放进作品的音乐（musics），成片就
 * 能用。歌的每一句几时唱，跟着声音文件走。
 */

/** 要做的是歌，还是配乐。也是任务的种类。 */
export const MUSIC_MAKES = ['song', 'score'] as const;
export type MusicMakes = (typeof MUSIC_MAKES)[number];
export const MUSIC_MAKES_LABELS: Record<MusicMakes, string> = { song: '歌', score: '配乐' };
/** 和音乐有关的全部任务。song_parts 给一首歌对歌词、分人声。 */
export const MUSIC_JOB_KINDS = ['song', 'score', 'song_parts'] as const;
export type MusicJobKind = (typeof MUSIC_JOB_KINDS)[number];
export const isMusicJob = (kind: string): kind is MusicJobKind =>
  (MUSIC_JOB_KINDS as readonly string[]).includes(kind);

/** 一次出几首。 */
export const MUSIC_COUNT = { usual: 4, max: 6 } as const;
/** 配乐多长。 */
export const SCORE_SECONDS = { min: 5, usual: 60, max: 380 } as const;
export const LYRICS_MAX_LENGTH = 3000;
export const STYLE_MAX_LENGTH = 1000;

// ---- 歌词 ----

/** 歌词里能写的段落，单独一行，写在方括号里。中文和英文都认，发给模型的是英文。 */
export const SONG_SECTIONS = [
  { tag: 'Intro', label: '前奏' },
  { tag: 'Verse', label: '主歌' },
  { tag: 'Pre-Chorus', label: '导歌' },
  { tag: 'Chorus', label: '副歌' },
  { tag: 'Interlude', label: '间奏' },
  { tag: 'Bridge', label: '桥段' },
  { tag: 'Outro', label: '尾奏' },
] as const;
const SECTION_LINE = /^[[［【]([^\]］】]{1,20})[\]］】]$/;
const BRACKET = /[[［【\]］】]/;
const sectionOf = (name: string) => {
  // 主歌 1、Verse 2 这样编号的也认。
  const plain = name.replace(/\s{0,3}\d{1,2}$/, '').trim();
  return SONG_SECTIONS.find(
    ({ tag, label }) => label === plain || tag.toLowerCase() === plain.toLowerCase(),
  );
};
/** 段落给人看的名字。认不出来的照原样。 */
export const sectionLabel = (name: string): string => sectionOf(name)?.label ?? name;

const linesOf = (lyrics: string) =>
  lyrics
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** 要唱的那几行，不算写段落的。发出去、收回来核对都用它，两边才对得上。 */
export const sungLines = (lyrics: string): string[] =>
  linesOf(lyrics).filter((line) => !SECTION_LINE.test(line));

/** 唱得出来的字：汉字一个算一个，外文一个词算一个。 */
export const sungCharacters = (line: string): string[] =>
  line.match(/[\u4e00-\u9fff]|[A-Za-z']+/g) ?? [];

/** 歌词还不能拿去唱的原因，可以唱时为 null。 */
export function lyricsProblem(lyrics: string): string | null {
  const lines = linesOf(lyrics);
  for (const line of lines) {
    const name = SECTION_LINE.exec(line)?.[1];
    if (name && !sectionOf(name)) {
      const known = SONG_SECTIONS.map(({ label }) => `[${label}]`).join('、');
      return `认不出段落“${name}”，只能写 ${known}`;
    }
  }
  const sung = sungLines(lyrics);
  // 写在一行里的，方括号里的字会被唱出来，每句的时间也对不上。
  const mixed = sung.find((line) => BRACKET.test(line));
  if (mixed) {
    const shown = mixed.length > 20 ? `${mixed.slice(0, 20)}…` : mixed;
    return `“${shown}”：段落要单独写一行，词写在下一行。方括号只用来写段落`;
  }
  return sung.some((line) => sungCharacters(line).length > 0) ? null : '还没有写歌词';
}

/** 发给模型的写法：段落换成英文，空行只留段落之间的。开头没有写段落的算主歌，不然前几句可能不唱。 */
export function toModelLyrics(lyrics: string): string {
  const parts: string[][] = [];
  for (const line of linesOf(lyrics)) {
    const name = SECTION_LINE.exec(line)?.[1];
    if (name) parts.push([`[${sectionOf(name)?.tag ?? name}]`]);
    else if (parts.length === 0) parts.push(['[Verse]', line]);
    else parts.at(-1)?.push(line);
  }
  return `${parts.map((part) => part.join('\n')).join('\n\n')}\n`;
}

/** 两份歌词唱出来是不是一样，只差空格和空行的算一样。 */
export const isSameLyrics = (one: string, other: string) =>
  toModelLyrics(one) === toModelLyrics(other);

// ---- 每一句几时唱 ----

export interface SungCharacter {
  text: string;
  startMs: number;
  endMs: number;
}
export interface SungLine {
  /** 段落的英文写法，给人看用 sectionLabel。 */
  section: string;
  text: string;
  startMs: number;
  endMs: number;
  /** 0 到 1：从声音里读得出多少，不猜意思。 */
  clear: number;
  characters: SungCharacter[];
}
/** 听写和歌词不一样的一处。at 是歌词里从头数的第几个字。 */
export interface HeardDifference {
  kind: 'missing' | 'extra' | 'different';
  at: number;
  wanted: string;
  heard: string;
}
/** 一首歌对出来的：每句几时唱、拍点，和听写不一样的地方。 */
export interface SongTiming {
  durationMs: number;
  bpm: number | null;
  /** 每一拍、每小节第一拍，从小到大。 */
  beats: number[];
  downbeats: number[];
  lines: SungLine[];
  differences: HeardDifference[];
}

/** 一句至少唱这么久。 */
export const SUNG_MIN_MS = 100;
/** 主人听着改一句几时唱：从第几秒到第几秒。was 是看到的原来的，别处改过就不盖掉。 */
const spanSchema = z.strictObject({ startMs: z.int().min(0), endMs: z.int().min(0) });
export const lineTimeSchema = z.strictObject({
  /** 第几句，从 0 数起。 */
  index: z.int().min(0).max(LYRICS_MAX_LENGTH),
  ...spanSchema.shape,
  was: spanSchema,
});
export type LineTime = z.input<typeof lineTimeSchema>;

/** 这一句能改到哪里：不能压到前后两句。 */
export function roomOf(
  { lines, durationMs }: Pick<SongTiming, 'lines' | 'durationMs'>,
  index: number,
): { startMs: number; endMs: number } {
  return {
    startMs: Math.ceil(lines[index - 1]?.endMs ?? 0),
    endMs: Math.floor(lines[index + 1]?.startMs ?? durationMs),
  };
}

/** 换一句的起止，里面每个字跟着按比例挪。压到前后、太短的返回原因。 */
export function retimeLine(
  timing: SongTiming,
  index: number,
  { startMs, endMs }: { startMs: number; endMs: number },
): SongTiming | string {
  const line = timing.lines[index];
  if (!line) return '没有这一句，歌词可能刚重新对过';
  const room = roomOf(timing, index);
  if (endMs - startMs < SUNG_MIN_MS) return '唱完要在开口之后';
  if (startMs < room.startMs || endMs > room.endMs) return '不能压到前一句或者后一句';
  const scale = (endMs - startMs) / Math.max(1, line.endMs - line.startMs);
  const move = (ms: number) => Math.round(startMs + (ms - line.startMs) * scale);
  const characters = line.characters.map((one) => ({
    ...one,
    startMs: move(one.startMs),
    endMs: move(one.endMs),
  }));
  return {
    ...timing,
    lines: timing.lines.with(index, { ...line, startMs, endMs, characters }),
  };
}

/** 低于这个数，多半没有唱，或者唱得很含糊，见 deploy/yue2/README.md。 */
const CLEAR_ENOUGH = 0.4;
/** 唱出来一样的字，听写时分不出写的是哪一个，不算没有唱准。 */
const SAME_SOUND: readonly string[] = ['的地得', '他她它', '那哪'];
const soundsSame = (wanted: string, heard: string): boolean => {
  const [one, other] = [sungCharacters(wanted), sungCharacters(heard)];
  return (
    one.length === other.length &&
    one.every(
      (character, index) =>
        character === other[index] ||
        SAME_SOUND.some((same) => same.includes(character) && same.includes(other[index] ?? '-')),
    )
  );
};
/** 一句里可能没有唱准的地方。程序听写常常听错，所以只说“可能”。 */
export interface LineDoubts {
  /** 第几个字，照 characters 数。 */
  characters: number[];
  /** 听成了什么，给人看的一句话。没有可疑的为空字符串。 */
  note: string;
}
/** 逐句标出可能没有唱准的字。先后和 timing.lines 一样。 */
export function findDoubts({ lines, differences }: SongTiming): LineDoubts[] {
  let first = 0;
  return lines.map((line) => {
    const from = first;
    first += line.characters.length;
    const notes: string[] = line.clear < CLEAR_ENOUGH ? ['唱得含糊'] : [];
    const characters: number[] = [];
    for (const { kind, at, wanted, heard } of differences) {
      if (kind === 'different' && soundsSame(wanted, heard)) continue;
      const length = sungCharacters(wanted).length;
      // 多唱的夹在两个字中间，算在前一个字的那一句；整首前面多出来的算第一句。
      const isHere =
        kind === 'extra'
          ? (at > from || (at === 0 && from === 0)) && at <= first
          : at < first && at + length > from;
      if (!isHere) continue;
      for (let one = Math.max(from, at); one < Math.min(first, at + length); one += 1) {
        characters.push(one - from);
      }
      if (kind === 'missing') notes.push(`没有听到“${wanted}”`);
      else if (kind === 'extra') notes.push(`多出“${shorten(heard)}”`);
      else notes.push(`“${wanted}”听成“${shorten(heard)}”`);
    }
    return { characters, note: notes.join('，') };
  });
}
const shorten = (text: string) => (text.length > 12 ? `${text.slice(0, 12)}…` : text);

/** 整首合起来说一句，写在候选上。 */
export function describeDoubts(timing: SongTiming): string {
  const count = findDoubts(timing).filter(({ note }) => note !== '').length;
  return count === 0 ? '歌词都对得上' : `${count} 句可能没唱准`;
}

// ---- 提交 ----

const nameSchema = textSchema().min(1, '请写名字').max(MUSIC_NAME_MAX_LENGTH, '名字太长');
const lyricsSchema = textSchema()
  .max(LYRICS_MAX_LENGTH, `歌词最多 ${LYRICS_MAX_LENGTH} 个字`)
  .superRefine((lyrics, context) => {
    const problem = lyricsProblem(lyrics);
    if (problem) context.addIssue({ code: 'custom', message: problem });
  });
const common = {
  requestId: z.uuid(),
  name: nameSchema,
  /** 用哪个模型，见 MusicModelOption.id。 */
  model: z.string().min(1).max(100),
  /** 看到的价格，一首多少分。不收费的是 0。提交之前变了就不交。 */
  cents: z.int().min(0),
  count: z
    .int('请选要几首')
    .min(1)
    .max(MUSIC_COUNT.max, `一次最多 ${MUSIC_COUNT.max} 首`)
    .default(MUSIC_COUNT.usual),
};
export const musicRequestSchema = z.discriminatedUnion('makes', [
  z.strictObject({
    ...common,
    makes: z.literal('song'),
    lyrics: lyricsSchema,
    style: textSchema().min(1, '请写风格').max(STYLE_MAX_LENGTH, '风格写得太长'),
  }),
  z.strictObject({
    ...common,
    makes: z.literal('score'),
    description: textSchema().min(1, '请写要什么样的配乐').max(STYLE_MAX_LENGTH, '描述写得太长'),
    seconds: z
      .int('秒数要是整数')
      .min(SCORE_SECONDS.min, `至少 ${SCORE_SECONDS.min} 秒`)
      .max(SCORE_SECONDS.max, `最多 ${SCORE_SECONDS.max} 秒`),
  }),
]);
export type MusicRequest = z.input<typeof musicRequestSchema>;

/** 选用一首：放进这部作品的音乐，成片就能用。再选一次同一首，得到的还是那一段。 */
export const musicChoiceSchema = z.strictObject({ jobId: z.uuid(), name: nameSchema.optional() });
export type MusicChoice = z.input<typeof musicChoiceSchema>;

/** 给一首歌对歌词、分人声。在 studio 里出的不用再写歌词。 */
export const songPartsSchema = z.strictObject({
  requestId: z.uuid(),
  lyrics: lyricsSchema.optional(),
});
export type SongPartsRequest = z.input<typeof songPartsSchema>;

// ---- 读取 ----

/** 能选的一个音乐模型。 */
export interface MusicModelOption {
  id: string;
  label: string;
  makes: MusicMakes;
  /** 在主人自己的机器上，不收钱。 */
  free: boolean;
  /** 一首多少分。 */
  cents: number;
  protocol: Protocol;
  priceNote: string;
  /** 现在不能用的原因，例如还没有填地址。能用时为 null。 */
  problem: string | null;
}

/** 出好的，或者正在出的一首。 */
export interface MusicPiece {
  job: Job;
  makes: MusicMakes;
  /** 这一批里的第几首，从 1 开始。 */
  number: number;
  name: string;
  /** 歌才有。 */
  lyrics: string | null;
  /** 风格，或者配乐的描述。 */
  style: string;
  seed: number;
  /** 每句几时唱。配乐、还没有做好的、没有对成的为 null。 */
  timing: SongTiming | null;
  /** 出了歌，却没有对成歌词的原因。 */
  timingProblem: string;
  /** 歌做好了，但要留意的，例如可能没有唱完。没有为空字符串。 */
  notes: string;
  /** 放进音乐之后是哪一段。还没有选用为 null。 */
  musicId: string | null;
}

/** 作品的音乐里的一段，和它是不是歌。 */
export interface LibraryMusic extends Music {
  /** 在 studio 里出的，是哪个任务。上传的为 null。 */
  jobId: string | null;
  /** 上传的没有写过歌词时为 null。 */
  lyrics: string | null;
  timing: SongTiming | null;
  /** 分出来的两条，没有分过为 null。 */
  parts: { vocalsId: string; accompanimentId: string } | null;
  /** 最近一次对歌词、分人声，还没有结果或者没有做成时才有。 */
  partsJob: Job | null;
  /** 哪几集的成片正在用它。 */
  usedBy: { id: string; number: number; title: string }[];
}

/** “音乐”页的全部内容。 */
export interface MusicStudio {
  workId: string;
  workName: string;
  /** 这是 MV 时，是它的哪一集、切过镜头没有，见 ADR 0039。漫剧为 null。 */
  mv: {
    episodeId: string;
    shots: number;
    /** 换歌时还没有对过歌词，切点只按长短挪了；现在对好了，能照歌词重新挪一次。 */
    canRealign: boolean;
    /** 刚换过歌，上一首是哪一首，换回去切点原样回来。自己挪过切点之后为 null。 */
    previousMusicId: string | null;
  } | null;
  models: MusicModelOption[];
  /** 新的一批在前，一批里照编号。 */
  pieces: MusicPiece[];
  musics: LibraryMusic[];
}

/** 页面显示任务状态时的说法，和别的任务一样，只是“唱”和“做”说得更明白。 */
export const MUSIC_BUSY_WORDS: Record<MusicJobKind, string> = {
  song: '正在写谱、唱，唱完会接着对歌词，要两三分钟',
  score: '正在做，一般几秒就好，下载要十几秒',
  song_parts: '正在听歌词、分人声，要一两分钟',
};
