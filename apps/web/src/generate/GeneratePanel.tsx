import {
  type Budget,
  isPaidModel,
  type Job,
  SCENARIOS,
  type Scenario,
  type SegmentPreview,
  unrecordedWarning,
  VIDEO_MODE_LABELS,
  type VideoMode,
  type VideoModelOption,
  type VideoOffer,
} from '@green-fruit/shared';
import { RotateCw, Sparkles, Wallet } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { BudgetMissing, BudgetSummary } from '../BudgetSummary.tsx';
import { JumpButton } from '../JumpButton.tsx';
import { FREE_NOTE, formatPrice, formatYuan } from '../money.ts';
import { PausedJobs } from '../PausedJobs.tsx';
import { PreviewDetails } from '../PreviewDetails.tsx';
import { type Facts, PriceHold } from '../PriceHold.tsx';
import { Problem } from '../Problems.tsx';
import { ScenarioSelect } from '../ScenarioSelect.tsx';
import type { OwnChanges } from '../shot/ShotProvider.tsx';
import { UnconfirmedNotice } from '../UnconfirmedNotice.tsx';
import { Button } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Panel } from '../ui/Panel.tsx';
import { useSubmission } from '../useSubmission.ts';
import { MachineStatus } from './MachineStatus.tsx';
import { ModeCards } from './ModeCards.tsx';
import { ModelPicker } from './ModelPicker.tsx';
import { OpeningPicker } from './OpeningPicker.tsx';
import { SpeakingPicker } from './SpeakingPicker.tsx';
import { useRealModelConfirm } from './useRealModelConfirm.ts';

export interface GeneratePanelProps {
  segmentId: string;
  /** 现在在哪个镜头的页面。一段有几个镜头时，用来分清问题在不在这一页。 */
  shotId?: string;
  workId: string;
  /** 全部视频模型，来自 /api/video-models。和页面的其他内容一起读好再显示，免得读到时把下面的内容推走。 */
  models: VideoModelOption[];
  preview: SegmentPreview;
  budget: Budget;
  /** 全部任务，用来认出没收到回答的那次其实成功了。 */
  jobs: readonly Job[];
  /** 正在进行的视频任务。 */
  running: readonly Job[];
  /** 停着的视频任务。 */
  paused: readonly Job[];
  /** 上一次生成还等人处理。 */
  unsettled: Job | undefined;
  /** 有没保存的改动，生成的会是旧内容。 */
  unsaved: boolean;
  /** 最近一次没有读到最新的任务或报价时的原因。这时不能提交，不然可能不知不觉再花一次。 */
  stale: string;
  /** 换了模型或提交之后，不管成不成功都调用，重新读取报价和任务，返回有没有真的读到。 */
  read: () => Promise<boolean>;
  /**
   * 报价是按第几次在这里保存的内容算的。自己刚改过，价格跟着变，不用再问。为 null 时正在按刚保存的重新算，
   * 还不能提交。
   */
  quoted: number | null;
  /** 现在的报价里，有多少是人在这里改出来的。 */
  own: OwnChanges;
  /** 在这里换了模型，要重新算价格。 */
  onPicked: (videoModel: string) => void;
}

