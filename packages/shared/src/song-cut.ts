import { z } from 'zod';
import { type SongTiming, type SungLine, sectionLabel } from './music.ts';
import { type CastMember, newShotContentSchema, type ShotSize } from './shots.ts';
import { saveIdSchema, versionSchema } from './text.ts';
import type {
  EpisodeTimeline,
  TimelineLine,
  TimelinePicture,
  TimelineShot,
  TimeSpan,
} from './timeline.ts';

/*
 * 照歌切：一支 MV 的每个镜头从歌里的第几秒到第几秒，见 ADR 0039 和 docs/mv.md。
 *
 * 一版切法只写每个镜头从哪里开始，到下一个开始的地方为止，最后一个到歌的结尾。所以不管怎样挪，整首歌都是满的，没有空，也没有
 * 重叠。时间都从歌的开头算起，也就是成片的开头：一支 MV 就是一首歌，从头放到尾。
 */

/** 一个镜头至少这么长。 */
export const SPAN_MIN_MS = 1000;
/** 唱的镜头，人声从镜头开始之前这么久截起，开口才不会被切掉。 */
export const SING_LEAD_MS = 300;
/** 唱的镜头一次最多拍这么久，连前面多截的一起算。 */
export const SING_MAX_MS = 15_000;
/** 一支 MV 最多切这么多个。 */
export const CUT_SHOTS_MAX = 300;

/** 一个镜头的长短，和谁在唱。 */
export interface SongSpan extends TimeSpan {
  /** 谁在唱，为 null 是不唱。 */
  singerId: string | null;
}

/** 镜头从歌里的几时到几时。starts 从小到大，第一个是 0。 */
export const spansOf = (starts: readonly number[], durationMs: number): TimeSpan[] =>
  starts.map((startMs, index) => ({ startMs, endMs: starts[index + 1] ?? durationMs }));

/**
 * 这一版切得对不对：从头到尾接得上，每个都够长。对的时候为 null。names 是每个镜头怎样称呼。wasMs 是它原来有多长，新的没有：换到
 * 一首很短的歌上，每个都不到一秒，这时只要没有变得更短就收，不然一处都改不了。
 */
export function cutProblem(
  starts: readonly number[],
  durationMs: number,
  nameOf: (index: number) => string = (index) => `第 ${index + 1} 个镜头`,
  wasMs: (index: number) => number | undefined = () => undefined,
): string | null {
  if (starts.length === 0) return '至少要有一个镜头';
  if (starts[0] !== 0) return `${nameOf(0)}要从 0 秒开始，不然歌的开头没有画面`;
  const spans = spansOf(starts, durationMs);
  const wrong = spans.findIndex(
    ({ startMs, endMs }, index) =>
      endMs - startMs < Math.max(1, Math.min(SPAN_MIN_MS, wasMs(index) ?? SPAN_MIN_MS)),
  );
  if (wrong === -1) return null;
  const { startMs, endMs } = spans[wrong] as TimeSpan;
  if (startMs >= durationMs)
    return `${nameOf(wrong)}在歌放完之后才开始，这首歌只有 ${inSeconds(durationMs)} 秒`;
  return endMs <= startMs
    ? `${nameOf(wrong)}之后的镜头开始得比它还早，要照先后写`
    : `${nameOf(wrong)}只有 ${inSeconds(endMs - startMs)} 秒，至少要 ${SPAN_MIN_MS / 1000} 秒`;
}
const inSeconds = (ms: number) => String(Math.round(ms / 10) / 100);

/** 唱的镜头能不能一次拍完。太长的要切短，能拍完时为 null。 */
export const singingProblem = ({ startMs, endMs, singerId }: SongSpan): string | null =>
  singerId !== null && filmedMs({ startMs, endMs, singerId }) > SING_MAX_MS
    ? `唱了 ${inSeconds(endMs - startMs)} 秒，一次最多唱 ${(SING_MAX_MS - SING_LEAD_MS) / 1000} 秒，要切短，或者改成不唱`
    : null;

/** 要拍多长：唱的前面多 0.3 秒。模型只认整数秒的，由它再往上凑。 */
export const filmedMs = ({ startMs, endMs, singerId }: SongSpan): number =>
  endMs - startMs + (singerId === null ? 0 : Math.min(SING_LEAD_MS, startMs));

