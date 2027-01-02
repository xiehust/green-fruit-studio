import {
  playsVideo,
  SHOT_SIZE_LABELS,
  type TimelinePicture,
  type TimelineShot,
  type TimelineState,
  type TimelineVoice,
} from '@green-fruit/shared';
import type { Tone } from '../ui/Badge.tsx';

export const PREVIEW_NOTE = '还没有视频的镜头，用地点图和文字代替，不花钱';

export const STATE_TONES: Record<TimelineState, Tone | undefined> = {
  selected: 'ok',
  todo: 'warn',
  busy: 'run',
  none: undefined,
};

/** 现在放到哪里，例如 1:05。 */
export function clock(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export const shotName = ({ number, size }: Pick<TimelineShot, 'number' | 'size'>) =>
  `镜头 ${number}${size ? ` · ${SHOT_SIZE_LABELS[size]}` : ''}`;

/** 眼前的画面和声音用的是什么。 */
/** isReplaced：视频自己的声音没有读到，放的是配音。hasSong：这一集的主声是歌。 */
export function describeSource(
  { picture, lines, voice, hasExtraSound }: TimelineShot,
  {
    isReplaced = false,
    hasSong = false,
    isMv = false,
  }: { isReplaced?: boolean; hasSong?: boolean; isMv?: boolean } = {},
): {
  text: string;
  tone: Tone | undefined;
}[] {
  // MV 整支都是那首歌，不用每个镜头都说声音从哪里来。
  if (isMv) return [describePicture(picture), ...expiredNote(picture)];
  const isNative = picture.kind === 'video' && picture.isNative === true;
  // 拍的时候就照标准音说的，放着它时和配音没有关系。
  // 唱的声音在歌里，不用配音。
  const said = lines.filter(({ sung }) => !sung);
  const spoken =
    isNative && playsVideo(voice) && !isReplaced ? [] : said.flatMap(({ speech }) => speech ?? []);
  const isSilent = !playsVideo(voice) || isReplaced;
  return [
    describePicture(picture),
    ...expiredNote(picture),
    ...(lines.length === 0 && picture.kind === 'video'
      ? hasSong && !picture.soundId
        ? [{ text: '放的是歌', tone: undefined }]
        : describeAmbience(picture)
      : []),
    ...(said.length > 0 ? (isReplaced ? REPLACED : (VOICES[voice] ?? [])) : []),
    ...(said.length < lines.length ? [{ text: '台词是唱的，声音在歌里', tone: undefined }] : []),
    ...(hasExtraSound && !isReplaced
      ? [{ text: '视频里还有别的声音', tone: 'warn' as const }]
      : []),
    ...(picture.kind === 'video' && picture.revoiced?.isPartial
      ? [{ text: '还有人没有照标准音说', tone: 'warn' as const }]
      : []),
    ...(isSilent && isNative && spoken.length > 0
      ? [{ text: '放的是以前的配音，和嘴形对不上', tone: 'warn' as const }]
      : []),
    ...(isSilent && spoken.length < said.length
      ? [
          {
            text: isNative
              ? '照标准音拍的声音还没有放'
              : spoken.length === 0
                ? '还没有配音，先静音'
                : '有台词还没有配音',
            tone: undefined,
          },
        ]
      : []),
    ...(spoken.some((one) => one.simulated) ? [{ text: '模拟的配音', tone: undefined }] : []),
    ...(spoken.some(({ expired }) => expired)
      ? [{ text: '配音可能过期', tone: 'warn' as const }]
      : []),
  ];
}

const expiredNote = (picture: TimelinePicture) =>
  picture.kind === 'video' && picture.expired
    ? [{ text: '视频可能过期', tone: 'warn' as const }]
    : [];

/** 没有台词的镜头，视频自己的声音放没放。 */
function describeAmbience({
  simulated,
  soundId,
  ambience,
}: Extract<TimelinePicture, { kind: 'video' }>): { text: string; tone: Tone | undefined }[] {
  if (simulated) return [];
  if (soundId) return [{ text: '放着视频自己的声音', tone: 'ok' }];
  if (ambience === 'talking') {
    return [{ text: '视频里像是有人在说话，没有放它的声音', tone: 'warn' }];
  }
  return [{ text: ambience === 'checking' ? '正在听视频里的声音' : '没有声音', tone: undefined }];
}

/** 有台词的镜头，声音用的是哪里的。 */
const VOICES: Partial<Record<TimelineVoice, { text: string; tone: Tone | undefined }[]>> = {
  video: [{ text: '声音用视频里的配音', tone: 'ok' }],
  respoken: [{ text: '声音用视频里的，它照着配音重新说了一遍', tone: 'ok' }],
  chosen: [{ text: '声音用视频自己的', tone: 'ok' }],
  revoiced: [{ text: '台词照角色的标准音说', tone: 'ok' }],
  checking: [{ text: '正在核对口型', tone: undefined }],
  unmatched: [{ text: '视频里不是这段配音，口型可能对不上', tone: 'warn' }],
  partial: [{ text: '视频里有话没说完，放的是配音，口型可能对不上', tone: 'warn' }],
  unknown: [{ text: '没有核对成口型', tone: 'warn' }],
  changed: [{ text: '配音和生成时不一样，口型可能对不上', tone: 'warn' }],
  recut: [{ text: '镜头改长了，视频里的话接不上，放的是配音', tone: 'warn' }],
};

const REPLACED = [{ text: '视频的声音没有读到，放的是配音', tone: 'warn' as const }];

/** 模拟的都要写明，画面角上的标记在窄条里太小，看不清。 */
const simulated = (made: { simulated: boolean }) => (made.simulated ? '（模拟）' : '');

function describePicture(picture: TimelinePicture): { text: string; tone: Tone | undefined } {
  switch (picture.kind) {
    case 'video':
      return picture.selected
        ? { text: `选用的视频${simulated(picture)}`, tone: 'ok' }
        : { text: `最新的视频，还没选用${simulated(picture)}`, tone: 'warn' };
    case 'still':
      return { text: `还没有视频，先用“${picture.location}”的定稿图`, tone: undefined };
    case 'blank':
      return { text: '还没有视频，地点也没有定稿', tone: undefined };
  }
}
