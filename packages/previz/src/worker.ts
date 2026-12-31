import { parentPort } from 'node:worker_threads';
import { checkFraming } from './check.ts';
import { evaluate } from './evaluate.ts';
import { cameraMarks, orbitCamera, SIDES, type Side } from './orbit.ts';
import { createRenderer, type Renderer } from './render.ts';
import { CodeError, runCode } from './sandbox.ts';
import { decodeTrack, encodeTrack, type Track } from './track.ts';
import { type ShotViews, viewsOf } from './views.ts';
import { type Beat, type ShotSpan, VocabularyError } from './vocabulary.ts';

/** 由 thread.ts 启动。里面要跑外面来的代码，所以什么环境变量都没有，随时可能被结束。 */

export type Request =
  | { make: { code: string; shots: readonly ShotSpan[]; aspect: number } }
  /** 先准备好，后面一帧一帧地要。 */
  | { open: { track: Uint8Array; width: number; height: number; isCutout?: boolean } }
  | Shown;
/** 画哪一帧。 */
export interface Shown {
  frame: number;
  /** 不写就从它自己的镜头看，写了就从外面的这一边看，也画出镜头在哪里。 */
  side?: Side;
}
export interface Made {
  track: Uint8Array;
  people: readonly { name: string; color: string }[];
  beats: readonly Beat[];
  /** 每个镜头怎样拍的，写进提示词。 */
  views: readonly ShotViews[];
  /** 看得出来的毛病，只是提醒。 */
  notes: string[];
}
export type Reply =
  { made: Made } | { problem: string } | { opened: true } | { pixels: Uint8Array };

// 去掉类型的那个功能还会提醒是试验性的，Node 的版本是写死的，不用每次都说。
process.removeAllListeners('warning');

let renderer: { track: Track; draw: Renderer['draw'] } | null = null;
async function answer(request: Request): Promise<Reply> {
  if ('make' in request) {
    const { code, shots, aspect } = request.make;
    try {
      const scene = await runCode(code, { duration: shots.at(-1)?.end ?? 0, shots });
      const { track, notes } = evaluate(scene, { shots, aspect });
      return {
        made: {
          track: encodeTrack(track),
          people: track.people,
          beats: track.beats,
          views: viewsOf(track, shots),
          notes: [...checkFraming(track), ...notes],
        },
      };
    } catch (error) {
      if (error instanceof CodeError || error instanceof VocabularyError) {
        return { problem: error.message };
      }
      throw error;
    }
  }
  if ('open' in request) {
    const { track: bytes, ...size } = request.open;
    const track = decodeTrack(bytes);
    renderer = { track, draw: createRenderer(track, { ...size, fine: true }).draw };
    return { opened: true };
  }
  if (!renderer) throw new Error('还没有准备好就来要画面');
  const { frame, side } = request;
  const { draw, track } = renderer;
  const drawn = side
    ? draw(frame, orbitCamera(track, SIDES[side]), cameraMarks(track, frame))
    : draw(frame);
  return { pixels: new Uint8Array(drawn) };
}

parentPort?.on('message', (request: Request) => {
  answer(request).then(
    (reply) =>
      parentPort?.postMessage(reply, 'pixels' in reply ? [reply.pixels.buffer as ArrayBuffer] : []),
    // 抛出去，让外面的 error 收到。
    (error) =>
      setImmediate(() => {
        throw error;
      }),
  );
});
