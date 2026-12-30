import {
  describeStall,
  IMAGE_NOTE_MAX_LENGTH,
  IMAGE_PURPOSE_LABELS,
  type ImageCandidate,
  type ImageChoice,
  type ImageGeneration,
  type ImagePurpose,
  type ImageTarget,
  isPaidModel,
  type Job,
  jobStatusLabel,
  mediaUrl,
  PURPOSES_OF_TARGET,
  REQUIRED_PURPOSES,
  type Reference,
} from '@green-fruit/shared';
import { Check, ChevronDown, ImagePlus, Images, Palette, Sparkles, Wallet, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { api } from '../api.ts';
import { formatPrice, formatYuan } from '../money.ts';
import { type Offer, PriceHold } from '../PriceHold.tsx';
import { Problem } from '../Problems.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { useConfirm } from '../ui/Dialog.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { TextField } from '../ui/Field.tsx';
import { Menu, MenuItem } from '../ui/Menu.tsx';
import { ProgressBar } from '../ui/Progress.tsx';
import { notify } from '../ui/Toast.tsx';
import { useAction } from '../useAction.ts';
import type { Plan } from './GenerateBar.tsx';
import { RecolorForm } from './RecolorForm.tsx';
import { unitOf } from './words.ts';

/**
 * 出好的图：一张大的，旁边是全部的小图。看中了放进图位，差一点就用中文写想改哪里再出，或者换颜色。
 * 全部都留着，随时能换回来。
 */
export function Results({
  reference,
  url,
  target,
  count,
  state,
  candidates,
  running,
  viewed,
  onView,
  revising,
  offer,
  note,
  onNote,
  onRevise,
  stale,
  read,
  onChanged,
}: {
  reference: Reference;
  url: string;
  target: ImageTarget;
  count: string;
  state: ImageGeneration;
  /** 这一种的，新的在前。 */
  candidates: ImageCandidate[];
  running: Job[];
  viewed: ImageCandidate | undefined;
  /** null 是看最新的。 */
  onView: (jobId: string | null) => void;
  /** 按要求再出要花多少。 */
  revising: Plan;
  offer: Offer;
  note: string;
  onNote: (note: string) => void;
  onRevise: (jobId: string) => void;
  stale: string;
  read: () => Promise<boolean>;
  onChanged: () => Promise<void>;
}) {
  const { run, busy, problem } = useAction();
  const confirm = useConfirm();
  const [isRecoloring, setRecoloring] = useState(false);
  const recolorButton = useRef<HTMLButtonElement>(null);
  const inSlot = (purpose: ImagePurpose) =>
    REQUIRED_PURPOSES[reference.kind].includes(purpose)
      ? reference.images.find((image) => image.purpose === purpose)
      : undefined;

  async function place(candidate: ImageCandidate, purposes: readonly ImagePurpose[]) {
    if (busy) return;
    // 出好的图换下来还在，自己上传的换下来就没有了，所以要问。
    const uploaded = purposes.filter(
      (purpose) =>
        inSlot(purpose) && !state.candidates.some(({ placed }) => placed.includes(purpose)),
    );
    if (uploaded.length > 0) {
      const names = uploaded.map((purpose) => IMAGE_PURPOSE_LABELS[purpose]).join('、');
      const agreed = await confirm({
        title: `换掉现在的${names}？`,
        body: `现在的${names}是自己上传的，换下来之后不会留在这里，想换回来要重新上传。已有的定稿不受影响。`,
        confirm: '换掉',
      });
      if (!agreed) return;
    }
    const body: ImageChoice = {
      jobId: candidate.jobId,
      slots: purposes.map((purpose) => {
        const replaces = inSlot(purpose)?.id;
        return { purpose, ...(replaces ? { replaces } : {}) };
      }),
    };
    await run('放进图位', async () => {
      try {
        await api('POST', `${url}/chosen-images`, { body });
        notify('已放进图位');
      } finally {
        await onChanged();
      }
    });
  }
  const cancel = (job: Job) =>
    run('取消', async () => {
      try {
        await api('POST', `/api/jobs/${job.id}/cancel`);
      } finally {
        await onChanged();
      }
    });

  if (candidates.length === 0 && running.length === 0) {
    return (
      <EmptyState icon={Images}>
        还没有出过图。点右上的按钮先出几{unitOf(target)}看看，出好的都会留在这里。
      </EmptyState>
    );
  }
  const unit = unitOf(target);
  const slots = PURPOSES_OF_TARGET[target];
  const numberOf = (candidate: ImageCandidate) => candidates.length - candidates.indexOf(candidate);
  const isWhole = (candidate: ImageCandidate) =>
    slots.every((purpose) => candidate.placed.includes(purpose));
  const { model } = state;
  const isReal = !model.simulated;
  const isPaid = isPaidModel(model);
  return (
    <section className="image-results" aria-label="出好的图">
      <div className={classes('image-viewer', target)}>
        {viewed ? (
          <a href={mediaUrl(viewed.image.id)} target="_blank" rel="noreferrer">
            <img
              src={mediaUrl(viewed.image.id)}
              alt={`第 ${numberOf(viewed)} ${unit}的大图`}
              width={viewed.image.width}
              height={viewed.image.height}
            />
          </a>
        ) : (
          <div className="image-waiting">
            <span>{running[0] && statusOf(running[0])}</span>
            <span className="muted">出好就显示在这里，关掉页面也不影响</span>
          </div>
        )}
      </div>
      <div className="image-side">
        <ul className={classes('image-thumbs', target)} aria-label="全部">
          {running.map((job) => (
            <li key={job.id} className="image-thumb running">
              <span>{statusOf(job)}</span>
              {!job.stall && <ProgressBar label={`${job.text}：${statusOf(job)}`} value={null} />}
              {job.canCancel && (
                <IconButton
                  unlocked
                  icon={X}
                  size="small"
                  label={`取消这一${unit}`}
                  disabled={busy}
                  onClick={() => void cancel(job)}
                />
              )}
            </li>
          ))}
          {candidates.map((candidate) => (
            <li key={candidate.jobId}>
              <button
                type="button"
                className="image-thumb"
                aria-pressed={candidate === viewed}
                onClick={() => onView(candidate.jobId)}
              >
                <img
                  src={mediaUrl(candidate.image.id)}
                  alt=""
                  width={candidate.image.width}
                  height={candidate.image.height}
                  loading="lazy"
                />
                <span className="image-thumb-label">
                  第 {numberOf(candidate)} {unit}
                  {candidate.placed.length > 0 && (
                    <>
                      <Check size={13} aria-hidden />
                      <span className="visually-hidden">，正在用</span>
                    </>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {viewed && (
          <div className="image-actions">
            <p>
              <strong>
                第 {numberOf(viewed)} {unit}
              </strong>
              {viewed.placed.length > 0 && (
                <Badge tone="ok" icon={Check}>
                  {isWhole(viewed)
                    ? '正在用'
                    : `用在${viewed.placed.map((one) => IMAGE_PURPOSE_LABELS[one]).join('、')}`}
                </Badge>
              )}
            </p>
            <Button
              icon={ImagePlus}
              variant={isWhole(viewed) ? undefined : 'primary'}
              disabled={isWhole(viewed)}
              onClick={() => void place(viewed, slots)}
            >
              放进图位
            </Button>
            {slots.length > 1 && (
              <Menu trigger={<Button icon={ChevronDown}>只换一格</Button>}>
                {slots.map((purpose) => (
                  <MenuItem key={purpose} onSelect={() => void place(viewed, [purpose])}>
                    只换{IMAGE_PURPOSE_LABELS[purpose]}
                  </MenuItem>
                ))}
              </Menu>
            )}
            {state.recolor && (
              <Button
                ref={recolorButton}
                icon={Palette}
                aria-pressed={isRecoloring}
                onClick={() => {
                  // 停在这一套：别的刚好出好时，不能换成另一套、把选好的清掉。收起之后也还看着它。
                  onView(viewed.jobId);
                  setRecoloring(!isRecoloring);
                }}
              >
                换颜色
              </Button>
            )}
          </div>
        )}
      </div>
      {viewed && (
        <div className="image-tools">
          <Problem text={problem} />
          {/* 用模拟的模型时也留着它，变成真的那一下才认得出来。 */}
          <PriceHold offer={offer}>
            {isReal ? (
              <div className="image-revise">
                <TextField
                  label={`想改这一${unit}的哪里，用中文写`}
                  hideLabel
                  value={note}
                  onChange={onNote}
                  maxLength={IMAGE_NOTE_MAX_LENGTH}
                  placeholder={
                    target === 'sheet'
                      ? '想改哪里？例如：毛衣换成黑色，不要帽子'
                      : '想改哪里？例如：灯再暗一点，地上有积水'
                  }
                />
                <Button
                  icon={isPaid ? Wallet : Sparkles}
                  variant={isPaid ? 'paid' : 'primary'}
                  disabled={revising.disabled || note.trim() === ''}
                  onClick={() => onRevise(viewed.jobId)}
                >
                  {isPaid && `花 ${formatYuan(revising.cents)} `}照着改，出 {count} {unit}
                  {isReal && !isPaid && '（不另外计费）'}
                </Button>
                {revising.obstacle && note.trim() !== '' && (
                  <p className="warning-text">{revising.obstacle}。</p>
                )}
              </div>
            ) : (
              <p className="hint">用真实的图片模型时，可以在这里用中文写想改哪里，再出几{unit}。</p>
            )}
          </PriceHold>
          {isRecoloring && state.recolor && (
            <RecolorForm
              key={viewed.jobId}
              candidate={viewed}
              state={state}
              url={url}
              workId={reference.work.id}
              stale={stale}
              read={read}
              onClose={() => {
                setRecoloring(false);
                // “收起”跟着表单一起没有了，只用键盘的要能接着往下按。
                recolorButton.current?.focus({ preventScroll: true });
              }}
              onAccepted={() => {
                setRecoloring(false);
                onView(null);
              }}
            />
          )}
          <HowItWasDrawn candidate={viewed} />
        </div>
      )}
    </section>
  );
}

/** 自己的机器没开的，不能写成在做。 */
const statusOf = (job: Job) => (job.stall ? describeStall(job.stall) : jobStatusLabel(job));

const HowItWasDrawn = ({ candidate }: { candidate: ImageCandidate }) => (
  <details>
    <summary>怎么画的</summary>
    <dl className="pairs">
      {candidate.note && <Pair label="你的要求">{candidate.note}</Pair>}
      <Pair label="照着">{candidate.basis}</Pair>
      {candidate.references.length > 0 && (
        <Pair label="带上的参考图">{candidate.references.join('、')}</Pair>
      )}
      <Pair label="提示词">{`${candidate.prompt}${candidate.manual ? '（你改过的）' : ''}`}</Pair>
      {candidate.revisedPrompt && <Pair label="图片模型改写成">{candidate.revisedPrompt}</Pair>}
      {candidate.avoid && <Pair label="不要出现">{candidate.avoid}</Pair>}
      <Pair label="模型">{candidate.modelLabel}</Pair>
      {!candidate.revisedPrompt && <Pair label="种子">{candidate.seed}</Pair>}
      <Pair label="花费">
        {formatPrice(candidate.costCents, candidate.simulated, candidate.free)}
      </Pair>
      <Pair label="时间">{new Date(candidate.createdAt).toLocaleString('zh-CN')}</Pair>
    </dl>
  </details>
);

const Pair = ({ label, children }: { label: string; children: string | number }) => (
  <div>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
);
