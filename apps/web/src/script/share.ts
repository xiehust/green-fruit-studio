type Item = Record<string, unknown>;
const isObject = (value: unknown): value is Item => typeof value === 'object' && value !== null;

/**
 * 内容没有变的部分沿用原来的对象。改一个镜头时，其余几百个镜头就不用重新画。
 * 列表里有编号的按编号对应，所以中间插进一个，后面的也不受影响。
 */
export function share<T>(previous: T, next: T): T {
  if (Object.is(previous, next)) return previous;
  if (Array.isArray(previous) && Array.isArray(next)) {
    const byId = new Map(previous.flatMap((one) => (isObject(one) ? [[one.id, one]] : [])));
    const items = next.map((one, index) =>
      share(isObject(one) && 'id' in one ? byId.get(one.id) : previous[index], one),
    );
    const isSame =
      items.length === previous.length && items.every((one, index) => one === previous[index]);
    return (isSame ? previous : items) as T;
  }
  if (!isObject(previous) || !isObject(next) || Array.isArray(previous) || Array.isArray(next)) {
    return next;
  }
  const keys = Object.keys(next);
  const entries = keys.map((key) => [key, share(previous[key], (next as Item)[key])] as const);
  const isSame =
    keys.length === Object.keys(previous).length &&
    entries.every(([key, value]) => value === previous[key]);
  return isSame ? previous : (Object.fromEntries(entries) as T);
}
