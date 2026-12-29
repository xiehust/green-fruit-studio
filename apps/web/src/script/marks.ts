import type { CSSProperties } from 'react';

const COLORS = 14;

/** 第几个镜头（或角色）用什么颜色，从 0 开始，轮着用。写成变量，由样式表决定怎么用。 */
export const markColor = (index: number) => `var(--mark-${(index % COLORS) + 1})`;
export const markStyle = (index: number) => ({ '--mark': markColor(index) }) as CSSProperties;

/** 一段原文分给了几个镜头时，竖线从上到下依次是各自的颜色。 */
export function stripeStyle(indexes: readonly number[]): CSSProperties {
  const [first = 0] = indexes;
  if (indexes.length < 2) return markStyle(first);
  const step = 100 / indexes.length;
  const stops = indexes.map((index, at) => `${markColor(index)} ${at * step}% ${(at + 1) * step}%`);
  return {
    ...markStyle(first),
    '--stripe': `linear-gradient(${stops.join(', ')})`,
  } as CSSProperties;
}
