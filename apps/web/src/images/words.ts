import {
  IMAGE_TARGET_LABELS,
  IMAGES_AT_ONCE_MAX,
  type ImageGeneration,
  type ImageTarget,
} from '@green-fruit/shared';
import { formatPrice } from '../money.ts';
import type { Facts } from '../PriceHold.tsx';

/** 三视图一次是正面、侧面和脸部特写三张，所以按套数。 */
export const unitOf = (target: ImageTarget) => (target === 'sheet' ? '套' : '张');
export const countsOf = (target: ImageTarget) =>
  Array.from({ length: IMAGES_AT_ONCE_MAX }, (_, index) => ({
    value: String(index + 1),
    label: `${index + 1} ${unitOf(target)}`,
  }));

/** 价格是由哪些事情定的。模型和单价在“模型”页里改，不在出图的地方改。cents 是一张或一套多少分。 */
export function modelFacts(
  { model: { label, where, free } }: ImageGeneration,
  target: ImageTarget,
  cents: number,
): Facts {
  return {
    model: { name: '图片模型', value: where ? `${label}（${where}）` : label },
    [`price ${label} ${where} ${target}`]: {
      name: `每${unitOf(target)}${IMAGE_TARGET_LABELS[target]}的价格`,
      value: formatPrice(cents, false, free),
    },
  };
}
