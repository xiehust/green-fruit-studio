import { CAPTION_PLACE_LABELS, CAPTION_SIZE_LABELS } from './caption.ts';
import {
  type FinalPlan,
  type FinalSettings,
  fieldChoiceOf,
  hasUnusedVoice,
  isPlainCut,
  isQuiet,
  type Music,
  playsField,
  type SoundVolumes,
  sharingVideo,
  shotCutOf,
  unusedCutOf,
  voiceChoiceOf,
  withOwnSound,
} from './final-cut.ts';
import { DEFAULT_FRAME_RATE, frameAt } from './frames.ts';
import { isSong } from './lyrics.ts';
import {
  type Ambience,
  type EpisodeTimeline,
  playsVideo,
  type TimelineShot,
  type TimelineVoice,
} from './timeline.ts';
import { TITLE_KIND_LABELS, TITLE_PLACE_LABELS, titleLinesOf } from './titles.ts';

/*
 * 成片还差什么、现在的设置是什么，写成给人看的话。网页和 agent 用同一份，说法才一样。
 */

const videoOf = ({ picture }: TimelineShot) => (picture.kind === 'video' ? picture : null);

/** 放的是配音，和视频里的嘴不一定对得上。 */
const MISMATCHED: readonly TimelineVoice[] = [
  'unmatched',
  'partial',
  'unknown',
  'changed',
  'recut',
];

type Chosen = Pick<FinalSettings, 'shots' | 'voices' | 'lyrics' | keyof SoundVolumes>;

/** 照标准音直接拍的，拍好的声音还没有放。他自己选了放别的不算。 */
const isHeldNative = (shot: TimelineShot, { voices }: Chosen) =>
  videoOf(shot)?.isNative === true &&
  shot.lines.length > 0 &&
  !playsVideo(shot.voice) &&
  voiceChoiceOf(voices, shot)?.use !== 'files';
/** 唱的不用配音。 */
const isUndubbed = ({ lines }: TimelineShot) =>
  lines.some(({ speech, sung }) => speech === null && !sung);
/** 导进来的视频里有台词，放的是它自己的声音，几时说是估的。主人自己选过的不算。 */
const isGuessed = (shot: TimelineShot, { voices }: Chosen) =>
  videoOf(shot)?.isUploaded === true &&
  shot.voice === 'chosen' &&
  voiceChoiceOf(voices, shot) === undefined;

/** 没有台词的镜头，因为这个原因没有放视频自己的声音，主人也还没有选过放不放。有歌的时候本来就不放，不用说。 */
const isUnheard = (shot: TimelineShot, { shots, music }: Chosen, why: Ambience) =>
  !isSong(music) &&
  videoOf(shot)?.ambience === why &&
  (shotCutOf(shots, shot)?.ownSound ?? null) === null;

/** 像是有人在说话，所以没有放声音的那几个。主人一下就能都放出来。 */
export const isHeldBack = (shot: TimelineShot, settings: Chosen): boolean =>
  isUnheard(shot, settings, 'talking');

/**
 * 还差什么。isMinor 的不影响，只是告诉主人；canPlay 的，点一下就能都放出来；fill 是按钮上的字，去“声音”里做；opensShot
 * 的，在成片页打开那个镜头：只有那里听得到、选得了。
 */
