import { type ReactNode, useId } from 'react';
import { useLocked } from './locked.ts';

export interface OptionCard<T extends string> {
  value: T;
  title: string;
  /** 标题后面的小标签。 */
  badge?: ReactNode;
  /** 右上角最显眼的内容，例如价格。 */
  figure: string;
  children: ReactNode;
}

/** 几个里面选一个，每个是一张并排的卡片，方便比较。左右方向键切换。 */
export function OptionCards<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly OptionCard<T>[];
  onChange: (value: T) => void;
}) {
  const name = useId();
  const isLocked = useLocked(false);
  return (
    <fieldset className="field" disabled={isLocked}>
      <legend>{label}</legend>
      <div className="option-cards">
        {options.map((option) => {
          const id = `${name}-${option.value}`;
          return (
            <label key={option.value} className="option-card" htmlFor={id}>
              <input
                id={id}
                type="radio"
                name={name}
                checked={value === option.value}
                onChange={() => onChange(option.value)}
              />
              <span className="option-title">
                <strong>{option.title}</strong>
                {option.badge}
                <b className="option-figure">{option.figure}</b>
              </span>
              <span className="option-body">{option.children}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
