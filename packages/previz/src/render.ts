import { axesOf, type Camera } from './filming.ts';
import { clamp, cross, normalize, radians, rotate, type Vec } from './math.ts';
import { type Mesh, meshOf } from './mesh.ts';
import { NUMBERS, type Part, type Track } from './track.ts';

/*
 * 把一帧画成一张图，不用显卡，也不用别的程序库。网页和后台用的是这一份，所以看到的和发出去的是同一个样子。
 *
 * 先从光的方向看一遍，记下最近的东西有多远（影子），再从镜头看一遍，每个点记下多远、多亮、什么颜色，最后一起算出颜色。
 */

/** 光从右前上方来。 */
const LIGHT: Vec = normalize([0.42, 0.86, 0.42]);
const SHADOW_SIZE = 1536;
/** 影子只算人附近这么大一块，单位是米。 */
const SHADOW_MIN = 9;
const SHADOW_MAX = 26;
const NEAR = 0.05;
/** 远处慢慢变成背景的颜色，从多远开始，到多远全是。自己转着看时站得远，只淡掉地面的边。 */
const FOG = [16, 48] as const;
const FOG_AROUND = [70, 150] as const;
const BACKGROUND = 0xc9ccd0;
/** 背光的地方多亮：朝上的和朝下的。光照到的再加多少。 */
const AMBIENT = [0.42, 0.2] as const;
const DIRECT = 0.62;

const toLinear = (value: number) => (value / 255) ** 2.2;
/** 亮度分成这么多级查表。最亮也不会超过两倍。 */
const STEPS = 4096;
const TO_SCREEN = Uint8Array.from({ length: STEPS * 2 }, (_, index) =>
  Math.round(Math.min(1, index / STEPS) ** (1 / 2.2) * 255),
);

export interface Renderer {
  /** 返回的图下一次画的时候会被盖掉。不写 camera 就从它自己的镜头看。 */
  draw(frame: number, camera?: Camera, extras?: readonly Extra[]): Uint8ClampedArray<ArrayBuffer>;
}
/** 另外加进画面里的部件，例如标出机位在哪里。 */
export interface Extra {
  part: Part;
  numbers: readonly number[];
}

export const cameraOf = ({ camera, frames }: Track, frame: number): Camera => {
  const at = clamp(Math.round(frame), 0, frames - 1) * NUMBERS;
  const [x = 0, y = 0, z = 0, lx = 0, ly = 0, lz = 0, roll = 0, view = 50] = camera.subarray(
    at,
    at + NUMBERS,
  );
  return { at: [x, y, z], look: [lx, ly, lz], roll, view };
};

/**
 * fine：每个点分成四个画，边缘不毛糙，慢四倍。isCutout：只画人和手里的东西，地面和天空是透明的，好贴到别的图上；地上的
 * 影子也不画。
 */
