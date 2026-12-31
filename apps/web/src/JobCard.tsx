import {
  ACTIVE_STATUSES,
  describeStall,
  isDelivered,
  JOB_KIND_LABELS,
  type Job,
  type JobOrigin,
  type JobStatus,
  jobStatusLabel,
  MACHINE_WAIT_MINUTES,
  needsPerson,
  PROVIDER_JOB_ID_MAX_LENGTH,
  type ReceivedDecision,
  type Resolution,
  type ResumeInput,
  receivedUrl,
  type StopWaiting as StopWaitingInput,
  type VendorClue,
  VIDEO_MODE_LABELS,
} from '@green-fruit/shared';
import { Check, RotateCw, X } from 'lucide-react';
import { type FormEvent, useContext, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { api } from './api.ts';
import { formatDeadline } from './generate/ModeCards.tsx';
import { LoadedView } from './LoadedView.tsx';
import { approvalPath, heldPath } from './links.ts';
import { MediaPlayer } from './MediaPlayer.tsx';
import { describeCost, formatYuan } from './money.ts';
import { Problem } from './Problems.tsx';
import { Badge, type Tone } from './ui/Badge.tsx';
import { Button } from './ui/Button.tsx';
import { type Question, useConfirm } from './ui/Dialog.tsx';
import { TextField } from './ui/Field.tsx';
import { LockedContext } from './ui/locked.ts';
import { scrollByPage } from './ui/movement.ts';
import { Notice } from './ui/Notice.tsx';
import { ProgressBar } from './ui/Progress.tsx';
import { useAction } from './useAction.ts';
import { useLoad } from './useLoad.ts';

const TONES: Partial<Record<JobStatus, Tone>> = {
  queued: 'run',
  submitting: 'run',
  submitted: 'run',
  downloading: 'run',
  succeeded: 'ok',
  unknown: 'warn',
  download_failed: 'warn',
  failed: 'bad',
};

const RESULT_PLACES: Partial<Record<Job['kind'], string>> = {
  speech: '“配音”',
  image: '“出好的图”',
  sound: '成片页的“声音”',
};

/** 作品归档了，还没有交出去的。 */
const explainShelved = ({ simulated, free }: Job) =>
  `还没有交出去。作品归档了，先不交；一天之内取回来就接着交${simulated || free ? '' : '、照常扣费'}，过了一天就取消。`;

/** 用一句话说明现在在做什么，或者为什么停下、接下来怎么办。 */
function explain(job: Job, workerRunning: boolean): string {
  switch (job.status) {
    case 'queued':
      // 为什么停着、怎么办，另外写在下面。
      if (job.providerStatus === 'paused') return '还没有发给供应商。';
      if (job.stall && workerRunning) {
        return `还没有交给你的机器，先在这里排着。开好就自动接着交，最多等 ${MACHINE_WAIT_MINUTES.start} 分钟。`;
      }
      return workerRunning
        ? '在后台排队，还没有发给供应商。前面的提交完就轮到它。'
        : '后台任务进程没有在运行，还没有发给供应商。启动后会自动继续。';
    case 'submitting':
      if (job.cancelRequested) {
        return '正在发给供应商，已经记下要取消：没有交成就取消，交成了会照常生成并扣费，弄不清的会请你决定。';
      }
      if (job.kind === 'breakdown') return '模型正在拆这一集。关掉页面不影响。';
      if (job.kind === 'image_prompt') return '语言模型正在整理。关掉页面不影响。';
      if (job.kind === 'image') {
        return job.free
          ? '你的机器正在画。它一次只画一张，几张一起交的轮着来。关掉页面不影响。'
          : '供应商正在画，一般半分钟左右。关掉页面不影响。';
      }
      if (job.free) {
        return job.stall ? '正在看你的机器开了没有。' : '机器开着，正在把素材传过去。';
      }
      return job.kind === 'speech' ? '供应商正在合成。' : '正在发给供应商。';
    case 'submitted':
      if (job.free) return explainFree(job);
      if (job.cancelRequested) return '正在请供应商取消。';
      if (job.canStopWaiting) return '一直没有结果。后台还会接着查，你也可以决定不再等。';
      if (job.providerStatus === 'paused') return '已经交给供应商，它暂停了这个任务。';
      if (job.mode === 'batch') return explainBatch(job);
      if (job.providerStatus === 'queued') return '供应商已收到，正在排队。关掉页面不影响。';
      if (job.providerStatus === 'running') return '供应商正在生成。关掉页面不影响。';
      return '供应商已收到，正在查询进展。';
    case 'downloading':
      if (job.stall) {
        return `已经生成好，还没有下载下来。过一会儿自动再试，${MACHINE_WAIT_MINUTES.result} 分钟还不行就先停下。`;
      }
      if (job.kind === 'image') return '已经画好，正在保存。';
      return job.kind === 'speech' ? '已经合成好，正在保存。' : '已经生成好，正在下载保存。';
    case 'unknown':
      if (job.free) return `${job.problem}。系统不会自动重交，请你决定。`;
      if (job.isBusy) return `${job.problem}。`;
      return `${job.problem}。为了不重复花钱，系统不会自动重交，请你决定怎么处理。`;
    case 'download_failed':
      if (job.kind === 'image') {
        return `图片已经画好，但没有保存下来：${job.problem}。收到的内容还留着，再试一次不会再花钱。`;
      }
      return job.kind === 'speech'
        ? `配音已经合成，但没有保存下来：${job.problem}。收到的内容还留着，再试一次不会再花钱。`
        : `视频已经生成，但没有下载下来：${job.problem}。${job.free ? '可以重新下载。' : '重新下载不会再花钱。'}`;
    case 'failed':
      if (job.stopped) return `${job.problem}。`;
      if (job.free) return `${job.problem}。`;
      if (job.canDownloadAgain) {
        return `${job.problem}。供应商那里可能还有，想要的话可以重新下载，不会再花钱。`;
      }
      if (job.claimed) return `${job.problem}。编号是你填的，如果填错了，可以改填之后接着查。`;
      return `${job.problem}。${job.costState === 'released' ? '没有花钱，可以原样或修改后再提交。' : ''}`;
    case 'cancelled':
      return '已经取消。';
    case 'succeeded':
      return '';
  }
}

/** 交给自己部署的模型之后。机器一次只做一条，随时可能关掉。 */
function explainFree(job: Job): string {
  if (job.cancelRequested) return '正在让机器取消。';
  // 原因写在下面。
  if (job.stall) {
    return `已经交给你的机器，现在查不到进展。过一会儿自动再查，${MACHINE_WAIT_MINUTES.result} 分钟还不行就先停下。`;
  }
  if (job.canStopWaiting) {
    return `开始生成之后，已经 ${MACHINE_WAIT_MINUTES.run} 分钟没有结果，不太正常。可以看看机器上的日志，取消它，或者不再等。`;
  }
  if (job.providerStatus === 'running') return '你的机器正在生成。关掉页面不影响。';
  return '已经交给你的机器，正在排队：它一次只做一条，前面的做完就轮到它。关掉页面不影响。';
}

/** 批量不知道什么时候好，所以写明最晚的时间，以及过期会怎样。 */
function explainBatch({ expiresAt, providerStatus }: Job): string {
  const doing = providerStatus === 'running' ? '供应商正在生成' : '已提交，闲时生成';
  const deadline = expiresAt ? `，最晚到 ${formatDeadline(expiresAt)}，过期不收费` : '';
  return `${doing}${deadline}。关掉页面不影响。`;
}

/** 不是主人自己点的：是谁提的、因为哪句话、在哪里批准的。 */
function Origin({
  origin: { agent, quote, approvalId, fromAllowance },
  by,
}: {
  origin: JobOrigin;
  by: string;
}) {
  return (
    <p className="muted">
      {agent} {approvalId ? '提的，' : '提交的'}
      {approvalId && (
        <>
          {fromAllowance ? '从你给的' : by}{' '}
          <Link to={approvalPath(approvalId)}>{fromAllowance ? '额度里花的' : '批准的'}</Link>
        </>
      )}
      {quote && `，因为你说“${quote}”`}
    </p>
  );
}

/**
 * 一个生成任务：进展、费用、结果，以及需要人做的事。能做的都是取消、结清和收回已经付过钱的，所以作品归档之后照样
 * 能用。
 */
export function JobCard(props: JobCardProps) {
  const isArchived = useContext(LockedContext);
  return (
    <LockedContext value={false}>
      <Card {...props} isArchived={isArchived} />
    </LockedContext>
  );
}

interface JobCardProps {
  job: Job;
  workerRunning: boolean;
  /** 在作品的总表里，要说明是哪个镜头。 */
  showShot?: boolean;
  /** 镜头页的结果在候选里看，这里不重复。 */
  showResult?: boolean;
  onChanged: () => Promise<void>;
}

function Card({
  job,
  workerRunning,
  showShot = false,
  showResult = true,
  onChanged,
  isArchived,
}: JobCardProps & { isArchived: boolean }) {
  const { run, busy, problem } = useAction();
  // 从别处点“有任务等你处理”过来时，直接移到这一个。在标签里的由 ShotProvider 先打开标签。
  const id = `job-${job.id}`;
  const wanted = useLocation().hash === `#${id}`;
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!wanted) return;
    scrollByPage(card.current, { block: 'start' });
    card.current?.focus({ preventScroll: true });
  }, [wanted]);
  const part = job.paragraphs ? `，只拆新加的 ${job.paragraphs.length} 段` : '';
  // 环境声和重说台词的名称已经写全了。
  const title =
    job.kind === 'sound' && job.text
      ? job.text
      : `${JOB_KIND_LABELS[job.kind]}${job.text && `“${job.text}”`}${part}`;
  const act = (what: string, path: string) =>
    run(what, async () => {
      try {
        await api('POST', `/api/jobs/${job.id}/${path}`);
      } finally {
        await onChanged();
      }
    });
  /** 自己的机器不收钱，所以不用问有没有扣费，点了就结束，之后还能接着查。 */
  const end = () =>
    run('结束', async () => {
      try {
        const body: StopWaitingInput = { charged: false };
        await api('POST', `/api/jobs/${job.id}/stop-waiting`, { body });
      } finally {
        await onChanged();
      }
    });
  // 提交、查询和下载暂时没有成功时，状态不变，但要说明。
  const isActive = ACTIVE_STATUSES.includes(job.status);
  // 暂停之后又一直查不到时，先处理查不到的。
  const isPaused = job.providerStatus === 'paused' && !job.canStopWaiting;
  /** 由人结束的，不是供应商说失败。 */
  const isStopped = job.stopped && job.status === 'failed';
  const hiccup = isActive && !isPaused && job.problem;
  /** 作品归档了，还没有交出去的先不交。 */
  const isShelved = isArchived && job.status === 'queued';
  const explanation = isShelved ? explainShelved(job) : explain(job, workerRunning);
  const isFinal = job.status === 'submitted' && !job.canCancel && !job.cancelRequested;

  return (
    <article
      ref={card}
      id={id}
      tabIndex={-1}
      className={`job ${wanted ? 'wanted' : ''}`}
      aria-label={title}
    >
      <header className="job-header">
        <Badge
          tone={isStopped ? undefined : needsPerson(job) || job.stall ? 'warn' : TONES[job.status]}
        >
          {isStopped
            ? '不再等了'
            : isPaused
              ? job.confirmReasons.length > 0
                ? '要你确认'
                : job.status === 'submitted'
                  ? '供应商已暂停'
                  : '已暂停'
              : job.stall
                ? describeStall(job.stall)
                : job.canStopWaiting
                  ? '一直没有结果'
                  : jobStatusLabel(job)}
        </Badge>
        <strong className="job-title">{title}</strong>
        {showShot &&
          job.shotNumbers.length > 0 &&
          (job.shotId ? (
            <Link to={`/shots/${job.shotId}`}>镜头 {job.shotNumbers.join('、')}</Link>
          ) : (
            <span className="muted">镜头 {job.shotNumbers.join('、')}（已删除）</span>
          ))}
        <span className="muted job-time">{new Date(job.createdAt).toLocaleString('zh-CN')}</span>
      </header>
      {isActive &&
        !isShelved &&
        !isPaused &&
        !job.canStopWaiting &&
        !job.stall &&
        !(isFinal && job.mode === 'batch') && (
          <ProgressBar label={`${title}：${jobStatusLabel(job)}`} value={null} />
        )}
      <p className="muted">
        {job.modelLabel}
        {job.mode && !job.free && `（${VIDEO_MODE_LABELS[job.mode]}）`}，{describeCost(job)}
        {isFinal && '。提交之后不能取消'}
      </p>
      {job.origin && <Origin origin={job.origin} by={job.createdBy} />}
      {explanation && <p>{explanation}</p>}
      {hiccup && <p className="warning-text">{job.problem}</p>}
      {isPaused && (
        <Notice tone="warning">
          <p>{job.problem}</p>
          {job.status === 'queued' && (
            <p>
              <Link to={heldPath(job.workId)}>
                {!job.shotId
                  ? '镜头已经删掉，只能取消'
                  : job.confirmReasons.length > 0
                    ? '去确认，或者取消'
                    : '看这部作品停下的全部视频'}
              </Link>
            </p>
          )}
          <ConsoleLink url={job.consoleUrl} />
        </Notice>
      )}
      {job.result && !showResult && (
        <p className="muted">结果在{RESULT_PLACES[job.kind] ?? '“候选”'}里。</p>
      )}
      {job.result && showResult && <MediaPlayer result={job.result} label={title} />}
      {job.status === 'download_failed' && <DecideReceived job={job} onChanged={onChanged} />}
      {job.isBusy && <DecideBusy job={job} onChanged={onChanged} />}
      {job.status === 'unknown' && !job.isBusy && (
        <ResolveUnknown job={job} onChanged={onChanged} />
      )}
      {job.canStopWaiting && !job.free && <StopWaiting job={job} onChanged={onChanged} />}
      {job.canResume && <Resume job={job} onChanged={onChanged} />}
      <Problem text={problem} />
      {(job.canCancel || job.canEnd || job.canDownloadAgain) && (
        <div className="actions">
          {job.canCancel && (
            <Button
              size="small"
              icon={X}
              disabled={busy}
              onClick={() => void act('取消', 'cancel')}
            >
              取消
            </Button>
          )}
          {job.canEnd && (
            <Button size="small" disabled={busy} onClick={() => void end()}>
              结束，不再等
            </Button>
          )}
          {job.canDownloadAgain && (
            <Button
              size="small"
              icon={RotateCw}
              disabled={busy}
              onClick={() => void act('重试', 'retry-download')}
            >
              {isDelivered(job.kind) ? '再试一次' : '重新下载'}
            </Button>
          )}
        </div>
      )}
      <details>
        <summary>经过的步骤</summary>
        <ol className="events">
          {job.events.map((event, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 记录只会在末尾增加
            <li key={index}>
              <span className="muted">{new Date(event.at).toLocaleTimeString('zh-CN')}</span>{' '}
              {event.message}
              {event.by && <span className="muted">（{event.by}）</span>}
            </li>
          ))}
        </ol>
      </details>
    </article>
  );
}