/** 模型只认整数秒，往上凑；太短的凑到模型最短的。多出来的剪掉。 */
export const filmedSecondsOf = (span: SongSpan, { min }: { min: number }): number =>
  Math.max(min, Math.ceil(filmedMs(span) / 1000));

// ---- 歌里有什么 ----

/** 歌的一段：前奏、主歌、副歌。 */
export interface SongSection extends TimeSpan {
  label: string;
}
/** 没有人唱的地方有这么长，才单独算一段。 */
const INTRO_MIN_MS = 2000;
const BREAK_MIN_MS = 6000;
const OUTRO_MIN_MS = 4000;

/** 一首歌的段落，首尾相接。前奏、间奏和尾奏没有词，由空着的地方算出来。 */
export function sectionsOf({
  lines,
  downbeats,
  durationMs,
}: Pick<SongTiming, 'lines' | 'downbeats' | 'durationMs'>): SongSection[] {
  const starts: { atMs: number; label: string }[] = [];
  const add = (atMs: number, label: string) => {
    // 一段从离它最近的小节线开始，没有小节线就从开口的地方。
    const bar = Math.round(closest(downbeats, atMs, 600) ?? atMs);
    const startMs = starts.length === 0 ? 0 : Math.max(bar, (starts.at(-1)?.atMs ?? 0) + 1);
    starts.push({ atMs: startMs, label });
  };
  lines.forEach((line, index) => {
    const before = lines[index - 1];
    const label = line.section ? sectionLabel(line.section) : '主歌';
    if (!before) {
      if (line.startMs >= INTRO_MIN_MS) add(0, '前奏');
      add(line.startMs, label);
      return;
    }
    const hasBreak = line.startMs - before.endMs >= BREAK_MIN_MS;
    if (hasBreak) add(before.endMs, '间奏');
    if (hasBreak || before.section !== line.section) add(line.startMs, label);
  });
  const last = lines.at(-1);
  if (!last) return [{ startMs: 0, endMs: durationMs, label: '没有词' }];
  const isOutro = starts.at(-1)?.label === '尾奏';
  if (!isOutro && durationMs - last.endMs >= OUTRO_MIN_MS) add(last.endMs, '尾奏');
  return starts
    .map(({ atMs, label }, index) => ({
      label,
      startMs: atMs,
      endMs: starts[index + 1]?.atMs ?? durationMs,
    }))
    .filter(({ startMs, endMs }) => endMs > startMs);
}

/** 离 atMs 最近的一个，超过 withinMs 就没有。points 从小到大。 */
export function closest(
  points: readonly number[],
  atMs: number,
  withinMs: number,
): number | undefined {
  const next = points.findIndex((one) => one >= atMs);
  const [before, after] =
    next === -1 ? [points.at(-1), undefined] : [points[next - 1], points[next]];
  const best =
    before === undefined || (after !== undefined && after - atMs < atMs - before) ? after : before;
  return best !== undefined && Math.abs(best - atMs) <= withinMs ? best : undefined;
}

/** 这一刻是第几小节，从 1 数起。第一条小节线之前是 0。 */
export const barAt = (downbeats: readonly number[], atMs: number): number => {
  const next = downbeats.findIndex((one) => one > atMs);
  return next === -1 ? downbeats.length : next;
};

/** 挪切点时会吸过去的地方：小节线，每句的开头和结尾。从小到大。 */
export function snapPointsOf({
  lines,
  downbeats,
}: Pick<SongTiming, 'lines' | 'downbeats'>): number[] {
  const points = [...downbeats, ...lines.flatMap(({ startMs, endMs }) => [startMs, endMs])];
  return [...new Set(points.map(Math.round))].sort((a, b) => a - b);
}

/** 离字的头尾这么近的不算切在字里，对出来的时间本来就没有这么准。 */
const LETTER_EDGE_MS = 60;
/** 离小节线这么近，就算切在上面。一帧最长约 42 毫秒。 */
const ON_BAR_MS = 45;

