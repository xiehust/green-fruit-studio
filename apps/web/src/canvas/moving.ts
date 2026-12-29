import type { Question } from '../ui/Dialog.tsx';

interface MovingShot {
  id: string;
  number: number;
  segmentId: string;
}

/** 移动之后会怎样。blocked 是不能移动的原因，together 是挡住它的那一段里的镜头，按编号。 */
export type MovePlan =
  | { kind: 'move'; after: string | null; question: Question; done: string }
  | { kind: 'blocked'; reason: string; together: MovingShot[] };

/**
 * 把一场里的一个镜头移到第 to 个位置，先说清楚会影响什么。没有动就返回 null。
 * 合成一段的镜头必须挨着，隔开之后就不能生成，所以不让移。
 */
export function planMove(shots: readonly MovingShot[], id: string, to: number): MovePlan | null {
  const from = shots.findIndex((shot) => shot.id === id);
  const shot = shots[from];
  if (!shot || to === from || to < 0 || to >= shots.length) return null;
  const rest = shots.filter((one) => one !== shot);
  const next = [...rest.slice(0, to), shot, ...rest.slice(to)];

  const broken = [...Map.groupBy(next, ({ segmentId }) => segmentId)].find(([segmentId, own]) => {
    const start = next.findIndex((one) => one.segmentId === segmentId);
    return own.some((one, index) => next[start + index] !== one);
  });
  if (broken) {
    const together = broken[1].toSorted((a, b) => a.number - b.number);
    const numbers = together.map(({ number }) => number).join('、');
    return {
      kind: 'blocked',
      reason: `没有移动。镜头 ${numbers} 合成了一段，必须挨着。可以移到这一段的前面或后面，或者先拆开`,
      together,
    };
  }

  const before = rest[to - 1];
  const place = before ? `镜头 ${before.number} 后面` : '这一场的最前面';
  const isInside = shots.some((one) => one !== shot && one.segmentId === shot.segmentId);
  return {
    kind: 'move',
    after: before?.id ?? null,
    question: {
      title: `把镜头 ${shot.number} 移到${place}？`,
      body: isInside
        ? '它和旁边的镜头合成了一段，段里的先后变了，已有的视频会标为“可能过期”。不会自动重做，也不花钱。'
        : '整集会按新的先后播放。镜头的编号、配音和视频都不变，不会重做，也不花钱。',
      confirm: '移动',
    },
    done: `镜头 ${shot.number} 已经移到${place}`,
  };
}

/**
 * 用键盘往前或往后挪一格，该移到第几个位置。旁边是合成的一段时，一次跳过整段，不会卡在它中间。
 * 那一边没有地方可去时，返回紧挨着的位置，由 planMove 说明为什么。
 */
export function stepOver(shots: readonly MovingShot[], id: string, by: 1 | -1): number {
  const from = shots.findIndex((shot) => shot.id === id);
  for (let to = from + by; to >= 0 && to < shots.length; to += by) {
    if (planMove(shots, id, to)?.kind === 'move') return to;
  }
  return from + by;
}