/** 要按账单决定的，链接写明去看什么。 */
const SEE_BILL = '打开供应商的控制台看账单';
function ConsoleLink({ url, text = '打开供应商的控制台' }: { url: string | null; text?: string }) {
  if (!url) return null;
  return (
    <p>
      <a href={url} target="_blank" rel="noreferrer">
        {text}
      </a>
    </p>
  );
}

/** 一直没有结果时，让人决定不再等，不会永远占着预算。供应商可能还在做时，只能先按扣费记账。 */
function StopWaiting({ job, onChanged }: { job: Job; onChanged: () => Promise<void> }) {
  const { run, busy, problem } = useAction();
  const confirm = useConfirm();
  const amount = formatYuan(job.estimatedCents);
  const stop = async (question: Question, charged: boolean) => {
    if (!(await confirm(question))) return;
    await run('结束', async () => {
      try {
        const body: StopWaitingInput = { charged };
        await api('POST', `/api/jobs/${job.id}/stop-waiting`, { body });
      } finally {
        await onChanged();
      }
    });
  };
  const after = '之后有了结果，可以回来点“接着查”，会取回视频，按实际用量重新结算。';
  return (
    <Notice tone="warning" label="处理一直没有的结果">
      {job.mayStillCharge ? (
        <p>
          <strong>先看看密钥和网络，任务还在供应商那边。</strong>
          修好之后会自动接着查。它没有取消接口，现在没有扣费，不等于以后不会扣，所以结束时要先按扣费记账。
        </p>
      ) : (
        <p>
          <strong>早就该有结果了。</strong>
          请到供应商那里核对有没有扣费，编号是 {job.providerJobId}。现在一直占用预算 {amount}。
        </p>
      )}
      <ConsoleLink url={job.consoleUrl} />
      <div className="actions">
        {!job.mayStillCharge && (
          <Button
            size="small"
            disabled={busy}
            onClick={() =>
              void stop(
                {
                  title: '核对过没有扣费，不再等？',
                  body: `会释放预算 ${amount}。${after}`,
                  confirm: '没有扣费，不再等',
                },
                false,
              )
            }
          >
            没有扣费，不再等
          </Button>
        )}
        <Button
          size="small"
          disabled={busy}
          onClick={() =>
            void stop(
              {
                title: '不再等，先按扣费记账？',
                body: `会记账 ${amount}。${after}`,
                confirm: '记账，不再等',
              },
              true,
            )
          }
        >
          按扣费记账，不再等
        </Button>
      </div>
      <Problem text={problem} />
    </Notice>
  );
}

