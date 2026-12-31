import { encodeTrack, type Track } from '@green-fruit/previz';
import type { DrawReply, DrawRequest } from '../previz/drawing.worker.ts';

interface Wanted {
  /** 轮到它才摆，拖动时中间的那些就不用摆了。 */
  track: () => Track;
  /** 长的一边画多少个点。 */
  long: number;
  /** 正在看的那张，先画。 */
  isFirst: boolean;
  /** 只画人，后面放空景。边上要干净，所以画得细一些。 */
  isCutout: boolean;
}

/** 几张站位图用同一个线程，一张一张地画。同一张还没有画就又变了的，只画最后的样子。 */
export class Stills {
  readonly #worker: Worker;
  readonly #wanted = new Map<HTMLCanvasElement, Wanted>();
  #drawing: HTMLCanvasElement | null = null;

  constructor(onProblem: (problem: string) => void) {
    this.#worker = new Worker(new URL('../previz/drawing.worker.ts', import.meta.url), {
      type: 'module',
    });
    this.#worker.onmessage = ({ data }: MessageEvent<DrawReply>) => {
      if ('opened' in data) return;
      if ('problem' in data) onProblem(`站位图画不出来：${data.problem}`);
      else if (this.#drawing) show(this.#drawing, data);
      this.#drawing = null;
      this.#next();
    };
    this.#worker.onerror = () => onProblem('站位图画不出来，请刷新页面再试');
  }

  draw(canvas: HTMLCanvasElement, wanted: Wanted) {
    this.#wanted.set(canvas, wanted);
    this.#next();
  }
  forget(canvas: HTMLCanvasElement) {
    this.#wanted.delete(canvas);
  }
  close() {
    this.#worker.terminate();
  }

  #next() {
    if (this.#drawing) return;
    const all = [...this.#wanted];
    const [canvas, wanted] = all.find(([, { isFirst }]) => isFirst) ?? all[0] ?? [];
    if (!canvas || !wanted) return;
    this.#wanted.delete(canvas);
    this.#drawing = canvas;
    const track = wanted.track();
    const open = encodeTrack(track).slice().buffer;
    const { aspect } = track;
    this.#send({ open }, [open]);
    this.#send({
      frame: 0,
      ...{ fine: wanted.isCutout, isCutout: wanted.isCutout },
      width: Math.round(wanted.long * Math.min(1, aspect)),
      height: Math.round(wanted.long / Math.max(1, aspect)),
    });
  }
  #send(request: DrawRequest, transfer: Transferable[] = []) {
    this.#worker.postMessage(request, transfer);
  }
}

function show(
  canvas: HTMLCanvasElement,
  { pixels, width, height }: Extract<DrawReply, { frame: number }>,
) {
  canvas.width = width;
  canvas.height = height;
  const image = new ImageData(new Uint8ClampedArray(pixels), width, height);
  canvas.getContext('2d')?.putImageData(image, 0, 0);
  // 给测试看：画过几次。
  canvas.dataset.drawn = String(Number(canvas.dataset.drawn ?? 0) + 1);
}
