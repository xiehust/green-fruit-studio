import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Button } from './ui/Button.tsx';
import { scrollByPage } from './ui/movement.ts';
import { Notice } from './ui/Notice.tsx';
import { PaidPriceContext } from './ui/paid.ts';

/** 付费按钮现在要做的是什么、多少钱。每一项都要写，少一项就不能通过类型检查。 */
export interface Offer {
  /** 给人看的，写全模型、个数和价格，例如“MAGI-2（批量），1.50 元”。还没有读到现在的价格时为 null。 */
  text: string | null;
  /** 要做的是哪些，例如镜头、集和模型的编号。它和 text 有一处不同，就算变了。 */
  items: unknown;
  /** 会真的花钱。模拟的变了不用停，变成真的才停。 */
  isReal: boolean;
  /** 人在这里选的。它变了之后的新价格，是人自己改出来的，不用再问。要按它重新读价格的，读到之后才能变。 */
  choice: string;
  /**
   * 人在这里的选择影响不到的，例如每段的时长，写成给人看的字。选择和它同时变了，也要停住并说明，因为新的
   * 价格不全是人自己改出来的。
   */
  facts?: Facts;
}
export type Facts = Readonly<Record<string, string>>;

/** 人看过、可以付的是哪一份。 */
interface Agreed {
  text: string;
  key: string;
  choice: string;
  facts: Facts;
  /** 刚刚按新的价格点过时，原来的是什么，以及同时变了什么。 */
  before: string | null;
  changes: readonly string[];
}

/**
 * 付费按钮所在的内容会整块重建时，把看过的价格记在外面不会重建的地方，例如 ShotProvider：页面自己换了镜头，
 * 按钮也要停住。人自己换的，由外面清掉。
 */
export type PriceMemory = RefObject<Agreed | null>;
export const PriceMemoryContext = createContext<PriceMemory | null>(null);

/** 眼前还没有付费按钮。把它记下来，之后按钮自己冒出来时也会停住。text 写给人看的，例如“没有要你确认的”。 */
export const nothingToPay = (text: string): Agreed => ({
  ...{ text, key: '', choice: '', facts: {} },
  ...{ before: null, changes: [] },
});

/** 现在有、原来也有，但是不一样了的。新加的和不要了的不算，那是人选的。 */
const describeChanges = (before: Facts, now: Facts) =>
  Object.entries(now).flatMap(([name, value]) => {
    const old = before[name];
    return old === undefined || old === value ? [] : [`${name}从 ${old}变成了 ${value}`];
  });

/**
 * 付费按钮和它的说明，都放在这里面。
 *
 * 按钮上的内容自己变了时，先停住：刷新、任务做完、别的窗口改动，都可能让按钮在原位换成另一个价格，正要点下去
 * 的人来不及看。这时在按钮上面说明，在另一个位置点一下才恢复。里面的付费按钮自己会停，不用另外写。
 */
export function PriceHold({ offer, children }: { offer: Offer; children: ReactNode }) {
  const { text, isReal, choice, facts = {} } = offer;
  const key = JSON.stringify([text, offer.items]);
  const memory = useContext(PriceMemoryContext);
  // 重建不是人选的，所以原来选的不算变过。
  const [agreed, setAgreed] = useState<Agreed | null>(() =>
    memory?.current ? { ...memory.current, choice } : null,
  );
  useEffect(() => {
    if (memory && agreed) memory.current = agreed;
  }, [memory, agreed]);

  const isChanged = text !== null && agreed !== null && agreed.key !== key;
  const isChosen = agreed?.choice !== choice;
  const changes = agreed && isChosen ? describeChanges(agreed.facts, facts) : [];
  const isHeld = isChanged && isReal && (!isChosen || changes.length > 0);
  if (text !== null && !isHeld && (!agreed || isChanged || isChosen)) {
    setAgreed({ text, key, choice, facts, before: null, changes: [] });
  }
  const agree = (before: string | null) => {
    if (text !== null) setAgreed({ text, key, choice, facts, before, changes });
  };
  const price = {
    isHeld,
    // 已经提交了，不用再说刚才变过。
    onPaid: () => setAgreed((now) => now && { ...now, before: null }),
  };
  return (
    <>
      <HoldNotice
        isHeld={isHeld}
        before={isHeld ? agreed.text : (agreed?.before ?? null)}
        now={isHeld ? text : (agreed?.text ?? null)}
        changes={isHeld ? changes : (agreed?.changes ?? [])}
        accept={() => agree(agreed?.text ?? null)}
        skip={() => agree(null)}
      />
      <PaidPriceContext value={price}>{children}</PaidPriceContext>
    </>
  );
}

/** 说明刚出现时，确认的按钮可能正好在鼠标下面。这么久之内按下去的，是本来要点付费的那一下，不算数。 */
const READ_MS = 1000;

/**
 * 说明刚才是多少、现在是多少，点一下才恢复付费按钮。
 *
 * 点过之后留在原处，只是按钮变灰：收起来的话下面或上面的内容会移动，付费按钮可能正好移到鼠标下面，双击
 * 就付了；焦点也不会丢。
 */
function HoldNotice({
  isHeld,
  before,
  now,
  changes,
  accept,
  skip,
}: {
  isHeld: boolean;
  before: string | null;
  now: string | null;
  changes: readonly string[];
  accept: () => void;
  /** 变的时候人看不到这个按钮，就当成第一次看到。 */
  skip: () => void;
}) {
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
    if (wasInView.current) scrollByPage(box, { block: 'nearest' });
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
            {changes.length > 0 ? (
              <>
                <strong>你改了选项，同时{describeFew(changes)}。</strong>刚才是 {before}；现在是{' '}
                {now}。
              </>
            ) : before === now ? (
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

/** 一次变了很多时只写前两处。 */
const describeFew = (changes: readonly string[]) =>
  changes.length > 2
    ? `${changes.slice(0, 2).join('，')}，一共变了 ${changes.length} 处`
    : changes.join('，');