const KINDS: readonly {
  test: (shot: TimelineShot, settings: Chosen) => boolean;
  text: (count: number) => string;
  isMinor?: boolean | ((settings: Chosen) => boolean);
  canPlay?: true;
  fill?: string;
  opensShot?: true;
}[] = [
  {
    test: (shot) => videoOf(shot) === null,
    text: (count) => `${count} 个镜头还没有视频，先用地点图代替`,
  },
  {
    test: (shot) => videoOf(shot)?.selected === false,
    text: (count) => `${count} 个镜头还没有选用，先用最新的候选`,
  },
  {
    test: (shot) => videoOf(shot)?.expired === true,
    text: (count) => `${count} 个镜头的视频可能过期`,
  },
  {
    // 照标准音直接拍的不用配音，为什么没有声音在下面说。
    test: (shot) => !playsVideo(shot.voice) && isUndubbed(shot) && videoOf(shot)?.isNative !== true,
    text: (count) => `${count} 个镜头有台词还没有配音，没有声音`,
  },
  {
    test: ({ lines }, { lyrics, music }) =>
      isSong(music) &&
      lines.some(({ lineId }) => lyrics.some((one) => one.lineId === lineId && one.outdated)),
    text: (count) =>
      `${count} 个镜头里唱的台词，时间还是照原来那首歌的，字幕对不上，要在“音乐”里重新对`,
  },
  {
    test: (shot, settings) => isHeldNative(shot, settings) && !videoOf(shot)?.revoiced,
    text: (count) => `${count} 个镜头照标准音拍好了，还没有听完里面的台词，先不放它的声音`,
  },
  {
    // 核对过了，或者没有别的声音能放，却没有用上：台词对不上了。
    test: (shot, settings) =>
      isHeldNative(shot, settings) &&
      (videoOf(shot)?.revoiced?.verdict === 'ok' ||
        (videoOf(shot)?.revoiced !== undefined && isUndubbed(shot))),
    text: (count) =>
      `${count} 个镜头照标准音拍好之后，台词或者时长改过，拍好的声音用不上，要重新拍`,
  },
  {
    test: (shot, { voices }) =>
      videoOf(shot)?.revoiced?.isPartial === true &&
      (voiceChoiceOf(voices, shot)?.use ?? 'revoiced') === 'revoiced',
    text: (count) => `${count} 个镜头里还有人没有照自己的标准音说，不用配音，去照角色的声音重说`,
    fill: '去重说',
  },
  {
    test: ({ voice }) => MISMATCHED.includes(voice),
    text: (count) => `${count} 个镜头的口型可能对不上`,
  },
  {
    test: (shot, { voices }) => hasUnusedVoice(voices, shot),
    text: (count) => `${count} 个镜头选过台词放哪里的声音，之后台词或时长改了，没有用上`,
  },
  {
    // 他自己选过别的，就是听过了。
    test: (shot, { voices }) =>
      shot.voice !== 'revoiced' &&
      !videoOf(shot)?.isNative &&
      (videoOf(shot)?.revoiced?.verdict ?? 'ok') !== 'ok' &&
      (voiceChoiceOf(voices, shot)?.use ?? 'revoiced') === 'revoiced' &&
      !hasUnusedVoice(voices, shot),
    text: (count) => `${count} 个镜头照角色的声音重说过，核对没有过或者没有核对，先不放，请听一遍`,
    opensShot: true,
  },
  {
    // 嘴是照标准音说的动的，和以前的配音对不上。
    test: (shot, settings) =>
      isHeldNative(shot, settings) &&
      !isUndubbed(shot) &&
      (videoOf(shot)?.revoiced?.verdict ?? 'ok') !== 'ok' &&
      !hasUnusedVoice(settings.voices, shot),
    text: (count) =>
      `${count} 个镜头照标准音说的核对没有过或者没有核对，先放以前的配音，和嘴形对不上，请听一遍`,
    opensShot: true,
  },
  {
    // 先选了别的、后来又重说好的，不提的话会以为已经换上了。
    test: (shot, { voices }) =>
      videoOf(shot)?.revoiced?.verdict === 'ok' &&
      (voiceChoiceOf(voices, shot)?.use ?? 'revoiced') !== 'revoiced',
    text: (count) => `${count} 个镜头照角色的声音重说好了，放的是你选的别的声音`,
    isMinor: true,
    opensShot: true,
  },
  {
    test: isHeldBack,
    text: (count) => `${count} 个没有台词的镜头，视频里像是有人在说话，没有放它的声音`,
    canPlay: true,
  },
  {
    // 上面和下面已经写明没有放的，不再说一遍。
    test: (shot, settings) =>
      !isSong(settings.music) &&
      !(shot.hasBed && settings.bedVolume > 0) &&
      isQuiet(
        withOwnSound(shot, {
          cut: shotCutOf(settings.shots, shot),
          volume: settings.ownSoundVolume,
          music: settings.music,
        }),
      ) &&
      !(['talking', 'checking', 'unknown'] as const).some((why) => isUnheard(shot, settings, why)),
    text: (count) => `${count} 个没有台词的镜头没有声音`,
    // 有音乐盖着，不会突然安静下来。
    isMinor: ({ music }) => music !== null,
  },
  {
    test: (shot, { shots, music, fieldSoundVolume, bedVolume }) =>
      music === null &&
      shot.lines.length > 0 &&
      shot.voice !== 'revoiced' &&
      videoOf(shot)?.canAddField === true &&
      // 他自己关掉的，不用再劝他补。
      fieldChoiceOf(shot, shotCutOf(shots, shot)) !== false &&
      !(playsField(shot, shotCutOf(shots, shot), music) && fieldSoundVolume > 0) &&
      !(shot.hasBed && bedVolume > 0),
    text: (count) => `${count} 个有台词的镜头只有人声，说话之外是安静的，可以补现场声`,
    isMinor: true,
    fill: '去补',
  },
  {
    test: (shot, settings) =>
      isUnheard(shot, settings, 'checking') || isUnheard(shot, settings, 'unknown'),
    text: (count) => `${count} 个没有台词的镜头还没有听过里面有没有人说话，先不放它的声音`,
    isMinor: true,
  },
  {
    test: (shot, { shots }) => unusedCutOf(shots, shot) !== undefined,
    text: (count) => `${count} 个镜头换了候选，原来裁的没有用上`,
    isMinor: true,
  },
  {
    test: isGuessed,
    text: (count) =>
      `${count} 个导入的镜头放着它自己的声音，台词几时说是估的，字幕可能早一点或者晚一点`,
    isMinor: true,
    opensShot: true,
  },
  {
    test: ({ voice }) => voice === 'respoken',
    text: (count) => `${count} 个镜头的台词是视频里重新说的，导出之前听一遍`,
    isMinor: true,
  },
  {
    // 没有别的声音能放，所以先放着，但是导出之前要听。
    test: (shot, { voices }) =>
      shot.voice === 'revoiced' &&
      (videoOf(shot)?.revoiced?.verdict ?? 'ok') !== 'ok' &&
      voiceChoiceOf(voices, shot)?.use !== 'revoiced',
    text: (count) => `${count} 个镜头的台词照标准音说，核对没有过或者没有核对，请听一遍`,
    opensShot: true,
  },
  {
    test: (shot) => shot.voice === 'revoiced' && videoOf(shot)?.revoiced?.isOld === true,
    text: (count) => `${count} 个镜头的台词照的是以前的标准音`,
    isMinor: true,
  },
  {
    test: (shot) => videoOf(shot)?.simulated === true,
    text: (count) => `${count} 个镜头是模拟的画面，角上带着标记`,
    isMinor: true,
  },
];

