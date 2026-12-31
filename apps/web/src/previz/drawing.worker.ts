import {
  type Camera,
  createRenderer,
  decodeTrack,
  type Extra,
  type Renderer,
  type Track,
} from '@green-fruit/previz';

/** 在单独的线程里画白模，画得再慢页面也不会卡。画法和后台做视频的是同一份。 */
export type DrawRequest =
  | { open: ArrayBuffer }
  | {
      frame: number;
      width: number;
      height: number;
      fine: boolean;
      /** 只画人，别的透明，好放在空景上面。 */
      isCutout?: boolean;
      camera?: Camera;
      extras?: readonly Extra[];
    };
export type DrawReply =
  | { opened: true }
  | { problem: string }
  | { frame: number; pixels: ArrayBuffer; width: number; height: number; ms: number };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<DrawRequest>) => void) | null;
  postMessage: (reply: DrawReply, transfer?: Transferable[]) => void;
};

let track: Track | null = null;
/** 每一种大小留一个，来回换时不用重新准备。 */
const renderers = new Map<string, Renderer>();
function rendererFor(
  own: Track,
  {
    width,
    height,
    fine,
    isCutout = false,
  }: Omit<Exclude<DrawRequest, { open: ArrayBuffer }>, 'frame'>,
): Renderer {
  const key = `${width}x${height}${fine ? ' fine' : ''}${isCutout ? ' cutout' : ''}`;
  const known = renderers.get(key);
  if (known) return known;
  if (renderers.size >= 3) renderers.clear();
  const renderer = createRenderer(own, { width, height, fine, isCutout });
  renderers.set(key, renderer);
  return renderer;
}

scope.onmessage = ({ data }) => {
  try {
    if ('open' in data) {
      track = decodeTrack(new Uint8Array(data.open));
      renderers.clear();
      scope.postMessage({ opened: true });
      return;
    }
    if (!track) return;
    const { frame, width, height, camera, extras } = data;
    const from = performance.now();
    const drawn = rendererFor(track, data).draw(frame, camera, extras);
    const pixels = drawn.slice().buffer;
    const ms = performance.now() - from;
    scope.postMessage({ frame, pixels, width, height, ms }, [pixels]);
  } catch (error) {
    scope.postMessage({ problem: error instanceof Error ? error.message : String(error) });
  }
};
