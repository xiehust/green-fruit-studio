import type { LucideIcon } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router';
import { classes } from './classes.ts';
import { Tooltip } from './Tooltip.tsx';

interface Look {
  /** primary 每个区域只用一个；quiet 没有边框，用在不该抢眼的地方。 */
  variant?: 'primary' | 'quiet' | 'danger' | undefined;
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
    <button {...props} type={type} className={classes('button', variant, size, className)}>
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
        type="button"
        aria-label={label}
        className={classes('button', 'icon-only', variant, size, className)}
      >
        <Icon size={size === 'small' ? 14 : 16} aria-hidden />
      </button>
    </Tooltip>
  );
}
