import {
  CONFIRM_REASON_LABELS,
  HELD_HOURS_MAX,
  type HeldCancellation,
  type HeldJob,
  type HeldJobs,
  VIDEO_MODE_LABELS,
} from '@green-fruit/shared';
import { Wallet, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { api } from '../api.ts';
import { formatYuan } from '../money.ts';
import { nothingToPay, PriceHold, type PriceMemory, PriceMemoryContext } from '../PriceHold.tsx';
import { Problem } from '../Problems.tsx';
import { Button } from '../ui/Button.tsx';
import { scrollByPage } from '../ui/movement.ts';
import { Notice } from '../ui/Notice.tsx';
import { Panel } from '../ui/Panel.tsx';
import { useAction } from '../useAction.ts';
import { describeCancellation } from './held-words.ts';
import './held.css';

const reservedOf = (jobs: readonly HeldJob[]) =>
  jobs.reduce((sum, job) => sum + job.reservedCents, 0);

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
  /** 刚才取消了几个、几个没有取消到。那一块处理完就不见了，所以要留着说明。 */
  const [done, setDone] = useState<HeldCancellation | null>(null);
  // 重复发也不会多花：接着交过的已经不在里面，服务器会说明刚刚变了。
  const send = (what: string, act: () => Promise<unknown>) =>
    void run(what, async () => {
      setDone(null);
      try {
        await act();
      } finally {
        await onChanged();
      }
    });
  const deleted = held?.jobs.filter(({ deletedNumbers }) => deletedNumbers.length > 0) ?? [];
  const left = held?.jobs.filter((job) => !deleted.includes(job)) ?? [];
  const toConfirm = left.filter(({ reasons }) => reasons.length > 0);
  const waiting = left.filter(({ reasons }) => reasons.length === 0);
  // 页面自己刷新时，要确认的会突然出现，把“取消”挤走，也会变多、变贵；原来一个都没有停下的，这一块也会突然冒
  // 出来。都先停住，看过再付。
  const seen: PriceMemory = useRef(null);
  const isAsking = toConfirm.length > 0;
  useEffect(() => {
    if (!isAsking) seen.current = nothingToPay('没有要确认的');
  }, [isAsking]);
  const url = `/api/works/${workId}/held-jobs`;
  const confirm = () =>
    send('接着交', () =>
      api('POST', `${url}/confirm`, { body: { fingerprint: held?.fingerprint } }),
    );
  const cancel = (some: readonly HeldJob[]) =>
    send('取消', async () => {
      setDone(await api('POST', `${url}/cancel`, { body: { jobIds: some.map(({ id }) => id) } }));
    });
  // 都处理完了，刚才没做成的原因、没有取消到的几个还要看得到。
  const outcome = (
    <>
      <Problem text={problem} />
      {done && <Cancelled done={done} />}
    </>
  );
  if (!held) return outcome;
  const { jobs, atVendor, confirmCents } = held;
  const isChanged = toConfirm.some(({ reasons }) => reasons.includes('content'));
  return (
    <div id="held" ref={panel} tabIndex={-1}>
      <Panel title={`余额不足停下的（${jobs.length}）`} aria-label="余额不足停下的">
        <p className="muted">这些都还没有交给供应商，没有花钱，但占用着预算。</p>
        {outcome}
        {atVendor.jobs > 0 && (
          <Notice tone="warning">
            <p>
              另外有 {atVendor.jobs} 个已经交给供应商，被它暂停着，一共 {formatYuan(atVendor.cents)}
              。<strong>充值后它会接着做并扣费</strong>
              ，改过内容也一样，我们拦不住。
              {atVendor.elsewhere === 0
                ? '在下面“等你处理”里。'
                : atVendor.elsewhere === atVendor.jobs
                  ? '都在别的作品里。'
                  : `其中 ${atVendor.elsewhere} 个在别的作品里，其余的在下面“等你处理”里。`}
            </p>
          </Notice>
        )}
        {held.fingerprint && (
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
                  text: `${toConfirm.length} 个，${formatYuan(confirmCents)}`,
                  // 只看是哪几个、各多少钱。多了一条原因、又停了一次时，要付的没有变，不用再问。
                  items: toConfirm.map(({ id, cents }) => [id, cents]),
                  isReal: true,
                  // 这里没有可以选的，变了都要停。
                  isPicked: false,
                  choice: '',
                  facts: {},
                }}
              >
                <div className="actions">
                  <Button variant="paid" icon={Wallet} disabled={busy} onClick={confirm}>
                    花 {formatYuan(confirmCents)}，接着交 {toConfirm.length} 个
                  </Button>
                  <Button unlocked icon={X} disabled={busy} onClick={() => cancel(toConfirm)}>
                    都不要了，取消 {toConfirm.length} 个
                  </Button>
                </div>
              </PriceHold>
            </PriceMemoryContext>
          </section>
        )}
        {deleted.length > 0 && (
          <section className="held-group" aria-label="镜头已经删掉">
            <h3>镜头已经删掉，只能取消（{deleted.length}）</h3>
            <p>做出来也没有镜头能选用，所以充值了也不会交。取消之后，占用的预算就释放。</p>
            <HeldList jobs={deleted} />
            <div className="actions">
              <Button unlocked icon={X} disabled={busy} onClick={() => cancel(deleted)}>
                取消镜头已经删掉的 {deleted.length} 个
              </Button>
              <span className="muted">一共占用 {formatYuan(reservedOf(deleted))}</span>
            </div>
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
              <Button unlocked icon={X} disabled={busy} onClick={() => cancel(waiting)}>
                取消这 {waiting.length} 个
              </Button>
              <span className="muted">一共占用 {formatYuan(reservedOf(waiting))}</span>
            </div>
          </section>
        )}
      </Panel>
    </div>
  );
}

/** 看到的时候还停着，点的时候可能已经在别处确认过，或者充值后交上去了，所以每一个都要有交代。 */
function Cancelled({ done }: { done: HeldCancellation }) {
  const box = useRef<HTMLDivElement>(null);
  const lines = describeCancellation(done);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 每次取消之后移过去看一次
  useEffect(() => {
    scrollByPage(box.current, { block: 'nearest' });
  }, [done]);
  const isAll = lines.length === 1 && done.cancelled > 0;
  return (
    <div ref={box} className="held-outcome">
      <Notice tone={isAll ? 'success' : 'warning'} role="status">
        {lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </Notice>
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
            {job.reasons.length > 0 && job.deletedNumbers.length === 0 && (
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
