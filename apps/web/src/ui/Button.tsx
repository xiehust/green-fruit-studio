import type { LucideIcon } from 'lucide-react';
import {
  type ComponentProps,
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
  useState,
} from 'react';
import { Link, type LinkProps } from 'react-router';
import { classes } from './classes.ts';
import { Tooltip } from './Tooltip.tsx';

interface Look {
  /**
   * primary 每个区域只用一个；quiet 没有边框，用在不该抢眼的地方；
   * paid 只用在点了会真的花钱的地方，模拟的不能用。
   */
  variant?: 'primary' | 'quiet' | 'danger' | 'paid' | undefined;
  size?: 'small' | 'large' | undefined;
  icon?: LucideIcon | undefined;
  children: ReactNode;
}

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
function useDisabled({
  disabled = false,
  onFocus,
  onBlur,
  onClick,
}: Pick<ComponentProps<'button'>, 'disabled' | 'onFocus' | 'onBlur' | 'onClick'>) {
  const [focused, setFocused] = useState(false);
  const isHeld = disabled && focused;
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
  ...props
}: Look & ComponentProps<'button'>) {
  return (
    <button
      {...props}
      {...useDisabled(props)}
      type={type}
      className={classes('button', variant, size, className)}
    >
      {content({ size, icon, children })}
    </button>
  );
}

/** 样子是按钮的链接，用来去别的页面。 */
export function ButtonLink({
  variant,
  size,
  icon,
  children,
  className,
  ...props
}: Look & Omit<LinkProps, 'className' | 'children'> & { className?: string }) {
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
  ...props
}: Omit<Look, 'children' | 'icon'> & { icon: LucideIcon; label: string } & Omit<
    ComponentProps<'button'>,
    'children'
  >) {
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