/** 生成一段视频：选模型和方式，看报价和检查，提交。只依赖传进来的内容，别的页面也能用。 */
export function GeneratePanel({
  segmentId,
  shotId,
  workId,
  preview,
  budget,
  jobs,
  running,
  paused,
  unsettled,
  unsaved,
  stale,
  read,
  models,
  quoted,
  own,
  onPicked,
}: GeneratePanelProps) {
  const [scenario, setScenario] = useState<Scenario>('success');
  /** 这一次改用的方式。没有改就用作品默认的。 */
  const [chosen, setChosen] = useState<VideoMode | null>(null);
  const url = `/api/segments/${segmentId}/videos`;
  const { submit, busy, problem, unconfirmed, blocked } = useSubmission(
    url,
    jobs,
    read,
    undefined,
    JSON.stringify(budget),
  );
  const confirm = useConfirm();
  const confirmReal = useRealModelConfirm(workId, budget.limitCents);
  const model = models.find(({ id }) => id === preview.videoModel);
  const modes = model?.modes.map(({ mode }) => mode) ?? [];
  const usual = preview.modelChoice.usualMode;
  const mode = chosen && modes.includes(chosen) ? chosen : usual;
  const offer = preview.offers.find((one) => one.mode === mode);
  const billable = billableOf(preview);
  const isReal = model !== undefined && !model.simulated;
  /** 自己部署的模型真的生成，但不收钱：不用付费的按钮和确认，照样防重复提交。 */
  const isPaid = model !== undefined && isPaidModel(model);
  const isFree = isReal && !isPaid;
  const what =
    model && offer
      ? `${model.label}${isFree ? '' : `（${VIDEO_MODE_LABELS[mode]}）`}，${formatPrice(offer.cents, model.simulated, isFree)}`
      : null;
  const isQuoting = quoted === null;
  /** 只有收费的才要有预算上限。 */
  const needsBudget = isPaid && budget.limitCents === null;
  const disabled = busy || blocked || unsaved || stale !== '' || !offer || isQuoting || needsBudget;

  async function generate() {
    if (!offer || !what) return;
    if (isFree && preview.pending.count > 0) {
      const body = `这一段还有 ${preview.pending.count} 个任务没有结果。再提交会另外排一个，要多等一次的时间。`;
      if (!(await confirm({ title: '再排一个吗？', body, confirm: '再生成一个' }))) return;
    }
    const risk = isPaid && describeRisk(preview, [...running, ...paused], offer.cents);
    const pay = `${risk ? '仍然' : ''}花 ${formatYuan(offer.cents)} 生成`;
    // 默认的模型可能是别人、或者在别的浏览器里换的，所以提交之前也要问过。
    const agree = await confirmReal(model, { risks: risk ? risk.body : '', confirm: pay });
    if (!agree) return;
    if (risk && !agree.asked && !(await confirm({ ...risk, confirm: pay, paid: true }))) return;
    agree.remember();
    const { fingerprint } = offer;
    // 只有模拟模型能演示出问题时的样子。
    await submit({ mode, fingerprint, ...(isReal ? {} : { scenario }) }, { what, isReal: isPaid });
  }

  return (
    <Panel
      id="generate"
      tabIndex={-1}
      aria-label="生成视频"
      title="生成视频"
      note={`可以多次生成，每次成功都多一个候选${isFree ? '' : '，费用分别计算'}。`}
    >
      <ModelPicker
        workId={workId}
        limitCents={budget.limitCents}
        segmentId={segmentId}
        preview={preview}
        models={models}
        onChanged={async (picked) => {
          if (picked) onPicked(picked);
          await read();
        }}
      />
      <OpeningPicker preview={preview} onChanged={read} />
      <SpeakingPicker segmentId={segmentId} preview={preview} onChanged={read} />
      {model && modes.length > 1 && (
        <ModeCards
          model={model}
          preview={preview}
          value={mode}
          usual={usual}
          onChange={setChosen}
        />
      )}
      <PreviewDetails preview={preview} shotId={shotId} />
      {isReal && preview.simulatedSpeech && (
        <Notice tone="warning">
          <p>
            <strong>这一段的配音是模拟的提示音，不是人在说话。</strong>
            {isPaid && '现在生成要花钱，但'}
            对白和口型都不能用。请先给角色换成真的音色再配音，或者上传自己的录音。
          </p>
          <div className="actions">
            <JumpButton to="speech">去上传录音</JumpButton>
          </div>
        </Notice>
      )}
      {preview.unrecorded[0] && (
        <Notice tone="warning" label="有的台词没有真的声音">
          <p>{unrecordedWarning(preview)}。</p>
          <div className="actions">
            {preview.unrecorded.some((line) => line.shotId === shotId) || !shotId ? (
              <JumpButton to="speech">去补上真的声音</JumpButton>
            ) : (
              <Link to={`/shots/${preview.unrecorded[0].shotId}#speech`}>
                去镜头 {preview.unrecorded[0].shotNumber} 补上真的声音
              </Link>
            )}
          </div>
        </Notice>
      )}
      {isReal && preview.quietSpeech && (
        <Notice tone="warning">
          <p>
            <strong>这一段用的录音里，有几乎听不到声音的。</strong>
            可能没有录上，{isPaid && '花钱之前'}请先听一遍。
          </p>
          <div className="actions">
            <JumpButton to="speech">去听录音</JumpButton>
          </div>
        </Notice>
      )}
      {preview.pending.count > 0 && (
        <Notice tone="warning">
          <p>
            <strong>
              这一段还有{isFree ? ` ${preview.pending.count} 个任务` : describePending(preview)}
              没有结果。
            </strong>
            {isPaid && billable.count > 0
              ? '再提交一次，每一份都可能扣费。'
              : '再提交会另外排一个。'}
          </p>
          {paused.length > 0 && <PausedJobs jobs={paused} />}
        </Notice>
      )}
      {preview.pending.paid > 0 && !unsettled && (
        <Notice tone="warning">
          <p>
            <strong>
              这一段有 {preview.pending.paid} 个视频已经{billable.paid > 0 ? '付费' : '生成好'}
              ，还没有下载下来。
            </strong>
            先等它下载好，不用再{billable.paid > 0 ? '花钱' : '生成'}。
          </p>
        </Notice>
      )}
      <div id="generate-budget" tabIndex={-1}>
        {needsBudget ? (
          <BudgetMissing workId={workId} paid={`${model.label} `} />
        ) : (
          !isFree && budget.limitCents !== null && <BudgetSummary budget={budget} real={isReal} />
        )}
      </div>
      <Problem text={problem} />
      <UnconfirmedNotice unconfirmed={unconfirmed} busy={busy} />
      {stale !== '' && !blocked && (
        <Notice tone="warning">
          <p>没有读到最新的任务和报价，先不能提交，免得不知不觉再花一次。</p>
          <div className="actions">
            <Button unlocked size="small" icon={RotateCw} onClick={() => void read()}>
              重新读取
            </Button>
          </div>
        </Notice>
      )}
      {unsettled && <Unsettled job={unsettled} />}
      {isFree && (
        <>
          <p className="muted">
            {FREE_NOTE}。{model.modes[0]?.waitNote}，排队时可以取消。
          </p>
          <MachineStatus model={model.id} />
        </>
      )}
      {isPaid && offer && (
        <p className="paid-note">
          <Wallet size={15} aria-hidden />
          <span>
            <strong>这是真实花费：</strong>生成好就从供应商账户扣 {formatYuan(offer.cents)}
            {mode === 'batch' && '，过期没有做完不收费'}。{!model.canCancel && '提交之后不能取消。'}
          </span>
        </p>
      )}
      <PriceHold
        offer={{
          text: isQuoting ? null : what,
          items: [segmentId, preview.videoModel, mode],
          isReal: isPaid,
          isPicked: own.videoModel === preview.videoModel,
          choice: `${chosen} ${quoted}`,
          facts: factsOf(preview, offer, own, shotId, chosen !== null && modes.includes(chosen)),
        }}
      >
        <div className="actions submit">
          {isPaid ? (
            <Button
              size="large"
              icon={Wallet}
              variant="paid"
              disabled={disabled}
              onClick={() => void generate()}
            >
              {isQuoting && stale === ''
                ? '正在算价格…'
                : offer
                  ? `花 ${formatYuan(offer.cents)} 生成视频（${VIDEO_MODE_LABELS[mode]}）`
                  : '花钱生成视频'}
            </Button>
          ) : (
            <>
              <Button
                size="large"
                icon={Sparkles}
                // 上一次还没有结果时，再生成一个不是该先做的事。
                variant={unsettled || running.length + paused.length > 0 ? undefined : 'primary'}
                disabled={disabled}
                onClick={() => void generate()}
              >
                {isFree
                  ? '生成视频（不另外计费）'
                  : offer
                    ? `生成视频，预计 ${formatPrice(offer.cents, true)}`
                    : '生成视频'}
              </Button>
              {!isFree && (
                <ScenarioSelect options={SCENARIOS} value={scenario} onChange={setScenario} />
              )}
            </>
          )}
        </div>
      </PriceHold>
      {running.length > 0 && (
        <p role="status">
          {running.every((job) => job.free)
            ? describeQueue(running)
            : running.every((job) => job.mode === 'batch')
              ? '批量任务已经提交，可以先做别的，好了会出现在“候选”里。'
              : '正在生成，好了会出现在“候选”里。'}
          {isFree ? '再点会另外排一个。' : '再点会另外生成一个，费用另算。'}
        </p>
      )}
    </Panel>
  );
}

