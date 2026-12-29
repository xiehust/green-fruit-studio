import { Button } from './ui/Button.tsx';
import { Notice } from './ui/Notice.tsx';
import type { Priced, useSteadyPrice } from './useSteadyPrice.ts';

/** 价格自己变了。放在付费按钮的下面，出现时按钮不会挪走，也不会有别的按钮正好到了鼠标下面。 */
export function PriceChanged({
  steady: { before, accept },
  price,
}: {
  steady: ReturnType<typeof useSteadyPrice>;
  price: Priced | null;
}) {
  if (before === null || !price) return null;
  return (
    <Notice tone="warning">
      <p>
        <strong>刚才变了，先看一下再生成。</strong>原来是{before}；现在是{price.label}。
      </p>
      <div className="actions">
        <Button size="small" onClick={accept}>
          知道了，按现在的
        </Button>
      </div>
    </Notice>
  );
}
