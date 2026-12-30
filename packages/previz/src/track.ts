import { type Beat, FPS } from './vocabulary.ts';

/** 每个部件的形状，都以自己的中间为原点，长的那一边朝上。size 是宽、高、深；圆的只看前两个，宽是直径。 */
export const SHAPES = ['box', 'capsule', 'ball', 'cylinder', 'cone', 'wedge', 'rock'] as const;
export interface Part {
  shape: (typeof SHAPES)[number];
  size: readonly [number, number, number];
  color: number;
  /** 不会动的写明放在哪里：位置 3 个数，朝向 4 个数，长度 1 个数。会动的没有，每一帧另外记。 */
  fixed?: readonly number[];
  /** 是哪个人身上的。 */
  person?: number;
}

/**
 * 算好的一份白模：每一帧，每个会动的部件在哪里，镜头在哪里。里面只有数，没有代码。存下来之后不再变，所以以后程序改了，
 * 以前的白模、发出去过的参考视频，再看都还是原来的样子。
 */
export interface Track {
  /** 画面的宽和高之比。 */
  aspect: number;
  frames: number;
  parts: readonly Part[];
  people: readonly { name: string; color: string; height: number }[];
  /** 从哪几帧开始换了镜头，不包括第 0 帧。 */
  cuts: readonly number[];
  beats: readonly Beat[];
  /** 一帧接一帧，里面是会动的部件，按 parts 里的先后，每个 8 个数。 */
  motion: Float32Array;
  /** 一帧 8 个数：镜头在哪里 3 个，看着哪里 3 个，歪多少，长边看到多少度。 */
  camera: Float32Array;
}
export const NUMBERS = 8;
export const secondsOf = ({ frames }: Pick<Track, 'frames'>) => frames / FPS;

/** 存成的文件是这种类型。 */
export const TRACK_CONTENT_TYPE = 'application/x-previz';
const MAGIC = 'GFPREVIZ1';

/** 开头一行是写法的名字，一行说明，后面是数。 */
export function encodeTrack({ motion, camera, ...header }: Track): Uint8Array {
  const text = `${MAGIC}\n${JSON.stringify({ ...header, moving: motion.length })}\n`;
  const head = new TextEncoder().encode(text);
  // 数要从 4 的倍数开始，读的时候不用再复制一遍。
  const start = Math.ceil(head.length / 4) * 4;
  const bytes = new Uint8Array(start + (motion.length + camera.length) * 4).fill(10, 0, start);
  bytes.set(head);
  const view = new DataView(bytes.buffer);
  let at = start;
  for (const list of [motion, camera]) {
    for (const one of list) {
      view.setFloat32(at, one, true);
      at += 4;
    }
  }
  return bytes;
}

export function decodeTrack(bytes: Uint8Array): Track {
  const first = bytes.indexOf(10);
  const second = bytes.indexOf(10, first + 1);
  const decoder = new TextDecoder();
  if (first < 0 || second < 0 || decoder.decode(bytes.subarray(0, first)) !== MAGIC) {
    throw new Error('这不是白模的文件，或者是更新的程序写的');
  }
  const { moving, ...header } = JSON.parse(
    decoder.decode(bytes.subarray(first + 1, second)),
  ) as Omit<Track, 'motion' | 'camera'> & { moving: number };
  const start = Math.ceil((second + 1) / 4) * 4;
  const view = new DataView(bytes.buffer, bytes.byteOffset + start);
  const numbers = new Float32Array(Math.floor((bytes.length - start) / 4));
  for (let index = 0; index < numbers.length; index += 1) {
    numbers[index] = view.getFloat32(index * 4, true);
  }
  if (numbers.length !== moving + header.frames * NUMBERS) throw new Error('白模的文件不完整');
  return { ...header, motion: numbers.subarray(0, moving), camera: numbers.subarray(moving) };
}
