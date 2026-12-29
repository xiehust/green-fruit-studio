import {
  IMAGE_PURPOSE_LABELS,
  type ImageCandidate,
  type ImageChoice,
  type ImagePurpose,
  type ImageTarget,
  type Job,
  jobStatusLabel,
  mediaUrl,
  PURPOSES_OF_TARGET,
  REQUIRED_PURPOSES,
  type Reference,
} from '@green-fruit/shared';
import { Check, ChevronDown, ImagePlus, Images, Palette, X } from 'lucide-react';
import { api } from '../api.ts';
import { formatPrice } from '../money.ts';
import { Problem } from '../Problems.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { useConfirm } from '../ui/Dialog.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Menu, MenuItem } from '../ui/Menu.tsx';
import { ProgressBar } from '../ui/Progress.tsx';
import { notify } from '../ui/Toast.tsx';
import { useAction } from '../useAction.ts';

/** 出好的图和正在出的。挑一张放进图位，其余都留着，随时能换回来。 */
export function Candidates({
  candidates,
  running,
  target,
  reference,
  url,
  all,
  canRecolor,
  recoloring,
  onRecolor,
  onChanged,
}: {
  candidates: ImageCandidate[];
  running: Job[];
  target: ImageTarget;
  reference: Reference;
  url: string;
  /** 全部候选，用来认出现在图位里的是不是自己上传的。 */
  all: ImageCandidate[];
  canRecolor: boolean;
  recoloring: string | null;
  onRecolor: (candidate: ImageCandidate | null) => void;
  onChanged: () => Promise<void>;
}) {
  const { run, busy, problem } = useAction();
  const confirm = useConfirm();
  const inSlot = (purpose: ImagePurpose) =>
    REQUIRED_PURPOSES[reference.kind].includes(purpose)
      ? reference.images.find((image) => image.purpose === purpose)
      : undefined;

  async function place(candidate: ImageCandidate, purposes: readonly ImagePurpose[]) {
    // 出好的图换下来还在，自己上传的换下来就没有了，所以要问。
    const uploaded = purposes.filter(
      (purpose) => inSlot(purpose) && !all.some(({ placed }) => placed.includes(purpose)),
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
    return <EmptyState icon={Images}>还没有出过图。写好下面的提示词，先出几张看看。</EmptyState>;
  }
  const slots = PURPOSES_OF_TARGET[target];
  return (
    <>
      <ul className={classes('image-candidates', target)} aria-label="出好的图">
        {running.map((job) => (
          <li key={job.id} className="image-candidate running">
            <div className="image-waiting">
              <span>{jobStatusLabel(job)}</span>
              <ProgressBar label={`${job.text}：${jobStatusLabel(job)}`} value={null} />
              {job.canCancel && (
                <IconButton
                  icon={X}
                  size="small"
                  label="取消这一张"
                  disabled={busy}
                  onClick={() => void cancel(job)}
                />
              )}
            </div>
            {job.problem && <p className="warning-text">{job.problem}</p>}
          </li>
        ))}
        {candidates.map((candidate, index) => {
          const number = candidates.length - index;
          const isWhole = slots.every((purpose) => candidate.placed.includes(purpose));
          return (
            <li
              key={candidate.jobId}
              className={classes('image-candidate', candidate.placed.length > 0 && 'selected')}
            >
              <a
                href={mediaUrl(candidate.image.id)}
                target="_blank"
                rel="noreferrer"
                className="candidate-picture"
              >
                <img
                  src={mediaUrl(candidate.image.id)}
                  alt={`第 ${number} 张`}
                  width={candidate.image.width}
                  height={candidate.image.height}
                  loading="lazy"
                />
              </a>
              <div className="candidate-line">
                <strong>第 {number} 张</strong>
                {candidate.placed.length > 0 && (
                  <Badge tone="ok" icon={Check}>
                    {isWhole
                      ? '正在用'
                      : `用在${candidate.placed.map((one) => IMAGE_PURPOSE_LABELS[one]).join('、')}`}
                  </Badge>
                )}
              </div>
              <div className="actions">
                <Button
                  size="small"
                  icon={ImagePlus}
                  disabled={busy || isWhole}
                  aria-label={`第 ${number} 张：${target === 'sheet' ? '整套放进图位' : '放进图位'}`}
                  onClick={() => void place(candidate, slots)}
                >
                  {target === 'sheet' ? '整套放进图位' : '放进图位'}
                </Button>
                {slots.length > 1 && (
                  <Menu
                    trigger={
                      <IconButton
                        icon={ChevronDown}
                        size="small"
                        variant={undefined}
                        label={`第 ${number} 张：只换一格`}
                        disabled={busy}
                      />
                    }
                  >
                    {slots.map((purpose) => (
                      <MenuItem key={purpose} onSelect={() => void place(candidate, [purpose])}>
                        只换{IMAGE_PURPOSE_LABELS[purpose]}
                      </MenuItem>
                    ))}
                  </Menu>
                )}
                {canRecolor && (
                  <Button
                    size="small"
                    icon={Palette}
                    aria-pressed={recoloring === candidate.jobId}
                    aria-label={`第 ${number} 张：换颜色`}
                    onClick={() => onRecolor(recoloring === candidate.jobId ? null : candidate)}
                  >
                    换颜色
                  </Button>
                )}
              </div>
              <details>
                <summary>怎么画的</summary>
                <dl className="pairs">
                  <Pair label="照着">{candidate.basis}</Pair>
                  <Pair label="提示词">{candidate.prompt}</Pair>
                  {candidate.avoid && <Pair label="不要出现">{candidate.avoid}</Pair>}
                  <Pair label="模型">{candidate.modelLabel}</Pair>
                  <Pair label="种子">{candidate.seed}</Pair>
                  <Pair label="花费">{formatPrice(candidate.costCents, candidate.simulated)}</Pair>
                  <Pair label="时间">{new Date(candidate.createdAt).toLocaleString('zh-CN')}</Pair>
                </dl>
              </details>
            </li>
          );
        })}
      </ul>
      <Problem text={problem} />
    </>
  );
}

const Pair = ({ label, children }: { label: string; children: string | number }) => (
  <div>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
);
