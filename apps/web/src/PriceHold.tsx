import { useEffect, useRef, useState } from 'react';
import { Button } from './ui/Button.tsx';
import { Notice } from './ui/Notice.tsx';

/** 付费按钮现在要做的是什么、多少钱。 */
interface Offer {
  /** 给人看的，例如“MAGI-2（批量），1.50 元”。还没有读到现在的价格时为 null。 */
  text: string | null;
  /** 只要有一处不同就算变了：价格、个数、模型、镜头。 */
  key: string;
  /** 会真的花钱。模拟的变了不用停，变成真的才停。 */
  isReal: boolean;
  /** 人在这里选的。它变了之后的新价格，是人自己改出来的，不用再问。 */
  choice: string;
}

export interface PriceHold {
  /** 价格不是人在这里改的，付费按钮先不能点。 */
  isHeld: boolean;
  before: string | null;
  now: string | null;
  accept: () => void;
  /** 变的时候人看不到这个按钮，就当成第一次看到。 */
  skip: () => void;
  /** 已经提交了，不用再说刚才变过。 */
  forget: () => void;
}

interface Agreed {
  text: string;
  key: string;
  choice: string;
  /** 刚刚按新的价格点过时，原来的是什么。 */
  before: string | null;
}

/**
 * 付费按钮上的内容自己变了时，先停住：刷新、任务做完、别的窗口改动，都可能让按钮在原位换成另一个价格，
 * 正要点下去的人来不及看。和 `<PriceHoldNotice>` 一起用，在另一个位置点一下才恢复。
 */
export function usePriceHold({ text, key, isReal, choice }: Offer): PriceHold {
  const [agreed, setAgreed] = useState<Agreed | null>(null);
  const isChanged = text !== null && agreed !== null && agreed.key !== key;
  const isHeld = isChanged && isReal && agreed.choice === choice;
  if (text !== null && !isHeld && (!agreed || isChanged || agreed.choice !== choice)) {
    setAgreed({ text, key, choice, before: null });
  }
  const agree = (before: string | null) => {
    if (text !== null) setAgreed({ text, key, choice, before });
  };
  return {
    isHeld,
    before: isHeld ? agreed.text : (agreed?.before ?? null),
    now: isHeld ? text : (agreed?.text ?? null),
    accept: () => agree(agreed?.text ?? null),
    skip: () => agree(null),
    forget: () => setAgreed((now) => now && { ...now, before: null }),
  };
}

/** 说明刚出现时，确认的按钮可能正好在鼠标下面。这么久之内按下去的，是本来要点付费的那一下，不算数。 */
const READ_MS = 1000;

/**
 * 说明刚才是多少、现在是多少，点一下才恢复付费按钮。
 *
 * 点过之后留在原处，只是按钮变灰：收起来的话下面或上面的内容会移动，付费按钮可能正好移到鼠标下面，双击
 * 就付了；焦点也不会丢。
 */
export function PriceHoldNotice({ hold }: { hold: PriceHold }) {
  const { isHeld, before, now, accept, skip } = hold;
  const place = useRef<HTMLDivElement>(null);
  /** 变之前在不在屏幕里。变了之后上面的内容可能更长，按钮已经被推出去了，那时再看就晚了。 */
  const wasInView = useRef(false);
  useEffect(() => {
    if (!place.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      wasInView.current = entry?.isIntersecting ?? false;
    });
    observer.observe(place.current);
    return () => observer.disconnect();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在刚停住、或者又变了时看一次
  useEffect(() => {
    const box = place.current;
    if (!isHeld || !box) return;
    if (!box.checkVisibility({ visibilityProperty: true })) return skip();
    // 正看着按钮的人要看得到说明；看着别处的人，不把页面从眼前滚走。
    if (wasInView.current) box.scrollIntoView({ block: 'nearest' });
  }, [isHeld, now]);
  /** 出现了一会儿、可以点了的是哪一次。 */
  const [ready, setReady] = useState<string | null>(null);
  useEffect(() => {
    if (!isHeld) return setReady(null);
    const timer = setTimeout(() => setReady(now), READ_MS);
    return () => clearTimeout(timer);
  }, [isHeld, now]);
  return (
    <div ref={place} role="status" className="price-hold">
      {before !== null && (
        <Notice tone="warning">
          <p>
            {before === now ? (
              <>
                <strong>要做的内容刚刚变了，</strong>金额没有变：{now}。
              </>
            ) : (
              <>
                <strong>价格或要做的内容刚刚变了：</strong>刚才是 {before}；现在是 {now}。
              </>
            )}
          </p>
          <div className="actions">
            <Button size="small" disabled={!isHeld || ready !== now} onClick={accept}>
              按现在的价格
            </Button>
          </div>
        </Notice>
      )}
    </div>
  );
}
