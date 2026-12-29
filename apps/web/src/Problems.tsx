import { type ReactNode, useEffect, useRef } from 'react';
import { scrollByPage } from './ui/movement.ts';
import { Notice } from './ui/Notice.tsx';

/** 新建页的错误，以及“之前那次其实已经建好”的提示，和 useCreate 配合使用。 */
export function CreateProblems({
  problem,
  earlier,
}: {
  problem: string;
  earlier: { name: string; path: string } | null;
}) {
  return (
    <>
      <Problem text={problem} />
      {earlier && (
        <Notice tone="warning" role="alert">
          <p>
            之前那次其实已经建好了，但内容和你现在填的不同。现在填的还没有保存，请打开已建好的修改。
          </p>
          <p>
            <a href={earlier.path} target="_blank" rel="noreferrer">
              打开“{earlier.name}”
            </a>
          </p>
        </Notice>
      )}
    </>
  );
}

/** 一次操作没有成功的原因，写在按钮旁边。没有问题时不显示；出现时如果在屏幕外，就滚过去。children 写去哪里处理。 */
export function Problem({ text, children }: { text: string; children?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (text) scrollByPage(box.current, { block: 'nearest' });
  }, [text]);
  if (!text) return null;
  return (
    <div ref={box} className="problem">
      <Notice tone="error">
        <p>{text}</p>
        {children}
      </Notice>
    </div>
  );
}
