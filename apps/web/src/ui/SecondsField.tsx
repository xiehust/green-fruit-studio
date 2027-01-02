import { useId, useState } from 'react';
import { type Unlockable, useLocked } from './locked.ts';

const format = (ms: number) => String(Number((ms / 1000).toFixed(3)));

/**
 * 一个时间，用秒写，可以有小数。写到一半、超出范围的先不算数，写明范围；离开时换回原来的。
 */
export function SecondsField({
  label,
  hideLabel = false,
  value,
  min = 0,
  max,
  onChange,
  unlocked,
}: Unlockable & {
  label: string;
  hideLabel?: boolean;
  /** 毫秒。 */
  value: number;
  min?: number;
  max: number;
  onChange: (ms: number) => void;
}) {
  const id = useId();
  const isLocked = useLocked(unlocked);
  const [draft, setDraft] = useState<string | null>(null);
  const parse = (text: string): number | null => {
    const ms = Math.round(Number(text.trim().replace('。', '.')) * 1000);
    return text.trim() !== '' && ms >= min && ms <= max ? ms : null;
  };
  const isWrong = draft !== null && parse(draft) === null;
  return (
    <div className="field seconds-field">
      <label htmlFor={id} className={hideLabel ? 'visually-hidden' : undefined}>
        {label}
      </label>
      <span className="seconds-input">
        <input
          id={id}
          className="input"
          inputMode="decimal"
          autoComplete="off"
          readOnly={isLocked}
          value={draft ?? format(value)}
          aria-invalid={isWrong || undefined}
          aria-describedby={isWrong ? `${id}-range` : undefined}
          onChange={(event) => {
            const text = event.target.value;
            setDraft(text);
            const ms = parse(text);
            if (ms !== null && ms !== value) onChange(ms);
          }}
          onBlur={() => setDraft(null)}
        />
        <span aria-hidden="true">秒</span>
      </span>
      {isWrong && (
        <p id={`${id}-range`} className="hint warn" role="status">
          要在 {format(min)} 到 {format(max)} 秒之间
        </p>
      )}
    </div>
  );
}
