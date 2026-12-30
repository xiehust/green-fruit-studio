import { type Orbit, SIDES } from '@green-fruit/previz';

/** 从哪里看：镜头里，或者在外面从哪一边。 */
export const VIEWPOINTS = {
  camera: { label: '镜头里看到的', orbit: null },
  front: { label: '从正面看', orbit: SIDES.front },
  right: { label: '从右边看', orbit: SIDES.right },
  back: { label: '从背后看', orbit: SIDES.back },
  left: { label: '从左边看', orbit: SIDES.left },
  top: { label: '从上面看', orbit: SIDES.top },
} as const satisfies Record<string, { label: string; orbit: Orbit | null }>;
export type Viewpoint = keyof typeof VIEWPOINTS;
