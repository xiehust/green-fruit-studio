import {
  CONFIRM_REASON_LABELS,
  HELD_HOURS_MAX,
  type HeldJob,
  type HeldJobs,
  VIDEO_MODE_LABELS,
} from '@green-fruit/shared';
import { Wallet, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router';
import { api } from '../api.ts';
import { formatYuan } from '../money.ts';
import { nothingToPay, PriceHold, type PriceMemory, PriceMemoryContext } from '../PriceHold.tsx';
import { Problem } from '../Problems.tsx';
import { Button } from '../ui/Button.tsx';
import { scrollByPage } from '../ui/movement.ts';
import { Panel } from '../ui/Panel.tsx';
import { useAction } from '../useAction.ts';
import './held.css';

const idsOf = (jobs: readonly HeldJob[]) => jobs.map(({ id }) => id);

/**
 * 余额不足停下的视频。没有变的，充值后自动接着交；停太久、内容或价格变了的，看过多少钱再确认一次，或者
 * 一次取消。没有停下的就不显示。
 */
export function HeldJobsPanel({
  workId,
  held,
  onChanged,
}: {
  workId: string;
  held: HeldJobs | null;
  onChanged: () => Promise<unknown>;
}) {
  const wanted = useLocation().hash === '#held';
  const panel = useRef<HTMLDivElement>(null);
  const isShown = held !== null;
  useEffect(() => {
    if (!wanted || !isShown) return;
    scrollByPage(panel.current, { block: 'start' });
    panel.current?.focus({ preventScroll: true });
  }, [wanted, isShown]);
  const { run, busy, problem } = useAction();
  // 页面自己刷新时，要确认的会突然出现，把“取消”挤走，也会变多、变贵。都先停住，看过再付。
  const seen: PriceMemory = useRef(null);
  const isAsking = Boolean(held?.fingerprint);
  useEffect(() => {
    if (!isAsking) seen.current = nothingToPay('没有要你确认的');
  }, [isAsking]);
  // 重复发也不会多花：接着交过的已经不在里面，服务器会说明刚刚变了。
  const send = (what: string, path: string, body: object) =>
    void run(what, async () => {
      try {
        await api('POST', `/api/works/${workId}/held-jobs/${path}`, { body });
      } finally {
        await onChanged();
      }
    });
  // 都处理完了，刚才没做成的原因还要看得到。
  if (!held) return <Problem text={problem} />;
  const { jobs, confirmCents, fingerprint } = held;
  const toConfirm = jobs.filter(({ reasons }) => reasons.length > 0);
  const waiting = jobs.filter(({ reasons }) => reasons.length === 0);
  const cancel = (some: readonly HeldJob[]) => send('取消', 'cancel', { jobIds: idsOf(some) });
  const isChanged = toConfirm.some(({ reasons }) => reasons.includes('content'));
  return (
    <div id="held" ref={panel} tabIndex={-1}>
      <Panel title={`余额不足停下的（${jobs.length}）`} aria-label="余额不足停下的">
        <p className="muted">这些都还没有交给供应商，没有花钱，但占用着预算。</p>
        <Problem text={problem} />
        {fingerprint && (
          <section className="held-group" aria-label="要你确认">
            <h3>要你确认（{toConfirm.length}）</h3>
            <p>
              停下之后有了变化，充值了也不会自动交。
              {isChanged &&
                '接着交的仍是提交时的内容，做好了会标为“可能过期”；想用新的内容，就取消，再重新生成。'}
            </p>
            <HeldList jobs={toConfirm} />
            <p>
              一共 <strong>{formatYuan(confirmCents)}</strong>
              。确认之前请先给供应商充值，余额还不够的话会再停下。
            </p>
            <PriceMemoryContext value={seen}>
              <PriceHold
                offer={{
                  text: `接着交 ${toConfirm.length} 个，${formatYuan(confirmCents)}`,
                  items: fingerprint,
                  isReal: true,
                  // 这里没有可以选的，变了都要停。
                  isPicked: false,
                  choice: '',
                  facts: {},
                }}
              >
                <div className="actions">
                  <Button
                    variant="paid"
                    icon={Wallet}
                    disabled={busy}
                    onClick={() => send('接着交', 'confirm', { fingerprint })}
                  >
                    花 {formatYuan(confirmCents)}，接着交 {toConfirm.length} 个
                  </Button>
                  <Button icon={X} disabled={busy} onClick={() => cancel(toConfirm)}>
                    都不要了，取消 {toConfirm.length} 个
                  </Button>
                </div>
              </PriceHold>
            </PriceMemoryContext>
          </section>
        )}
        {waiting.length > 0 && (
          <section className="held-group" aria-label="充值后自动接着交">
            <h3>充值后自动接着交（{waiting.length}）</h3>
            <p>
              内容和价格都和提交时一样。停满 {HELD_HOURS_MAX}{' '}
              小时，或者内容、价格变了，就要你再确认一次。
            </p>
            <HeldList jobs={waiting} />
            <div className="actions">
              <Button icon={X} disabled={busy} onClick={() => cancel(waiting)}>
                取消这 {waiting.length} 个
              </Button>
              <span className="muted">
                一共占用 {formatYuan(waiting.reduce((sum, job) => sum + job.reservedCents, 0))}
              </span>
            </div>
          </section>
        )}
      </Panel>
    </div>
  );
}

function HeldList({ jobs }: { jobs: readonly HeldJob[] }) {
  return (
    <ul className="held-list">
      {jobs.map((job) => {
        const label = `镜头 ${job.shotNumbers.join('、')}`;
        return (
          <li key={job.id}>
            {job.shotId ? (
              <Link to={`/shots/${job.shotId}`}>{label}</Link>
            ) : (
              <span>{label}（已删除）</span>
            )}
            <span className="muted">
              {job.modelLabel}
              {job.mode && `（${VIDEO_MODE_LABELS[job.mode]}）`}
            </span>
            <span>
              {formatYuan(job.cents)}
              {job.cents !== job.reservedCents && `，提交时是 ${formatYuan(job.reservedCents)}`}
            </span>
            {job.reasons.length > 0 && (
              <span className="warning-text">
                {job.reasons.map((reason) => CONFIRM_REASON_LABELS[reason]).join('，')}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
