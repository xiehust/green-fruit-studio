import { Select as Base } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { classes } from './classes.ts';

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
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
}: {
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
  return (
    <div className={classes('field', className)}>
      <Base.Root
        items={options}
        value={value}
        required={required}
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
                {options.map((option) => (
                  <Base.Item
                    key={option.value}
                    value={option.value}
                    disabled={option.disabled ?? false}
                    className="menu-item"
                  >
                    <Base.ItemText>{option.label}</Base.ItemText>
                    <Base.ItemIndicator className="menu-check">
                      <Check size={14} aria-hidden />
                    </Base.ItemIndicator>
                  </Base.Item>
                ))}
              </Base.List>
            </Base.Popup>
          </Base.Positioner>
        </Base.Portal>
      </Base.Root>
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}
