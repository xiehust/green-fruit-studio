import {
  hasWord,
  isPronoun,
  labelBefore,
  mentionFinder,
  type OmitReason,
  parseEpisodeHeading,
  readHeadingParts,
  readSource,
  type SceneHeading,
  type Span,
  trimSpan,
  without,
} from '@green-fruit/shared';

/**
 * 按格式猜每一段是什么，只给模拟的模型用。它会猜错，界面上写明了“只按格式拆”，结果也同样要对账。
 * 真实的模型自己读，不用这里的规则；遇到认不出的写法，不要在这里加规则。
 */
export type GuessedParagraph =
  | { kind: 'omit'; why: OmitReason; heading?: SceneHeading }
  | { kind: 'speech'; lines: GuessedLine[] }
  | { kind: 'narration'; action: string; lines: GuessedLine[]; notDialogue: boolean }
  | { kind: 'blank' };
export interface GuessedLine extends Span {
  speaker: string | null;
  tone: string;
  offscreen: boolean;
}

const CAST =
  /^\s*(?:出场|出場|登场|登場|主要|本场|本場)?(?:人物|角色|演员|演員)表?\s*[:：]([^。！？!?…“”"]*)$/;
/** “2-3 个黑衣人”是数量，不是第 2 集第 3 场。 */
const COUNTED = /^\s*\d+\s*[-－—–]\s*\d+\s*[个個名人位年岁歲点點分秒米次只隻辆輛层層]/;
const HEADING_LABEL = /^\s*(时间|時間|地点|地點)\s*[:：]\s*([^，,。！？!?；;]{1,20})$/;
/** 冒号前面是这些词时，后面是画面或说明。 */
const NOT_SPEAKERS =
  /^(?:.{0,2}(?:特写|特寫|近景|中景|全景|远景|遠景|空镜|空鏡|镜头.{0,3}|鏡頭.{0,3})|字幕|音效|音乐|音樂|转场|轉場|画面|畫面|闪回|閃回|道具|提示|备注|備註|短信|时间|時間|地点|地點|场景.{0,3}|場景.{0,3})$/;
const ANNOTATION = /\s*(?:OS|VO|O\.S\.?|V\.O\.?|旁白|心声|心聲|画外音|畫外音|内心|內心)$/i;
const OFFSCREEN = /旁白|心|画外|畫外|(?:^|[^a-z])(?:o\.?s|v\.?o)(?:$|[^a-z])/i;

function readCast(text: string): string[] | null {
  const list = CAST.exec(text)?.[1]?.replace(/[（(][^）)]{0,100}[）)]/g, ' ');
  const names = list?.split(/[\s、，,;；/]+/).filter(hasWord);
  return names?.every((name) => name.length <= 12) ? names : null;
}

function readHeading(text: string): SceneHeading | null {
  const labelled = HEADING_LABEL.exec(text);
  if (labelled) {
    const [, label = '', value = ''] = labelled;
    return /^[时時]/.test(label)
      ? { location: '', time: value.trim(), setting: null }
      : { location: value.trim(), time: '', setting: null };
  }
  if (/[。！？!?；;，,“”"…]/.test(text) || COUNTED.test(text)) return null;
  const { numbered, ...heading } = readHeadingParts(text);
  const { location, time, setting } = heading;
  const isHeading =
    (numbered && location.length <= 20) || (location !== '' && setting !== null && time !== '');
  const isShort = location.length <= 10 && (setting !== null || (/^\s*【/.test(text) && time));
  return isHeading || (location !== '' && isShort) ? heading : null;
}

/** 冒号前面像一个称呼：不长，里面没有标点。 */
const isName = (label: string) => /^[\p{L}\p{N}·~ ]{1,8}$/u.test(label) && !isPronoun(label);

export function guessParagraphs(paragraphs: readonly string[], known: readonly string[]) {
  const { shapes } = readSource(paragraphs);
  const labels = paragraphs.map((text, index) => {
    const label = labelBefore(text, 0, shapes[index]?.after ?? 0)?.label ?? '';
    const name = label.replace(ANNOTATION, '') || label;
    return { label, name: isName(name) && !NOT_SPEAKERS.test(name) ? name : null };
  });
  const cast = paragraphs.flatMap((text) => readCast(text) ?? []);
  const spoken = paragraphs.flatMap((text, index) =>
    readCast(text) || readHeading(text) || parseEpisodeHeading(text)
      ? []
      : (labels[index]?.name ?? []),
  );
  const candidates = [...new Set([...known, ...cast, ...spoken])];
  // “林晚看着陆沉”里有已知的名字，不是另一个人。只多一个字的，例如“林晚晴”，当作另一个人。
  const isExtended = (name: string) =>
    ![...known, ...cast].includes(name) &&
    candidates.some(
      (one) => [...one].length > 1 && name.startsWith(one) && name.length > one.length + 1,
    );
  const people = candidates.filter((name) => !isExtended(name));
  const byLength = [...people].sort((a, b) => b.length - a.length);
  const mentioned = mentionFinder(people);

  const guess = (text: string, index: number): GuessedParagraph => {
    const shape = shapes[index];
    if (!shape || !hasWord(text)) return { kind: 'blank' };
    if (parseEpisodeHeading(text) || /^\s*《[^《》]{1,40}》\s*$/.test(text)) {
      return { kind: 'omit', why: 'title' };
    }
    const heading = readHeading(text);
    if (heading) return { kind: 'omit', why: 'heading', heading };
    if (readCast(text)) return { kind: 'omit', why: 'cast' };

    const { label = '', name = null } = labels[index] ?? {};
    const after = shape.after ?? 0;
    const speaker = name && (byLength.find((one) => name.startsWith(one)) ?? name);
    // “手机忽然亮起，来电显示：”冒号前面是一句叙述。
    const isDescription = NOT_SPEAKERS.test(label) || /[，,]/.test(label);
    const toneAt = (at: number) =>
      shape.asides
        .filter((aside) => aside.end <= at)
        .filter((aside) => !hasWord(text.slice(aside.end, at).replace(/^[^：:]*[：:]/, '')))
        .map((aside) => text.slice(aside.start + 1, aside.end - 1))
        .join('，');
    const toLines = (spans: Span[], who: (span: Span) => string | null): GuessedLine[] =>
      without(spans, shape.asides)
        .flatMap((span) => trimSpan(text, span) ?? [])
        .filter((span) => hasWord(text.slice(span.start, span.end)))
        .map((span) => {
          const tone = toneAt(span.start);
          const offscreen = OFFSCREEN.test(`${label}，${tone}`.normalize('NFKC'));
          return { ...span, speaker: who(span), tone, offscreen };
        });

    const [quote] = shape.quotes;
    const isQuoted = quote !== undefined && !hasWord(text.slice(after, quote.start));
    if (speaker && !isQuoted) {
      return {
        kind: 'speech',
        lines: toLines([{ start: after, end: text.length }], () => speaker),
      };
    }
    const said = isDescription ? [] : shape.quotes.filter((one) => isSpoken(text, one));
    const names = [...mentioned(text)];
    const lines = toLines(said, (span) => speaker ?? nearestName(text, span, names));
    const holes = said.map(({ start, end }) => ({ start: start - 1, end: end + 1 }));
    const from = speaker && lines.length > 0 ? after : 0;
    const action = without([{ start: from, end: text.length }], holes)
      .map(({ start, end }) => text.slice(start, end))
      .join('')
      .trim();
    if (speaker && lines.length > 0 && !hasWord(action)) return { kind: 'speech', lines };
    const rest = isDescription || shape.quotes.length > said.length;
    return { kind: 'narration', action, lines, notDialogue: rest };
  };
  return { people, guesses: paragraphs.map(guess), mentioned };
}

/** 引号里像是在说话：最后有标点，或者整段就是它。 */
const isSpoken = (text: string, { start, end }: Span) =>
  /[。！？!?…~～—，,]$/.test(text.slice(start, end)) ||
  !hasWord(text.slice(0, start) + text.slice(end));

/** 引号旁边最近的名字，多半是说话的人。找不到时留空，由主人选。 */
function nearestName(text: string, span: Span, names: string[]): string | null {
  const distances = names.map((name) => {
    const before = text.lastIndexOf(name, span.start);
    const after = text.indexOf(name, span.end);
    return Math.min(
      before === -1 ? Number.POSITIVE_INFINITY : span.start - before,
      after === -1 ? Number.POSITIVE_INFINITY : after - span.end,
    );
  });
  const nearest = Math.min(...distances);
  return Number.isFinite(nearest) ? (names[distances.indexOf(nearest)] ?? null) : null;
}
