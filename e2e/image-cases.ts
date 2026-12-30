import { imageError } from '../test/support/minimax.ts';

/** 写进提示词里，就遇到什么情况。 */
export const DISCONNECTS = '会断线';
export const FILTERED = '会被审核拦下';
export const THROTTLED = '会限流';

/** 假的 MiniMax 照提示词决定怎样回答。 */
export function answerDrawing(prompt: string, times: number) {
  if (prompt.includes(DISCONNECTS)) return null;
  if (prompt.includes(FILTERED)) return imageError(422, 1026);
  // 隔得越来越久，拒绝三次，页面才来得及显示原因。
  if (prompt.includes(THROTTLED) && times <= 3) return imageError(429, 1002);
  return undefined;
}
