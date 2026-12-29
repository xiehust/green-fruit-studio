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
      {problem && (
        <Notice tone="error">
          <p>{problem}</p>
        </Notice>
      )}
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

/** 一次操作没有成功的原因，写在按钮旁边。没有问题时不显示。 */
export function Problem({ text }: { text: string }) {
  if (!text) return null;
  return (
    <Notice tone="error">
      <p>{text}</p>
    </Notice>
  );
}
