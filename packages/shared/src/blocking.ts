/**
 * 开场站位的图和文字互相换算。存下来的只有文字（会写进提示词），图由文字读出来。
 * 只认 writeBlocking 自己写出来的格式；主人自己写的话不去猜，读不出来就返回 null。
 */

/** 从左到右的五处。 */
export const BLOCKING_PLACES = ['最左边', '左侧', '中间', '右侧', '最右边'] as const;
export const BLOCKING_FACINGS = ['朝左', '朝右', '面向镜头', '背对镜头'] as const;
export type BlockingFacing = (typeof BLOCKING_FACINGS)[number];
export const BLOCKING_DEPTHS = ['靠前', '靠后'] as const;

export interface BlockingSpot {
  name: string;
  /** 在 BLOCKING_PLACES 里的第几处，从画面左边数。 */
  place: number;
  /** 靠后的离镜头远一些。 */
  isBack: boolean;
  facing: BlockingFacing;
}

const STEPS = ['', '一步', '两步', '三步', '四步'];

/** 例如“阿栀在左侧，朝右；陆沉在右侧靠后，朝左。阿栀和陆沉相隔两步。” */
export function writeBlocking(spots: readonly BlockingSpot[]): string {
  if (spots.length === 0) return '';
  const ordered = fromLeft(spots);
  const people = ordered
    .map(
      ({ name, place, isBack, facing }) =>
        `${name}在${BLOCKING_PLACES[place]}${isBack ? '靠后' : ''}，${facing}`,
    )
    .join('；');
  const gaps = ordered.slice(1).flatMap((spot, index) => {
    const before = ordered[index] as BlockingSpot;
    const steps = STEPS[spot.place - before.place];
    return steps ? [`${before.name}和${spot.name}相隔${steps}`] : [];
  });
  return `${people}。${gaps.length > 0 ? `${gaps.join('，')}。` : ''}`;
}

/** 站在同一处的，按给的先后。 */
const fromLeft = (spots: readonly BlockingSpot[]) => [...spots].sort((a, b) => a.place - b.place);

/**
 * 从文字读出站位。names 是可能提到的人（作品里的全部角色），文字里写了谁就读出谁：出场的人后来增减过，
 * 已经摆好的仍然读得出来。读出来再写一遍要和原文一字不差，所以图上看到的一定就是文字说的。
 */
export function readBlocking(text: string, names: readonly string[]): BlockingSpot[] | null {
  const people = text.slice(0, Math.max(0, text.indexOf('。'))).split('；');
  const spots = people.map((part): BlockingSpot | null => {
    const comma = part.lastIndexOf('，');
    const facing = BLOCKING_FACINGS.find((one) => one === part.slice(comma + 1));
    const before = part.slice(0, comma);
    const isBack = before.endsWith('靠后');
    const where = isBack ? before.slice(0, -2) : before;
    const name = names.find((one) => BLOCKING_PLACES.some((place) => where === `${one}在${place}`));
    if (!facing || name === undefined) return null;
    const place = BLOCKING_PLACES.findIndex((one) => where === `${name}在${one}`);
    return { name, place, isBack, facing };
  });
  if (spots.some((spot) => spot === null)) return null;
  const read = spots as BlockingSpot[];
  if (new Set(read.map(({ name }) => name)).size !== read.length) return null;
  return writeBlocking(read) === text ? read : null;
}

/** 按现在出场的人摆：已经摆好的不动，后来加的站到最空的一处，朝里看；不出场了的去掉。 */
export function fillBlocking(
  spots: readonly BlockingSpot[],
  names: readonly string[],
): BlockingSpot[] {
  const placed = spots.filter(({ name }) => names.includes(name));
  if (placed.length === 0) return defaultBlocking(names);
  for (const name of names) {
    if (placed.some((spot) => spot.name === name)) continue;
    const crowd = (place: number) => placed.filter((spot) => spot.place === place).length;
    const [place = 0] = BLOCKING_PLACES.map((_, index) => index).sort(
      (a, b) => crowd(a) - crowd(b) || Math.abs(a - MIDDLE) - Math.abs(b - MIDDLE) || a - b,
    );
    placed.push({ name, place, isBack: false, facing: facingFrom(place) });
  }
  return names.flatMap((name) => placed.find((spot) => spot.name === name) ?? []);
}

const MIDDLE = (BLOCKING_PLACES.length - 1) / 2;
/** 两边的人朝里看。 */
const facingFrom = (place: number): BlockingFacing =>
  place < MIDDLE ? '朝右' : place > MIDDLE ? '朝左' : '面向镜头';

/** 还没有写站位时，图上先这样摆：均匀分开，两边的人朝里看。 */
export function defaultBlocking(names: readonly string[]): BlockingSpot[] {
  return names.map((name, index) => {
    const place =
      names.length === 1
        ? MIDDLE
        : names.length === 2
          ? 1 + index * 2
          : Math.round((index * (BLOCKING_PLACES.length - 1)) / (names.length - 1));
    return { name, place, isBack: false, facing: facingFrom(place) };
  });
}
