import { RotateCw } from 'lucide-react';
import { Button } from './ui/Button.tsx';
import { Notice } from './ui/Notice.tsx';
import { FIXED_PRICE, PaidPriceContext } from './ui/paid.ts';
import type { Unconfirmed } from './useSubmission.ts';

/** 上一次提交没收到回答：先弄清那一份，写明是哪一份、多少钱。 */
export function UnconfirmedNotice({
  unconfirmed,
  busy,
}: {
  unconfirmed: Unconfirmed | null;
  busy: boolean;
}) {
  if (!unconfirmed) return null;
  const { what, isReal, reason, state, resend, drop } = unconfirmed;
  if (state === 'landed') {
    return (
      <Notice tone="success">
        <p role="status">
          <strong>上次已经提交成功：{what}。</strong>不用再提交，进展会显示在这一页。
        </p>
      </Notice>
    );
  }
  if (state === 'dropped') {
    return (
      <Notice tone="info">
        <p role="status">
          没有查到上次那一份（{what}
          ），可以提交别的了。如果它晚一点才到，仍然可能提交，请过一会儿刷新看看。
        </p>
      </Notice>
    );
  }
  return (
    <Notice tone="warning" label="弄清上次的提交">
      <p role="alert">
        <strong>不确定上次有没有提交成功：{what}。</strong>
        {reason}。请先弄清这一份，再提交别的。
      </p>
      <div className="actions">
        {/* 上次可能没有送到，那样这一下就真的花钱。原样再发，价格不会变。 */}
        <PaidPriceContext value={FIXED_PRICE}>
          <Button
            icon={RotateCw}
            variant={isReal ? 'paid' : undefined}
            className="wraps"
            disabled={busy}
            onClick={() => void resend()}
          >
            再试上次那一份（{what}）
          </Button>
        </PaidPriceContext>
        <Button disabled={busy} onClick={() => void drop()}>
          不要那一份了
        </Button>
      </div>
      <p className="muted">再试不会多提交一份。选不要时，会先查一次，其实已经提交成功就告诉你。</p>
    </Notice>
  );
}
