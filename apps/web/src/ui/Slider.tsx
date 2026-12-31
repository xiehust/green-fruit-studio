import { Slider as Base } from '@base-ui/react/slider';
import { classes } from './classes.ts';
import { type Unlockable, useLocked } from './locked.ts';

/** 横着拖的一条，例如音量。不写范围时从 0 到 1，左右键每次 5%。 */
export function Slider({
  label,
  value,
  onChange,
  className,
  min = 0,
  max = 1,
  step = 0.05,
  format = (current) => `${Math.round(current * 100)}%`,
  disabled = false,
  unlocked,
}: Unlockable & {
  label: string;
  value: number;
  onChange: (value: number) => void;
  className?: string;
  min?: number;
  max?: number;
  /** 左右键每次动多少。 */
  step?: number;
  /** 读屏软件怎么念。 */
  format?: (value: number) => string;
  disabled?: boolean;
}) {
  const isLocked = useLocked(unlocked);
  return (
    <Base.Root
      className={classes('slider', className)}
      value={value}
      min={min}
      max={max}
      step={step}
      disabled={disabled || isLocked}
      onValueChange={(next) => onChange(next)}
    >
      <Base.Control className="slider-control">
        <Base.Track className="slider-track">
          <Base.Indicator className="slider-fill" />
          <Base.Thumb
            className="slider-thumb"
            aria-label={label}
            getAriaValueText={(_, current) => format(current)}
          />
        </Base.Track>
      </Base.Control>
    </Base.Root>
  );
}
