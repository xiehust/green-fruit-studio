import { IMAGES_AT_ONCE_MAX, type ImageTarget } from '@green-fruit/shared';

/** 三视图一次是正面、侧面和脸部特写三张，所以按套数。 */
export const unitOf = (target: ImageTarget) => (target === 'sheet' ? '套' : '张');
export const countsOf = (target: ImageTarget) =>
  Array.from({ length: IMAGES_AT_ONCE_MAX }, (_, index) => ({
    value: String(index + 1),
    label: `${index + 1} ${unitOf(target)}`,
  }));
