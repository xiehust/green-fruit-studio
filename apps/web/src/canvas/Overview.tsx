import {
  describePaidItems,
  type EpisodeCanvas,
  type EpisodeProgress,
  type ShotProgress,
  type ShotStage,
  TIMELINE_STATE_LABELS,
  TIMELINE_STATES,
  timelineStateOf,
  type WorkSummary,
} from '@green-fruit/shared';
import {
  ChevronRight,
  CircleAlert,
  Clapperboard,
  FileUp,
  type LucideIcon,
  Mic,
  Scissors,
  UsersRound,
  Zap,
} from 'lucide-react';
import { Fragment } from 'react';
import { Link } from 'react-router';
import { BudgetMissing } from '../BudgetSummary.tsx';
import {
  attentionPath,
  comparePath,
  cutPath,
  episodeShotsPath,
  IMPORTING,
  shotPagePath,
  voicesPath,
} from '../links.ts';
import { describeShots } from '../money.ts';
import { STATE_TONES } from '../preview/words.ts';
import { usePlace } from '../shell/place.tsx';
import { STAGE_LOOKS } from '../stages.ts';
import { Badge, type Tone } from '../ui/Badge.tsx';
import { ButtonLink } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { useLocked } from '../ui/locked.ts';
import type { FillQuote } from './prices.ts';
import { secondStepOf } from './second-step.ts';
import { countStates, describeRest, type Target } from './state.ts';

interface NextStep {
  key: string;
  icon: LucideIcon;
  tone: Tone | undefined;
  text: string;
  /** 具体是哪几个。 */
  which: string;
  /** 点了之后选中哪一个。 */
  target: Target;
  /** 要在制作过程里做的，直接展开。还不能生成的在右边看。 */
  expands: boolean;
  /** 有任务等人处理的，直接去那里，不只是选中。 */
  path: string | null;
  /** 打开整集的报价框。 */
  fills?: true;
  /** 不在画布上做，去这里。 */
  to?: string;
}

/** 没有选中镜头时，右边写这一集做到哪里、下一步做什么。 */
export function Overview({
  canvas,
  progress,
  quote,
  onSelect,
  onAttend,
  onFill,
}: {
  canvas: EpisodeCanvas;
  progress: EpisodeProgress;
  /** 整集补齐的报价。 */
  quote: FillQuote;
  onSelect: (target: Target, expand?: boolean) => void;
  /** 直接去处理一个任务。 */
  onAttend: (path: string) => void;
  /** 打开报价框。 */
  onFill: (scope: string) => void;
}) {
  const { episode } = canvas;
  const { shots } = progress;
  const voices = usePlace().summary?.voices;
  const steps = nextSteps(canvas, shots, quote, voices);
  const counts = countStates(shots);
  // 作品归档了，没有下一步可做。
  const isLocked = useLocked(false);
  const isMv = episode.work.kind === 'mv';
  /** 补齐整集时收费的是哪几个。早点提醒，不要等到最后才发现。 */
  const paid =
    quote && quote !== 'unread' && quote.budget.limitCents === null ? describePaidItems(quote) : '';
  return (
    <>
      {paid && (
        <div className="inspector-section">
          <BudgetMissing workId={episode.work.id} paid={paid} />
        </div>
      )}
      <section className="inspector-section" aria-label="进度">
        <h3>{shots.length} 个镜头</h3>
        {shots.length > 0 && (
          <div className="stage-strip" aria-hidden="true">
            {shots.map((shot) => (
              <span key={shot.shotId} className={STATE_TONES[timelineStateOf(shot)]} />
            ))}
          </div>
        )}
        <div className="badges">
          {TIMELINE_STATES.filter((state) => counts[state] > 0).map((state) => (
            <Badge key={state} tone={STATE_TONES[state]}>
              {TIMELINE_STATE_LABELS[state]} {counts[state]}
            </Badge>
          ))}
        </div>
        <p>
          {describeShots(progress.spending, isMv)}
          <span className="muted">
            。出图{!isMv && '、拆剧本'}和已删除镜头的花费在作品的“生成记录”里
          </span>
        </p>
      </section>
      {!isLocked && (
        <section className="inspector-section" aria-label="下一步">
          {steps.length === 0 ? (
            <>
              <h3>下一步</h3>
              <p>{describeRest(shots)}</p>
            </>
          ) : (
            <div className="canvas-steps">
              {steps.map((step, index) => (
                <Fragment key={step.key}>
                  {index === 0 && <h3>下一步</h3>}
                  {index === 1 && <h3>还有</h3>}
                  <Step
                    step={step}
                    isFirst={index === 0}
                    onDo={() => {
                      if (step.fills) onFill('episode');
                      else if (step.path) onAttend(step.path);
                      else onSelect(step.target, step.expands);
                    }}
                  />
                </Fragment>
              ))}
            </div>
          )}
          {isMv ? (
            <ButtonLink to={cutPath(episode.id)} icon={Scissors} size="small">
              去照歌切
            </ButtonLink>
          ) : (
            <ButtonLink to={episodeShotsPath(episode.id)} icon={Clapperboard} size="small">
              新建、删除场和镜头
            </ButtonLink>
          )}
          {canvas.script && (
            <ButtonLink
              to={comparePath(episode.work.id, episode.id)}
              state={IMPORTING}
              icon={FileUp}
              size="small"
            >
              换剧本
            </ButtonLink>
          )}
        </section>
      )}
    </>
  );
}