/** 照设置排好之后的音乐，和整集有多长，见 planFinal。 */
type Planned = Pick<FinalPlan, 'music'> & { timeline: Pick<EpisodeTimeline, 'durationMs'> };
/** 音乐比整集短这么多以内，听不出来。 */
const MUSIC_SHORT_MS = 1000;

/** 选了歌，却有一截或者整集听不到它。有歌的时候镜头自己的声音平常不放，所以这时什么声音都没有。 */
function musicGap({ music }: Chosen, plan: Planned): { text: string; isMinor: boolean } | null {
  const { durationMs } = plan.timeline;
  if (!music || durationMs === 0) return null;
  const name = isSong(music) ? '歌' : '音乐';
  const silent = isSong(music) ? '，镜头自己的声音也没有放，这时没有声音' : '';
  if (!plan.music) {
    const isLate = (music.atMs ?? 0) >= durationMs;
    const why = isLate
      ? `要等成片放到 ${exact(music.atMs ?? 0)} 才开始，成片只有 ${exact(durationMs)}`
      : '选的起点在它放完之后';
    return { text: `${name}没有放出来：${why}${silent}`, isMinor: !isSong(music) };
  }
  // 背景音乐放完就没有了，是平常的事，“音乐”里写着。
  if (!isSong(music) || durationMs - plan.music.endMs <= MUSIC_SHORT_MS) return null;
  return {
    text: `歌放到 ${exact(plan.music.endMs)} 就没有了，成片到 ${exact(durationMs)}${silent}`,
    isMinor: true,
  };
}

