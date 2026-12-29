import type { Selection } from '@green-fruit/shared';
import { Check } from 'lucide-react';
import { api } from './api.ts';
import { Problem } from './Problems.tsx';
import { Button } from './ui/Button.tsx';
import { useAction } from './useAction.ts';

/** 选用一个候选，或者取消选用。换掉和取消都不会删除候选。 */
export function SelectButton({
  url,
  jobId,
  selection,
  name,
  onChanged,
}: {
  /** 生成段或台词的选用地址。 */
  url: string;
  jobId: string;
  selection: Selection | null;
  /** 用在按钮的说明里，例如“候选 2”。 */
  name: string;
  onChanged: () => Promise<void>;
}) {
  const { run, busy, problem } = useAction();
  const selected = selection?.jobId === jobId;
  const choose = () =>
    run(selected ? '取消选用' : '选用', async () => {
      try {
        await api('POST', url, {
          body: { jobId: selected ? null : jobId, replaces: selection?.jobId ?? null },
        });
      } finally {
        await onChanged();
      }
    });
  return (
    <>
      <Button
        size="small"
        variant={selected ? undefined : 'primary'}
        icon={selected ? undefined : Check}
        aria-label={`${selected ? '取消选用' : '选用'}${name}`}
        disabled={busy}
        onClick={() => void choose()}
      >
        {selected ? '取消选用' : '选用'}
      </Button>
      <Problem text={problem} />
    </>
  );
}

/** 谁在什么时候选的。 */
export const describeSelection = ({ by, at }: Selection) =>
  `${by} 于 ${new Date(at).toLocaleString('zh-CN')} 选用`;
