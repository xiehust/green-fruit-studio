import type { DraftShot, ScriptSource } from '@green-fruit/shared';

export interface SplitPlace {
  paragraph: number;
  at: number;
  /** 从这里开始的一小句。 */
  text: string;
}

/** 一个镜头可以从哪里拆开：每一段的开头，和每一小句的开头。第一个不算，前面没有内容。 */
export function splitPlaces({ paragraphs, infos }: ScriptSource, shot: DraftShot): SplitPlace[] {
  const places = shot.paragraphs.flatMap((paragraph) => {
    const text = paragraphs[paragraph - 1] ?? '';
    const { speech = [], maybe = [] } = infos[paragraph - 1] ?? {};
    const pieces: SplitPlace[] = [];
    for (const match of text.matchAll(/[^。！？；!?;…，,]+[。！？；!?;…，,”"」』）)]*/g)) {
      const at = pieces.length === 0 ? 0 : match.index;
      // 只有标点和空白的不单独算一句。
      if (/[\p{L}\p{N}]/u.test(match[0])) pieces.push({ paragraph, at, text: match[0].trim() });
    }
    // “陆沉：”不能单独留在前一个镜头里。
    const spokenFrom = [...speech, ...maybe].find((span) => span.label !== '')?.start ?? 0;
    return pieces.filter(({ at }) => at === 0 || at > spokenFrom);
  });
  return places.slice(1);
}
