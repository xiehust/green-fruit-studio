/*
 * 把字形的线条变成一张灰度图：每个像素被盖住多少，0 到 1。
 *
 * 不经过 SVG：整个进程都不许图片程序读 SVG（见 image.ts），那是为了别人上传的文件，不为了画字幕放开。
 */

export interface Mask {
  width: number;
  height: number;
  /** 一行接一行。 */
  data: Float32Array;
}

/** 一段曲线拆成几截直线。最大的字也只有一百来个像素高，看不出棱角。 */
const CURVE_STEPS = 10;

/** 往一张图上画字形，画完用 finish 取出来。 */
export function createCanvas(width: number, height: number) {
  /**
   * 每条边只在它经过的像素上记下“从这里往右，盖住的多了多少”，最后从左到右加一遍，就是每个像素被盖住的面积。
   * 边缘自然是平滑的，不用放大了再缩小。
   */
  const changes = new Float32Array(width * height + 2);
  const add = (index: number, value: number) => {
    changes[index] = (changes[index] ?? 0) + value;
  };

  function line(x0: number, y0: number, x1: number, y1: number) {
    if (y0 === y1) return;
    const direction = y0 < y1 ? 1 : -1;
    const [fromX, fromY, toX, toY] = direction === 1 ? [x0, y0, x1, y1] : [x1, y1, x0, y0];
    const slope = (toX - fromX) / (toY - fromY);
    let x = fromY < 0 ? fromX - fromY * slope : fromX;
    const last = Math.min(height, Math.ceil(toY));
    for (let row = Math.max(0, Math.floor(fromY)); row < last; row += 1) {
      const start = row * width;
      const tall = Math.min(row + 1, toY) - Math.max(row, fromY);
      const next = x + slope * tall;
      const cover = direction * tall;
      // 画到左右外面的，算在最边上那一列。
      const [low, high] = [Math.min(x, next), Math.max(x, next)].map((one) =>
        Math.min(width - 1, Math.max(0, one)),
      ) as [number, number];
      const [first, end] = [Math.floor(low), Math.ceil(high)];
      if (end <= first + 1) {
        const middle = (low + high) / 2 - first;
        add(start + first, cover * (1 - middle));
        add(start + first + 1, cover * middle);
      } else {
        const share = 1 / (high - low);
        const head = share * 0.5 * (1 - (low - first)) ** 2;
        const tail = share * 0.5 * (high - end + 1) ** 2;
        add(start + first, cover * head);
        if (end === first + 2) {
          add(start + first + 1, cover * (1 - head - tail));
        } else {
          const second = share * (1.5 - (low - first));
          add(start + first + 1, cover * (second - head));
          for (let column = first + 2; column < end - 1; column += 1) {
            add(start + column, cover * share);
          }
          const before = second + (end - first - 3) * share;
          add(start + end - 1, cover * (1 - before - tail));
        }
        add(start + end, cover * tail);
      }
      x = next;
    }
  }

  return {
    /** path 是 HarfBuzz 给的线条，只有 M、L、Q、C、Z。字体里往上为正，图里往下为正。 */
    draw(path: string, left: number, baseline: number, scale: number) {
      let [x, y, startX, startY] = [0, 0, 0, 0];
      const lineTo = (toX: number, toY: number) => {
        line(left + x * scale, baseline - y * scale, left + toX * scale, baseline - toY * scale);
        [x, y] = [toX, toY];
      };
      for (const [, command, values = ''] of path.matchAll(/([MLQCZ])([^MLQCZ]*)/g)) {
        const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = values.split(/[ ,]+/).map(Number);
        const [fromX, fromY] = [x, y];
        if (command === 'M') {
          lineTo(startX, startY);
          [x, y, startX, startY] = [a, b, a, b];
        } else if (command === 'L') lineTo(a, b);
        else if (command === 'Z') lineTo(startX, startY);
        for (let step = 1; step <= CURVE_STEPS; step += 1) {
          const t = step / CURVE_STEPS;
          const u = 1 - t;
          if (command === 'Q') {
            const [p, q, r] = [u * u, 2 * u * t, t * t];
            lineTo(p * fromX + q * a + r * c, p * fromY + q * b + r * d);
          } else if (command === 'C') {
            const [p, q, r, s] = [u ** 3, 3 * u * u * t, 3 * u * t * t, t ** 3];
            lineTo(p * fromX + q * a + r * c + s * e, p * fromY + q * b + r * d + s * f);
          } else break;
        }
      }
      lineTo(startX, startY);
    },
    finish(): Mask {
      const data = new Float32Array(width * height);
      for (let row = 0; row < height; row += 1) {
        let sum = 0;
        for (let column = 0; column < width; column += 1) {
          const index = row * width + column;
          sum += changes[index] ?? 0;
          data[index] = Math.min(1, Math.abs(sum));
        }
      }
      return { width, height, data };
    },
  };
}

