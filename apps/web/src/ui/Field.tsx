import { Switch as BaseSwitch } from '@base-ui/react/switch';
import type { LucideIcon } from 'lucide-react';
import { type ComponentProps, type ReactNode, useId } from 'react';
import { classes } from './classes.ts';
import { type Unlockable, useLocked } from './locked.ts';

interface FieldProps extends Unlockable {
  label: string;
  /** 输入框下面的说明，读屏软件也会念。 */
  hint?: ReactNode;
  /** 一看就知道是什么时，名字只给读屏软件。 */
  hideLabel?: boolean;
}

type ControlProps<T extends 'input' | 'textarea'> = FieldProps & {
  value: string;
  onChange: (value: string) => void;
  /** 一看就知道是什么时，名字只给读屏软件。 */
  hideLabel?: boolean;
} & Omit<ComponentProps<T>, 'value' | 'onChange' | 'id'>;

/** 一行文字。 */
export function TextField({
  label,
  hint,
  hideLabel = false,
  onChange,
  className,
  unlocked,
  ...props
}: ControlProps<'input'>) {
  const id = useId();
  const isLocked = useLocked(unlocked);
  return (
    <div className={classes('field', className)}>
      <label htmlFor={id} className={hideLabel ? 'visually-hidden' : undefined}>
        {label}
      </label>
      <input
        {...props}
        readOnly={isLocked || props.readOnly}
        id={id}
        className="input"
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint && <Hint id={`${id}-hint`}>{hint}</Hint>}
    </div>
  );
}

/** 几行文字，随内容变高。 */
export function TextArea({
  label,
  hint,
  hideLabel = false,
  onChange,
  className,
  rows = 2,
  unlocked,
  ...props
}: ControlProps<'textarea'>) {
  const id = useId();
  const isLocked = useLocked(unlocked);
  return (
    <div className={classes('field', className)}>
      <label htmlFor={id} className={hideLabel ? 'visually-hidden' : undefined}>
        {label}
      </label>
      <textarea
        {...props}
        readOnly={isLocked || props.readOnly}
        id={id}
        rows={rows}
        className="input"
        // 高度跟着内容变时，浏览器不再理会 rows，所以换算成最小高度。
        style={{ minHeight: `calc(${rows} * 1.55em + 18px)` }}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint && <Hint id={`${id}-hint`}>{hint}</Hint>}
    </div>
  );
}

function Hint({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="hint">
      {children}
    </p>
  );
}

/** 几个里面选一个，全部摆出来。左右方向键切换。 */
export function Segmented<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
  hideLabel = false,
  unlocked,
}: FieldProps & {
  value: T;
  options: readonly { value: T; label: string; icon?: LucideIcon }[];
  onChange: (value: T) => void;
}) {
  const name = useId();
  const isLocked = useLocked(unlocked);
  return (
    <fieldset className="field" disabled={isLocked}>
      <legend className={hideLabel ? 'visually-hidden' : undefined}>{label}</legend>
      <div className="segmented">
        {options.map((option) => (
          <label key={option.value}>
            <input
              type="radio"
              name={name}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
            />
            {option.icon && <option.icon size={15} aria-hidden />}
            {option.label}
          </label>
        ))}
      </div>
      {hint && <p className="hint">{hint}</p>}
    </fieldset>
  );
}

/** 勾选一项。 */
export function Checkbox({
  checked,
  onChange,
  unlocked,
  children,
}: Unlockable & {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  const isLocked = useLocked(unlocked);
  return (
    <label className="choice">
      <input
        type="checkbox"
        disabled={isLocked}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{children}</span>
    </label>
  );
}

/** 开关，改了马上算数，或者表示“是不是”。 */
export function Switch({
  checked,
  disabled = false,
  onChange,
  unlocked,
  children,
}: Unlockable & {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  const isLocked = useLocked(unlocked);
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: BaseSwitch.Root 里有一个真正的输入框
    <label className="choice">
      <BaseSwitch.Root
        className="switch"
        checked={checked}
        disabled={disabled || isLocked}
        onCheckedChange={onChange}
      >
        <BaseSwitch.Thumb className="switch-thumb" />
      </BaseSwitch.Root>
      <span>{children}</span>
    </label>
  );
}
