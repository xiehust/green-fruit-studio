import type { LucideIcon } from 'lucide-react';
import {
  type ComponentProps,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useRef,
  useState,
} from 'react';
import { Link, type LinkProps } from 'react-router';
import { classes } from './classes.ts';
import { LOCKED_NOTE, type Unlockable, useLocked } from './locked.ts';
import { usePaidGuard } from './paid.ts';
import { Tooltip } from './Tooltip.tsx';

interface Look {
  /**
   * primary 每个区域只用一个；quiet 没有边框，用在不该抢眼的地方；
   * paid 只用在点了会真的花钱的地方，模拟的不能用。刚出现或刚移过来时点了不算，外面要有 PriceHold，
   * 见 paid.ts。
   */
  variant?: 'primary' | 'quiet' | 'danger' | 'paid' | undefined;
  size?: 'small' | 'large' | undefined;
  icon?: LucideIcon | undefined;
  children: ReactNode;
}

/** 链接和只有图标的按钮不能是付费的：花钱的按钮要写清金额，也要有 paid.ts 的保护。 */
type FreeLook = Look & { variant?: Exclude<Look['variant'], 'paid'> };

const ICON_SIZES = { small: 14, large: 18 };

const content = ({ icon: Icon, size, children }: Look) => (
  <>
    {Icon && <Icon size={size ? ICON_SIZES[size] : 16} aria-hidden />}
    {children}
  </>
);

/**
 * 点过之后变灰的按钮，焦点还在上面时不能真的停用，否则浏览器会丢掉焦点，用键盘的人要从头找。
 * 这时只标成不可用、点了没反应，焦点移走之后才真的停用。点完要先回答确认框的也一样：确认框关掉时焦点要回到
 * 按钮上，所以焦点进了确认框不算移走。
 */
function useDisabled(
  {
    disabled = false,
    onFocus,
    onBlur,
    onClick,
  }: Pick<ComponentProps<'button'>, 'disabled' | 'onFocus' | 'onBlur' | 'onClick'>,
  /** 过一会儿就能点，焦点可以先放上来。 */
  isWaiting = false,
) {
  const [focused, setFocused] = useState(false);
  const isHeld = (disabled && focused) || isWaiting;
  return {
    disabled: disabled && !isHeld,
    'aria-disabled': isHeld || undefined,
    onFocus: (event: FocusEvent<HTMLButtonElement>) => {
      setFocused(true);
      onFocus?.(event);
    },
    onBlur: (event: FocusEvent<HTMLButtonElement>) => {
      if (!isAsking(event.relatedTarget)) setFocused(false);
      onBlur?.(event);
    },
    onClick: (event: MouseEvent<HTMLButtonElement>) => {
      if (isHeld) event.preventDefault();
      else onClick?.(event);
    },
  };
}

/** 自己要用元素，外面（例如 Base UI）也要用。 */
function useBothRefs<T>(own: { current: T | null }, outer: Ref<T> | undefined) {
  return useCallback(
    (element: T | null) => {
      own.current = element;
      if (typeof outer !== 'function') {
        if (outer) outer.current = element;
        return;
      }
      const cleanup = outer(element);
      if (!cleanup) return;
      return () => {
        own.current = null;
        cleanup();
      };
    },
    [own, outer],
  );
}

const isAsking = (focused: EventTarget | null) =>
  focused instanceof Element && focused.closest('[role="alertdialog"]') !== null;

/** 按钮。默认不提交表单，要提交时写 type="submit"。 */
export function Button({
  variant,
  size,
  icon,
  children,
  className,
  type = 'button',
  ref,
  onKeyDown,
  onPointerDown,
  onClick,
  unlocked,
  ...given
}: Look & Unlockable & ComponentProps<'button'>) {
  const isLocked = useLocked(unlocked);
  const props = isLocked ? { ...given, disabled: true, title: LOCKED_NOTE } : given;
  const element = useRef<HTMLButtonElement>(null);
  const isPaid = variant === 'paid';
  /** 这一下是什么时候按下去的。用读屏软件点的没有按下去这一步，为 null。 */
  const pressedAt = useRef<number | null>(null);
  const guard = usePaidGuard(element, { isPaid, disabled: props.disabled === true });
  const state = useDisabled(
    {
      ...props,
      disabled: props.disabled === true || guard.isHeld,
      onClick: (event) => {
        const at = pressedAt.current ?? event.timeStamp;
        pressedAt.current = null;
        if (guard.take(at)) onClick?.(event);
        else event.preventDefault();
      },
    },
    guard.isWaiting,
  );
  return (
    <button
      {...props}
      {...state}
      ref={useBothRefs(element, ref)}
      onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
        pressedAt.current = event.timeStamp;
        onPointerDown?.(event);
      }}
      // 按住回车不放会一直点，付费的只认重新按下去的。
      onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
        pressedAt.current = null;
        if (isPaid && event.repeat && event.key === 'Enter') event.preventDefault();
        onKeyDown?.(event);
      }}
      type={type}
      className={classes('button', variant, size, className)}
    >
      {content({ size, icon, children })}
    </button>
  );
}

/** 样子是按钮的链接，用来去别的页面。edits：去那里是为了新建或者修改，作品归档之后不显示。 */
export function ButtonLink({
  variant,
  size,
  icon,
  children,
  className,
  edits = false,
  ...props
}: FreeLook & Omit<LinkProps, 'className' | 'children'> & { className?: string; edits?: boolean }) {
  const isHidden = useLocked(!edits);
  if (isHidden) return null;
  return (
    <Link {...props} className={classes('button', variant, size, className)}>
      {content({ size, icon, children })}
    </Link>
  );
}

/** 只有图标的按钮。label 是读屏软件念的名字，鼠标停上去也会显示。 */
export function IconButton({
  icon: Icon,
  label,
  variant = 'quiet',
  size,
  className,
  unlocked,
  ...given
}: Omit<FreeLook, 'children' | 'icon'> &
  Unlockable & { icon: LucideIcon; label: string } & Omit<ComponentProps<'button'>, 'children'>) {
  const isLocked = useLocked(unlocked);
  const props = isLocked ? { ...given, disabled: true } : given;
  return (
    <Tooltip text={label}>
      <button
        {...props}
        {...useDisabled(props)}
        type="button"
        aria-label={label}
        className={classes('button', 'icon-only', variant, size, className)}
      >
        <Icon size={size === 'small' ? 14 : 16} aria-hidden />
      </button>
    </Tooltip>
  );
}
