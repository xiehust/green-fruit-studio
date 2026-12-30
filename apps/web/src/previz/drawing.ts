import type { Camera, Extra } from '@green-fruit/previz';
import type { DrawReply, DrawRequest } from './drawing.worker.ts';

export interface View {
  camera: Camera;
  extras: readonly Extra[];
}
interface Wanted {
  frame: number;
  view: View | undefined;
  /** 停下来看的，画得和导出的一样大、一样细。 */
  fine: boolean;
  /** 导出时多大。自己转着看的不导出，总是横的，才放得下。 */
  size: { width: number; height: number };
}

/** 播放时画多宽。电脑慢，一帧画不完时换成小一档的。 */
const WIDTHS = [1008, 756, 504];
/** 一帧有 41 毫秒，留一些给别的。 */
const SLOW_MS = 32;

/**
 * 把白模画在一块画布上。要的比画得快时，只画最后要的那一帧，所以声画不会越差越远。
 */
export class Drawing {
  readonly #worker: Worker;
  readonly #canvas: HTMLCanvasElement;
  #isBusy = true;
  #isFine = false;
  #wanted: Wanted | null = null;
  #level = 0;
  #slow = 0;

  constructor(canvas: HTMLCanvasElement, track: ArrayBuffer, onProblem: (problem: string) => void) {
    this.#canvas = canvas;
    this.#worker = new Worker(new URL('./drawing.worker.ts', import.meta.url), { type: 'module' });
    this.#worker.onmessage = ({ data }: MessageEvent<DrawReply>) => {
      this.#isBusy = false;
      if ('problem' in data) return onProblem(`白模画不出来：${data.problem}`);
      if ('pixels' in data) this.#show(data);
      this.#next();
    };
    this.#worker.onerror = () => onProblem('白模画不出来，请刷新页面再试');
    this.#send({ open: track }, [track]);
  }

  draw(wanted: Wanted) {
    this.#wanted = wanted;
    this.#next();
  }
  close() {
    this.#worker.terminate();
  }

  #send(request: DrawRequest, transfer: Transferable[] = []) {
    this.#isBusy = true;
    this.#worker.postMessage(request, transfer);
  }
  #next() {
    if (this.#isBusy || !this.#wanted) return;
    const { frame, view, fine, size } = this.#wanted;
    this.#wanted = null;
    const { width, height } = size;
    const long = WIDTHS[this.#level] ?? 504;
    const scale = fine ? 1 : long / Math.max(width, height);
    this.#isFine = fine;
    this.#send({
      frame,
      fine,
      width: Math.round(width * scale),
      height: Math.round(height * scale),
      ...view,
    });
  }
  #show({ frame, pixels, width, height, ms }: Extract<DrawReply, { frame: number }>) {
    const canvas = this.#canvas;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const image = new ImageData(new Uint8ClampedArray(pixels), width, height);
    canvas.getContext('2d')?.putImageData(image, 0, 0);
    // 给测试和排查问题看：画布上现在是第几帧。
    canvas.dataset.frame = String(frame);
    if (this.#isFine) return;
    // 偶尔慢一次不算，连着慢才换小一档。
    this.#slow = ms > SLOW_MS ? this.#slow + 1 : 0;
    if (this.#slow >= 8 && this.#level < WIDTHS.length - 1) {
      this.#level += 1;
      this.#slow = 0;
    }
  }
}
