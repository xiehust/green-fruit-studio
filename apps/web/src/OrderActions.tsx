import { api } from './api.ts';
import { ignoreNotFound, useAction } from './useAction.ts';

/** 一集、一场或一个镜头的上移、下移和删除。 */
export function OrderActions({
  url,
  name,
  index,
  siblings,
  warning,
  onChanged,
}: {
  url: string;
  /** 用在按钮的说明里，例如“镜头 3”。 */
  name: string;
  index: number;
  /** 同一级全部内容的编号，按现在的顺序。 */
  siblings: string[];
  /** 删除前的提醒。 */
  warning: string;
  onChanged: () => Promise<void>;
}) {
  const { run, busy, problem } = useAction();
  const move = (after: string | null) =>
    run('移动', async () => {
      await api('POST', `${url}/move`, { body: { after } });
      await onChanged();
    });
  function remove() {
    if (!window.confirm(`删除${name}？${warning}`)) return;
    void run('删除', async () => {
      await api('DELETE', url).catch(ignoreNotFound);
      await onChanged();
    });
  }
  return (
    <>
      <div className="actions small">
        <button
          type="button"
          aria-label={`上移${name}`}
          disabled={busy || index === 0}
          onClick={() => void move(siblings[index - 2] ?? null)}
        >
          ↑
        </button>
        <button
          type="button"
          aria-label={`下移${name}`}
          disabled={busy || index === siblings.length - 1}
          onClick={() => void move(siblings[index + 1] ?? null)}
        >
          ↓
        </button>
        <button type="button" aria-label={`删除${name}`} disabled={busy} onClick={remove}>
          删除
        </button>
      </div>
      {problem && (
        <p className="notice error" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}
