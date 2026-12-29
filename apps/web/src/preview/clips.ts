import type { TimelinePicture, TimelineShot, TimeSpan } from '@green-fruit/shared';

/** 不用换画面、一口气放完的一截。同一个视频里前后相连的几个镜头是一截，其余的一个镜头一截。 */
export interface Clip extends TimeSpan {
  /** 内容没变时相同，更新清单之后，正在放的那一截不用重新下载。 */
  key: string;
  picture: TimelinePicture;
  /** 第一个镜头。没有视频时，画面上写它的景别和动作。 */
  first: TimelineShot;
  shotIds: string[];
}

export function clipsOf(shots: readonly TimelineShot[]): Clip[] {
  const clips: Clip[] = [];
  for (const shot of shots) {
    const last = clips.at(-1);
    const joined = last && join(last, shot.picture);
    if (joined) {
      last.picture = joined;
      last.endMs = shot.endMs;
      last.shotIds.push(shot.shotId);
      last.key = keyOf(last.first, last.picture);
      continue;
    }
    clips.push({
      key: keyOf(shot, shot.picture),
      picture: shot.picture,
      startMs: shot.startMs,
      endMs: shot.endMs,
      first: shot,
      shotIds: [shot.shotId],
    });
  }
  return clips;
}

/** 接着放就是下一个镜头时，返回合起来的画面。前一截放完了还要停在最后一帧的，不能接着放。 */
function join({ picture, startMs, endMs }: Clip, next: TimelinePicture): TimelinePicture | null {
  if (picture.kind !== 'video' || next.kind !== 'video') return null;
  const isNext = next.mediaId === picture.mediaId && next.fromMs === picture.toMs;
  const isFull = picture.toMs - picture.fromMs === endMs - startMs;
  return isNext && isFull ? { ...picture, toMs: next.toMs } : null;
}

function keyOf({ shotId, action, size }: TimelineShot, picture: TimelinePicture): string {
  switch (picture.kind) {
    case 'video':
      return `${shotId}:${picture.mediaId}:${picture.fromMs}:${picture.toMs}`;
    case 'still':
      return `${shotId}:${picture.imageId}:${size}:${action}`;
    case 'blank':
      return `${shotId}:${size}:${action}`;
  }
}