/** 价格是由哪些事情定的。方式是人在这里选定的时，不用写。 */
function factsOf(
  preview: SegmentPreview,
  offer: VideoOffer | undefined,
  own: OwnChanges,
  shotId: string | undefined,
  isModeChosen: boolean,
): Facts {
  const { videoModel, modelLabel, request } = preview;
  const facts: Record<string, Facts[string]> = {
    model: {
      name: '视频模型',
      value: modelLabel,
      isPicked: own.videoModel === videoModel,
    },
  };
  if (!offer || !request) return facts;
  const { mode, label, cents } = offer;
  const seconds = request.durationSeconds;
  if (!isModeChosen) facts[`mode ${videoModel}`] = { name: '生成方式', value: label };
  const shotMs = preview.shots.find(({ id }) => id === shotId)?.durationMs ?? 0;
  if (shotMs > 0) {
    const isPicked = own.durationMs === shotMs;
    facts.shot = { name: '时长', value: `${shotMs / 1000} 秒`, isPicked };
  }
  // 按毫秒算，免得小数算不准。
  const restMs = Math.round(seconds * 1000) - shotMs;
  const others = preview.shots.filter(({ id }) => id !== shotId);
  facts.rest = {
    name: shotMs > 0 ? '同一段里别的镜头的时长' : '时长',
    value: `${restMs / 1000} 秒`,
    ...(shotMs > 0 && {
      turn: {
        key: others.map(({ id }) => id).join(),
        text:
          others.length > 0
            ? `它和镜头 ${others.map(({ number }) => number).join('、')} 合成了一段`
            : '它从合成的一段里拆开了',
      },
    }),
  };
  // 条件都一样，价格却变了：例如单价改了，或者按张收费的参考图多了一张。
  const terms = `${videoModel} ${mode} ${seconds}`;
  facts[`price ${terms}`] = { name: '价格', value: formatYuan(cents) };
  return facts;
}