function Step({
  step,
  isFirst,
  onDo,
}: {
  step: NextStep;
  isFirst: boolean;
  /** 在画布上做的那几种。 */
  onDo: () => void;
}) {
  const look = classes('canvas-step', isFirst && 'first', step.fills && 'go');
  const content = (
    <>
      <step.icon size={16} aria-hidden className={step.tone && `tone-${step.tone}`} />
      <span>
        {step.text}
        <span className="muted">{step.which}</span>
      </span>
      <ChevronRight size={15} aria-hidden />
    </>
  );
  return step.to ? (
    <Link to={step.to} className={look}>
      {content}
    </Link>
  ) : (
    <button type="button" className={look} onClick={onDo}>
      {content}
    </button>
  );
}

const STAGE_STEPS: readonly { stage: ShotStage; text: (count: number) => string }[] = [
  { stage: 'to_select', text: (count) => `${count} 个镜头等你选候选` },
  { stage: 'expired', text: (count) => `${count} 个镜头可能过期，看要不要重做` },
  { stage: 'incomplete', text: (count) => `${count} 个镜头还不能生成，看还缺什么` },
  { stage: 'no_speech', text: (count) => `${count} 个镜头还没有配音` },
  { stage: 'not_generated', text: (count) => `${count} 个镜头可以生成视频了` },
];

/** 要做的事，最要紧的在前。一个镜头只算进一件，正在生成的先不用管。 */
export function nextSteps(
  { episode, references }: EpisodeCanvas,
  progress: readonly ShotProgress[],
  quote: FillQuote = null,
  voices: WorkSummary['voices'] = { missing: 0, shots: 0 },
): NextStep[] {
  const numberOf = new Map(
    episode.scenes.flatMap(({ shots }) => shots.map(({ id, number }) => [id, number])),
  );
  const step = (
    key: string,
    shots: readonly ShotProgress[],
    text: string,
    look: { icon: LucideIcon; tone?: Tone },
  ): NextStep[] => {
    const [first] = shots;
    if (!first) return [];
    const numbers = shots.map(({ shotId }) => numberOf.get(shotId));
    const which = `镜头 ${numbers.slice(0, 6).join('、')}${numbers.length > 6 ? ' 等' : ''}`;
    return [
      {
        key,
        text,
        which,
        icon: look.icon,
        tone: look.tone,
        target: { kind: 'shot', id: first.shotId },
        expands: key !== 'incomplete',
        path: attentionPath(episode.work.id, first, episode.id),
        // 分镜页能并排比较，只有一个候选的能在列表上面一起选用。
        ...(key === 'to_select' && { to: shotPagePath(first.shotId) }),
      },
    ];
  };
  const waiting = progress.filter(({ attentionJobId }) => attentionJobId);
  const idle = progress.filter(({ attentionJobId, active }) => !attentionJobId && !active);
  const failed = idle.filter(({ failure }) => failure);
  const rest = idle.filter(({ failure }) => !failure);
  const unapproved = references.filter(({ status }) => status === 'none');
  const [firstUnapproved] = unapproved;
  const second = secondStepOf(progress, quote);
  const steps = STAGE_STEPS.flatMap(({ stage, text }) => {
    // 报价框里已经包括的不再写一遍，剩下的是还做不了的。
    const isCovered = ({ shotId }: ShotProgress) =>
      (stage === 'no_speech' || stage === 'not_generated') && second?.covered.has(shotId);
    const shots = rest.filter((shot) => shot.stage === stage && !isCovered(shot));
    return step(stage, shots, text(shots.length), STAGE_LOOKS[stage]);
  });
  const isUrgent = ({ key }: NextStep) => key === 'to_select' || key === 'expired';
  return [
    ...step('waiting', waiting, `${waiting.length} 个镜头有任务等你处理`, {
      icon: CircleAlert,
      tone: 'warn',
    }),
    ...step('failed', failed, `${failed.length} 个镜头上次没有结果，看看原因`, {
      icon: CircleAlert,
      tone: 'bad',
    }),
    ...(second
      ? [
          {
            key: 'videos',
            icon: Zap,
            tone: undefined,
            text: second.text,
            which: `${second.count} · ${second.price}`,
            target: null,
            expands: false,
            path: null,
            fills: true as const,
          },
        ]
      : []),
    ...steps.filter(isUrgent),
    ...(firstUnapproved
      ? [
          {
            key: 'unapproved',
            icon: UsersRound,
            tone: 'warn' as const,
            text: `${unapproved.length} 个造型或地点还没定稿`,
            which: unapproved.map(({ name }) => name).join('、'),
            target: { kind: firstUnapproved.kind, id: firstUnapproved.id },
            expands: false,
            path: null,
          },
        ]
      : []),
    ...(voices.missing > 0
      ? [
          {
            key: 'voices',
            icon: Mic,
            tone: 'warn' as const,
            text: `还差 ${voices.missing} 个人的音色没定`,
            which: `${voices.shots} 个有台词的镜头等着`,
            target: null,
            expands: false,
            path: null,
            to: voicesPath(episode.work.id),
          },
        ]
      : []),
    ...steps.filter((one) => !isUrgent(one)),
  ];
}
