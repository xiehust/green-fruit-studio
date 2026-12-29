import type { SegmentPreview, VideoMode, VideoModelOption } from '@green-fruit/shared';
import { formatYuan } from '../money.ts';
import { Badge } from '../ui/Badge.tsx';
import { OptionCards } from '../ui/OptionCards.tsx';

const HOUR_MS = 60 * 60 * 1000;

/** 最晚的时间，写到分钟。 */
export const formatDeadline = (time: string | number) =>
  new Date(time).toLocaleString('zh-CN', {
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

/** 几种生成方式并排：这一次多少钱、要等多久。还不能报价时，只写单价。 */
export function ModeCards({
  model,
  preview,
  value,
  usual,
  onChange,
}: {
  model: VideoModelOption;
  preview: SegmentPreview;
  value: VideoMode;
  /** 作品默认的那一种。 */
  usual: VideoMode;
  onChange: (mode: VideoMode) => void;
}) {
  return (
    <OptionCards
      label="生成方式"
      value={value}
      onChange={onChange}
      options={model.modes.map(({ mode, label, priceNote, waitNote, maxWaitHours }) => {
        const offer = preview.offers.find((one) => one.mode === mode);
        return {
          value: mode,
          title: label,
          badge: mode === usual && <Badge>作品默认</Badge>,
          figure: offer ? formatYuan(offer.cents) : '',
          children: (
            <>
              <span>{waitNote}</span>
              {maxWaitHours !== null && (
                <span>
                  最晚 {maxWaitHours} 小时，也就是{' '}
                  {formatDeadline(Date.now() + maxWaitHours * HOUR_MS)} 前后
                </span>
              )}
              <span className="muted">{priceNote}</span>
            </>
          ),
        };
      })}
    />
  );
}
