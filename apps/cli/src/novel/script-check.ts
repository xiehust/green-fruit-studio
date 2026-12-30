import { readAnswer, SEGMENT_LIMITS, writeBreakdownRequest } from '@green-fruit/models';
import { createSimulatedTextModel } from '@green-fruit/models/simulated-text';
import {
  checkBreakdown,
  estimateSpeechMs,
  hasWord,
  type IssueCode,
  lineText,
  readSource,
  readStandardHeading,
  SCENE_SETTING_LABELS,
  SCRIPT_EPISODE_MAX_LENGTH,
  shotsOf,
  splitEpisodes,
} from '@green-fruit/shared';

/**
 * 把写好的一集剧本真的拆一遍，用的是 studio 自己的“只按格式拆”和同一份核对。它不懂剧情，所以它也认得对的写法，
 * 谁来拆都不会认错。
 */
export interface ScriptCheck {
  title: string;
  seconds: number;
  /** 其中说话占多少。 */
  spokenSeconds: number;
  scenes: {
    location: string;
    time: string;
    setting: string;
    seconds: number;
    /** 每个人几句。 */
    speakers: Record<string, number>;
  }[];
  /** line 是文件里的第几行，说的是整份时为 null。 */
  problems: { line: number | null; problem: string }[];
}

/**
 * 一集多长，照试过的几集最后定下来的算，差半成左右：每句台词另加停顿和凑整秒，没有台词的一行 3 秒；连着三行以上都没有
 * 台词的多半是打斗、追赶，切得快，每行 2 秒。不用拆出来的时长，那是按动作的字数估的，偏长。
 */
const LINE_EXTRA_MS = 900;
const ACTION_MS = 3000;
const QUICK_ACTION_MS = 2000;
const QUICK_RUN = 3;
/** 一口气念这么久还没有停，画面就很难拍。 */
const LONG_LINE_MS = 8000;
/** 剧本自己的写法引起的。别的要懂剧情，或者是拆的时候才处理的。 */
const OWN_ISSUES = new Set<IssueCode>([
  'no_speaker',
  'no_location',
  'missing_line',
  'possible_line',
]);
/** 只有声音，不用写进人物表。 */
const NARRATOR = /^(?:旁白|画外音|广播|系统)$/;
const CAST = /^\s*人物\s*[:：](.*)$/;

export async function checkScript(text: string): Promise<ScriptCheck> {
  const problems: ScriptCheck['problems'] = [];
  const episodes = splitEpisodes(text);
  const [episode] = episodes;
  if (!episode) throw new Error('空的剧本不会读到这里');
  if (episodes.length > 1) {
    problems.push({ line: null, problem: `里面有 ${episodes.length} 集，一个文件只放一集` });
  }
  if (!/第.{1,8}集/.test(episode.paragraphs[0] ?? '')) {
    problems.push({ line: 1, problem: '第一行要写“第 1 集　名字”' });
  }
  const length = episode.paragraphs.join('').length;
  if (length > SCRIPT_EPISODE_MAX_LENGTH) {
    const most = `studio 一集最多 ${SCRIPT_EPISODE_MAX_LENGTH} 字`;
    problems.push({ line: null, problem: `有 ${length} 字，${most}，存不进去` });
    return { title: episode.title, seconds: 0, spokenSeconds: 0, scenes: [], problems };
  }

  const source = readSource(episode.paragraphs);
  const known = { characters: [], locations: [] };
  const request = writeBreakdownRequest({ source, known });
  const answer = await createSimulatedTextModel({ delayMs: 0 }).generateJson(request);
  const { content } = readAnswer(source, episode.title, answer.value);

  /** 第几段在文件的第几行。 */
  const lineNumbers = text
    .split(/\r\n|[\n\r]/)
    .flatMap((line, index) => (line.trim() ? index + 1 : []));
  const report = (paragraph: number, problem: string) =>
    problems.push({ line: lineNumbers[paragraph - 1] ?? null, problem });

  for (const [index, scene] of content.scenes.entries()) {
    const first = scene.shots[0]?.paragraphs[0] ?? 1;
    if (!headingAbove(episode.paragraphs, first)) {
      const example = '1-1　旧站台　夜　外';
      report(first, `第 ${index + 1} 场上面没有写全的场次标题。照着写：${example}`);
    }
  }
  for (const issue of checkBreakdown({ source, content, known, limits: SEGMENT_LIMITS })) {
    if (!OWN_ISSUES.has(issue.code) || issue.code === 'no_location') continue;
    report(issue.paragraphs[0] ?? 1, `${issue.title}${issue.detail}`);
  }

  const names = new Map(content.characters.map(({ id, name }) => [id, name]));
  /** 每一段说多久。 */
  const spoken = new Map<number, number>();
  for (const line of shotsOf(content).flatMap((shot) => shot.lines)) {
    const before = spoken.get(line.paragraph) ?? 0;
    spoken.set(line.paragraph, before + estimateSpeechMs(lineText(source, line)));
  }
  checkParagraphs(episode.paragraphs, spoken, report);

  const scenes = content.scenes.map(({ location, time, setting, shots }) => {
    const counts = new Map<string, Set<number>>();
    for (const line of shots.flatMap((shot) => shot.lines)) {
      const name = (line.characterId && names.get(line.characterId)) || '不知道是谁';
      counts.set(name, (counts.get(name) ?? new Set()).add(line.paragraph));
    }
    return {
      location,
      time,
      setting: setting ? SCENE_SETTING_LABELS[setting] : '',
      seconds: toSeconds(lengthOf(shots, spoken)),
      speakers: Object.fromEntries([...counts].map(([name, lines]) => [name, lines.size])),
    };
  });
  return {
    title: episode.title,
    seconds: toSeconds(content.scenes.reduce((sum, one) => sum + lengthOf(one.shots, spoken), 0)),
    spokenSeconds: toSeconds([...spoken.values()].reduce((sum, one) => sum + one, 0)),
    scenes,
    problems: problems.sort((a, b) => (a.line ?? 0) - (b.line ?? 0)),
  };
}

