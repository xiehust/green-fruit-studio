import type { ReactNode } from 'react';
import { Button } from '../ui/Button.tsx';
import { Notice } from '../ui/Notice.tsx';
import type { BreakdownEditor } from './useBreakdown.ts';
import type { Rewriting } from './useRewriting.ts';

/**
 * 没有存上、没有做成的提示。固定在中间一栏的标题下面，不跟着镜头滚走。每一种各写各的：
 * 新的修改不会把还没处理的提示清掉。
 */
export function EditNotices({
  editor,
  rewriting: { orphan, dismissOrphan },
}: {
  editor: BreakdownEditor;
  rewriting: Rewriting;
}) {
  const { unsent, lost, problem } = editor;
  if (!unsent && !lost && !problem && !orphan) return null;
  return (
    <div className="script-notices">
      {problem && (
        <Notice tone="error">
          <p>{problem}</p>
          <Actions onDismiss={editor.dismissProblem} />
        </Notice>
      )}
      {unsent && (
        <Notice tone="error">
          <p>{unsent}</p>
          <Actions>
            <Button size="small" onClick={() => void editor.resend()}>
              再保存一次
            </Button>
          </Actions>
        </Notice>
      )}
      {lost && (
        <Notice tone="warning" role="alert">
          <p>{lost.text}</p>
          <Steps steps={lost.steps} />
          <Actions onDismiss={editor.dismissLost}>
            {lost.redo && (
              <Button size="small" onClick={editor.redoLost}>
                在最新的上面再做一次
              </Button>
            )}
          </Actions>
        </Notice>
      )}
      {orphan && (
        <Notice tone="warning" role="alert">
          <p>你正在改写的镜头已经不在了。你写的内容没有存上：</p>
          <Steps steps={orphan} />
          <Actions onDismiss={dismissOrphan} />
        </Notice>
      )}
    </div>
  );
}

function Actions({ onDismiss, children }: { onDismiss?: () => void; children?: ReactNode }) {
  return (
    <div className="actions">
      {children}
      {onDismiss && (
        <Button unlocked size="small" variant="quiet" onClick={onDismiss}>
          知道了
        </Button>
      )}
    </div>
  );
}

/** 没有存上的每一步写了什么，可以照着再改。 */
const Steps = ({ steps }: { steps: readonly string[] }) =>
  steps.length > 0 && (
    <ul className="script-lost">
      {steps.map((step, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 写好之后不会变，也可能有两步一样
        <li key={index}>{step}</li>
      ))}
    </ul>
  );
