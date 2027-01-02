import {
  type ExportPlan,
  type ExportShot,
  type PackDetails,
  planFrameRate,
  toExportPlan,
} from './export-plan.ts';
import {
  type FinalCaption,
  type FinalSettings,
  type FinalView,
  type Music,
  planFinal,
} from './final-cut.ts';
import { frameAt } from './frames.ts';
import { playsVideo, type TimelineLine, type TimeSpan } from './timeline.ts';

/*
 * 素材包：拿到剪映里接着改的一个 zip。镜头已经裁好、统一好大小，没有声音、字幕和标识，按先后编号，拖进去接起来
 * 就是整集；声音和字幕的时间都从整集的开头算起，放在最前面就对得上。
 */

/** 照素材包的样子排：字幕总要有，画面上什么都不盖。 */
export function toPackPlan(
  { cut, timeline, musics }: Pick<FinalView, 'cut' | 'timeline' | 'musics'>,
  { work, candidates }: Pick<PackDetails, 'work' | 'candidates'>,
): ExportPlan {
  const settings: FinalSettings = {
    ...cut,
    captions: { ...cut.captions, shown: true },
    ...{ fadesIn: false, fadesOut: false, labeled: false },
  };
  const final = planFinal(timeline, settings, musics);
  const plan = toExportPlan(final);
  // 主人可能另外选过声音，所以看排好之后的。
  const { shots } = final.timeline;
  const lines = new Map(
    shots.flatMap((shot) => shot.lines.map((line) => [line.lineId, { shot, line }])),
  );
  const music = musics.find(({ id }) => plan.music && id === cut.music?.musicId);
  return {
    ...plan,
    pack: {
      ...{ work, candidates, episode: timeline.label, music: music ? nameOfMusic(music) : null },
      voices: plan.cues.map(({ key, shotIds }) => {
        const found = lines.get(key);
        // 台词的录音用台词的编号做记号，别的都是视频自己的声音。
        if (found) {
          const { shot, line } = found;
          return { shots: [shot.number], speaker: line.character, text: line.text };
        }
        const own = shots.filter(({ shotId }) => shotIds.includes(shotId));
        const said = own.flatMap(({ voice, lines: spoken }) => (playsVideo(voice) ? spoken : []));
        return {
          shots: own.map(({ number }) => number),
          speaker: '',
          text: said.length > 0 ? said.map(sayOf).join(' ') : '视频自己的声音',
        };
      }),
    },
  };
}
const sayOf = ({ character, text }: TimelineLine) => `${character}：${text}`;
const nameOfMusic = ({ name }: Music) => name.replace(/\.[a-z0-9]{2,4}$/i, '');

/** 一个镜头什么画面都没有。 */
export const NO_PICTURE = '没有视频，也没有地点图，是黑的';

