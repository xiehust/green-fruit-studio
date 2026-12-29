import type { ActionEdit } from './rescript.ts';
import type { Span } from './script.ts';
import { diffText, mapSpans } from './script-diff.ts';

/** 一个镜头的动作的一处决定：照着换掉几处，或者主人把整个动作写成这样。 */
export type ActionPart = { edits: readonly ActionEdit[] } | { own: string };

export const editAction = (action: string, edits: readonly ActionEdit[]) =>
  [...edits]
    .sort((a, b) => b.start - a.start || b.end - a.end)
    .reduce(
      (text, { start, end, text: words }) => text.slice(0, start) + words + text.slice(end),
      action,
    )
    .trim();

/**
 * 同一个镜头的动作有几处决定时，合成一份，每一处都留着。改到了同一个地方、合不起来的返回 null，由主人
 * 写成一样的。
 */
export function combineActions(action: string, parts: readonly ActionPart[]): string | null {
  const owns = [...new Set(parts.flatMap((part) => ('own' in part ? part.own : [])))];
  const follows = parts.flatMap((part) => ('edits' in part ? part.edits : []));
  // 主人写的里面已经改成这样了的，不用再改。
  const isDone = (edit: ActionEdit) =>
    owns.some((own) => {
      const [span] = mapSpans(action, own, [edit]);
      return edit.text === '' ? !span : span && own.slice(span.start, span.end) === edit.text;
    });
  const left = follows.filter((edit) => !isDone(edit));
  const [only, ...others] = owns;
  if (only === undefined) return editAction(action, left);
  if (others.length === 0 && left.length === 0) return only;
  const all: ActionEdit[] = [...left];
  for (const edit of owns.flatMap((own) => editsBetween(action, own))) {
    const isSame = (one: ActionEdit) =>
      one.start === edit.start && one.end === edit.end && one.text === edit.text;
    if (all.some(isSame)) continue;
    if (all.some((one) => touches(one, edit))) return null;
    all.push(edit);
  }
  return editAction(action, all);
}

/** 占着同样的字，或者加在同一个地方。 */
const touches = (a: Span, b: Span) =>
  (a.start < b.end && b.start < a.end) || (a.start === b.start && a.end === b.end);

function editsBetween(action: string, own: string): ActionEdit[] {
  const edits: ActionEdit[] = [];
  let at = 0;
  let last: ActionEdit | null = null;
  for (const { kind, text } of diffText(action, own)) {
    if (kind === 'same') {
      at += text.length;
      last = null;
      continue;
    }
    if (!last) {
      last = { start: at, end: at, text: '' };
      edits.push(last);
    }
    if (kind === 'added') last.text += text;
    else {
      at += text.length;
      last.end = at;
    }
  }
  return edits;
}