/** 自己的机器一次只做一条，所以写明几个在做、几个在排队。 */
function describeQueue(jobs: readonly Job[]): string {
  const off = jobs.filter(({ stall }) => stall === 'off').length;
  const stalled = jobs.filter(({ stall }) => stall !== null).length - off;
  const going = jobs.filter(({ stall }) => stall === null);
  const late = going.filter(({ canStopWaiting }) => canStopWaiting).length;
  const doing = going.filter((job) => job.providerStatus === 'running').length - late;
  const saving = going.filter(({ status }) => status === 'downloading').length;
  const parts = [
    doing > 0 && `${doing} 个正在生成`,
    saving > 0 && `${saving} 个正在保存`,
    going.length > doing + saving + late && `${going.length - doing - saving - late} 个在排队`,
    late > 0 && `${late} 个一直没有结果`,
    off > 0 && `${off} 个在等机器打开`,
    stalled > 0 && `${stalled} 个查不到进展`,
  ].filter(Boolean);
  return `${parts.join('，')}。${going.length > late ? '好了会出现在“候选”里。' : ''}`;
}

const describePending = ({ pending }: SegmentPreview) =>
  ` ${pending.count} 个任务（${pending.modes.map((mode) => VIDEO_MODE_LABELS[mode]).join('、')}）`;

/** 还没有结果的里面，会从供应商账户扣钱的。用自己部署的模型的不算。 */
const billableOf = ({ pending: { count, paid, free } }: SegmentPreview) => ({
  count: count - free.count,
  paid: paid - free.paid,
});

/** 明知道可能白花钱时，点了再问一次。 */
function describeRisk(preview: SegmentPreview, unfinished: readonly Job[], cents: number) {
  const billable = billableOf(preview);
  const { free } = preview.pending;
  const onOwnMachine = free.count + free.paid;
  // 还在本机排队的，发给供应商之前都能取消。
  const canCancel = unfinished.some((job) => isPaidModel(job) && job.canCancel);
  const reasons = [
    billable.paid > 0 &&
      `这一段有 ${billable.paid} 个视频已经付费，只是还没有下载下来，先把它下载好就不用再花钱。`,
    onOwnMachine > 0 && `这一段还有 ${onOwnMachine} 个在你自己的机器上，好了就不用花钱。`,
    billable.count > 0 &&
      `这一段还有${describePending(preview)}没有结果，${canCancel ? '还在排队的可以先到生成记录里取消，' : '提交之后都不能取消，'}两份都可能扣费。`,
    preview.simulatedSpeech && '配音只是模拟的提示音，生成出来的对白和口型都不能用。',
  ].filter((text) => text !== false);
  if (reasons.length === 0) return null;
  return { title: `还要再花 ${formatYuan(cents)} 生成吗？`, body: reasons.join('') };
}

function Unsettled({ job }: { job: Job }) {
  return (
    <Notice tone="warning">
      <p>{job.free ? UNSETTLED_FREE : (UNSETTLED[job.status] ?? UNSETTLED.waiting)}</p>
      <div className="actions">
        <JumpButton to={`job-${job.id}`}>去处理上一次生成</JumpButton>
      </div>
    </Notice>
  );
}
const UNSETTLED_FREE = '上一次生成停在那里，要你处理。先看看它，也可以直接再生成一个。';
const UNSETTLED: Partial<Record<Job['status'], string>> & { waiting: string } = {
  unknown:
    '上一次生成有没有成功还不知道，供应商可能已经收了钱。请先处理它；现在再生成一个，可能会付两次钱。',
  download_failed: '上一次的视频已经生成，也花了钱，只是还没有保存好。请先处理它，不用再花一次钱。',
  waiting: '上一次生成停在那里，要你处理。请先看看它，免得付两次钱。',
};
