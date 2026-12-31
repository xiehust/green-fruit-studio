import { CAPTION_PLACE_LABELS, CAPTION_SIZE_LABELS } from './caption.ts';
import {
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
import {
  type Ambience,
  type EpisodeTimeline,
  playsVideo,
  type TimelineShot,
  type TimelineVoice,
} from './timeline.ts';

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

type Chosen = Pick<FinalSettings, 'shots' | 'voices' | 'music' | keyof SoundVolumes>;

/** 照标准音直接拍的，拍好的声音还没有放。他自己选了放别的不算。 */
const isHeldNative = (shot: TimelineShot, { voices }: Chosen) =>
  videoOf(shot)?.isNative === true &&
  shot.lines.length > 0 &&
  !playsVideo(shot.voice) &&
  voiceChoiceOf(voices, shot)?.use !== 'files';
const isUndubbed = ({ lines }: TimelineShot) => lines.some(({ speech }) => speech === null);

/** 没有台词的镜头，因为这个原因没有放视频自己的声音，主人也还没有选过放不放。 */
const isUnheard = (shot: TimelineShot, cuts: FinalSettings['shots'], why: Ambience) =>
  videoOf(shot)?.ambience === why && (shotCutOf(cuts, shot)?.ownSound ?? null) === null;

/** 像是有人在说话，所以没有放声音的那几个。主人一下就能都放出来。 */
export const isHeldBack = (shot: TimelineShot, { shots }: Chosen): boolean =>
  isUnheard(shot, shots, 'talking');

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
    test: (shot, { shots, ownSoundVolume, bedVolume }) =>
      !(shot.hasBed && bedVolume > 0) &&
      isQuiet(withOwnSound(shot, shotCutOf(shots, shot), ownSoundVolume)) &&
      !(['talking', 'checking', 'unknown'] as const).some((why) => isUnheard(shot, shots, why)),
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
      !(playsField(shot, shotCutOf(shots, shot)) && fieldSoundVolume > 0) &&
      !(shot.hasBed && bedVolume > 0),
    text: (count) => `${count} 个有台词的镜头只有人声，说话之外是安静的，可以补现场声`,
    isMinor: true,
    fill: '去补',
  },
  {
    test: (shot, { shots }) =>
      isUnheard(shot, shots, 'checking') || isUnheard(shot, shots, 'unknown'),
    text: (count) => `${count} 个没有台词的镜头还没有听过里面有没有人说话，先不放它的声音`,
    isMinor: true,
  },
  {
    test: (shot, { shots }) => unusedCutOf(shots, shot) !== undefined,
    text: (count) => `${count} 个镜头换了候选，原来裁的没有用上`,
    isMinor: true,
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

/** 一集还差什么。没有的不列。shots 是没有裁过的，已经照主人选的换过声音。 */
export const gapsOf = (shots: readonly TimelineShot[], settings: Chosen) =>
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
export const describeGaps = (shots: readonly TimelineShot[], settings: Chosen): string =>
  gapsOf(shots, settings)
    .map(({ text, shots: own }) => {
      const numbers = own.slice(0, NAMED).map(({ number }) => number);
      return `${text}（镜头 ${numbers.join('、')}${own.length > NAMED ? ' 等' : ''}）`;
    })
    .join('；');

const volume = (percent: number) => (percent > 0 ? `音量 ${percent}%` : '都不放');
const onOff = (is: boolean) => (is ? '打开' : '关闭');
/** 现在的设置，一项一句。用来说明冲突，和 agent 改了什么。shots 是没有裁过的。 */
export function describeFinal(
  cut: FinalSettings,
  { shots }: Pick<EpisodeTimeline, 'shots'>,
  musics: readonly Music[],
): { label: string; value: string }[] {
  const { captions, music, fadesIn, fadesOut, labeled } = cut;
  const seconds = (ms: number) => `${ms / 1000} 秒`;
  const cuts = shots.flatMap((shot) => {
    const own = shotCutOf(cut.shots, shot);
    if (!own || isPlainCut(own)) return [];
    const sound = own.ownSound === null ? '' : `，${own.ownSound ? '' : '不'}放视频自己的声音`;
    const choice = fieldChoiceOf(shot, own);
    const field = choice === undefined ? '' : `，${choice ? '' : '不'}放补的现场声`;
    return `镜头 ${shot.number} 裁掉开头 ${seconds(own.headMs)}、结尾 ${seconds(own.tailMs)}${sound}${field}`;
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
        ? `${musics.find((one) => one.id === music.musicId)?.name ?? '已经删掉的音乐'}，从 ${clock(music.fromMs)} 开始，音量 ${music.volume}%，说话时变小${onOff(music.ducks)}，结尾渐弱${onOff(music.fadesOut)}`
        : '没有',
    },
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

/** 例如 1:05。 */
function clock(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
