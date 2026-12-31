import { type SegmentPreview, SPEAKING_LABELS, type Speaking } from '@green-fruit/shared';
import { api } from '../api.ts';
import { Problem } from '../Problems.tsx';
import { Select } from '../ui/Select.tsx';
import { useAction } from '../useAction.ts';

const HINTS: Record<Speaking, string> = {
  own: '不用先配音：画面和声音一次拍出来，台词照角色的标准音说，前后像同一个人，现场声也在里面。',
  dubbed: '先配好音，视频照着它对口型。用自己的录音时选这种。',
};
type Choice = Speaking | 'usual';

/** 有台词的这一段怎么拍，见 ADR 0032。选了马上保存。模型不能照标准音说的不显示。 */
export function SpeakingPicker({
  segmentId,
  preview: { speaking },
  onChanged,
}: {
  segmentId: string;
  preview: SegmentPreview;
  onChanged: () => Promise<unknown>;
}) {
  const { run, busy, problem } = useAction();
  if (!speaking) return null;
  const { own, workDefault, isUsed, missing } = speaking;
  const pick = (choice: Choice) => {
    const next = choice === 'usual' ? null : choice;
    if (busy || next === own) return;
    void run('换拍的方式', async () => {
      try {
        await api('POST', `/api/segments/${segmentId}/speaking`, {
          body: { speaking: next, replaces: own },
        });
      } finally {
        await onChanged();
      }
    });
  };
  const chosen = own ?? workDefault;
  return (
    <div className="stack">
      <Select
        label="台词怎么拍"
        value={own ?? 'usual'}
        options={[
          { value: 'usual', label: `跟作品：${SPEAKING_LABELS[workDefault]}` },
          { value: 'own', label: SPEAKING_LABELS.own },
          { value: 'dubbed', label: SPEAKING_LABELS.dubbed },
        ]}
        onChange={(value) => pick(value as Choice)}
        hint={`${HINTS[chosen]}${
          chosen === 'own' && !isUsed && missing.length > 0
            ? '还差的写在下面；配音都配好了的，先照配音拍。'
            : ''
        }`}
      />
      <Problem text={problem} />
    </div>
  );
}