/** 由人结束、或者编号填错了的任务：接着查，把结果接回来。 */
function Resume({ job, onChanged }: { job: Job; onChanged: () => Promise<void> }) {
  const { run, busy, problem } = useAction();
  const [providerJobId, setProviderJobId] = useState('');
  const resume = (body: ResumeInput) =>
    run('接着查', async () => {
      try {
        await api('POST', `/api/jobs/${job.id}/resume`, { body });
      } finally {
        await onChanged();
      }
    });
  return (
    <>
      {job.providerJobId && job.stopped && (
        <div className="actions">
          <Button size="small" icon={RotateCw} disabled={busy} onClick={() => void resume({})}>
            接着查
          </Button>
          <span className="muted">
            {job.costState === 'settled'
              ? '有了结果会取回来，按实际用量结算。发现其实没有扣费，也从这里改。'
              : job.free
                ? '机器还留着它的话，做好了的会取回来。'
                : '有了结果会取回来，按实际用量结算。'}
          </span>
        </div>
      )}
      {!job.free && (
        <details>
          <summary>
            {job.providerJobId ? '换一个供应商编号接着查' : '后来又在供应商那里找到了'}
          </summary>
          <div className="stack below">
            <p>填上它的编号，取回结果，不会再花一次钱。</p>
            {!job.simulated && (
              <p>{job.whereToFindId}。会先核对是不是同一个视频，不是就不取回，也不记账。</p>
            )}
            <form
              className="provider-id"
              onSubmit={(event: FormEvent) => {
                event.preventDefault();
                void resume({ providerJobId });
              }}
            >
              <TextField
                label="供应商编号"
                value={providerJobId}
                onChange={setProviderJobId}
                maxLength={PROVIDER_JOB_ID_MAX_LENGTH}
                required
              />
              <Button type="submit" disabled={busy}>
                按编号接着查
              </Button>
            </form>
          </div>
        </details>
      )}
      <Problem text={problem} />
    </>
  );
}

