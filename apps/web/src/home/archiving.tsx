import { Archive, Undo2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  archiveWorks,
  describeBack,
  describeLeft,
  type JustArchived,
  namesOf,
  restoreWorks,
} from '../archive/actions.ts';
import { Problem } from '../Problems.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { Notice } from '../ui/Notice.tsx';
import { notify } from '../ui/Toast.tsx';
import { useAction } from '../useAction.ts';

const FOCUS_CHECK_MS = 50;
const FOCUS_SETTLED_MS = 800;

export type Archiving = ReturnType<typeof useArchiving>;

/**
 * 在首页归档，和马上撤销。放在作品列表外面：归档了最后一部，列表就没有了，撤销还要在。
 */
export function useArchiving(refresh: () => Promise<void>) {
  /** 刚归档的，到主人关掉或者又归档了别的为止。 */
  const [recent, setRecent] = useState<JustArchived>([]);
  const { run, busy, problem } = useAction();
  return {
    recent,
    busy,
    problem,
    /** 返回做成了没有。 */
    archive: async (ids: readonly string[]): Promise<boolean> => {
      let isDone = false;
      await run('归档', async () => {
        setRecent(await archiveWorks(ids));
        isDone = true;
        await refresh();
      });
      return isDone;
    },
    undo: () =>
      run('取回来', async () => {
        notify(describeBack(await restoreWorks(recent.map(({ id }) => id))));
        setRecent([]);
        await refresh();
      }),
    close: () => setRecent([]),
  };
}

/** 归档好了，还有什么没完，和撤销。写在页面里，不会自己消失。 */
export function ArchivingNotice({
  archiving: { recent, busy, problem, undo, close },
}: {
  archiving: Archiving;
}) {
  const left = describeLeft(recent);
  const undoButton = useRef<HTMLButtonElement>(null);
  // 刚点的菜单或者按钮跟着不见了，焦点会掉到页面最上面。放到“撤销”上，用键盘的人马上能反悔。
  useEffect(() => {
    if (recent.length === 0) return;
    // 菜单要一会儿才收完，收完时才丢掉焦点，所以多看几次。
    const check = () => {
      const focused = document.activeElement;
      const isLost = !focused || focused === document.body || focused.closest('[role=menu]');
      if (isLost) undoButton.current?.focus({ preventScroll: true });
    };
    const timer = setInterval(check, FOCUS_CHECK_MS);
    const stop = setTimeout(() => clearInterval(timer), FOCUS_SETTLED_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [recent]);
  return (
    <>
      <Problem text={problem} />
      {recent.length > 0 && (
        <Notice tone="success" label="刚归档的">
          <div className="just-archived">
            <p role="status">
              已归档{namesOf(recent)}。{left && `${left}。`}
            </p>
            <Button
              ref={undoButton}
              size="small"
              icon={Undo2}
              disabled={busy}
              onClick={() => void undo()}
            >
              撤销
            </Button>
            <IconButton size="small" icon={X} label="关闭" onClick={close} />
          </div>
        </Notice>
      )}
    </>
  );
}

/** 去看归档了的。一部都没有归档过就不显示。 */
export const ArchivedLink = ({ count }: { count: number }) =>
  count > 0 && (
    <Link to="/works/archived" className="archived-link">
      <Archive size={14} aria-hidden />
      已归档 {count}
    </Link>
  );
