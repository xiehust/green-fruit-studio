import type { BatchBlocked, BatchPlace, BatchQuote } from '@green-fruit/shared';
import { Save } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { type UnsavedShot, useUnsavedShots } from '../shot/UnsavedShot.tsx';
import { Button } from '../ui/Button.tsx';
import { Notice } from '../ui/Notice.tsx';
import { shotsLabel } from './words.ts';

/** 人选了什么。content 是选的时候写的内容，又改了就要重新问。 */
type Answer = { kind: 'original' | 'saved'; shots: readonly UnsavedShot[]; content: string };

const contentOf = (shots: readonly UnsavedShot[]) =>
  JSON.stringify(shots.map(({ id, content }) => [id, content]));

/** 改了镜头的内容就可能解决的原因。用不了模型之类的，保存了也没有用。 */
const FIXABLE: readonly BatchPlace['kind'][] = [
  ...(['shot', 'english', 'speech', 'look', 'character', 'voice'] as const),
];
/** 现在不能做，但保存之后可能就能做了。已经有任务在做、或者停着的，这一次怎么都不会做。 */
const mayBeFixed = ({ reasons }: BatchBlocked) =>
  !reasons.some(({ place }) => place.kind === 'job' || place.kind === 'held') &&
  reasons.some(({ place }) => FIXABLE.includes(place.kind));

/**
 * 要做的镜头里，有写了还没保存的：先问是保存再报价，还是按上次保存的内容做。没有选之前不能提交，
 * 不然花了钱，做出来的是旧内容，保存之后马上又过期。
 */
export function useUnsavedChoice(
  quote: BatchQuote | null,
  isOpen: boolean,
  read: () => Promise<boolean>,
) {
  const all = useUnsavedShots();
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [saving, setSaving] = useState(false);
  // 勾掉的、已经有候选的、正在做的，这一次都不会做，不用问。
  const inQuote = new Set(
    [
      ...(quote?.items.filter(({ included }) => included) ?? []),
      ...(quote?.blocked.filter(mayBeFixed) ?? []),
    ].flatMap(({ shots }) => shots.map(({ id }) => id)),
  );
  const shots = all.filter(({ id }) => inQuote.has(id));
  const isAnswered = answer?.kind === 'original' && answer.content === contentOf(shots);

  // 不是在这里存上的，例如打开之前刚点过保存，也要按新的内容重新报价。
  const before = useRef(all);
  useEffect(() => {
    const isGone = before.current.some(({ id }) => !all.some((one) => one.id === id));
    before.current = all;
    if (isGone && isOpen && !saving) void read();
  }, [all, isOpen, saving, read]);
  /** 刚才在这里存的，真的都存上了。没存上又勾掉的不算。 */
  const isSaved =
    answer?.kind === 'saved' && !answer.shots.some(({ id }) => all.some((one) => one.id === id));

  return {
    /** 还没有选，或者正在保存、重新报价。这时不能提交。 */
    isAsking: saving || (shots.length > 0 && !isAnswered),
    shots,
    answer,
    isSaved,
    saving,
    keepOriginal: () => setAnswer({ kind: 'original', shots, content: contentOf(shots) }),
    save: async () => {
      setAnswer({ kind: 'saved', shots, content: contentOf(shots) });
      setSaving(true);
      for (const shot of shots) await shot.save();
      await read();
      setSaving(false);
    },
    reset: () => setAnswer(null),
  };
}

/**
 * 选过之后留在原处，只换说明：收起来的话，下面的付费按钮会移动，双击的第二下可能正好点到它。
 */
export function UnsavedChoice({
  choice: { isAsking, shots, answer, isSaved, saving, keepOriginal, save },
}: {
  choice: ReturnType<typeof useUnsavedChoice>;
}) {
  const isUnsaved = shots.length > 0;
  if (!isUnsaved && !isSaved && !saving) return null;
  const names = shotsLabel(isUnsaved ? shots : (answer?.shots ?? []));
  const problems = answer?.kind === 'saved' && !saving ? shots.map(({ problem }) => problem) : [];
  const isSaving = saving || shots.some((shot) => shot.saving);
  return (
    <Notice tone={isAsking ? 'warning' : 'info'} label="没保存的镜头">
      <p role="status">
        {saving ? (
          `正在保存${names}，重新报价…`
        ) : !isUnsaved ? (
          `${names} 存好了，价格是按新的内容算的。`
        ) : !isAsking ? (
          `按${names} 上次保存的内容做，没保存的改动不会用上，还留在页面里。`
        ) : problems.length > 0 ? (
          <>
            <strong>{names} 没有存上：</strong>
            {problems.filter(Boolean).join('；') || '请再试一次'}。可以关掉这个框，到镜头那里处理。
          </>
        ) : (
          <>
            <strong>{names} 有没保存的改动。</strong>
            现在的报价是按上次保存的内容算的，做出来的也是。
          </>
        )}
      </p>
      <div className="actions">
        <Button
          size="small"
          icon={Save}
          disabled={isSaving || !isUnsaved}
          onClick={() => void save()}
        >
          保存再报价
        </Button>
        <Button size="small" disabled={isSaving || !isAsking} onClick={keepOriginal}>
          不保存，按原来的报
        </Button>
      </div>
    </Notice>
  );
}
