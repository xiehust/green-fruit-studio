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
  /** 会真的花钱。模拟的变了不用停。 */
  isReal: boolean;
  /**
   * 报价里会真的花钱的模型，正好是人刚刚在这里亲手选的那个。从模拟变成真的，只有这时才不停，别的一律停，不管人
   * 同时改了什么。
   */
  isPicked: boolean;
  /** 人在这里选的、改的。没有变过，新的价格就都不是人自己改出来的。要按它重新读价格的，读到之后才能变。 */
  choice: string;
  /**
   * 价格是由哪些事情定的：用哪个模型、多长、有几段。它们变了，又不能用人这次的改动解释时，也要停住并说明。
   * 人在这里选定的（例如批量里统一用的模型）不用写。
   */
  facts: Facts;
  /**
   * 服务器给的，和人的选择无关的内容，按段。它没有变，新的价格就都是人自己选出来的；变了就要停，不管人选了什么。
   * 报价的选项很多、靠 facts 比不全时用它。
   */
  basis?: Basis;
}
export type Basis = Readonly<
  Record<
    string,
    {
      name: string;
      fingerprint: string;
      /** 只用来说明这一段变了什么。 */
      details: Facts;
    }
  >
>;
/** 键用来认出是同一件事，条件不同的（例如换了模型之后的单价）要用不同的键，才不会拿来比。 */
export type Facts = Readonly<Record<string, Fact>>;
interface Fact {
  name: string;
  /** 给人看的。 */
  value: string;
  /** 拿什么来比，和给人看的不一样时才写，例如名字没有变、连接换了的模型。 */
  basis?: string;
  /** 换了另一种情形时怎么说，例如“和镜头 2 合成了一段”。key 没有变时仍写从多少变成多少。 */
  turn?: { key: string; text: string };
  /** 现在的值正好是人在这里选的、填的。 */
  isPicked?: boolean;
  /** 人这次统一选了别的，它现在不起作用，先不比。 */
  isUnused?: boolean;
}

/** 人看过、可以付的是哪一份。 */
export interface Agreed {
  text: string;
  key: string;
  isReal: boolean;
  /** 之前看过会真的花钱的价格。 */
  wasReal: boolean;
  choice: string;
  /** 见过的都留着：换了选项又换回来时，还能和当时的比。 */
  facts: Facts;
  basis: Basis;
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
  ...{ text, key: '', isReal: false, wasReal: false, choice: '', facts: {}, basis: {} },
  ...{ before: null, changes: [] },
});

const keyOf = ({ text, items }: Offer) => JSON.stringify([text, items]);

/** 付费按钮暂时收起来了（例如正在拆），先记下现在的价格，再出来时才知道变没变。还没有读到价格时为 null。 */
export const seenBefore = (offer: Offer): Agreed | null =>
  offer.text === null
    ? null
    : {
        ...{ basis: {}, ...offer, text: offer.text, key: keyOf(offer) },
        ...{ wasReal: offer.isReal, before: null, changes: [] },
      };

const basisOf = ({ value, basis = value }: Fact) => basis;
const isExplained = (old: Fact | undefined, fact: Fact) =>
  !old || fact.isPicked === true || fact.isUnused === true || basisOf(old) === basisOf(fact);
const pickExplained = (before: Facts, now: Facts): Facts =>
  Object.fromEntries(
    Object.entries(now).filter(([key, fact]) => {
      const old = before[key];
      return isExplained(old, fact) && !(old && fact.isUnused);
    }),
  );
/** 人这次的改动解释不了的变化。原来没有见过的不算。 */
const findUnexplained = (before: Facts, now: Facts): string[] =>
  Object.entries(now).flatMap(([key, fact]) => {
    const old = before[key];
    if (!old || isExplained(old, fact)) return [];
    if (old.turn && fact.turn && old.turn.key !== fact.turn.key) return [fact.turn.text];
    const gap = /[\w.]$/.test(old.value) ? ' ' : '';
    return [`${fact.name}从 ${old.value}${gap}变成了 ${fact.value}`];
  });