/** 切点落在哪里：小节线上、一个字的中间，还是别处。 */
export function placeOfCut(
  atMs: number,
  { lines, downbeats }: Pick<SongTiming, 'lines' | 'downbeats'>,
): { kind: 'bar' | 'letter' | 'free'; letter?: string } {
  // 在字里的先说：就算正好是小节线，嘴也会在字中间换掉。
  const line = lines.find(({ startMs, endMs }) => startMs < atMs && atMs < endMs);
  const letter = line?.characters.find(
    ({ startMs, endMs }) => atMs > startMs + LETTER_EDGE_MS && atMs < endMs - LETTER_EDGE_MS,
  );
  if (letter) return { kind: 'letter', letter: letter.text };
  return closest(downbeats, atMs, ON_BAR_MS) === undefined ? { kind: 'free' } : { kind: 'bar' };
}

/** 一个镜头里听得到的一句，text 只写在这个镜头里唱的那几个字。 */
export interface HeardPhrase {
  text: string;
  /** 整句都在这个镜头里。 */
  isWhole: boolean;
}
/** 这一截里唱的是哪几句，一句跨两个镜头的各有一半。一个字算它中间落在的那一边。 */
export function sungIn(
  { startMs, endMs }: TimeSpan,
  { lines }: Pick<SongTiming, 'lines'>,
): HeardPhrase[] {
  return lines.flatMap(({ text, characters, ...line }): HeardPhrase[] => {
    if (line.endMs <= startMs || line.startMs >= endMs) return [];
    const own = characters.flatMap((one, index) => {
      const middle = (one.startMs + one.endMs) / 2;
      return middle >= startMs && middle < endMs ? index : [];
    });
    const [first, last] = [own[0], own.at(-1)];
    if (first === undefined || last === undefined) return [];
    if (own.length === characters.length) return [{ text, isWhole: true }];
    return [{ text: partOf(text, characters, first, last), isWhole: false }];
  });
}

/** 一句里从第 first 个到第 last 个字，中间的空格和标点照原样。 */
function partOf(
  text: string,
  characters: SungLine['characters'],
  first: number,
  last: number,
): string {
  let at = 0;
  let from = 0;
  for (const [index, { text: one }] of characters.entries()) {
    const found = text.indexOf(one, at);
    if (found === -1) break;
    if (index === first) from = found;
    at = found + one.length;
    if (index === last) return text.slice(from, at);
  }
  return characters
    .slice(first, last + 1)
    .map((one) => one.text)
    .join('');
}

// ---- 先切一版、换一首歌 ----

/** 程序先切的一版，一个镜头大约这么长。 */
const USUAL_MS = { min: 2500, max: 8000 };

/**
 * 没有 agent 时，程序照歌词先切一版：一句一个，从开口前最近的小节线开始；没有人唱的地方太长，就在小节线上再分开。拍什么、谁
 * 在唱都由人写。
 */
export function draftStarts(
  song: Pick<SongTiming, 'lines' | 'downbeats' | 'durationMs'>,
): number[] {
  const { lines, downbeats, durationMs } = song;
  const isInLetter = (atMs: number) => placeOfCut(atMs, song).kind === 'letter';
  const letters = lines.flatMap(({ characters }) => characters);
  /** 落在字的中间时，挪到那个字的头上或者尾上，哪边近就哪边。 */
  const clear = (atMs: number): number => {
    const letter = letters.find(({ startMs, endMs }) => startMs < atMs && atMs < endMs);
    if (!letter || !isInLetter(atMs)) return atMs;
    return atMs - letter.startMs < letter.endMs - atMs ? letter.startMs : letter.endMs;
  };
  /** 一句开口之前的小节线。句子挨得近时，那里可能是上一句的最后一个字，就换一处。 */
  const toBar = (atMs: number) => {
    const bar = downbeats.findLast((one) => one <= atMs + 80);
    const choices = [
      ...(bar !== undefined && atMs - bar <= 1000 ? [bar] : []),
      ...[Math.max(0, atMs - 150), atMs],
    ];
    return choices.find((one) => !isInLetter(one)) ?? clear(atMs);
  };
  const wanted = [
    ...sectionsOf(song).map(({ startMs }) => clear(startMs)),
    ...lines.map(({ startMs }) => toBar(startMs)),
  ]
    .map(Math.round)
    .sort((a, b) => a - b);
  const starts = [0];
  for (const atMs of wanted) {
    const isFar = atMs - (starts.at(-1) ?? 0) >= USUAL_MS.min;
    if (isFar && durationMs - atMs >= USUAL_MS.min) starts.push(atMs);
  }
  // 太长的再分开，不切在字里：先找小节线和句子的头尾，实在没有就切在中间。
  const points = snapPointsOf(song).filter((atMs) => placeOfCut(atMs, song).kind !== 'letter');
  return spansOf(starts, durationMs).flatMap(({ startMs, endMs }) => {
    const count = Math.ceil((endMs - startMs) / USUAL_MS.max);
    const parts = [startMs];
    for (let index = 1; index < count; index += 1) {
      const wantedMs = startMs + ((endMs - startMs) * index) / count;
      const atMs = Math.round(closest(points, wantedMs, 1500) ?? clear(wantedMs));
      if (atMs - (parts.at(-1) ?? 0) >= SPAN_MIN_MS && endMs - atMs >= SPAN_MIN_MS) {
        parts.push(atMs);
      }
    }
    return parts;
  });
}

