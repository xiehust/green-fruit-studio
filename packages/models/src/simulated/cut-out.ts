/** 一层画面，每个像素依次是红、绿、蓝和不透明度。 */
export interface Layer {
  data: Buffer;
  width: number;
  height: number;
}

/** 抠出来的人，以及他在图里的范围。 */
export interface Figure extends Layer {
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** 头的中间，用来左右对齐。 */
  headX: number;
  /** 身体一直到图片的下边，下面没有画。 */
  cropped: boolean;
}

/** 每个格子几个像素。连通和大小只看格子，不用逐个像素算。 */
const CELL = 4;
/** 和背景的颜色差多少，才开始算人；至少差多少，才完全是人。 */
const EDGE = { from: 9, to: 26 };
/** 往下多远才可能有落在地上的影子。再往上，稍暗的灰色就是头发或衣服，不是影子。 */
const GROUND = 0.8;

/**
 * 从纯色或渐变背景的图里抠出人。图片本来就有透明背景时直接用。
 * 背景复杂、抠不干净时返回 null，由调用的地方换一种放法。
 */
export function cutOut(image: Layer): Figure | null {
  return hasTransparentBackdrop(image) ? locate(image) : cutFromBackdrop(image);
}

function hasTransparentBackdrop({ data }: Layer): boolean {
  let clear = 0;
  const step = 4 * 7;
  for (let at = 3; at < data.length; at += step) if ((data[at] as number) < 16) clear += 1;
  return clear > data.length / step / 10;
}

function cutFromBackdrop({ data, width, height }: Layer): Figure | null {
  const backdrop = fitBackdrop({ data, width, height });
  if (!backdrop) return null;
  const [columns, rows] = [Math.ceil(width / CELL), Math.ceil(height / CELL)];
  const differs = new Uint8Array(columns * rows);
  // 背景变化很慢，每个格子算一次就够。
  const expected = new Float32Array(columns * rows * 3);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const [x, y] = [(column + 0.5) / columns, (row + 0.5) / rows];
      backdrop(x, y, expected.subarray((row * columns + column) * 3));
    }
  }
  const cellAt = (x: number, y: number) =>
    (Math.floor(y / CELL) * columns + Math.floor(x / CELL)) * 3;
  const ground = height * GROUND;
  const difference = (x: number, y: number) => {
    const at = (y * width + x) * 4;
    const cell = cellAt(x, y);
    const r = data[at] as number;
    const g = data[at + 1] as number;
    const b = data[at + 2] as number;
    const er = expected[cell] as number;
    const eg = expected[cell + 1] as number;
    const eb = expected[cell + 2] as number;
    // 地上比背景稍暗、颜色相同的是影子，也算背景。
    const light = y > ground ? Math.min(1, Math.max(0.78, (r + g + b) / (er + eg + eb + 1))) : 1;
    return Math.max(Math.abs(r - er * light), Math.abs(g - eg * light), Math.abs(b - eb * light));
  };
  /**
   * 边缘的一个像素有多少属于人：看它和背景的差别，占旁边最深处的多少。
   * 附近两个像素内没有背景的就是人的里面，颜色再浅也不透明；朝背景那边反而更深的，是轮廓线里面，也一样。
   */
  const opacityAt = (x: number, y: number) => {
    const own = difference(x, y);
    let [closest, towardsX, towardsY, most] = [Number.POSITIVE_INFINITY, 0, 0, own];
    for (let down = -2; down <= 2; down += 1) {
      for (let across = -2; across <= 2; across += 1) {
        const [besideX, besideY] = [x + across, y + down];
        if (besideX < 0 || besideY < 0 || besideX >= width || besideY >= height) continue;
        const near = difference(besideX, besideY);
        most = Math.max(most, near);
        const away = across * across + down * down;
        if (near > EDGE.from || away >= closest) continue;
        [closest, towardsX, towardsY] = [away, Math.sign(across), Math.sign(down)];
      }
    }
    if (closest === Number.POSITIVE_INFINITY) return 1;
    if (closest > 0 && difference(x + towardsX, y + towardsY) > own) return 1;
    const part = (own - EDGE.from) / (Math.max(most, EDGE.to) * 0.92 - EDGE.from);
    return part < 0.06 ? 0 : Math.min(1, part);
  };
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const x = Math.min(width - 1, column * CELL + 1);
      const y = Math.min(height - 1, row * CELL + 1);
      const [nextX, nextY] = [Math.min(width - 1, x + 2), Math.min(height - 1, y + 2)];
      const most = Math.max(
        difference(x, y),
        difference(nextX, y),
        difference(x, nextY),
        difference(nextX, nextY),
      );
      if (most > (EDGE.from + EDGE.to) / 2) differs[row * columns + column] = 1;
    }
  }
  const person = keepLargest(fillInside(differs, columns, rows), columns, rows);
  const area = person.reduce((sum, cell) => sum + cell, 0) / person.length;
  if (area < 0.05 || area > 0.85) return null;

  const result = Buffer.from(data);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const around = countAround(person, columns, rows, column, row);
      if (around === 9) continue;
      const [endX, endY] = [
        Math.min(width, (column + 1) * CELL),
        Math.min(height, (row + 1) * CELL),
      ];
      for (let y = row * CELL; y < endY; y += 1) {
        for (let x = column * CELL; x < endX; x += 1) {
          const at = (y * width + x) * 4;
          const opacity = around === 0 ? 0 : opacityAt(x, y);
          result[at + 3] = opacity * 255;
          if (opacity === 0 || opacity === 1) continue;
          // 边缘的像素混进了背景的颜色，去掉它，放到深色画面上才没有白边。
          const cell = cellAt(x, y);
          for (let channel = 0; channel < 3; channel += 1) {
            const mixed = data[at + channel] as number;
            const pure = (mixed - (1 - opacity) * (expected[cell + channel] as number)) / opacity;
            result[at + channel] = Math.min(255, Math.max(0, pure));
          }
        }
      }
    }
  }
  return locate({ data: result, width, height });
}