/** 反复检查都不通过时，由人看过或听过再决定。没有这一步，花了钱的结果会一直卡在这里。 */
function DecideReceived({ job, onChanged }: { job: Job; onChanged: () => Promise<void> }) {
  const { run, busy, problem } = useAction();
  const confirm = useConfirm();
  const decide = async (question: Question, decision: ReceivedDecision) => {
    if (!(await confirm(question))) return;
    await run('处理', async () => {
      try {
        await api('POST', `/api/jobs/${job.id}/received`, { body: decision });
      } finally {
        await onChanged();
      }
    });
  };
  const { received } = job;
  const [played, verb] = job.kind === 'speech' ? ['听过', '听'] : ['看过', '看'];
  const cost = job.free
    ? '没有另外花钱'
    : `花费 ${formatYuan(job.costCents)}${job.simulated ? '（模拟，没有花钱）' : ''}照记`;

  return (
    <Notice tone="warning" label="处理没有保存好的结果">
      {received ? (
        <>
          <p>
            <strong>收到的内容还在，也可能其实是好的。</strong>请从头到尾{verb}一遍，再决定：
          </p>
          <MediaPlayer
            result={received}
            label="没有通过检查的内容"
            src={receivedUrl(job.id, received.mediaId)}
          />
        </>
      ) : (
        <p>没有能播放的内容。可以再试一次，也可以结束这个任务，之后重新生成。</p>
      )}
      <div className="actions">
        {received && (
          <Button
            size="small"
            icon={Check}
            disabled={busy}
            onClick={() =>
              void decide(
                {
                  title: `确认${played}，内容是好的？`,
                  body: `会照常完成，${cost}。`,
                  confirm: '能用，照常完成',
                },
                { action: 'accept', mediaId: received.mediaId },
              )
            }
          >
            确认能用，照常完成
          </Button>
        )}
        <Button
          size="small"
          disabled={busy}
          onClick={() =>
            void decide(
              {
                title: '确认不要这次的结果？',
                body: job.free
                  ? '之后可以重新生成。'
                  : job.kind === 'video'
                    ? `${cost}。之后又想要，可以回来重新下载，不会再花钱；重新生成会另外算一次花费。`
                    : `${cost}，不能再改。之后可以重新生成，会另外算一次花费。`,
                confirm: '不要，结束任务',
                danger: true,
              },
              { action: 'give_up' },
            )
          }
        >
          {received ? '不能用，结束这个任务' : '不等了，结束这个任务'}
        </Button>
      </div>
      <Problem text={problem} />
    </Notice>
  );
}