interface CarriedSong {
  durationMs: number;
  /** 没有对过歌词的为 null。 */
  timing: Pick<SongTiming, 'lines' | 'downbeats'> | null;
}
/**
 * 换一首歌时，切点跟着挪过去。两首唱的是同一份词的，每句对着每句；不是的照长短按比例。挪过去之后都要人再看一遍。
 */
export function carryStarts(
  starts: readonly number[],
  from: CarriedSong,
  to: CarriedSong,
): number[] {
  const [old, now] = [from.timing?.lines ?? [], to.timing?.lines ?? []];
  const isSameWords = old.length > 0 && old.map(wordsOf).join('\n') === now.map(wordsOf).join('\n');
  const pairs: [number, number][] = [
    [0, 0],
    ...(isSameWords
      ? old.map((line, index): [number, number] => [line.startMs, now[index]?.startMs ?? 0])
      : []),
    [from.durationMs, to.durationMs],
  ];
  const map = (atMs: number) => {
    const next = Math.max(
      1,
      pairs.findIndex(([one]) => one >= atMs),
    );
    const [[a, x], [b, y]] = [pairs[next - 1] ?? [0, 0], pairs[next] ?? [0, 0]];
    return b === a ? y : x + ((atMs - a) / (b - a)) * (y - x);
  };
  const bars = to.timing?.downbeats ?? [];
  const moved = starts.map((atMs, index) => {
    if (index === 0) return 0;
    const atNew = map(atMs);
    return Math.round(closest(bars, atNew, 400) ?? atNew);
  });
  return spread(moved, to.durationMs);
}
const wordsOf = ({ characters }: SungLine) => characters.map(({ text }) => text).join('');

/** 让每个都够长。歌短得放不下时平分。 */
function spread(starts: readonly number[], durationMs: number): number[] {
  const least = Math.min(SPAN_MIN_MS, Math.floor(durationMs / Math.max(1, starts.length)));
  const fixed = [...starts];
  for (let index = 1; index < fixed.length; index += 1) {
    fixed[index] = Math.max(fixed[index] ?? 0, (fixed[index - 1] ?? 0) + least);
  }
  for (let index = fixed.length - 1; index > 0; index -= 1) {
    fixed[index] = Math.min(fixed[index] ?? 0, (fixed[index + 1] ?? durationMs) - least);
  }
  return fixed;
}

// ---- 时间表 ----

/** 拍好的视频照着歌的哪一截拍的：视频的开头，是歌里的 startMs 减去 leadMs。 */
export interface FilmedSpan extends TimeSpan {
  leadMs: number;
  /** 哪一首歌的文件。换了歌，时间碰巧一样，唱的也不是它了。 */
  songId: string;
}

/**
 * 切点挪过之后，拍好的视频放哪一截。唱的嘴和歌要一直对得上，所以照歌里的时间对；不唱的尽量也照这样，实在不够再往前后挪一点。
 * 返回 null 是盖不住，要重拍。videoMs 是这个镜头在视频里一共有多长。
 */