type Backdrop = (x: number, y: number, color: Float32Array) => void;

/**
 * 背景是不是平滑的：用四周的像素拟合出一张缓慢变化的底色。人会挡住一部分边缘，所以算几遍，
 * 每遍去掉差得远的。上半边大部分都对不上时，说明背景里有东西。
 */
function fitBackdrop({ data, width, height }: Layer): Backdrop | null {
  const samples: { x: number; y: number; color: number[] }[] = [];
  const add = (x: number, y: number) => {
    const at = (y * width + x) * 4;
    const color = [data[at] as number, data[at + 1] as number, data[at + 2] as number];
    samples.push({ x: x / width, y: y / height, color });
  };
  const count = 90;
  for (let index = 0; index < count; index += 1) {
    for (const part of [0.012, 0.03]) {
      const [across, down] = [index / count, index / count];
      add(Math.floor(across * width), Math.floor(part * height));
      add(Math.floor(part * width), Math.floor(down * height));
      add(Math.floor((1 - part) * width), Math.floor(down * height));
    }
  }
  const upper = samples.filter(({ y }) => y < 0.6);
  let inliers = upper;
  let weights: number[][] = [];
  const evaluate = (x: number, y: number, color: Float32Array) => {
    for (let channel = 0; channel < 3; channel += 1) {
      const [c = 0, cx = 0, cy = 0, cxx = 0, cyy = 0] = weights[channel] as number[];
      color[channel] = c + cx * x + cy * y + cxx * x * x + cyy * y * y;
    }
  };
  const color = new Float32Array(3);
  const errorOf = (sample: (typeof samples)[number]) => {
    evaluate(sample.x, sample.y, color);
    return Math.max(
      ...sample.color.map((value, channel) => Math.abs(value - (color[channel] ?? 0))),
    );
  };
  for (const limit of [40, 20, 12, 12]) {
    if (inliers.length < 60) return null;
    const terms = inliers.map(({ x, y }) => [1, x, y, x * x, y * y]);
    weights = [0, 1, 2].map((channel) =>
      leastSquares(
        terms,
        inliers.map((sample) => sample.color[channel] as number),
      ),
    );
    inliers = samples.filter((sample) => errorOf(sample) < limit);
  }
  return upper.filter((sample) => errorOf(sample) < 12).length > upper.length * 0.8
    ? evaluate
    : null;
}

