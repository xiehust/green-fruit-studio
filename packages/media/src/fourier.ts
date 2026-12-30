/** 快速傅里叶变换，直接改传进来的两个数组。size 必须是 2 的整数次方。最里面的循环要跑几亿次，所以写得朴素。 */
export function createTransform(size: number) {
  const bits = Math.log2(size);
  const cos = Float64Array.from({ length: size / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / size));
  const sin = Float64Array.from({ length: size / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / size));
  const reversed = new Uint32Array(size);
  for (let index = 1; index < size; index += 1) {
    reversed[index] = ((reversed[index >> 1] ?? 0) >> 1) | ((index & 1) << (bits - 1));
  }
  const swap = (values: Float64Array, a: number, b: number) => {
    const value = values[a] as number;
    values[a] = values[b] as number;
    values[b] = value;
  };
  return (re: Float64Array, im: Float64Array) => {
    for (let index = 0; index < size; index += 1) {
      const other = reversed[index] as number;
      if (other <= index) continue;
      swap(re, index, other);
      swap(im, index, other);
    }
    for (let half = 1; half < size; half *= 2) {
      const step = size / (half * 2);
      for (let start = 0; start < size; start += half * 2) {
        for (let k = 0; k < half; k += 1) {
          const a = start + k;
          const b = a + half;
          const c = cos[k * step] as number;
          const s = sin[k * step] as number;
          const x = re[b] as number;
          const y = im[b] as number;
          const tx = x * c + y * s;
          const ty = y * c - x * s;
          const ax = re[a] as number;
          const ay = im[a] as number;
          re[b] = ax - tx;
          im[b] = ay - ty;
          re[a] = ax + tx;
          im[a] = ay + ty;
        }
      }
    }
  };
}