export function cutInVideo(
  now: SongSpan,
  filmed: FilmedSpan | null,
  videoMs: number,
): { fromMs: number; toMs: number } | null {
  const lengthMs = now.endMs - now.startMs;
  const inSong = filmed ? now.startMs - filmed.startMs + filmed.leadMs : 0;
  const isInside = inSong >= 0 && inSong + lengthMs <= videoMs + COVERED_WITHIN_MS;
  if (isInside) return { fromMs: inSong, toMs: Math.min(videoMs, inSong + lengthMs) };
  if (now.singerId !== null || lengthMs > videoMs + COVERED_WITHIN_MS) return null;
  const fromMs = Math.max(0, Math.min(inSong, videoMs - lengthMs));
  return { fromMs, toMs: Math.min(videoMs, fromMs + lengthMs) };
}
/**
 * 导进来的视频还对不对得上歌。导的时候，视频（连同裁掉的开头 headMs）从镜头的开头放起，所以从那时的切点算得出它对着歌的哪一秒。
 * song：换了歌；start：开头挪到了视频开始之前；end：视频不够长。当时就不够长的，后来也不提。没有人唱的只看够不够长。
 */
export function importedMismatch(
  now: SongSpan & { songId: string },
  filmed: FilmedSpan,
  { videoMs, headMs }: { videoMs: number; headMs: number },
): 'song' | 'start' | 'end' | null {
  const wasShort = headMs + filmed.endMs - filmed.startMs > videoMs + COVERED_WITHIN_MS;
  const lengthMs = now.endMs - now.startMs;
  if (now.singerId === null) {
    return wasShort || lengthMs <= videoMs + COVERED_WITHIN_MS ? null : 'end';
  }
  if (now.songId !== filmed.songId) return 'song';
  const fromMs = now.startMs - filmed.startMs + filmed.leadMs + headMs;
  if (fromMs < -COVERED_WITHIN_MS) return 'start';
  return wasShort || fromMs + lengthMs <= videoMs + COVERED_WITHIN_MS ? null : 'end';
}

/** 差这么一点看不出来：文件常常比要的短一两帧，这时停在最后一帧。 */
const COVERED_WITHIN_MS = 100;

/** 照歌切的一集：镜头从几时到几时照切点，不照写好的时长，台词也换成歌词。given 里的镜头和 spans 先后一样。 */
export function followSong(
  given: EpisodeTimeline,
  {
    spans,
    filmed,
    timing,
  }: {
    spans: ReadonlyMap<string, SongSpan>;
    /** 现在用的视频照着哪一截拍的，按任务的编号。没有记的当作从头用起。 */
    filmed: ReadonlyMap<string, FilmedSpan>;
    timing: SongTiming | null;
  },
): EpisodeTimeline {
  const kept = given.shots.flatMap((shot) => {
    const span = spans.get(shot.shotId);
    return span ? [{ shot, span }] : [];
  });
  const lines = lyricLinesOf(
    kept.map(({ span }) => span),
    timing,
  );
  const shots = kept.map(
    ({ shot, span }, index): TimelineShot => ({
      ...shot,
      startMs: span.startMs,
      endMs: span.endMs,
      extendedMs: 0,
      voice: 'files',
      hasExtraSound: false,
      picture: pictureInSong(shot.picture, span, filmed),
      lines: lines[index] ?? [],
    }),
  );
  const groups = timing ? groupBySection(shots, sectionsOf(timing)) : null;
  return {
    ...given,
    followsSong: true,
    shots: groups
      ? shots.map((shot, index) => {
          const group = groups.find(({ indexes }) => indexes.includes(index));
          return { ...shot, sceneId: shots[group?.indexes[0] ?? index]?.sceneId ?? shot.sceneId };
        })
      : shots,
    scenes: groups
      ? groups.flatMap(({ label, indexes }) => {
          const own = indexes.flatMap((index) => shots[index] ?? []);
          const [first, last] = [own[0], own.at(-1)];
          if (!first || !last) return [];
          const span = { startMs: first.startMs, endMs: last.endMs };
          return [{ sceneId: first.sceneId, label, location: label, ...span }];
        })
      : given.scenes.flatMap((scene) => {
          const own = shots.find(({ sceneId }) => sceneId === scene.sceneId);
          return own ? [{ ...scene, startMs: own.startMs, endMs: own.endMs }] : [];
        }),
    durationMs: shots.at(-1)?.endMs ?? 0,
  };
}

