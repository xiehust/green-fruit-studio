import { useRef } from 'react';
import { Button } from '../ui/Button.tsx';
import { Notice } from '../ui/Notice.tsx';
import type { Clash } from './edits.ts';

/** 改写的时候，同一个地方在别处也改过。两边的都写出来，由主人选，不悄悄盖掉哪一个。 */
export function Clashes<E>({
  clashes,
  onChoose,
}: {
  clashes: readonly Clash<E>[];
  onChoose: (edits: E) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  if (clashes.length === 0) return null;
  const choose = (edits: E) => {
    // 选过之后按钮就没有了，焦点移到下一处；都选完了，移到保存的按钮，不会掉回页面开头。
    const form = box.current?.closest('form');
    onChoose(edits);
    requestAnimationFrame(() => {
      const next = '.script-clashes button, button[type=submit]';
      form?.querySelector<HTMLElement>(next)?.focus();
    });
  };
  return (
    <div ref={box}>
      <Notice tone="warning" role="alert">
        <p>你改写的时候，这里在别处也改过。用哪一个？</p>
        <ul className="script-clashes">
          {clashes.map(({ key, label, mine, theirs, keepMine, takeTheirs }) => (
            <li key={key}>
              <p>
                <strong>{label}</strong>
              </p>
              <p>你写的：{mine}</p>
              <p>{theirs === null ? '它现在已经不在了' : `现在的：${theirs}`}</p>
              <div className="actions">
                {theirs !== null && (
                  <Button size="small" onClick={() => choose(keepMine())}>
                    用我写的
                  </Button>
                )}
                <Button size="small" onClick={() => choose(takeTheirs())}>
                  {theirs === null ? '不改它了' : '用现在的'}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </Notice>
    </div>
  );
}
