/**
 * 表单里填的内容。只记住主人真的改过的字段，和改的时候那个字段原来是什么；没有碰过的一直
 * 跟着最新的内容走，保存时也不发，所以不会把别处刚改好的写回去。
 */

export interface Edit<T> {
  /** 改的时候原来是什么。和现在的不同，就是别处也改过。 */
  from: T;
  to: T;
}
export type Edits<V> = { [K in keyof V]?: Edit<V[K]> };

/** 首尾的空白和勾选的先后不算不同。 */
const plain = (value: unknown) =>
  Array.isArray(value)
    ? [...value].sort().join()
    : typeof value === 'string'
      ? value.trim()
      : value;
export const isSame = (a: unknown, b: unknown) => plain(a) === plain(b);

const keysOf = <V extends object>(edits: Edits<V>) => Object.keys(edits) as (keyof V & string)[];

/** 表单里显示的：改过的用写的，其余的用最新的。 */
export function shownOf<V extends object>(live: V, edits: Edits<V>): V {
  const shown = { ...live };
  for (const key of keysOf(edits)) {
    const edit = edits[key];
    if (edit) shown[key] = edit.to;
  }
  return shown;
}

/** 要保存的：改过、而且和现在不同的。 */
export function changedOf<V extends object>(live: V, edits: Edits<V>): Partial<V> {
  const changed: Partial<V> = {};
  for (const key of keysOf(edits)) {
    const edit = edits[key];
    if (edit && key in live && !isSame(edit.to, live[key])) changed[key] = edit.to;
  }
  return changed;
}

export function change<V extends object>(live: V, edits: Edits<V>, next: Partial<V>): Edits<V> {
  const changed = { ...edits };
  for (const key of keysOf<V>(next as Edits<V>)) {
    const to = next[key] as V[keyof V & string];
    const from = edits[key]?.from ?? live[key];
    // 和现在的一样，就算没有改过。文字要一个不差，不然刚打的空格会不见。
    const isLive = Array.isArray(to) ? isSame(to, live[key]) : to === live[key];
    if (isLive) delete changed[key];
    else changed[key] = { from, to };
  }
  return changed;
}

/** 同一个字段两边都改了，要主人选。E 是整个表单填的内容。 */
export interface Clash<E> {
  key: string;
  /** 例如“动作”“‘走吧。’的语气”。 */
  label: string;
  mine: string;
  /** 现在的内容。它已经不在了时为 null。 */
  theirs: string | null;
  keepMine: () => E;
  takeTheirs: () => E;
}

/** live 为 null，或者里面没有这个字段：要改的东西已经不在了。 */
export function findClashesIn<V extends object, E>(
  live: V | null,
  edits: Edits<V>,
  {
    label,
    show,
    save,
  }: {
    label: (key: keyof V & string) => string;
    show: (key: keyof V & string, value: unknown) => string;
    save: (next: Edits<V>) => E;
  },
): Clash<E>[] {
  return keysOf(edits).flatMap((key) => {
    const edit = edits[key];
    if (!edit) return [];
    const isThere = live !== null && key in live;
    if (isThere && (isSame(live[key], edit.from) || isSame(live[key], edit.to))) return [];
    const { [key]: _, ...rest } = edits;
    return [
      {
        key: label(key),
        label: label(key),
        mine: show(key, edit.to),
        theirs: isThere ? show(key, live[key]) : null,
        keepMine: () =>
          save(isThere ? { ...edits, [key]: { from: live[key], to: edit.to } } : edits),
        takeTheirs: () => save(rest as Edits<V>),
      },
    ];
  });
}
/** 空的字段写成“空的”，不然看不出来。 */
export const showText = (value: unknown) => (value === '' ? '空的' : String(value));
