import type { Clip } from './clips.ts';
import { playsVideo, type TimelineShot, type TimeSpan } from './timeline.ts';

/** 从中间切开的声音，两头用这么久渐入渐出。 */
export const CUE_FADE_MS = 5;

/** 要放的一段声音：一句配音，或者一截视频自己的声音。 */
export interface Cue extends TimeSpan {
  /** 内容没变时相同，同一段不会排两次。 */
  key: string;
  mediaId: string;
  /** 从文件的哪里开始放，放多久。lengthMs 为 null 时放到文件结尾。 */
  offsetMs: number;
  lengthMs: number | null;
  /** 从整段里切出来的，开头和结尾不是静音，要渐入渐出，不然会“咔”一声。 */
  isCut: boolean;
  shotIds: string[];
  /** 里面有哪几句台词。没有读到时，它们就没有声音。 */
  lineIds: string[];
  /** 视频自己的声音没有读到时，改放这几句配音。 */
  instead: Cue[];
}

/**
 * 一集里全部要放的声音，按先后。放视频自己的声音的那一截，配音不另外放。clips 是同一份清单合好的画面：
 * 接着放的几个镜头，声音也是连着的一段，换镜头时不会断。
 */
export function cuesOf(shots: readonly TimelineShot[], clips: readonly Clip[]): Cue[] {
  const shotOf = new Map(shots.map((shot) => [shot.shotId, shot]));
  return clips.flatMap(({ key, picture, startMs, endMs, shotIds }): Cue[] => {
    const own = shotIds.flatMap((id) => shotOf.get(id) ?? []);
    const spokenIn = (from: readonly TimelineShot[]) =>
      from.flatMap(({ shotId, lines }) =>
        lines.flatMap(({ lineId, speech, startMs: starts, endMs: ends }): Cue[] =>
          speech
            ? [
                {
                  key: lineId,
                  mediaId: speech.mediaId,
                  startMs: starts,
                  endMs: ends,
                  offsetMs: 0,
                  lengthMs: null,
                  isCut: false,
                  shotIds: [shotId],
                  lineIds: [lineId],
                  instead: [],
                },
              ]
            : [],
        ),
      );
    if (picture.kind !== 'video' || !picture.soundId) return spokenIn(own);
    // 视频里已经是这些话的，不再念一遍。只是要它的环境声的，配音照样放。
    const heard = own.filter(({ voice }) => playsVideo(voice));
    const lengthMs = picture.toMs - picture.fromMs;
    return [
      {
        key: `${key}:${picture.soundId}`,
        mediaId: picture.soundId,
        startMs,
        endMs: Math.min(endMs, startMs + lengthMs),
        offsetMs: picture.fromMs,
        lengthMs,
        isCut: true,
        shotIds,
        lineIds: heard.flatMap(({ lines }) => lines.map(({ lineId }) => lineId)),
        instead: spokenIn(heard),
      },
      ...spokenIn(own.filter(({ voice }) => !playsVideo(voice))),
    ];
  });
}
