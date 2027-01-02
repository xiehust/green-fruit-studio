import type { LucideIcon } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { classes } from './classes.ts';
import { useLocked } from './locked.ts';

export interface PickCard<T extends string> {
  value: T;
  title: string;
  icon: LucideIcon;
  children: ReactNode;
}

/** 几个里面选一个，每个是一张写着图标、名字和说明的卡片。左右方向键切换。比价格用 OptionCards。 */
export function PickCards<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
  large = false,
}: {
  label: string;
  hint?: ReactNode;
  value: T;
  options: readonly PickCard<T>[];
  onChange: (value: T) => void;
  /** 页面上最重要的一个选择。 */
  large?: boolean;
}) {
  const name = useId();
  const isLocked = useLocked(false);
  return (
    <fieldset className={classes('field', 'pick-cards', large && 'large')} disabled={isLocked}>
      <legend>{label}</legend>
      {hint && <p className="hint">{hint}</p>}
      <div className="pick-list">
        {options.map(({ value: own, title, icon: Icon, children }) => {
          const id = `${name}-${own}`;
          return (
            <label key={own} className="option-card pick-card" htmlFor={id}>
              <input
                id={id}
                type="radio"
                name={name}
                aria-label={title}
                aria-describedby={`${id}-note`}
                checked={value === own}
                onChange={() => onChange(own)}
              />
              <Icon size={large ? 22 : 18} className="pick-icon" aria-hidden />
              <span className="pick-body">
                <strong>{title}</strong>
                <span id={`${id}-note`} className="pick-note">
                  {children}
                </span>
              </span>
              {large && <span className="pick-dot" aria-hidden="true" />}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