/** 以前用 Bedrock 出图时，供应商太忙停下来的。那个图片模型已经不能用了，只能结束，按账单记。 */
function DecideBusy({ job, onChanged }: { job: Job; onChanged: () => Promise<void> }) {
  const { run, busy, problem } = useAction();
  const confirm = useConfirm();
  const held = formatYuan(job.costCents);
  const decide = async (question: Question, what: string, path: string, body?: Resolution) => {
    if (!(await confirm(question))) return;
    await run(what, async () => {
      try {
        await api('POST', `/api/jobs/${job.id}/${path}`, body && { body });
      } finally {
        await onChanged();
      }
    });
  };
  return (
    <Notice tone="warning" label="供应商太忙，等你决定">
      <p>
        供应商没有写明这种情况收不收费，所以试过的每一次都先按扣费算，占用预算 {held}
        。实际以账单为准。
      </p>
      <ConsoleLink url={job.consoleUrl} text={SEE_BILL} />
      <div className="actions">
        <Button
          size="small"
          disabled={busy}
          onClick={() =>
            void decide(
              {
                title: '不出这一张了？',
                body: `不确定有没有扣费，会先按扣费记 ${held}，不能再改。账单里没有扣的，请选“账单里没有扣费”。`,
                confirm: `不出了，记 ${held}`,
                danger: true,
              },
              '结束',
              'resolve',
              { action: 'charged' },
            )
          }
        >
          不出了
        </Button>
        <Button
          size="small"
          variant="quiet"
          disabled={busy}
          onClick={() =>
            void decide(
              {
                title: '看过账单，确认没有扣费？',
                body: `会结束这一张，释放预算 ${held}。如果其实扣了，花费会漏记。`,
                confirm: '没有扣费，释放预算',
              },
              '释放预算',
              'resolve',
              { action: 'not_submitted' },
            )
          }
        >
          账单里没有扣费
        </Button>
      </div>
      <Problem text={problem} />
    </Notice>
  );
}

