import { Select as Base } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { classes } from './classes.ts';
import { type Unlockable, useLocked } from './locked.ts';

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
  /** 同一组的排在一起，上面写组名。 */
  group?: string;
}

/** 下拉选一个。值可以是空字符串，表示“不指定”。 */
export function Select<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
  required = false,
  hideLabel = false,
  className,
  unlocked,
}: Unlockable & {
  label: string;
  hint?: ReactNode;
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  /** 必须选一个不为空的，否则表单不能提交。 */
  required?: boolean;
  /** 一看就知道是什么时，名字只给读屏软件。 */
  hideLabel?: boolean;
  className?: string;
}) {
  const isLocked = useLocked(unlocked);
  return (
    <div className={classes('field', className)}>
      <Base.Root
        items={options}
        value={value}
        required={required}
        disabled={isLocked}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        <Base.Label className={hideLabel ? 'visually-hidden' : 'field-label'}>{label}</Base.Label>
        <Base.Trigger className={classes('input', 'select', value === '' && 'unset')}>
          <Base.Value className="select-value" />
          <Base.Icon className="select-icon">
            <ChevronDown size={15} aria-hidden />
          </Base.Icon>
        </Base.Trigger>
        <Base.Portal>
          <Base.Positioner className="layer" sideOffset={4} alignItemWithTrigger={false}>
            <Base.Popup className="popup menu">
              <Base.List>
                {[...Map.groupBy(options, ({ group }) => group)].map(([group, own]) =>
                  group === undefined ? (
                    own.map((option) => <Item key={option.value} {...option} />)
                  ) : (
                    <Base.Group key={group}>
                      <Base.GroupLabel className="menu-group">{group}</Base.GroupLabel>
                      {own.map((option) => (
                        <Item key={option.value} {...option} />
                      ))}
                    </Base.Group>
                  ),
                )}
              </Base.List>
            </Base.Popup>
          </Base.Positioner>
        </Base.Portal>
      </Base.Root>
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

const Item = ({ value, label, disabled = false }: SelectOption<string>) => (
  <Base.Item value={value} disabled={disabled} className="menu-item">
    <Base.ItemText>{label}</Base.ItemText>
    <Base.ItemIndicator className="menu-check">
      <Check size={14} aria-hidden />
    </Base.ItemIndicator>
  </Base.Item>
);
