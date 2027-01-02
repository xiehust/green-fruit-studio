import { SHOT_SIZE_LABELS } from '@green-fruit/shared';

/** 精确到百分之一秒，例如 0:20.60。 */
export function precise(ms: number): string {
  const total = Math.round(ms / 10) / 100;
  const minutes = Math.floor(total / 60);
  return `${minutes}:${(total - minutes * 60).toFixed(2).padStart(5, '0')}`;
}

export const SIZE_NAMES = SHOT_SIZE_LABELS;
