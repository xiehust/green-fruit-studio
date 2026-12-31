import type { Clip } from './clips.ts';
import {
  type BedPass,
  type LevelPoint,
  playsVideo,
  type TimelineShot,
  type TimeSpan,
} from './timeline.ts';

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
  /** 放多响，0 到 1。照原来那么响时不写。 */
  level?: number;
  /** 音量一直在变的，照这条折线，时间从整集的开头算起。这时不看 level，两头的渐变也写在里面。 */
  levels?: LevelPoint[];
  /** 叠在配音下面的：补的现场声，或者地点的环境声。配音和视频自己的声音不写。 */
  layer?: 'field' | 'bed';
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
export function cuesOf(
  shots: readonly TimelineShot[],
  clips: readonly Clip[],
  bedPasses: readonly BedPass[] = [],
): Cue[] {
  const shotOf = new Map(shots.map((shot) => [shot.shotId, shot]));
  const spoken = clips.flatMap(({ key, picture, startMs, endMs, shotIds }): Cue[] => {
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
    if (picture.kind !== 'video') return spokenIn(own);
    const groups = groupBySound(own);
    return groups.flatMap((group): Cue[] => {
      const [first, last] = [group[0]?.picture, group.at(-1)?.picture];
      if (first?.kind !== 'video' || last?.kind !== 'video' || !first.soundId) {
        return spokenIn(group);
      }
      // 视频里已经是这些话的，不再念一遍。只是要它的环境声的，配音照样放。
      const heard = group.filter(({ voice }) => playsVideo(voice));
      const isWhole = groups.length === 1;
      const starts = group[0]?.startMs ?? startMs;
      const ends = isWhole ? endMs : (group.at(-1)?.endMs ?? endMs);
      const lengthMs = last.toMs - first.fromMs;
      const { soundLevel: level } = first;
      const name = isWhole ? key : `${key}:${group[0]?.shotId}`;
      return [
        {
          key: `${name}:${first.soundId}${level === undefined ? '' : `:${level}`}`,
          mediaId: first.soundId,
          startMs: starts,
          endMs: Math.min(ends, starts + lengthMs),
          offsetMs: first.fromMs,
          lengthMs,
          isCut: true,
          ...(level === undefined ? {} : { level }),
          shotIds: isWhole ? shotIds : group.map(({ shotId }) => shotId),
          lineIds: heard.flatMap(({ lines }) => lines.map(({ lineId }) => lineId)),
          instead: spokenIn(heard),
        },
        ...spokenIn(group.filter(({ voice }) => !playsVideo(voice))),
      ];
    });
  });
  const fields = clips.flatMap(({ shotIds }) =>
    fieldCuesOf(shotIds.flatMap((id) => shotOf.get(id) ?? [])),
  );
  return [...spoken, ...fields, ...bedPasses.map(toBedCue)];
}

/** 补的现场声和画面用同一截。接着放同一个视频的几个镜头，声音也连着。 */
function fieldCuesOf(shots: readonly TimelineShot[]): Cue[] {
  const fieldOf = ({ picture }: TimelineShot) =>
    picture.kind === 'video' && picture.fieldId ? `${picture.fieldId}:${picture.fieldLevel}` : '';
  return groupBy(shots, fieldOf).flatMap((group): Cue[] => {
    const [first, last] = [group[0], group.at(-1)];
    if (first?.picture.kind !== 'video' || last?.picture.kind !== 'video') return [];
    const { fieldId, fieldLevel = 1, fromMs } = first.picture;
    if (!fieldId) return [];
    const lengthMs = last.picture.toMs - fromMs;
    return [
      {
        key: `field:${first.shotId}:${fieldId}:${fromMs}:${lengthMs}:${fieldLevel}`,
        mediaId: fieldId,
        startMs: first.startMs,
        endMs: Math.min(last.endMs, first.startMs + lengthMs),
        ...{ offsetMs: fromMs, lengthMs, isCut: true, level: fieldLevel, layer: 'field' },
        shotIds: group.map(({ shotId }) => shotId),
        ...{ lineIds: [], instead: [] },
      },
    ];
  });
}

const toBedCue = ({ mediaId, startMs, endMs, levels, shotIds }: BedPass): Cue => ({
  key: `bed:${mediaId}:${startMs}:${endMs}:${Math.max(...levels.map(({ level }) => level))}`,
  ...{ mediaId, startMs, endMs, offsetMs: 0, lengthMs: endMs - startMs, isCut: true },
  ...{ levels, layer: 'bed', shotIds, lineIds: [], instead: [] },
});

/** 接着放的几个镜头，有的可能关掉了视频自己的声音。放得一样的连成一段，不一样的分开。 */
function groupBySound(shots: readonly TimelineShot[]): TimelineShot[][] {
  return groupBy(shots, ({ picture }) =>
    picture.kind === 'video' ? `${picture.soundId}:${picture.soundLevel}` : '',
  );
}

function groupBy(
  shots: readonly TimelineShot[],
  soundOf: (shot: TimelineShot) => string,
): TimelineShot[][] {
  const groups: TimelineShot[][] = [];
  for (const shot of shots) {
    const last = groups.at(-1);
    if (last?.[0] && soundOf(last[0]) === soundOf(shot)) last.push(shot);
    else groups.push([shot]);
  }
  return groups;
}
