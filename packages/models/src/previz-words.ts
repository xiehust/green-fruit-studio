import type { PrevizViews } from '@green-fruit/shared';

/*
 * 白模的镜头写成话。参考视频里切了镜、推近了，模型有时不照做，提示词里再说一遍就稳得多；说的又和画面是同一份数，不会打架。
 */

/** 从上到下装得下多少米，就是什么景别。人高 1.7 米左右。 */
const SIZES = [
  [6, 'an extreme wide shot', '大远景'],
  [2.6, 'a full shot', '全景'],
  [1.5, 'a medium shot', '中景'],
  [0.9, 'a medium close-up', '近景'],
  [0, 'a close-up', '特写'],
] as const;
const sizeOf = (span: number) => SIZES.find(([least]) => span >= least) ?? SIZES[4];
const LOW = 0.75;
const HIGH = 2.4;
const apart = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;

interface Words {
  /** 景别和高低，例如“low-angle a full shot”。 */
  framing: string;
  /** 这个镜头里怎样动。没有动时写明不动。 */
  move: string;
  /** 和上一个镜头比，从哪边拍变了多少。第一个镜头没有。 */
  jump: string;
}

export function viewsInEnglish(views: PrevizViews, before?: PrevizViews): Words {
  const { start, end, travel } = views;
  const [, size] = sizeOf(start.span);
  const level =
    start.height < LOW ? ' from a low angle' : start.height > HIGH ? ' from a high angle' : '';
  const turn = apart(start.angle, end.angle);
  const zoom = end.span / Math.max(0.1, start.span);
  const isSameSize = sizeOf(start.span) === sizeOf(end.span);
  const moves = [
    travel > 1 && 'tracks along with the action',
    Math.abs(turn) > 12 &&
      `arcs about ${Math.abs(Math.round(turn / 5) * 5)} degrees to the ${turn > 0 ? 'right' : 'left'} around the subjects`,
    zoom < 0.82 && (isSameSize ? 'pushes in a little' : `pushes in to ${sizeOf(end.span)[1]}`),
    zoom > 1.22 && (isSameSize ? 'pulls back a little' : `pulls back to ${sizeOf(end.span)[1]}`),
    end.height - start.height > 0.5 && 'rises',
    start.height - end.height > 0.5 && 'sinks lower',
  ].filter((one) => one !== false);
  const shift = before ? Math.abs(apart(before.end.angle, start.angle)) : 0;
  return {
    framing: `${size}${level}`,
    move: moves.length > 0 ? `The camera ${moves.join(', ')}` : 'The camera holds its position',
    jump:
      shift > 40
        ? `a clearly different camera angle, about ${Math.round(shift / 10) * 10} degrees around the subjects`
        : 'a clearly different framing',
  };
}

export function viewsInChinese(views: PrevizViews, before?: PrevizViews): Words {
  const { start, end, travel } = views;
  const level = start.height < LOW ? '，低机位' : start.height > HIGH ? '，高机位俯拍' : '';
  const turn = apart(start.angle, end.angle);
  const zoom = end.span / Math.max(0.1, start.span);
  const isSameSize = sizeOf(start.span) === sizeOf(end.span);
  const moves = [
    travel > 1 && '跟着动作移动',
    Math.abs(turn) > 12 &&
      `向${turn > 0 ? '右' : '左'}环绕约 ${Math.abs(Math.round(turn / 5) * 5)} 度`,
    zoom < 0.82 && (isSameSize ? '稍微推近' : `推近到${sizeOf(end.span)[2]}`),
    zoom > 1.22 && (isSameSize ? '稍微拉远' : `拉远到${sizeOf(end.span)[2]}`),
    end.height - start.height > 0.5 && '升高',
    start.height - end.height > 0.5 && '降低',
  ].filter((one) => one !== false);
  const shift = before ? Math.abs(apart(before.end.angle, start.angle)) : 0;
  return {
    framing: `${sizeOf(start.span)[2]}${level}`,
    move: moves.length > 0 ? `摄影机${moves.join('，')}` : '摄影机不动',
    jump:
      shift > 40
        ? `换到明显不同的角度，绕过去约 ${Math.round(shift / 10) * 10} 度`
        : '换成明显不同的景别',
  };
}
