import {
  type Budget,
  type Job,
  SCENARIOS,
  type Scenario,
  type SegmentPreview,
  VIDEO_MODE_LABELS,
  type VideoMode,
  type VideoModelOption,
} from '@green-fruit/shared';
import { Sparkles, Wallet } from 'lucide-react';
import { useState } from 'react';
import { BudgetSummary } from '../BudgetSummary.tsx';
import { JumpButton } from '../JumpButton.tsx';
import { formatPrice, formatYuan } from '../money.ts';
import { PreviewDetails } from '../PreviewDetails.tsx';
import { Problem } from '../Problems.tsx';
import { ScenarioSelect } from '../ScenarioSelect.tsx';
import { Button } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Panel } from '../ui/Panel.tsx';
import { useSubmission } from '../useSubmission.ts';
import { ModeCards } from './ModeCards.tsx';
import { ModelPicker } from './ModelPicker.tsx';

export interface GeneratePanelProps {
  segmentId: string;
  workId: string;
  /** 全部视频模型，来自 /api/video-models。和页面的其他内容一起读好再显示，免得读到时把下面的内容推走。 */
  models: VideoModelOption[];
  preview: SegmentPreview;
  budget: Budget;
  /** 正在进行的视频任务。 */
  running: readonly Job[];
  /** 上一次生成还等人处理。 */
  unsettled: Job | undefined;
  /** 有没保存的改动，生成的会是旧内容。 */
  unsaved: boolean;
  /** 换了模型或提交之后，不管成不成功都调用，重新读取报价和任务。 */
  onChanged: () => Promise<void>;
}

/** 生成一段视频：选模型和方式，看报价和检查，提交。只依赖传进来的内容，别的页面也能用。 */
export function GeneratePanel({
  segmentId,
  workId,
  preview,
  budget,
  running,
  unsettled,
  unsaved,
  onChanged,
  models,
}: GeneratePanelProps) {
  const [scenario, setScenario] = useState<Scenario>('success');
  /** 这一次改用的方式。没有改就用作品默认的。 */
  const [chosen, setChosen] = useState<VideoMode | null>(null);
  const { submit, busy, problem } = useSubmission(`/api/segments/${segmentId}/videos`, onChanged);
  const confirm = useConfirm();
  const model = models.find(({ id }) => id === preview.videoModel);
  const modes = model?.modes.map(({ mode }) => mode) ?? [];
  const usual = preview.modelChoice.usualMode;
  const mode = chosen && modes.includes(chosen) ? chosen : usual;
  const offer = preview.offers.find((one) => one.mode === mode);
  const isReal = model !== undefined && !model.simulated;
  const disabled = busy || unsaved || !offer || budget.limitCents === null;

  async function generate() {
    if (!offer) return;
    const risk = isReal && describeRisk(preview, offer.cents);
    if (
      risk &&
      !(await confirm({ ...risk, confirm: `仍然花 ${formatYuan(offer.cents)} 生成`, paid: true }))
    ) {
      return;
    }
    const { fingerprint } = offer;
    // 只有模拟模型能演示出问题时的样子。
    await submit({ mode, fingerprint, ...(isReal ? {} : { scenario }) });
  }

  return (
    <Panel
      id="generate"
      tabIndex={-1}
      aria-label="生成视频"
      title="生成视频"
      note="可以多次生成，每次成功都多一个候选，费用分别计算。"
    >
      <ModelPicker
        workId={workId}
        limitCents={budget.limitCents}
        segmentId={segmentId}
        preview={preview}
        models={models}
        onChanged={onChanged}
      />
      {model && modes.length > 1 && (
        <ModeCards
          model={model}
          preview={preview}
          value={mode}
          usual={usual}
          onChange={setChosen}
        />
      )}
      <PreviewDetails preview={preview} />
      {isReal && preview.simulatedSpeech && (
        <Notice tone="warning">
          <p>
            <strong>这一段的配音是模拟的提示音，不是人在说话。</strong>
            现在生成要花钱，但对白和口型都不能用。请先上传自己的录音。
          </p>
          <div className="actions">
            <JumpButton to="speech">去上传录音</JumpButton>
          </div>
        </Notice>
      )}
      {preview.pending.count > 0 && (
        <Notice tone="warning">
          <p>
            <strong>这一段还有 {describePending(preview)}没有结果。</strong>
            再提交一次，每一份都可能扣费。
          </p>
        </Notice>
      )}
      {preview.pending.paid > 0 && !unsettled && (
        <Notice tone="warning">
          <p>
            <strong>这一段有 {preview.pending.paid} 个视频已经付费，还没有下载下来。</strong>
            先等它下载好，不用再花钱。
          </p>
        </Notice>
      )}
      <BudgetSummary budget={budget} workId={workId} real={isReal} />
      <Problem text={problem} />
      {unsettled && <Unsettled job={unsettled} />}
      {isReal && offer && (
        <p className="paid-note">
          <Wallet size={15} aria-hidden />
          <span>
            <strong>这是真实花费：</strong>生成好就从供应商账户扣 {formatYuan(offer.cents)}
            {mode === 'batch' && '，过期没有做完不收费'}。{!model.canCancel && '提交之后不能取消。'}
          </span>
        </p>
      )}
      <div className="actions submit">
        {isReal ? (
          <Button
            size="large"
            icon={Wallet}
            variant="paid"
            disabled={disabled}
            onClick={() => void generate()}
          >
            {offer
              ? `花 ${formatYuan(offer.cents)} 生成视频（${VIDEO_MODE_LABELS[mode]}）`
              : '花钱生成视频'}
          </Button>
        ) : (
          <>
            <Button
              size="large"
              icon={Sparkles}
              // 上一次还没有结果时，再生成一个不是该先做的事。
              variant={unsettled || running.length > 0 ? undefined : 'primary'}
              disabled={disabled}
              onClick={() => void generate()}
            >
              {offer ? `生成视频，预计 ${formatPrice(offer.cents, true)}` : '生成视频'}
            </Button>
            <ScenarioSelect options={SCENARIOS} value={scenario} onChange={setScenario} />
          </>
        )}
      </div>
      {running.length > 0 && (
        <p role="status">
          {running.every((job) => job.mode === 'batch')
            ? '批量任务已经提交，可以先做别的，好了会出现在“候选”里。'
            : '正在生成，好了会出现在“候选”里。'}
          再点会另外生成一个，费用另算。
        </p>
      )}
    </Panel>
  );
}

