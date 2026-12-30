import { parentPort } from 'node:worker_threads';
import { checkFraming } from './check.ts';
import { evaluate } from './evaluate.ts';
import type { Camera } from './filming.ts';
import { createRenderer, type Renderer } from './render.ts';
import { CodeError, runCode } from './sandbox.ts';
import { decodeTrack, encodeTrack } from './track.ts';
import { type Beat, type ShotSpan, VocabularyError } from './vocabulary.ts';

/** 由 thread.ts 启动。里面要跑外面来的代码，所以什么环境变量都没有，随时可能被结束。 */

export type Request =
  | { make: { code: string; shots: readonly ShotSpan[]; aspect: number } }
  /** 先准备好，后面一帧一帧地要。 */
  | { open: { track: Uint8Array; width: number; height: number } }
  | { frame: number; camera?: Camera };
export interface Made {
  track: Uint8Array;
  people: readonly { name: string; color: string }[];
  beats: readonly Beat[];
  /** 看得出来的毛病，只是提醒。 */
  notes: string[];
}
export type Reply =
  { made: Made } | { problem: string } | { opened: true } | { pixels: Uint8Array };

// 去掉类型的那个功能还会提醒是试验性的，Node 的版本是写死的，不用每次都说。
process.removeAllListeners('warning');

let renderer: Renderer | null = null;
async function answer(request: Request): Promise<Reply> {
  if ('make' in request) {
    const { code, shots, aspect } = request.make;
    try {
      const scene = await runCode(code, { duration: shots.at(-1)?.end ?? 0, shots });
      const track = evaluate(scene, { shots, aspect });
      return {
        made: {
          track: encodeTrack(track),
          people: track.people,
          beats: track.beats,
          notes: checkFraming(track),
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
    const { track, ...size } = request.open;
    renderer = createRenderer(decodeTrack(track), { ...size, fine: true });
    return { opened: true };
  }
  if (!renderer) throw new Error('还没有准备好就来要画面');
  const drawn = renderer.draw(request.frame, request.camera);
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