export function createRenderer(
  track: Track,
  {
    width,
    height,
    fine = false,
    isCutout = false,
  }: { width: number; height: number; fine?: boolean; isCutout?: boolean },
): Renderer {
  const [wide, tall] = fine ? [width * 2, height * 2] : [width, height];
  const meshes = track.parts.map(meshOf);
  const colors = track.parts.map(({ color }) =>
    [16, 8, 0].map((shift) => toLinear((color >> shift) & 255)),
  );
  const palette = Float32Array.from(colors.flat());
  const moving = track.parts.flatMap(({ fixed }, index) => (fixed ? [] : index));
  const still = track.parts.flatMap(({ fixed }, index) => (fixed ? index : []));

  const isStill = Uint8Array.from(track.parts, ({ fixed }) => (fixed ? 1 : 0));

  const near = new Float32Array(wide * tall);
  const owner = new Uint16Array(wide * tall);
  const lit = new Float32Array(wide * tall);
  const above = new Float32Array(wide * tall);
  const pixels = new Uint8ClampedArray(new ArrayBuffer(wide * tall * 4));
  const result = fine ? new Uint8ClampedArray(new ArrayBuffer(width * height * 4)) : pixels;

  // ---- 影子 ----

  const across = normalize(cross([0, 1, 0], LIGHT));
  const upward = cross(LIGHT, across);
  const { middle, half } = coverage(track);
  const perMeter = SHADOW_SIZE / (half * 2);
  const [middleAcross, middleUp] = [dotOf(middle, across), dotOf(middle, upward)];
  /** 从光那边看，最近的东西在哪里。值越大越近。 */
  const shadow = new Float32Array(SHADOW_SIZE * SHADOW_SIZE);
  const stillShadow = new Float32Array(SHADOW_SIZE * SHADOW_SIZE).fill(-1e9);

  const world = new Float32Array(3 * 65536);
  const turned = new Float32Array(3 * 65536);
  /** 把一个部件的点放到它现在的地方。 */
  function place(mesh: Mesh, numbers: ArrayLike<number>, from: number) {
    const [x = 0, y = 0, z = 0, a = 0, b = 0, c = 0, d = 1, long = 1] = [
      numbers[from],
      numbers[from + 1],
      numbers[from + 2],
      numbers[from + 3],
      numbers[from + 4],
      numbers[from + 5],
      numbers[from + 6],
      numbers[from + 7],
    ];
    const axes = [
      rotate([a, b, c, d], [1, 0, 0]),
      rotate([a, b, c, d], [0, 1, 0]),
      rotate([a, b, c, d], [0, 0, 1]),
    ].flat() as number[];
    const [ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0, cx = 0, cy = 0, cz = 0] = axes;
    const { points, normals } = mesh;
    for (let index = 0; index < points.length; index += 3) {
      const px = points[index] as number;
      const py = (points[index + 1] as number) * long;
      const pz = points[index + 2] as number;
      world[index] = x + ax * px + bx * py + cx * pz;
      world[index + 1] = y + ay * px + by * py + cy * pz;
      world[index + 2] = z + az * px + bz * py + cz * pz;
      const nx = normals[index] as number;
      const ny = normals[index + 1] as number;
      const nz = normals[index + 2] as number;
      turned[index] = ax * nx + bx * ny + cx * nz;
      turned[index + 1] = ay * nx + by * ny + cy * nz;
      turned[index + 2] = az * nx + bz * ny + cz * nz;
    }
  }

  const spots = new Float64Array(3 * 65536);
  function castShadow(mesh: Mesh, into: Float32Array) {
    const count = mesh.points.length;
    for (let index = 0; index < count; index += 3) {
      const x = world[index] as number;
      const y = world[index + 1] as number;
      const z = world[index + 2] as number;
      spots[index] =
        (x * across[0] + y * across[1] + z * across[2] - middleAcross + half) * perMeter;
      spots[index + 1] =
        (x * upward[0] + y * upward[1] + z * upward[2] - middleUp + half) * perMeter;
      spots[index + 2] = x * LIGHT[0] + y * LIGHT[1] + z * LIGHT[2];
    }
    const { corners } = mesh;
    for (let index = 0; index < corners.length; index += 3) {
      const a = (corners[index] as number) * 3;
      const b = (corners[index + 1] as number) * 3;
      const c = (corners[index + 2] as number) * 3;
      const [ax, ay, az] = [spots[a], spots[a + 1], spots[a + 2]] as [number, number, number];
      const [bx, by, bz] = [spots[b], spots[b + 1], spots[b + 2]] as [number, number, number];
      const [cx, cy, cz] = [spots[c], spots[c + 1], spots[c + 2]] as [number, number, number];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-9) continue;
      const top = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5));
      const bottom = Math.min(SHADOW_SIZE - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
      const slopeX = ((bz - az) * (cy - ay) - (cz - az) * (by - ay)) / area;
      const slopeY = ((cz - az) * (bx - ax) - (bz - az) * (cx - ax)) / area;
      for (let row = top; row <= bottom; row += 1) {
        const y = row + 0.5;
        const [from, to] = span(ax, ay, bx, by, cx, cy, y);
        const first = Math.max(0, Math.ceil(from - 0.5));
        const last = Math.min(SHADOW_SIZE - 1, Math.floor(to - 0.5));
        let depth = az + (first + 0.5 - ax) * slopeX + (y - ay) * slopeY;
        for (let at = row * SHADOW_SIZE + first; at <= row * SHADOW_SIZE + last; at += 1) {
          if (depth > (into[at] as number)) into[at] = depth;
          depth += slopeX;
        }
      }
    }
  }
  for (const index of still) {
    // 地面只接影子，不投影子。
    if (index === 0) continue;
    const mesh = meshes[index] as Mesh;
    place(mesh, track.parts[index]?.fixed ?? [], 0);
    castShadow(mesh, stillShadow);
  }

  // ---- 从镜头看 ----

  let right: Vec = [1, 0, 0];
  let up: Vec = [0, 1, 0];
  let front: Vec = [0, 0, -1];
  let eye: Vec = [0, 0, 0];
  let focal = 1;

  /** 裁掉镜头后面的，再一行一行地填。每个角 5 个数：右、上、远、受光、朝上多少。 */
  const cut = new Float64Array(5 * 4);
  const seen = new Float64Array(5 * 65536);
  function drawMesh(mesh: Mesh, id: number) {
    const count = mesh.points.length / 3;
    let isVisible = false;
    for (let index = 0; index < count; index += 1) {
      const at = index * 3;
      const x = (world[at] as number) - eye[0];
      const y = (world[at + 1] as number) - eye[1];
      const z = (world[at + 2] as number) - eye[2];
      const out = index * 5;
      seen[out] = x * right[0] + y * right[1] + z * right[2];
      seen[out + 1] = x * up[0] + y * up[1] + z * up[2];
      const far = x * front[0] + y * front[1] + z * front[2];
      seen[out + 2] = far;
      if (far > NEAR) isVisible = true;
      const nx = turned[at] as number;
      const ny = turned[at + 1] as number;
      const nz = turned[at + 2] as number;
      seen[out + 3] = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
      seen[out + 4] = ny * 0.5 + 0.5;
    }
    if (!isVisible) return;
    const { corners } = mesh;
    for (let index = 0; index < corners.length; index += 3) {
      const three = [corners[index], corners[index + 1], corners[index + 2]] as [
        number,
        number,
        number,
      ];
      let kept = 0;
      for (let side = 0; side < 3; side += 1) {
        const a = (three[side] as number) * 5;
        const b = (three[(side + 1) % 3] as number) * 5;
        const farA = seen[a + 2] as number;
        const farB = seen[b + 2] as number;
        if (farA > NEAR) {
          for (let one = 0; one < 5; one += 1) cut[kept * 5 + one] = seen[a + one] as number;
          kept += 1;
        }
        if (farA > NEAR !== farB > NEAR) {
          const t = (NEAR - farA) / (farB - farA);
          for (let one = 0; one < 5; one += 1) {
            const from = seen[a + one] as number;
            cut[kept * 5 + one] = from + ((seen[b + one] as number) - from) * t;
          }
          kept += 1;
        }
      }
      for (let one = 1; one < kept - 1; one += 1) fill(0, one * 5, (one + 1) * 5, id);
    }
  }

  function fill(a: number, b: number, c: number, id: number) {
    const [wa, wb, wc] = [
      1 / (cut[a + 2] as number),
      1 / (cut[b + 2] as number),
      1 / (cut[c + 2] as number),
    ];
    const ax = wide / 2 + (cut[a] as number) * focal * wa;
    const ay = tall / 2 - (cut[a + 1] as number) * focal * wa;
    const bx = wide / 2 + (cut[b] as number) * focal * wb;
    const by = tall / 2 - (cut[b + 1] as number) * focal * wb;
    const cx = wide / 2 + (cut[c] as number) * focal * wc;
    const cy = tall / 2 - (cut[c + 1] as number) * focal * wc;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) return;
    const top = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5));
    const bottom = Math.min(tall - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
    if (top > bottom) return;
    const alongX = (va: number, vb: number, vc: number) =>
      ((vb - va) * (cy - ay) - (vc - va) * (by - ay)) / area;
    const alongY = (va: number, vb: number, vc: number) =>
      ((vc - va) * (bx - ax) - (vb - va) * (cx - ax)) / area;
    const [la, lb, lc] = [
      (cut[a + 3] as number) * wa,
      (cut[b + 3] as number) * wb,
      (cut[c + 3] as number) * wc,
    ];
    const [ua, ub, uc] = [
      (cut[a + 4] as number) * wa,
      (cut[b + 4] as number) * wb,
      (cut[c + 4] as number) * wc,
    ];
    const [wx, wy] = [alongX(wa, wb, wc), alongY(wa, wb, wc)];
    const [lx, ly] = [alongX(la, lb, lc), alongY(la, lb, lc)];
    const [ux, uy] = [alongX(ua, ub, uc), alongY(ua, ub, uc)];
    for (let row = top; row <= bottom; row += 1) {
      const y = row + 0.5;
      const [from, to] = span(ax, ay, bx, by, cx, cy, y);
      const first = Math.max(0, Math.ceil(from - 0.5));
      const last = Math.min(wide - 1, Math.floor(to - 0.5));
      const dx = first + 0.5 - ax;
      const dy = y - ay;
      let w = wa + dx * wx + dy * wy;
      let l = la + dx * lx + dy * ly;
      let u = ua + dx * ux + dy * uy;
      for (let at = row * wide + first; at <= row * wide + last; at += 1) {
        if (w > (near[at] as number)) {
          near[at] = w;
          owner[at] = id;
          lit[at] = l / w;
          above[at] = u / w;
        }
        w += wx;
        l += lx;
        u += ux;
      }
    }
  }

  /** 这一点有几成照得到光。取附近四个点，边缘柔一点。 */
  function sunlight(x: number, y: number, z: number, slope: number): number {
    const s =
      (x * across[0] + y * across[1] + z * across[2] - middleAcross + half) * perMeter - 0.5;
    const t = (x * upward[0] + y * upward[1] + z * upward[2] - middleUp + half) * perMeter - 0.5;
    if (s < 1 || t < 1 || s > SHADOW_SIZE - 3 || t > SHADOW_SIZE - 3) return 1;
    const depth = x * LIGHT[0] + y * LIGHT[1] + z * LIGHT[2] + 0.02 + 0.05 * (1 - slope);
    const [left, low] = [Math.floor(s), Math.floor(t)];
    const [fs, ft] = [s - left, t - low];
    const at = low * SHADOW_SIZE + left;
    // 附近都照得到，或者都照不到的最多，先看一眼。
    const a = (shadow[at] as number) > depth ? 0 : 1;
    const b = (shadow[at + 1] as number) > depth ? 0 : 1;
    const c = (shadow[at + SHADOW_SIZE] as number) > depth ? 0 : 1;
    const d = (shadow[at + SHADOW_SIZE + 1] as number) > depth ? 0 : 1;
    return (a * (1 - fs) + b * fs) * (1 - ft) + (c * (1 - fs) + d * fs) * ft;
  }

  const [skyR, skyG, skyB] = [16, 8, 0].map((shift) => toLinear((BACKGROUND >> shift) & 255)) as [
    number,
    number,
    number,
  ];
  const sky = [16, 8, 0].map((shift) => (BACKGROUND >> shift) & 255) as [number, number, number];

  function shade(extras: readonly Extra[], [thin, thick]: readonly [number, number]) {
    const tones = Float32Array.from([
      ...palette,
      ...extras.flatMap(({ part }) =>
        [16, 8, 0].map((shift) => toLinear((part.color >> shift) & 255)),
      ),
    ]);
    const bright = track.parts.length;
    const farthest = 1 / thick;
    for (let row = 0; row < tall; row += 1) {
      const vertical = (tall / 2 - row - 0.5) / focal;
      const rowX = front[0] + up[0] * vertical;
      const rowY = front[1] + up[1] * vertical;
      const rowZ = front[2] + up[2] * vertical;
      for (let column = 0; column < wide; column += 1) {
        const at = row * wide + column;
        const out = at * 4;
        const w = near[at] as number;
        // 固定不动的部件里有地面。
        const isHidden = isCutout && (w <= farthest || isStill[owner[at] as number] === 1);
        pixels[out + 3] = isHidden ? 0 : 255;
        if (w <= farthest) {
          pixels[out] = sky[0];
          pixels[out + 1] = sky[1];
          pixels[out + 2] = sky[2];
          continue;
        }
        const far = 1 / w;
        const fog = far > thin ? (far - thin) / (thick - thin) : 0;
        const id = owner[at] as number;
        const facing = lit[at] as number;
        const ambient = AMBIENT[1] + (AMBIENT[0] - AMBIENT[1]) * (above[at] as number);
        let light = 1;
        if (id < bright) {
          let sun = 0;
          if (facing > 0) {
            const side = (column + 0.5 - wide / 2) / focal;
            sun =
              facing *
              sunlight(
                eye[0] + (rowX + right[0] * side) * far,
                eye[1] + (rowY + right[1] * side) * far,
                eye[2] + (rowZ + right[2] * side) * far,
                facing,
              );
          }
          light = ambient + DIRECT * sun;
        }
        const keep = (1 - fog) * light * STEPS;
        const mist = fog * STEPS;
        const tone = id * 3;
        pixels[out] = TO_SCREEN[((tones[tone] as number) * keep + skyR * mist) | 0] as number;
        pixels[out + 1] = TO_SCREEN[
          ((tones[tone + 1] as number) * keep + skyG * mist) | 0
        ] as number;
        pixels[out + 2] = TO_SCREEN[
          ((tones[tone + 2] as number) * keep + skyB * mist) | 0
        ] as number;
      }
    }
  }

  /** 透明的点不算颜色，不然人的边上会有一圈灰。 */
  function mixCutout(four: readonly number[], to: number) {
    const own = four.filter((at) => pixels[at + 3] === 255);
    for (let one = 0; one < 3; one += 1) {
      const sum = own.reduce((total, at) => total + (pixels[at + one] as number), 0);
      result[to + one] = own.length > 0 ? Math.round(sum / own.length) : 0;
    }
    result[to + 3] = Math.round((own.length / 4) * 255);
  }
  function halve() {
    for (let row = 0; row < height; row += 1) {
      for (let column = 0; column < width; column += 1) {
        const from = (row * 2 * wide + column * 2) * 4;
        const below = from + wide * 4;
        const to = (row * width + column) * 4;
        if (isCutout) {
          mixCutout([from, from + 4, below, below + 4], to);
          continue;
        }
        for (let one = 0; one < 3; one += 1) {
          result[to + one] =
            ((pixels[from + one] as number) +
              (pixels[from + 4 + one] as number) +
              (pixels[below + one] as number) +
              (pixels[below + 4 + one] as number) +
              2) >>
            2;
        }
        result[to + 3] = 255;
      }
    }
  }

  const perFrame = moving.length * NUMBERS;
  return {
    draw(frame, own, extras = []) {
      const camera = own ?? cameraOf(track, frame);
      const start = clamp(Math.round(frame), 0, track.frames - 1) * perFrame;
      ({ right, up, front } = axesOf(camera));
      eye = camera.at;
      focal = Math.max(wide, tall) / 2 / Math.tan(radians(clamp(camera.view, 1, 160)) / 2);
      near.fill(0);
      shadow.set(stillShadow);
      for (const index of still) {
        const mesh = meshes[index] as Mesh;
        place(mesh, track.parts[index]?.fixed ?? [], 0);
        drawMesh(mesh, index);
      }
      for (const [order, index] of moving.entries()) {
        const mesh = meshes[index] as Mesh;
        const from = start + order * NUMBERS;
        // 还没有伸出来的不画。
        if (Math.abs(track.motion[from + 7] ?? 0) < 0.001) continue;
        place(mesh, track.motion, from);
        castShadow(mesh, shadow);
        drawMesh(mesh, index);
      }
      for (const [index, { part, numbers }] of extras.entries()) {
        const mesh = meshOf(part);
        place(mesh, numbers, 0);
        drawMesh(mesh, track.parts.length + index);
      }
      shade(extras, own ? FOG_AROUND : FOG);
      if (fine) halve();
      return result;
    },
  };
}