/** 往外扩 radius 个像素，用来描边。边缘照样是平滑的。 */
export function grow({ width, height, data }: Mask, radius: number): Mask {
  const reach = Math.ceil(radius);
  const near: { step: number; dx: number; weight: number }[] = [];
  for (let dy = -reach; dy <= reach; dy += 1) {
    for (let dx = -reach; dx <= reach; dx += 1) {
      const weight = Math.min(1, radius + 0.5 - Math.hypot(dx, dy));
      if (weight > 0) near.push({ step: dy * width + dx, dx, weight });
    }
  }
  const grown = new Float32Array(data.length);
  for (let index = 0; index < data.length; index += 1) {
    const value = data[index] ?? 0;
    if (value === 0) continue;
    const column = index % width;
    // 四周都是满的，它盖住的地方别的像素也盖得住，不用再算。
    const isInside =
      value === 1 &&
      data[index - 1] === 1 &&
      data[index + 1] === 1 &&
      data[index - width] === 1 &&
      data[index + width] === 1;
    if (isInside) {
      grown[index] = 1;
      continue;
    }
    for (const { step, dx, weight } of near) {
      const to = index + step;
      if (to < 0 || to >= data.length || column + dx < 0 || column + dx >= width) continue;
      grown[to] = Math.max(grown[to] ?? 0, value * weight);
    }
  }
  return { width, height, data: grown };
}

/** 连着做三次平均，就和高斯模糊差不多。radius 是一次平均往两边各看多少个像素。 */
const BLUR_PASSES = 3;

/** 晕开，做影子用。 */
export function blur({ width, height, data }: Mask, radius: number): Mask {
  const reach = Math.max(1, Math.round(radius));
  let now = data;
  for (let pass = 0; pass < BLUR_PASSES; pass += 1) {
    now = average(now, { lines: height, length: width, step: 1, next: width, reach });
    now = average(now, { lines: width, length: height, step: width, next: 1, reach });
  }
  return { width, height, data: now };
}

/** 一行一行地平均。外面当作是空的。step 是同一行里下一个在哪里，next 是下一行从哪里开始。 */
function average(
  data: Float32Array,
  {
    lines,
    length,
    step,
    next,
    reach,
  }: { lines: number; length: number; step: number; next: number; reach: number },
): Float32Array<ArrayBuffer> {
  const done = new Float32Array(data.length);
  const size = reach * 2 + 1;
  for (let line = 0; line < lines; line += 1) {
    const valueAt = (at: number) =>
      at < 0 || at >= length ? 0 : (data[line * next + at * step] ?? 0);
    let sum = 0;
    for (let at = -reach; at < reach; at += 1) sum += valueAt(at);
    for (let at = 0; at < length; at += 1) {
      sum += valueAt(at + reach);
      done[line * next + at * step] = Math.max(0, sum / size);
      sum -= valueAt(at - reach);
    }
  }
  return done;
}
