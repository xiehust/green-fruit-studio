import { Meter as BaseMeter } from '@base-ui/react/meter';
import { Progress as BaseProgress } from '@base-ui/react/progress';
import { classes } from './classes.ts';

/** 正在进行的事做到哪里了。不知道比例时 value 传 null，显示来回移动的条。 */
export function ProgressBar({ label, value }: { label: string; value: number | null }) {
  return (
    <BaseProgress.Root className="bar run" value={value} aria-label={label}>
      <BaseProgress.Track className="bar-track">
        <BaseProgress.Indicator className="bar-fill" />
      </BaseProgress.Track>
    </BaseProgress.Root>
  );
}

/** 总量里用了多少，例如预算。超出时停在满格。 */
export function Meter({
  label,
  value,
  max,
  valueText,
  full = false,
}: {
  label: string;
  value: number;
  max: number;
  /** 读屏软件念的内容，例如“12 元，上限 300 元”。 */
  valueText: string;
  /** 已经用完。 */
  full?: boolean;
}) {
  return (
    <BaseMeter.Root
      className={classes('bar', full && 'full')}
      value={Math.min(value, max)}
      max={Math.max(max, 1)}
      aria-label={label}
      getAriaValueText={() => valueText}
    >
      <BaseMeter.Track className="bar-track">
        <BaseMeter.Indicator className="bar-fill" />
      </BaseMeter.Track>
    </BaseMeter.Root>
  );
}
