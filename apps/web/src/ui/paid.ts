import {
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { isPageScrolling } from './movement.ts';

/** 付费按钮外面的那一层，说明按钮上的价格会不会自己变。 */
export interface PaidPrice {
  /** 价格自己变了，人还没有看过，先不能点。 */
  isHeld: boolean;
  /** 点过付费按钮了。 */
  onPaid: () => void;
}

/** 由 PriceHold 提供。价格写定了、不会自己变的（确认框、再试上次那一份）用 FIXED_PRICE。 */
export const PaidPriceContext = createContext<PaidPrice | null>(null);
export const FIXED_PRICE: PaidPrice = { isHeld: false, onPaid: () => {} };

/**
 * 付费按钮要在原处不动这么久才能点。双击两下之间一般不超过 500 毫秒，再加上发现它动了要的时间；
 * 看清楚再点的人，读完价格时早就能点了。
 */
const STEADY_MS = 700;
const LOOK_EVERY_MS = 100;
/** 这么久没有轮到看，就是页面卡住了，或者一直在后台。人这段时间看不到变化，要重新等。 */
const STUCK_MS = 500;
/** 移动几个像素不会正好移到鼠标下面。 */
const TOLERANCE = 4;

interface Place {
  /** 在窗口里的上下左右。 */
  edges: readonly number[];
  /** 不算滚动的话在哪里：和 edges 一起看，才知道是页面滚了，还是上面的内容变多了。 */
  unscrolled: readonly number[];
  /** 能滚动多高。变矮时浏览器会自己往回滚。 */
  reach: number;
  /** 上面盖着别的东西，例如对话框。 */
  isCovered: boolean;
  text: string;
}

/** 按钮现在在哪里、写着什么。看不见时为 null。 */
function placeOf(button: HTMLElement): Place | null {
  if (!button.checkVisibility({ visibilityProperty: true })) return null;
  const { left, top, right, bottom } = button.getBoundingClientRect();
  const above = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
  let x = 0;
  let y = 0;
  let reach = 0;
  for (let box = button.parentElement; box; box = box.parentElement) {
    x += box.scrollLeft;
    y += box.scrollTop;
    reach += box.scrollHeight;
  }
  return {
    edges: [left, top, right, bottom],
    unscrolled: [left + x, top + y, right + x, bottom + y],
    reach,
    isCovered: above !== null && !button.contains(above),
    text: button.textContent ?? '',
  };
}

const isNear = (a: readonly number[], b: readonly number[]) =>
  a.every((edge, index) => Math.abs(edge - (b[index] ?? 0)) <= TOLERANCE);

function isSamePlace(a: Place | null, b: Place | null): boolean {
  if (!a || !b) return a === b;
  return a.text === b.text && a.isCovered === b.isCovered && isNear(a.edges, b.edges);
}

/** 只是滚动了一下，内容没有变，也不是页面自己滚过来的：人要点它才会这样滚，用读屏软件的也是。 */
const isOnlyScrolled = (a: Place | null, b: Place | null) =>
  a !== null &&
  b !== null &&
  !isPageScrolling() &&
  a.text === b.text &&
  isNear(a.unscrolled, b.unscrolled) &&
  isNear([a.reach], [b.reach]);

/**
 * 付费按钮自己出现、刚刚能点、移了位置或者换了字之后的一小段时间里，点了不算。
 *
 * 点别的按钮常常会让下面的内容变多变少，付费按钮就到了鼠标下面，双击的第二下会点中它，直接花钱。
 * 人自己滚动页面时不算移动。
 */
export function usePaidGuard(
  button: RefObject<HTMLElement | null>,
  { isPaid, disabled }: { isPaid: boolean; disabled: boolean },
) {
  const price = useContext(PaidPriceContext);
  if (isPaid && !price) {
    throw new Error('付费按钮外面要有 PriceHold，价格自己变了时才会停住');
  }
  const isHeld = isPaid && price?.isHeld === true;
  const isWatched = isPaid && !disabled && !isHeld;
  const [isSteady, setSteady] = useState(false);
  const look = useRef<(at: number) => boolean>(() => false);
  useEffect(() => {
    if (!isWatched || !button.current) return;
    const element = button.current;
    let place = placeOf(element);
    let since = performance.now();
    let lookedAt = since;
    look.current = (at) => {
      const now = placeOf(element);
      if (!isSamePlace(place, now)) {
        if (!isOnlyScrolled(place, now)) since = performance.now();
        place = now;
      }
      const time = performance.now();
      if (time - lookedAt > STUCK_MS) since = time;
      lookedAt = time;
      // 看不见时就当成还不能点，打开标签时才不会先亮一下。
      const isReady = place !== null && at - since >= STEADY_MS;
      setSteady(isReady);
      return isReady;
    };
    const timer = setInterval(() => look.current(performance.now()), LOOK_EVERY_MS);
    return () => {
      clearInterval(timer);
      look.current = () => false;
      setSteady(false);
    };
  }, [isWatched, button]);
  return {
    isHeld,
    /** 还不能点，样子和停用时一样。 */
    isWaiting: isWatched && !isSteady,
    /**
     * 点的时候再看一次：可能刚刚移过来，还没有轮到看。返回能不能算数。pressedAt 是按下去的时间（事件的
     * timeStamp），不是处理它的时间：页面卡住时点的会排队，处理时可能早就过了 0.7 秒。
     */
    take: useCallback(
      (pressedAt: number) => {
        if (!isPaid) return true;
        if (!look.current(pressedAt)) return false;
        price?.onPaid();
        return true;
      },
      [isPaid, price],
    ),
  };
}