function pictureInSong(
  picture: TimelinePicture,
  span: SongSpan,
  filmed: ReadonlyMap<string, FilmedSpan>,
): TimelinePicture {
  if (picture.kind !== 'video') return picture;
  const lengthMs = span.endMs - span.startMs;
  const part = filmed.get(picture.jobId) ?? null;
  const cut = cutInVideo(span, part, picture.ownToMs) ?? {
    // 盖不住的照样先放着，放完停在最后一帧，旁边写明要重拍。
    fromMs: 0,
    toMs: Math.min(picture.ownToMs, lengthMs),
  };
  // 唱的开头挪早了：视频的开头裁掉过一点的，少裁一点就对得上，由 applyCuts 算。
  const earlyMs = part && span.singerId ? part.startMs - part.leadMs - span.startMs : 0;
  return { ...picture, ...cut, soundId: null, ...(earlyMs > 0 ? { earlyMs } : {}) };
}

/** 每一句歌词是哪个镜头的：算在它开口的那个镜头上，整句出字幕，可以跨到下一个镜头。先后和 spans 一样。 */
function lyricLinesOf(spans: readonly TimeSpan[], timing: SongTiming | null): TimelineLine[][] {
  return spans.map(({ startMs, endMs }, index) =>
    (timing?.lines ?? []).flatMap((line, at) => {
      const isHere =
        (line.startMs >= startMs || index === 0) &&
        (line.startMs < endMs || index === spans.length - 1);
      if (!isHere) return [];
      return [
        {
          lineId: `lyric-${at}`,
          character: '',
          text: line.text,
          startMs: line.startMs,
          endMs: line.endMs,
          speech: null,
          recordedMs: line.endMs - line.startMs,
          pauseMs: 0,
          inVideo: null,
          sung: true as const,
        },
      ];
    }),
  );
}

/** 镜头照歌的段落分组：一个镜头算它中间落在的那一段。连着的才在一组。 */
export function groupBySection(
  spans: readonly TimeSpan[],
  sections: readonly SongSection[],
): { label: string; indexes: number[] }[] {
  const groups: { label: string; section: number; indexes: number[] }[] = [];
  for (const [index, { startMs, endMs }] of spans.entries()) {
    const middle = (startMs + endMs) / 2;
    const section = Math.max(
      0,
      sections.findLastIndex((one) => one.startMs <= middle),
    );
    const last = groups.at(-1);
    if (last?.section === section) last.indexes.push(index);
    else groups.push({ label: sections[section]?.label ?? '', section, indexes: [index] });
  }
  return groups.map(({ label, indexes }) => ({ label, indexes }));
}

// ---- 读和写 ----

const cutShotSchema = z.strictObject({
  /** 已经有的镜头用它的编号；新的由发的人定一个，同时写 content。 */
  id: z.uuid(),
  startMs: z.int().min(0),
  /** 谁在唱，null 是不唱。 */
  singerId: z.uuid().nullable(),
  /** 在哪里拍。null 是还没有定，用这部作品的第一个地点。 */
  locationId: z.uuid().nullable(),
  content: newShotContentSchema.optional(),
});
export type CutShotInput = z.input<typeof cutShotSchema>;
/** 交一整版。没有写进来的镜头会删掉。 */
export const songCutInputSchema = z.strictObject({
  version: versionSchema,
  saveId: saveIdSchema,
  /** 照着哪一首切的。换过歌的不能照旧的写。 */
  musicId: z.uuid(),
  /** 空的是全部去掉，从头切。 */
  shots: z.array(cutShotSchema).max(CUT_SHOTS_MAX, `一支 MV 最多切 ${CUT_SHOTS_MAX} 个镜头`),
  /**
   * 要去掉哪几个，和看到的是什么样（CutShot.seen）。没有写、或者之后又写过拍过的，一个都不去掉：主人做过的内容不能没有提示
   * 就没了。
   */
  removes: z.array(z.strictObject({ id: z.uuid(), seen: z.string().max(100) })).max(CUT_SHOTS_MAX),
});
export type SongCutInput = z.input<typeof songCutInputSchema>;

/** 换成这部作品音乐里的另一首。replaces 是看到的现在这一首。 */
export const songChoiceSchema = z.strictObject({
  musicId: z.uuid(),
  saveId: saveIdSchema,
  replaces: z.uuid().nullable(),
  /** 换的时候还没有对过歌词，切点只按长短挪了。对好之后，照每句歌词重新挪一次。musicId 就是现在这一首。 */
  realigns: z.boolean().default(false),
});
export type SongChoice = z.input<typeof songChoiceSchema>;