/** 哪些段多了、少了、变了。变了的尽量说清楚是什么。 */
function describeBasis(before: Basis, now: Basis): string[] {
  const list = (verb: string, names: string[]) =>
    names.length > 3
      ? [`${verb} ${names.length} 段`]
      : names.length > 0
        ? [`${verb}${names.join('、')}`]
        : [];
  const missingFrom = (one: Basis, other: Basis) =>
    Object.entries(other).flatMap(([id, { name }]) => (one[id] ? [] : [name]));
  const changed = Object.entries(now).flatMap(([id, { name, fingerprint, details }]) => {
    const old = before[id];
    if (!old || old.fingerprint === fingerprint) return [];
    const found = findUnexplained(old.details, details);
    return found.length > 0 ? found : [`${name} 改过`];
  });
  return [
    ...list('多了', missingFrom(before, now)),
    ...list('少了', missingFrom(now, before)),
    ...changed,
  ];
}

/** 记下看过的。没有变过价格的，还和原来的比：别处的改动可能要换一个选项才看得到。 */
function remember(agreed: Agreed | null, { facts, basis = {} }: Offer, isShown: boolean) {
  const used = Object.entries(facts).filter(([, { isUnused }]) => !isUnused);
  const known = { ...facts, ...agreed?.facts, ...(isShown ? Object.fromEntries(used) : {}) };
  return { facts: known, basis: agreed && !isShown ? agreed.basis : basis };
}

/**
 * 付费按钮和它的说明，都放在这里面。
 *
 * 按钮上的内容自己变了时，先停住：刷新、任务做完、别的窗口改动，都可能让按钮在原位换成另一个价格，正要点下去
 * 的人来不及看。这时在按钮上面说明，在另一个位置点一下才恢复。里面的付费按钮自己会停，不用另外写。
 */
export function PriceHold({
  offer,
  onSeen,
  children,
}: {
  offer: Offer;
  /** 看过、可以付的换了一份。关掉再打开还要记得的，存在外面。同一份可能多说几次。 */
  onSeen?: ((seen: Agreed) => void) | undefined;
  children: ReactNode;
}) {
  const { text, isReal, isPicked, choice, facts, basis = {} } = offer;
  const key = keyOf(offer);
  const memory = useContext(PriceMemoryContext);
  // 重建不是人选的，所以原来选的不算变过。
  const [agreed, setAgreed] = useState<Agreed | null>(() =>
    memory?.current ? { ...memory.current, choice } : null,
  );
  useEffect(() => {
    if (memory && agreed) memory.current = agreed;
  }, [memory, agreed]);
  useEffect(() => {
    if (agreed) onSeen?.(agreed);
  }, [agreed, onSeen]);

  const isChanged = text !== null && agreed !== null && agreed.key !== key;
  const isChosen = agreed?.choice !== choice;
  const becameReal = isReal && agreed?.isReal === false && !isPicked;
  const changes =
    agreed && isChosen
      ? [...describeBasis(agreed.basis, basis), ...findUnexplained(agreed.facts, facts)]
      : [];
  const isHeld = isChanged && isReal && (!isChosen || becameReal || changes.length > 0);
  const agree = (before: string | null, changed: readonly string[] = []) => {
    if (text === null) return;
    const seen = remember(agreed, offer, isChanged || !agreed);
    const wasReal = isReal || agreed?.wasReal === true;
    // 模拟的变了不停，所以别处改过什么先不算看过，换成真的时还要说。
    if (agreed && !isReal) {
      seen.basis = agreed.basis;
      // 一直是模拟的，还没有看过真的价格，没有什么可比。人自己改的照样算看过。
      if (wasReal) seen.facts = { ...agreed.facts, ...pickExplained(agreed.facts, facts) };
    }
    setAgreed({ text, key, isReal, wasReal, choice, ...seen, before, changes: changed });
  };
  if (text !== null && !isHeld && (!agreed || isChanged || isChosen)) agree(null);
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
        accept={() => agree(agreed?.text ?? null, changes)}
        // 全是模拟的，没有什么可说，不占一个状态区。
        isQuiet={!isReal && !agreed?.wasReal}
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
  isQuiet,
}: {
  isHeld: boolean;
  isQuiet: boolean;
  before: string | null;
  now: string | null;
  changes: readonly string[];
  accept: () => void;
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
    // 在没打开的标签里也照样停住，打开时才看得到变了什么。
    if (!box.checkVisibility({ visibilityProperty: true })) return;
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
    <div ref={place} role={isQuiet ? undefined : 'status'} className="price-hold">
      {before !== null && (
        <Notice tone="warning">
          <p>
            {changes.length > 0 ? (
              <>
                <strong>除了你刚改的，别处还变了：{describeFew(changes)}。</strong>刚才是 {before}
                ；现在是 {now}。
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
