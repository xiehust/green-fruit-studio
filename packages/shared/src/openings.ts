import { z } from 'zod';
import type { ShotSize } from './shots.ts';
import type { AspectRatio } from './works.ts';

/*
 * 以前出的空景和开场图，见 ADR 0034。空景是一场戏里没有人的背景；开场图是一个镜头的第一帧。现在不再出新的（ADR 0037），留着的
 * 照样能看，选好的照样能从它开始拍。
 */

/** 空景有两面：从正面拍的背景，和正反打时另一头的背景。 */
export type PlateSide = 'front' | 'back';

/** 这两种图都是任务表里的图片任务，不属于造型和地点，所以和 ImageTarget 分开。 */
export type PictureTarget = 'plate' | 'opening';
export const PICTURE_TARGET_LABELS: Record<PictureTarget, string> = {
  plate: '空景',
  opening: '开场图',
};

/** 出开场图时，这个镜头是什么样。存在任务里，不再改。 */
export interface OpeningSnapshot {
  aspectRatio: AspectRatio;
  camera: {
    /** 机位和对着的地方，单位是米。 */
    at: [number, number, number];
    aim: [number, number, number];
    lens: number;
  };
  /** 画面里看得到的人，从左到右。里面还有站位、姿势和照着哪一版定稿画的，现在用不上。 */
  people: { characterId: string; name: string }[];
  plate: { mediaId: string; side: PlateSide };
}

// ---- 从选好的开场图开始拍，见 ADR 0035 ----

/** 选好开场图的镜头怎么拍。withPlate 为 null 是照景别自动。 */
const openingUse = { fromOpening: z.boolean(), withPlate: z.boolean().nullable() };
export const openingUseSchema = z.strictObject({
  ...openingUse,
  replaces: z.strictObject(openingUse),
});
export type OpeningUse = z.input<typeof openingUseSchema>['replaces'];

/** 中景和更远的带着空景，地方更稳。近的不带：带了镜头会自己往后拉，回到空景的样子，人还会不见。 */
const WITH_PLATE: readonly ShotSize[] = ['extreme_wide', 'wide', 'medium'];
/** 没有写景别的看机位：画面的短边拍得到这么多米，就算中景。 */
const MEDIUM_METERS = 1.3;
export function bringsPlate(size: ShotSize | null, { camera }: Pick<OpeningSnapshot, 'camera'>) {
  if (size) return WITH_PLATE.includes(size);
  const far = Math.hypot(...camera.at.map((value, axis) => value - (camera.aim[axis] ?? 0)));
  return (far * 20.25) / camera.lens >= MEDIUM_METERS;
}

/** 这一段会从哪张开场图开始拍。没有镜头选过开场图的，没有这一份。 */
export interface OpeningPreview {
  sceneId: string;
  shotId: string;
  jobId: string;
  /** 这个镜头出过的第几张。 */
  number: number;
  mediaId: string;
  /** 图里一共几个人，比 people 多的时候才有。 */
  peopleCount?: number;
  use: OpeningUse;
  /** 这一次真的从它开始。 */
  isUsed: boolean;
  /** 本来会从它开始，这一次写明了不用。 */
  isSkipped?: true;
  /** 想从它开始，却不能的原因。主人自己选了老办法的为空。 */
  why: string;
  /** isOwn：是这一场自己的空景，不是地点的定稿图。 */
  plate: { mediaId: string; isSent: boolean; isOwn: boolean };
}