/** 解出每一项的系数。加一点点阻尼，样本都在一条线上时也不会算出离谱的数。 */
function leastSquares(terms: number[][], values: number[]): number[] {
  const size = terms[0]?.length ?? 0;
  const table = Array.from({ length: size }, (_, row) => [
    ...Array.from({ length: size }, (_, column) =>
      terms.reduce((sum, term) => sum + (term[row] as number) * (term[column] as number), 0),
    ),
    terms.reduce((sum, term, index) => sum + (term[row] as number) * (values[index] as number), 0),
  ]);
  for (let pivot = 0; pivot < size; pivot += 1) {
    const base = table[pivot] as number[];
    base[pivot] = (base[pivot] as number) + 1e-3;
    for (const [row, target] of table.entries()) {
      if (row === pivot) continue;
      const factor = (target[pivot] as number) / (base[pivot] as number);
      for (let column = pivot; column <= size; column += 1) {
        target[column] = (target[column] as number) - factor * (base[column] as number);
      }
    }
  }
  return table.map((row, index) => (row[size] as number) / (row[index] as number));
}

/** 从四边走不到的都算人：衣服上和背景一样的颜色不会变成洞。 */
function fillInside(differs: Uint8Array, columns: number, rows: number): Uint8Array {
  const inside = new Uint8Array(differs.length).fill(1);
  const waiting: number[] = [];
  const visit = (column: number, row: number) => {
    if (column < 0 || row < 0 || column >= columns || row >= rows) return;
    const cell = row * columns + column;
    if (inside[cell] === 0 || differs[cell] === 1) return;
    inside[cell] = 0;
    waiting.push(cell);
  };
  for (let column = 0; column < columns; column += 1) {
    visit(column, 0);
    visit(column, rows - 1);
  }
  for (let row = 0; row < rows; row += 1) {
    visit(0, row);
    visit(columns - 1, row);
  }
  for (let cell = waiting.pop(); cell !== undefined; cell = waiting.pop()) {
    const [column, row] = [cell % columns, Math.floor(cell / columns)];
    visit(column - 1, row);
    visit(column + 1, row);
    visit(column, row - 1);
    visit(column, row + 1);
  }
  return inside;
}

/** 只留最大的一块，去掉角落里的字和杂点。 */
function keepLargest(cells: Uint8Array, columns: number, rows: number): Uint8Array {
  const labels = new Int32Array(cells.length);
  let [largest, most, label] = [0, 0, 0];
  for (let start = 0; start < cells.length; start += 1) {
    if (cells[start] === 0 || labels[start] !== 0) continue;
    label += 1;
    labels[start] = label;
    const waiting = [start];
    let size = 0;
    for (let cell = waiting.pop(); cell !== undefined; cell = waiting.pop()) {
      size += 1;
      const column = cell % columns;
      for (const [next, allowed] of [
        [cell - 1, column > 0],
        [cell + 1, column < columns - 1],
        [cell - columns, cell >= columns],
        [cell + columns, cell < columns * (rows - 1)],
      ] as const) {
        if (!allowed || cells[next] === 0 || labels[next] !== 0) continue;
        labels[next] = label;
        waiting.push(next);
      }
    }
    if (size > most) [largest, most] = [label, size];
  }
  return Uint8Array.from(labels, (value) => (value === largest && largest > 0 ? 1 : 0));
}

function countAround(
  cells: Uint8Array,
  columns: number,
  rows: number,
  column: number,
  row: number,
): number {
  let count = 0;
  for (let down = -1; down <= 1; down += 1) {
    for (let across = -1; across <= 1; across += 1) {
      const x = Math.min(columns - 1, Math.max(0, column + across));
      const y = Math.min(rows - 1, Math.max(0, row + down));
      count += cells[y * columns + x] as number;
    }
  }
  return count;
}

function locate(layer: Layer): Figure | null {
  const { data, width, height } = layer;
  let [left, top, right, bottom] = [width, height, -1, -1];
  const solid = (x: number, y: number) => (data[(y * width + x) * 4 + 3] as number) > 127;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      if (!solid(x, y)) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  if (right - left < width * 0.05 || bottom - top < height * 0.05) return null;
  let [sum, count] = [0, 0];
  for (let y = top; y < top + (bottom - top) * 0.15; y += 2) {
    for (let x = left; x <= right; x += 2) {
      if (!solid(x, y)) continue;
      sum += x;
      count += 1;
    }
  }
  return {
    ...layer,
    left,
    top,
    right,
    bottom,
    headX: count > 0 ? sum / count : (left + right) / 2,
    cropped: bottom > height * 0.985,
  };
}