const describePending = ({ pending }: SegmentPreview) =>
  ` ${pending.count} 个任务（${pending.modes.map((mode) => VIDEO_MODE_LABELS[mode]).join('、')}）`;

/** 明知道可能白花钱时，点了再问一次。 */
function describeRisk(preview: SegmentPreview, cents: number) {
  const reasons = [
    preview.pending.paid > 0 &&
      `这一段有 ${preview.pending.paid} 个视频已经付费，只是还没有下载下来，先把它下载好就不用再花钱。`,
    preview.pending.count > 0 &&
      `这一段还有${describePending(preview)}没有结果，提交之后都不能取消，两份都可能扣费。`,
    preview.simulatedSpeech && '配音只是模拟的提示音，生成出来的对白和口型都不能用。',
  ].filter((text) => text !== false);
  if (reasons.length === 0) return null;
  return { title: `还要再花 ${formatYuan(cents)} 生成吗？`, body: reasons.join('') };
}

function Unsettled({ job }: { job: Job }) {
  return (
    <Notice tone="warning">
      <p>{UNSETTLED[job.status] ?? UNSETTLED.waiting}</p>
      <div className="actions">
        <JumpButton to={`job-${job.id}`}>去处理上一次生成</JumpButton>
      </div>
    </Notice>
  );
}
const UNSETTLED: Partial<Record<Job['status'], string>> & { waiting: string } = {
  unknown:
    '上一次生成有没有成功还不知道，供应商可能已经收了钱。请先处理它；现在再生成一个，可能会付两次钱。',
  download_failed: '上一次的视频已经生成，也花了钱，只是还没有保存好。请先处理它，不用再花一次钱。',
  waiting: '上一次生成停在那里，要你处理。请先看看它，免得付两次钱。',
};
