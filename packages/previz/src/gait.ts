import { clamp, mix, smooth } from './math.ts';
import { armByAngles, BODY, foot, type Partly } from './pose.ts';

export type Gait = 'walk' | 'run' | 'sneak';

/** 一步从落地到离地占一个来回的多少，脚抬多高，身子往前弯多少，胳膊摆多大，胳膊肘弯多少，压低多少。 */
const STYLES: Record<
  Gait,
  { stance: number; lift: number; lean: number; swing: number; elbow: number; down: number }
> = {
  walk: { stance: 0.62, lift: 0.1, lean: 3, swing: 26, elbow: 18, down: 0.02 },
  run: { stance: 0.36, lift: 0.34, lean: 14, swing: 48, elbow: 88, down: 0.05 },
  sneak: { stance: 0.66, lift: 0.16, lean: 28, swing: 14, elbow: 60, down: 0.22 },
};
/** 走得越快，一个来回（左右各一步）越长。 */
const strideOf = (gait: Gait, speed: number) =>
  gait === 'run' ? clamp(1.1 + 0.36 * speed, 1.4, 4.5) : clamp(0.75 + 0.42 * speed, 0.7, 2);

/**
 * 走了 distance 米之后的样子。脚踩在地上的时候正好往后退这么多，所以不会打滑。along 是往哪边走，写成“前、右”，倒着走
 * 和横着走时不一样。
 */
export function stepping(
  gait: Gait,
  distance: number,
  speed: number,
  along: readonly [number, number],
): Partly {
  const { stance, lift, lean, swing, elbow, down } = STYLES[gait];
  const stride = strideOf(gait, speed);
  const reach = Math.min(0.46, (stance * stride) / 2);
  const cycle = distance / stride;
  const legAt = (offset: number, side: number) => {
    const phase = (((cycle + offset) % 1) + 1) % 1;
    const isDown = phase < stance;
    const part = isDown ? phase / stance : (phase - stance) / (1 - stance);
    const forward = isDown ? mix(reach, -reach, part) : mix(-reach, reach, smooth(part));
    const up = isDown ? 0 : lift * Math.sin(Math.PI * part ** 0.75);
    // 离地前脚跟先抬起来，落地前脚尖先翘起来。
    const heel = isDown ? smooth((part - 0.7) / 0.3) : 1 - smooth(part / 0.7);
    const toe = -42 * heel + (isDown ? 0 : 14 * smooth((part - 0.7) / 0.3));
    const x = forward * along[0];
    const z = side * 0.09 + forward * along[1];
    return foot([x, BODY.ankle + up + 0.07 * heel, z], { knee: [x + 1.2, 0.6, z], toe });
  };
  const turn = 2 * Math.PI * cycle;
  // 跑的时候两脚都离地那一下最高，走的时候一只脚立着那一下最高。
  const top = gait === 'run' ? stance / 2 + 0.25 : stance / 2;
  const bob = Math.cos(4 * Math.PI * (cycle - top)) * (gait === 'run' ? 0.045 : 0.018);
  const sway = Math.cos(turn) * swing * along[0];
  return {
    hips: [0, BODY.standing - down + bob, 0, 0, 0, -Math.cos(turn) * 6 * along[0]],
    torso: [lean * Math.max(0.2, along[0]), 0, Math.cos(turn) * 9 * along[0]],
    leftLeg: legAt(0, -1),
    rightLeg: legAt(0.5, 1),
    leftArm: armByAngles(-1, { raise: 6 - sway, out: 8, bend: elbow, twist: 25 }),
    rightArm: armByAngles(1, { raise: 6 + sway, out: 8, bend: elbow, twist: 25 }),
  };
}
