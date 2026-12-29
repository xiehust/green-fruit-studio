import type { NeighborSegment, RegroupInput } from '@green-fruit/shared';

/** “和谁一起生成”这一块的编号，从别处可以直接移过来。 */
export const SEGMENT_BOX = 'segment';

/** 合成一段。segments 是同一场里挨着的几段，按先后。 */
export const mergeInput = (segments: readonly NeighborSegment[]): RegroupInput => ({
  segments: segments.map(({ id }) => id),
  groups: [segments.flatMap(({ shots }) => shots.map(({ id }) => id))],
});

/** 拆开，每个镜头一段。 */
export const splitInput = ({ id, shots }: NeighborSegment): RegroupInput => ({
  segments: [id],
  groups: shots.map((shot) => [shot.id]),
});