const dotOf = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** 一行上，三角形从哪里到哪里。放在外面的数组里，不用每一行新建一个。 */
const edge: [number, number] = [0, 0];
function span(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  y: number,
): [number, number] {
  let from = Number.POSITIVE_INFINITY;
  let to = Number.NEGATIVE_INFINITY;
  if (ay <= y !== by <= y) {
    const x = ax + ((y - ay) / (by - ay)) * (bx - ax);
    if (x < from) from = x;
    if (x > to) to = x;
  }
  if (by <= y !== cy <= y) {
    const x = bx + ((y - by) / (cy - by)) * (cx - bx);
    if (x < from) from = x;
    if (x > to) to = x;
  }
  if (cy <= y !== ay <= y) {
    const x = cx + ((y - cy) / (ay - cy)) * (ax - cx);
    if (x < from) from = x;
    if (x > to) to = x;
  }
  edge[0] = from;
  edge[1] = to;
  return edge;
}

/** 影子要算哪一块：会动的东西到过的地方，太大时只算中间。 */
function coverage({ motion }: Track): { middle: Vec; half: number } {
  const low = [Number.POSITIVE_INFINITY, 0, Number.POSITIVE_INFINITY];
  const high = [Number.NEGATIVE_INFINITY, 0, Number.NEGATIVE_INFINITY];
  for (let at = 0; at < motion.length; at += NUMBERS) {
    for (const axis of [0, 2]) {
      const value = motion[at + axis] as number;
      if (value < (low[axis] as number)) low[axis] = value;
      if (value > (high[axis] as number)) high[axis] = value;
    }
  }
  if (motion.length === 0) return { middle: [0, 0.8, 0], half: SHADOW_MAX / 2 };
  const [lx = 0, , lz = 0] = low;
  const [hx = 0, , hz = 0] = high;
  const wide = Math.max(hx - lx, hz - lz) + 5;
  return {
    middle: [(lx + hx) / 2, 0.8, (lz + hz) / 2],
    half: clamp(wide, SHADOW_MIN, SHADOW_MAX) / 2,
  };
}
