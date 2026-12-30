import { z } from 'zod';
import { seconds } from './shots.ts';
import { textSchema } from './text.ts';
import type { AspectRatio } from './works.ts';

/** 白模画出来多大。边长都是 32 的倍数，视频模型不用再缩放。 */
export const PREVIZ_SIZES: Record<AspectRatio, { width: number; height: number }> = {
  '16:9': { width: 1344, height: 768 },
  '9:16': { width: 768, height: 1344 },
};
/** 代码最多多少字。一段 15 秒的打斗大约两千字。 */
export const PREVIZ_CODE_MAX_LENGTH = 20_000;
/** 每一段留最近这么多版。主人看过的、正在用的，和他最近这么多句话各自最后的一版，另外留着。 */
export const PREVIZ_VERSIONS_KEPT = 12;
/** 一张拼图最多取几帧。 */
export const PREVIZ_FRAMES_MAX = 16;
/** 换个角度看：在场景外面，从哪一边。 */
export const PREVIZ_SIDES = ['front', 'right', 'back', 'left', 'top'] as const;

/** replaces 是看到的、现在用着的那一版，没有时为 null。对不上说明刚被别处换过。 */
export const newPrevizInputSchema = z.strictObject({
  requestId: z.uuid(),
  code: textSchema()
    .min(1, '还没有写代码')
    .max(PREVIZ_CODE_MAX_LENGTH, `代码最多 ${PREVIZ_CODE_MAX_LENGTH} 个字`),
  replaces: z.uuid().nullable(),
});
/** 换成以前的一版，或者去掉（null）。 */
export const previzChoiceSchema = z.strictObject({
  previzId: z.uuid().nullable(),
  replaces: z.uuid().nullable(),
});

/** 白模里的一个小人。 */
export interface PrevizPerson {
  name: string;
  /** 颜色的英文名字，写进提示词。 */
  color: string;
  /** 是作品里的哪个角色。路人之类认不出来的为 null。 */
  characterId: string | null;
}
/** 按秒动作：从第几毫秒到第几毫秒发生什么。 */
export interface PrevizBeat {
  startMs: number;
  endMs: number;
  text: string;
}
/** 照着哪个镜头做的，从这一段的开头算起。 */
export interface PrevizShot {
  id: string;
  startMs: number;
  endMs: number;
  /** 这个镜头怎样拍的，写进提示词。以前做的没有。 */
  views?: PrevizViews;
}
/** 镜头开头和结尾：离地多高（米），从哪一边（度），画面从上到下装得下多少米；中间跟着走了几米。 */
export interface PrevizViews {
  start: { height: number; angle: number; span: number };
  end: { height: number; angle: number; span: number };
  travel: number;
}

export interface PrevizVersion {
  id: string;
  /** 这一段的第几版。 */
  number: number;
  createdAt: string;
  durationMs: number;
}
export interface Previz extends PrevizVersion {
  code: string;
  shots: PrevizShot[];
  people: PrevizPerson[];
  beats: PrevizBeat[];
  /** 算好的每一帧，网页照着它画。 */
  trackId: string;
  /** 画好的视频。后台还没有做好时为 null。 */
  videoId: string | null;
  /** 视频没有做成的原因。 */
  problem: string;
}

/** 一个生成段的白模。 */
export interface SegmentPreviz {
  segmentId: string;
  aspectRatio: AspectRatio;
  /** 现在这一段的镜头，和白模比着看。 */
  shots: (PrevizShot & { number: number })[];
  /** 现在用着的，没有时为 null。 */
  current: Previz | null;
  /** 留着的每一版，新的在前。 */
  versions: PrevizVersion[];
  /** 做好之后这一段又改过时长或分法，和现在对不上的说明。对得上时为空。 */
  mismatch: string;
}
/** 存好一版之后。 */
export interface SavedPreviz extends SegmentPreviz {
  /** 看得出来的毛病，例如谁不在画面里。 */
  notes: string[];
}

/** 一段首尾相接的镜头，和拼提示词时排的一样。 */
export function toPrevizShots(shots: readonly { id: string; durationMs: number }[]): PrevizShot[] {
  let end = 0;
  return shots.map(({ id, durationMs }) => {
    const startMs = end;
    end += durationMs;
    return { id, startMs, endMs: end };
  });
}

/** 白模照着做的镜头和现在的不一样时，说明哪里不一样。一样时为空。 */
export function describeMismatch(made: readonly PrevizShot[], now: readonly PrevizShot[]): string {
  const lengthOf = (shots: readonly PrevizShot[]) => shots.at(-1)?.endMs ?? 0;
  const same =
    made.length === now.length &&
    made.every(
      ({ id, startMs, endMs }, index) =>
        id === now[index]?.id && startMs === now[index]?.startMs && endMs === now[index]?.endMs,
    );
  if (same) return '';
  if (made.map(({ id }) => id).join() !== now.map(({ id }) => id).join()) {
    return '做好白模之后，这一段的镜头变过';
  }
  return lengthOf(made) === lengthOf(now)
    ? '做好白模之后，这一段切镜的时间变过'
    : `白模是 ${seconds(lengthOf(made))} 秒，这一段现在是 ${seconds(lengthOf(now))} 秒`;
}
