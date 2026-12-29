import { Slider as Base } from '@base-ui/react/slider';
import { classes } from './classes.ts';

/** 横着拖的一条，例如音量。value 从 0 到 1，左右键每次 5%。 */
export function Slider({
  label,
  value,
  onChange,
  className,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  className?: string;
}) {
  return (
    <Base.Root
      className={classes('slider', className)}
      value={value}
      min={0}
      max={1}
      step={0.05}
      onValueChange={(next) => onChange(next)}
    >
      <Base.Control className="slider-control">
        <Base.Track className="slider-track">
          <Base.Indicator className="slider-fill" />
          <Base.Thumb
            className="slider-thumb"
            aria-label={label}
            getAriaValueText={(_, current) => `${Math.round(current * 100)}%`}
          />
        </Base.Track>
      </Base.Control>
    </Base.Root>
  );
}