/**
 * 一集还差什么。没有的不列。shots 是没有裁过的，已经照主人选的换过声音；plan 是照同一份设置排好的，只看镜头
 * 时不用给。
 */
export const gapsOf = (shots: readonly TimelineShot[], settings: Chosen, plan?: Planned) => {
  const music = plan && musicGap(settings, plan);
  const none = { shots: [] as TimelineShot[], canPlay: false, fill: '', opensShot: false };
  return [...(music ? [{ ...none, ...music }] : []), ...shotGapsOf(shots, settings)];
};
const shotGapsOf = (shots: readonly TimelineShot[], settings: Chosen) =>
  KINDS.flatMap(
    ({ test, text, isMinor = false, canPlay = false, fill = '', opensShot = false }) => {
      const own = shots.filter((shot) => test(shot, settings));
      if (own.length === 0) return [];
      const minor = typeof isMinor === 'function' ? isMinor(settings) : isMinor;
      return [{ text: text(own.length), shots: own, isMinor: minor, canPlay, fill, opensShot }];
    },
  );

/** 说到几个镜头时，最多写出这么多个编号。 */
const NAMED = 30;
/** 导出之前要说的，写明是哪几个镜头。只有编号和个数，没有作品里的内容。都好了时是空的。 */
export const describeGaps = (
  shots: readonly TimelineShot[],
  settings: Chosen,
  plan?: Planned,
): string =>
  gapsOf(shots, settings, plan)
    .map(({ text, shots: own }) => {
      if (own.length === 0) return text;
      const numbers = own.slice(0, NAMED).map(({ number }) => number);
      return `${text}（镜头 ${numbers.join('、')}${own.length > NAMED ? ' 等' : ''}）`;
    })
    .join('；');

