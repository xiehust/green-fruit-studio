import { FRAME_SIZES } from './caption.ts';
import type { AspectRatio } from './works.ts';

/** 视频和成片的比例差这么多以内，就放大到铺满。模型常常只能做边长是 64 的倍数的，和 16:9 差一点点。 */
const FILL_WITHIN = 0.03;

/**
 * 视频怎样放进成片的画面：只差一点点的铺满，多出来的从两边裁掉一样多，不留黑边；差得多的整个放进去，四周补黑，不乱裁。
 * 预览和导出都用它，所以看到的就是导出来的。
 */
export function fillsFrame(
  video: { width: number; height: number },
  aspectRatio: AspectRatio,
): boolean {
  const frame = FRAME_SIZES[aspectRatio];
  const [across, down] = [video.width * frame.height, video.height * frame.width];
  const [small, large] = [Math.min(across, down), Math.max(across, down)];
  return small > 0 && large / small <= 1 + FILL_WITHIN;
}