/** “状态不明”只能由人决定。先说明怎么判断，再给出几种处理，每种都写明后果。 */
function ResolveUnknown({ job, onChanged }: { job: Job; onChanged: () => Promise<void> }) {
  const { run, busy, problem } = useAction();
  const [providerJobId, setProviderJobId] = useState('');
  const resolve = (what: string, resolution: Resolution) =>
    run(what, async () => {
      try {
        await api('POST', `/api/jobs/${job.id}/resolve`, { body: resolution });
      } finally {
        await onChanged();
      }
    });
  const confirm = useConfirm();
  const confirmed = async (question: Question, what: string, resolution: Resolution) => {
    if (await confirm(question)) await resolve(what, resolution);
  };
  const amount = formatYuan(job.costCents);
  if (job.free) {
    return (
      <Notice tone="warning" label="处理状态不明">
        <p>
          <strong>没有收到机器的回答，不知道它收下没有。</strong>
          收下了的话，它会把这一条做完，但结果取不回来。没有另外花钱，结束它再生成一次就行。
        </p>
        <div className="actions">
          <Button
            size="small"
            disabled={busy}
            onClick={() => void resolve('结束', { action: 'not_submitted' })}
          >
            结束这个任务
          </Button>
        </div>
        <Problem text={problem} />
      </Notice>
    );
  }

  return (
    <Notice tone="warning" label="处理状态不明">
      <p>
        <strong>这次提交有没有成功，系统判断不了。</strong>处理之前，会一直占用预算 {amount}。
      </p>
      {job.kind === 'video' && (
        <>
          <p>如果供应商其实已经收到，填上它的编号，系统会接着查询并取回结果，不会再花一次钱：</p>
          {job.simulated ? (
            <Clues job={job} onChoose={setProviderJobId} />
          ) : (
            <>
              <p>{job.whereToFindId}。</p>
              <ConsoleLink url={job.consoleUrl} />
            </>
          )}
          <form
            className="provider-id"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              void resolve('接着查询', { action: 'provider_id', providerJobId });
            }}
          >
            <TextField
              label="供应商编号"
              value={providerJobId}
              onChange={setProviderJobId}
              maxLength={PROVIDER_JOB_ID_MAX_LENGTH}
              required
            />
            <Button type="submit" disabled={busy}>
              按编号接着查
            </Button>
          </form>
        </>
      )}
      <p>
        {job.kind === 'video'
          ? '如果供应商那里没有：'
          : `${JOB_KIND_LABELS[job.kind]}没有编号，取不回这一次的结果。请按供应商的账单选择：`}
      </p>
      {job.kind !== 'video' && <ConsoleLink url={job.consoleUrl} text={SEE_BILL} />}
      <div className="actions">
        <Button
          size="small"
          disabled={busy}
          onClick={() =>
            void confirmed(
              {
                title: '确认供应商没有收到这次提交？',
                body: `会释放预算 ${amount}。如果其实已经收到，花费会漏记。`,
                confirm: '没有收到，释放预算',
              },
              '释放预算',
              { action: 'not_submitted' },
            )
          }
        >
          确认没有提交，释放预算
        </Button>
        <Button
          size="small"
          disabled={busy}
          onClick={() =>
            void confirmed(
              {
                title: '确认供应商已经扣费，但结果找不回来？',
                body: `会按 ${amount} 记账。${job.kind === 'video' ? '之后又找到了，可以填上编号接回来，会按实际用量重新结算。' : '不能再改。'}`,
                confirm: '已经扣费，记账',
                danger: true,
              },
              '记账',
              { action: 'charged' },
            )
          }
        >
          已经扣费但找不回，照记费用
        </Button>
      </div>
      <Problem text={problem} />
    </Notice>
  );
}

/** 供应商那边可能对应的请求。只给线索，不替人认领。 */
function Clues({ job, onChoose }: { job: Job; onChoose: (providerJobId: string) => void }) {
  const { state, reload } = useLoad<VendorClue[]>(`/api/jobs/${job.id}/clues`);
  return (
    <LoadedView state={state} reload={reload}>
      {(clues) =>
        clues.length === 0 ? (
          <p>在供应商的任务列表里，没有找到可能对应的请求。</p>
        ) : (
          <>
            <p>
              供应商在这次提交途中收到、时长和画幅相同、还没有归属的请求
              {clues.length > 1 && '（不止一个，请核对时间，填错会取回别的视频）'}：
            </p>
            <ul>
              {clues.map((clue) => (
                <li key={clue.providerJobId}>
                  {new Date(clue.receivedAt).toLocaleTimeString('zh-CN')} 收到，
                  {clue.durationSeconds} 秒，{clue.aspectRatio}，编号 {clue.providerJobId}{' '}
                  <Button size="small" onClick={() => onChoose(clue.providerJobId)}>
                    填入这个编号
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )
      }
    </LoadedView>
  );
}