const volume = (percent: number) => (percent > 0 ? `音量 ${percent}%` : '都不放');
const onOff = (is: boolean) => (is ? '打开' : '关闭');
/** 现在的设置，一项一句。用来说明冲突，和 agent 改了什么。shots 是没有裁过的。 */
export function describeFinal(
  cut: FinalSettings,
  { shots, frameRate = DEFAULT_FRAME_RATE }: Pick<EpisodeTimeline, 'shots' | 'frameRate'>,
  musics: readonly Music[],
): { label: string; value: string }[] {
  const { captions, music, fadesIn, fadesOut, labeled } = cut;
  const seconds = (ms: number) => describeLength(ms, frameRate);
  const cuts = shots.flatMap((shot) => {
    const own = shotCutOf(cut.shots, shot);
    if (!own || isPlainCut(own)) return [];
    const sound = own.ownSound === null ? '' : `，${own.ownSound ? '' : '不'}放视频自己的声音`;
    const choice = fieldChoiceOf(shot, own);
    const field = choice === undefined ? '' : `，${choice ? '' : '不'}放补的现场声`;
    return `镜头 ${shot.number} 裁掉开头 ${seconds(own.headMs)}、结尾${own.tailMs < 0 ? `多放 ${seconds(-own.tailMs)}` : ` ${seconds(own.tailMs)}`}${sound}${field}`;
  });
  const voices = cut.voices.flatMap(({ jobId, use, lines }) => {
    const own = sharingVideo(shots, jobId);
    if (own.length === 0) return [];
    const where = `镜头 ${own.map(({ number }) => number).join('、')} `;
    const times = lines.map(({ startMs, endMs }) => `${startMs / 1000}–${endMs / 1000} 秒`);
    if (use !== 'video') {
      return `${where}放${use === 'files' ? '我们的录音' : '照角色声音重说的'}`;
    }
    return `${where}放视频自己的声音${times.length > 0 ? `，台词在视频的 ${times.join('、')}` : ''}`;
  });
  const textOf = new Map(shots.flatMap(({ lines }) => lines.map((one) => [one.lineId, one.text])));
  const sung = cut.lyrics
    .filter(({ lineId }) => textOf.has(lineId))
    .map(({ lineId, ...one }) => `“${shorten(textOf.get(lineId) ?? '')}” ${span(one)}`);
  const titles = cut.titles.map(
    ({ kind, place, text, ...one }) =>
      `${TITLE_KIND_LABELS[kind]}“${shorten(titleLinesOf(text).join(' / '))}” ${span(one)}，${TITLE_PLACE_LABELS[place]}`,
  );
  return [
    { label: '裁切', value: cuts.join('；') || '没有' },
    { label: '台词的声音', value: voices.join('；') || '自动' },
    {
      label: '字幕',
      value: captions.shown
        ? `${CAPTION_SIZE_LABELS[captions.size]}，${CAPTION_PLACE_LABELS[captions.place]}`
        : '不显示',
    },
    {
      label: '音乐',
      value: music
        ? `${musics.find((one) => one.id === music.musicId)?.name ?? '已经删掉的音乐'}，${[
            isSong(music) ? '是这一集的歌，镜头自己的声音平常不放' : '当背景音乐',
            `从它的 ${exact(music.fromMs)} 开始`,
            ...(music.atMs ? [`成片放到 ${exact(music.atMs)} 时才放`] : []),
            `音量 ${music.volume}%`,
            ...(isSong(music) ? [] : [`说话时变小${onOff(music.ducks)}`]),
            `结尾渐弱${onOff(music.fadesOut)}`,
          ].join('，')}`
        : '没有',
    },
    { label: '唱的台词', value: sung.join('；') || '没有' },
    { label: '片名和片尾', value: titles.join('；') || '没有' },
    {
      label: '视频自己的声音',
      value: volume(cut.ownSoundVolume),
    },
    { label: '补的现场声', value: volume(cut.fieldSoundVolume) },
    { label: '地点的环境声', value: volume(cut.bedVolume) },
    { label: '开头渐入', value: onOff(fadesIn) },
    { label: '结尾渐出', value: onOff(fadesOut) },
    { label: '标明“AI 生成”', value: onOff(labeled) },
  ];
}

/** 一段有多长。正好是整整几帧的，写上几帧；0.3 秒这样的直接写。 */
export function describeLength(ms: number, frameRate: number): string {
  const text = `${Number((ms / 1000).toFixed(ms % 100 === 0 ? 1 : 2))} 秒`;
  return ms % 100 === 0 ? text : `${text}（${frameAt(ms, frameRate)} 帧）`;
}

const TEXT_SHOWN = 20;
const shorten = (text: string) =>
  text.length > TEXT_SHOWN ? `${text.slice(0, TEXT_SHOWN).toWellFormed()}…` : text;

/** 例如 1:05.3。 */
function exact(ms: number): string {
  const seconds = Number(((ms % 60_000) / 1000).toFixed(2));
  return `${Math.floor(ms / 60_000)}:${seconds < 10 ? '0' : ''}${seconds}`;
}
const span = ({ startMs, endMs }: { startMs: number; endMs: number }) =>
  `${exact(startMs)}–${exact(endMs)}`;