/** 各个系统的文件名里都能用的写法，也不会跑到别的目录去。 */
export function toFileName(text: string, maxLength = 40): string {
  const safe = text
    .slice(0, maxLength * 4)
    .replace(/[\\/:*?"<>|\p{C}\s]+/gu, ' ')
    .trim();
  const short = Array.from(safe).slice(0, maxLength).join('');
  // 开头的点会变成隐藏的文件，结尾的点和空格在 Windows 上会丢掉。
  return short.replace(/^[. ]+|[. ]+$/g, '');
}

/** 包里的一个文件，和它从哪里来。 */
export type PackSource =
  /** 第几个镜头，裁好、统一好的。 */
  | { kind: 'clip'; piece: number }
  /** 原样的一份。 */
  | { kind: 'media'; mediaId: string }
  /** 第几段声音。 */
  | { kind: 'voice'; cue: number }
  /** 整集的声音，放在最前面就对得上。 */
  | { kind: 'track'; of: 'voices' | 'location' | 'music' }
  | { kind: 'text'; text: string };
export interface PackEntry {
  /** 用 / 隔开目录。原样的那些还没有扩展名，要看文件是什么。 */
  name: string;
  source: PackSource;
}

const numbered = (index: number, count: number) =>
  String(index + 1).padStart(Math.max(2, String(count).length), '0');
const numbersOf = (shots: readonly number[]) => `镜头${shots.join('、')}`;

/** 太短、一帧都轮不到的不要，和 piecesOf 一样。 */
const shownShots = (plan: ExportPlan) => {
  const at = (ms: number) => frameAt(ms, planFrameRate(plan));
  return plan.shots.filter(({ startMs, endMs }) => at(endMs) > at(startMs));
};

const VOICES_TRACK = '整集声音（没有音乐）.wav';
const LOCATION_TRACK = '整集现场声.wav';
const MUSIC_TRACK = '整集音乐.wav';

/** 现场声和环境声合成整集一条，不一句一句地分开，见 LOCATION_TRACK。 */
const voiceCues = ({ cues }: ExportPlan) =>
  cues.flatMap((cue, index) => (cue.layer ? [] : [{ cue, index }]));
const hasLocation = ({ cues }: ExportPlan) => cues.some(({ layer }) => layer);

/** 包里有哪些文件，按放进去的先后。createdAt 写在说明里。 */
export function packEntries(plan: ExportPlan, createdAt: Date): PackEntry[] {
  const { pack, captions, music } = plan;
  const cues = voiceCues(plan);
  if (!pack) throw new Error('不是素材包的计划');
  const shots = shownShots(plan);
  const clips = shots.map((shot, index): PackEntry => {
    const name = `镜头/${numbered(index, shots.length)} ${numbersOf([shot.number])}.mp4`;
    return { name, source: { kind: 'clip', piece: index } };
  });
  const voices = cues.map(({ index: cue }, at): PackEntry => {
    const { shots: numbers, speaker, text } = pack.voices[cue] ?? unknownVoice;
    const what = toFileName([numbersOf(numbers), speaker, text].filter(Boolean).join(' '));
    return {
      name: `配音/${numbered(at, cues.length)} ${what}.wav`,
      source: { kind: 'voice', cue },
    };
  });
  return [
    { name: '说明.txt', source: { kind: 'text', text: describePack(plan, pack, createdAt) } },
    ...clips,
    ...(cues.length > 0
      ? [{ name: VOICES_TRACK, source: { kind: 'track', of: 'voices' } } as const]
      : []),
    ...(hasLocation(plan)
      ? [{ name: LOCATION_TRACK, source: { kind: 'track', of: 'location' } } as const]
      : []),
    ...(music ? [{ name: MUSIC_TRACK, source: { kind: 'track', of: 'music' } } as const] : []),
    ...(captions.length > 0
      ? [{ name: '字幕.srt', source: { kind: 'text', text: toSrt(captions) } } as const]
      : []),
    ...voices,
    ...originalsOf(shots, pack),
    ...(music
      ? [
          {
            name: `原片/音乐 ${toFileName(pack.music ?? '')}`.trimEnd(),
            source: { kind: 'media', mediaId: music.mediaId },
          } as const,
        ]
      : []),
  ];
}
const unknownVoice = { shots: [], speaker: '', text: '声音' };

/** 没有裁过的视频和图。合成一段的几个镜头是同一个文件，只放一份。 */
function originalsOf(shots: readonly ExportShot[], { candidates }: PackDetails): PackEntry[] {
  const files = new Map<string, { numbers: number[]; what: string }>();
  for (const { picture, number } of shots) {
    if (picture.kind === 'blank') continue;
    const candidate = picture.kind === 'video' ? candidates[picture.jobId] : undefined;
    const what =
      picture.kind === 'still' ? '地点图' : candidate === undefined ? '' : `候选${candidate}`;
    const found = files.get(picture.mediaId) ?? { numbers: [], what };
    found.numbers.push(number);
    files.set(picture.mediaId, found);
  }
  return [...files].map(([mediaId, { numbers, what }]) => {
    // 同一张地点图可能用在很多镜头里，全写出来名字会太长。
    const own = numbers.length > 6 ? `${numbersOf(numbers.slice(0, 6))}等` : numbersOf(numbers);
    return { name: `原片/${own} ${what}`.trimEnd(), source: { kind: 'media', mediaId } };
  });
}

const pad = (value: number, length = 2) => String(value).padStart(length, '0');
function srtTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60];
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds % 60)},${pad(Math.round(ms) % 1000, 3)}`;
}
/** 断行和画在画面上的一样。 */
export const toSrt = (captions: readonly FinalCaption[]): string =>
  captions
    .map(
      ({ startMs, endMs, lines }, index) =>
        `${index + 1}\r\n${srtTime(startMs)} --> ${srtTime(endMs)}\r\n${lines.join('\r\n')}\r\n\r\n`,
    )
    .join('');

/** 说明里的时间，例如 1:05.30。 */
const clock = (ms: number) =>
  `${Math.floor(ms / 60_000)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(Math.floor((ms % 1000) / 10))}`;
const span = ({ startMs, endMs }: TimeSpan) => `${clock(startMs)}–${clock(endMs)}`;

function describePack(plan: ExportPlan, pack: PackDetails, createdAt: Date): string {
  const { aspectRatio, durationMs, captions, music, titles = [] } = plan;
  const cues = voiceCues(plan);
  const shots = shownShots(plan);
  const steps = [
    `新建草稿，比例选 ${aspectRatio}，帧率选 ${planFrameRate(plan)}。`,
    `把“镜头”里的视频全选，拖到时间线上，按名字的先后排。它们已经裁好了，接起来正好是整集。画面没有声音，也没有字幕和“AI 生成”的标识。`,
    ...(cues.length > 0 ? [`把“${VOICES_TRACK}”放在时间线的最前面，就和画面对上了。`] : []),
    ...(hasLocation(plan) ? [`“${LOCATION_TRACK}”也放在最前面，它是脚步、风声这些。`] : []),
    ...(music ? [`“${MUSIC_TRACK}”也放在最前面，它的大小已经照成片调好。`] : []),
    ...(captions.length > 0 ? ['导入“字幕.srt”，时间已经对好。'] : []),
    ...(titles.length > 0 ? ['片名和片尾的字没有画在镜头上，照下面写的时间自己加。'] : []),
  ];
  const paragraphs = [
    [
      `《${pack.work}》${pack.episode}　素材包`,
      `导出时间：${createdAt.toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })}`,
      `整集 ${clock(durationMs)}，${shots.length} 个镜头`,
    ],
    ['在剪映里怎么用', ...steps.map((step, index) => `${index + 1}. ${step}`)],
    [
      '要接着改时',
      '“配音”里每句一个文件，可以单独换掉或者挪动，下面写着各自从几时开始。',
      ...(cues.length > 0 || music
        ? ['声音没有调到平台常用的响度，和 MP4 里的不一样响。改完之后，请在剪映里自己调好音量。']
        : []),
      '“原片”里是没有裁过的，想多留一点开头结尾时用它。',
    ],
    ['发布之前', '画面是 AI 生成的，请照平台的要求声明，或者自己加上标识。'],
    [
      '镜头',
      ...shots.map((shot, index) => {
        const what = [
          candidateOf(shot, pack),
          shot.picture.kind === 'video' && !shot.selected && '没有选用',
          shot.expired && '可能过期',
          shot.simulated && '模拟的画面',
        ];
        return `${numbered(index, shots.length)}  ${span(shot)}  镜头 ${shot.number}，${what.filter(Boolean).join('，')}`;
      }),
    ],
    cues.length > 0 && [
      '配音',
      ...cues.map(({ cue, index: of }, index) => {
        const { shots: numbers, speaker, text } = pack.voices[of] ?? unknownVoice;
        const said = speaker ? `${speaker}：${text}` : text;
        return `${numbered(index, cues.length)}  ${clock(cue.startMs)} 开始  镜头 ${numbers.join('、')}  ${said}`;
      }),
    ],
    music && [
      '音乐',
      `${pack.music ?? '音乐'}，${music.startMs > 0 ? `整集放到 ${clock(music.startMs)} 时` : ''}从它的 ${clock(music.fromMs)} 开始放，放到整集的 ${clock(music.endMs)}`,
    ],
    titles.length > 0 && [
      '片名和片尾',
      ...titles.map((title) => `${span(title)}  ${title.lines.join(' / ')}`),
    ],
  ];
  return paragraphs.flatMap((lines) => (lines ? [`${lines.join('\r\n')}\r\n`] : [])).join('\r\n');
}

function candidateOf({ picture }: ExportShot, { candidates }: PackDetails): string {
  if (picture.kind === 'blank') return NO_PICTURE;
  if (picture.kind !== 'video') return '没有视频，用地点图代替';
  const number = candidates[picture.jobId];
  return number === undefined ? '视频' : `候选 ${number}`;
}
