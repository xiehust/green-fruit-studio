import { ApiError } from '../../errors.ts';
import type { Call } from '../call.ts';
import type { Editable, UndoDraft } from '../undo.ts';

/** 照读到的那一版改几个字段，并记下怎样改回去。 */
export async function edit<T extends { version: number; saveId: string }>(
  call: Call,
  what: Editable,
  id: string,
  version: number | undefined,
  fields: Record<string, unknown>,
): Promise<{ before: T; after: T; undo: UndoDraft }> {
  const url = `/api/${what}/${id}`;
  const changed = Object.keys(fields).filter((key) => fields[key] !== undefined);
  if (changed.length === 0) throw new ApiError(400, 'invalid_input', '没有要修改的内容');
  const before = await call<T>('GET', url);
  const after = await call<T>('PATCH', url, {
    version: requireVersion(version),
    saveId: crypto.randomUUID(),
    ...fields,
  });
  return {
    before,
    after,
    undo: {
      kind: 'edit',
      what,
      id,
      saveId: after.saveId,
      before: pick(before, changed),
      beforeSaveId: before.saveId,
    },
  };
}

function requireVersion(version: number | undefined): number {
  if (version !== undefined) return version;
  throw new ApiError(400, 'invalid_input', '修改时要带上读到的 version，先读一遍再改');
}

const pick = <T extends object>(from: T, keys: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(from).filter(([key]) => keys.includes(key)));