const toSeconds = (milliseconds: number) => Math.round(milliseconds / 1000);

/** 一场多长。 */
function lengthOf(
  shots: readonly { paragraphs: readonly number[] }[],
  spoken: ReadonlyMap<number, number>,
): number {
  let total = 0;
  /** 连着几行没有台词。 */
  let run = 0;
  const endRun = () => {
    total += run * (run >= QUICK_RUN ? QUICK_ACTION_MS : ACTION_MS);
    run = 0;
  };
  for (const paragraph of new Set(shots.flatMap((shot) => shot.paragraphs))) {
    const speech = spoken.get(paragraph);
    if (speech === undefined) run += 1;
    else {
      endRun();
      total += Math.max(speech + LINE_EXTRA_MS, QUICK_ACTION_MS);
    }
  }
  endRun();
  return total;
}

/** 这一段往上，只隔着人物表，有没有写全的场次标题。 */
function headingAbove(paragraphs: readonly string[], paragraph: number): boolean {
  for (let at = paragraph - 2; at >= 0; at -= 1) {
    const text = paragraphs[at] ?? '';
    if (readStandardHeading(text)) return true;
    if (!CAST.test(text)) return false;
  }
  return false;
}

/** 一段一段看：说话的人在不在人物表里，台词是不是太长，叙述里有没有混进台词。 */
function checkParagraphs(
  paragraphs: readonly string[],
  spoken: ReadonlyMap<number, number>,
  report: (paragraph: number, problem: string) => void,
) {
  const { shapes } = readSource(paragraphs);
  let cast: string[] | null = null;
  for (const [index, text] of paragraphs.entries()) {
    const number = index + 1;
    if (readStandardHeading(text)) {
      cast = null;
      continue;
    }
    const list = CAST.exec(text)?.[1];
    if (list !== undefined) {
      cast = list.split(/[、，,；;\s]+/).filter(hasWord);
      continue;
    }
    const shape = shapes[index];
    const colon = shape?.colons[0];
    if (colon === undefined) {
      const quoted = shape?.quotes.find(({ start, end }) =>
        /[。！？!?…]$/.test(text.slice(start, end)),
      );
      if (quoted) report(number, '引号里像是台词。有人说的话单独写一行：“名字：台词”');
      continue;
    }
    const label = text.slice(0, colon - 1);
    const name = label.replace(/[（(][^（）()]*[）)]/g, '').trim();
    if (name.length > 8 || /[，。、\s]/.test(name)) {
      report(number, '叙述里有冒号，会被当成有人在说话。改成不用冒号的写法');
      continue;
    }
    // “字幕：三年后”这样的，拆的时候就没有当成台词。
    if (!spoken.has(number)) continue;
    const isOffscreen = NARRATOR.test(name) || label.includes('画外音');
    if (cast && !cast.includes(name) && !isOffscreen) {
      report(number, `“${name}”不在这一场的“人物：”里。同一个人的称呼每次都要一样`);
    }
    const milliseconds = estimateSpeechMs(text.slice(colon).replace(/[（(][^（）()]*[）)]/g, ''));
    if (milliseconds > LONG_LINE_MS) {
      const long = Math.round(milliseconds / 1000);
      report(number, `这一句要念 ${long} 秒。精简，或者中间插一个动作，分成两句`);
    }
  }
}
