import { decodeTrack, NUMBERS, type ShotSpan, type Track } from '../src/index.ts';
import { makePreviz } from '../src/node.ts';

export const ASPECT = 1344 / 768;
/** 几个镜头各多少秒。 */
export const shotsOf = (...lengths: number[]): ShotSpan[] => {
  let end = 0;
  return lengths.map((length, index) => {
    const start = end;
    end += length;
    return { number: index + 1, start, end };
  });
};
export async function make(code: string, ...lengths: number[]) {
  const made = await makePreviz(code, { shots: shotsOf(...lengths), aspect: ASPECT });
  return { ...made, bytes: made.track, track: decodeTrack(made.track) };
}
/** 某一帧，会动的部件里第几个在哪里。第 0 个是第一个人的头。 */
export function placeOf({ parts, motion }: Track, seconds: number, part: number) {
  const moving = parts.filter(({ fixed }) => !fixed).length;
  const start = (Math.round(seconds * 24) * moving + part) * NUMBERS;
  const [x = 0, y = 0, z = 0] = motion.subarray(start, start + 3);
  return { x, y, z };
}
/** 每个人有多少个部件。 */
export const BODY_PARTS = 18;
export const HEAD = 0;
export const CHEST = 3;
/** 左脚腕那一截和右脚腕那一截。 */
export const LEFT_FOOT = 8;