export interface CutShot extends SongSpan {
  id: string;
  number: number;
  locationId: string;
  size: ShotSize | null;
  action: string;
  cast: CastMember[];
  /** 做好过几个视频，删掉这个镜头之前要说。 */
  videos: number;
  /** 正在做的。 */
  isBusy: boolean;
  version: number;
  /** 写过什么、拍过什么、选用了哪个的指纹，变了就是又做过，见 songCutInputSchema 的 removes。 */
  seen: string;
  /** 选了谁在唱，他才自动加进画面的。拆成两个时，新的那个照样自动加。 */
  isCastAdded: boolean;
}

/** 从 from 这一版换成 shots，会去掉哪几个。 */
export const removedFrom = (
  from: readonly Pick<CutShot, 'id' | 'seen'>[],
  shots: readonly { id: string }[],
): { id: string; seen: string }[] => {
  const kept = new Set(shots.map(({ id }) => id));
  return from.flatMap(({ id, seen }) => (kept.has(id) ? [] : { id, seen }));
};

/** 照歌切那一页要的全部内容。 */
export interface SongCut {
  episodeId: string;
  work: { id: string; name: string };
  version: number;
  saveId: string;
  /** 还没有选歌时为 null，这时没有镜头。 */
  song: {
    musicId: string;
    name: string;
    mediaId: string;
    durationMs: number;
    /** 分出来的人声。还没有分过为 null，波形先画整首的。 */
    vocalsId: string | null;
    /** 没有对过歌词的为 null，还不能切。 */
    timing: SongTiming | null;
  } | null;
  /** 现在的整支预演。还没有镜头时为 null。 */
  timeline: EpisodeTimeline | null;
  /** 作品用的视频模型一次能拍几秒。 */
  seconds: { min: number; max: number };
  shots: CutShot[];
  characters: { id: string; name: string; imageId: string | null }[];
  locations: { id: string; name: string; imageId: string | null }[];
}

/** 写好之后的样子。before 交回去就是写之前的那一版，去掉的镜头照原来的编号写，就连同拍过的、选用的一起放回来。 */
export interface SongCutSaved extends SongCut {
  before: { musicId: string | null; shots: CutShotInput[] };
}

/** 一个镜头拍几秒，用其中多少，切得好不好。页面和 agent 用同一份说法。 */
export function describeSpan(
  span: SongSpan,
  timing: Pick<SongTiming, 'lines' | 'downbeats'>,
  seconds: { min: number; max: number },
): { tone: 'ok' | 'info' | 'warning'; text: string } {
  const tooLong = singingProblem(span);
  if (tooLong) return { tone: 'warning', text: `${tooLong}。` };
  const wanted = filmedSecondsOf(span, seconds);
  if (wanted > seconds.max) {
    return {
      tone: 'warning',
      text: `有 ${inSeconds(span.endMs - span.startMs)} 秒，现在的视频模型一次最多拍 ${seconds.max} 秒，要切短。`,
    };
  }
  const length = `拍 ${wanted} 秒，用其中 ${inSeconds(Math.round((span.endMs - span.startMs) / 100) * 100)} 秒。`;
  const ends = [
    { atMs: span.startMs, name: '开头' },
    { atMs: span.endMs, name: '结尾' },
  ].map((one) => ({ ...one, ...placeOfCut(one.atMs, timing) }));
  const inLetter = ends.find(({ kind }) => kind === 'letter');
  if (inLetter) {
    return {
      tone: 'warning',
      text: `${inLetter.name}切在“${inLetter.letter}”字的中间，挪开一点更自然。${length}`,
    };
  }
  const phrases = sungIn(span, timing);
  const where = ends.every(({ kind }) => kind === 'bar') ? '头尾都切在小节线上' : '没有切断字';
  const whole =
    phrases.length === 0
      ? '这里没有人唱'
      : phrases.every(({ isWhole }) => isWhole)
        ? phrases.length === 1
          ? '这一句完整在里面'
          : `${phrases.length} 句都完整在里面`
        : '有一句跨到旁边的镜头，两边各唱一半';
  return { tone: 'ok', text: `${where}，${whole}。${length}` };
}
