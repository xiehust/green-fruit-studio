import {
  type EpisodeCanvas,
  type EpisodeProgress,
  type ShotProgress,
  type ShotStage,
  TIMELINE_STATE_LABELS,
  TIMELINE_STATES,
  timelineStateOf,
} from '@green-fruit/shared';
import {
  ChevronRight,
  CircleAlert,
  Clapperboard,
  FileUp,
  type LucideIcon,
  UsersRound,
  Zap,
} from 'lucide-react';
import { Fragment } from 'react';
import { Link } from 'react-router';
import { BudgetMissing } from '../BudgetSummary.tsx';
import { describeCount } from '../batch/words.ts';
import { attentionPath, comparePath, episodeShotsPath, shotPagePath } from '../links.ts';
import { describeShots } from '../money.ts';
import { STATE_TONES } from '../preview/words.ts';
import { STAGE_LOOKS } from '../stages.ts';
import { Badge, type Tone } from '../ui/Badge.tsx';
import { ButtonLink } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { type FillQuote, priceOf } from './prices.ts';
import { countStates, type Target } from './state.ts';

interface NextStep {
  key: string;
  icon: LucideIcon;
  tone: Tone | undefined;
  text: string;
  /** 具体是哪几个。 */
  which: string;
  /** 点了之后选中哪一个。 */
  target: NonNullable<Target>;
  /** 要在制作过程里做的，直接展开。没填完的在右边填。 */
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
  const steps = nextSteps(canvas, shots, quote);
  const counts = countStates(shots);
  return (
    <>
      {progress.budgetLimitCents === null && (
        <div className="inspector-section">
          <BudgetMissing workId={episode.work.id} />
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
          {describeShots(progress.spending)}
          <span className="muted">。出图、拆剧本和已删除镜头的花费在作品的“生成记录”里</span>
        </p>
      </section>
      <section className="inspector-section" aria-label="下一步">
        {steps.length === 0 ? (
          <>
            <h3>下一步</h3>
            <p>
              {shots.length === 0
                ? '先新建镜头，写好画面和台词。'
                : shots.every(({ stage }) => stage === 'selected')
                  ? '全部镜头都选用好了。'
                  : '剩下的正在做，做好了再选用。'}
            </p>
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
        <ButtonLink to={episodeShotsPath(episode.id)} icon={Clapperboard} size="small">
          新建、删除场和镜头
        </ButtonLink>
        {canvas.script && (
          <ButtonLink to={comparePath(episode.work.id, episode.id)} icon={FileUp} size="small">
            换剧本
          </ButtonLink>
        )}
      </section>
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
  { stage: 'incomplete', text: (count) => `${count} 个镜头没填完` },
  { stage: 'no_speech', text: (count) => `${count} 个镜头还没有配音` },
  { stage: 'not_generated', text: (count) => `${count} 个镜头可以生成视频了` },
];

/** 要做的事，最要紧的在前。一个镜头只算进一件，正在生成的先不用管。 */
export function nextSteps(
  { episode, references }: EpisodeCanvas,
  progress: readonly ShotProgress[],
  quote: FillQuote = null,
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
  const steps = STAGE_STEPS.flatMap(({ stage, text }) => {
    const shots = rest.filter((shot) => shot.stage === stage);
    return step(stage, shots, text(shots.length), STAGE_LOOKS[stage]);
  });
  const videos = videosAfterSpeech(progress, quote, numberOf);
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
    ...videos,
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
    // 报价框里已经包括可以生成视频的，不再写一遍。
    ...steps.filter((one) => !isUrgent(one) && !(videos.length > 0 && one.key === 'not_generated')),
  ];
}

/**
 * 补齐分两步：先配音，配音好了才知道视频多少钱，要再点一次。第一步做完之后，醒目地写在下一步里。
 * 还有正在配音的，等它们都好了再说，免得个数和金额一直变。
 */
function videosAfterSpeech(
  progress: readonly ShotProgress[],
  quote: FillQuote,
  numberOf: ReadonlyMap<string, number>,
): NextStep[] {
  if (!quote || quote === 'unread') return [];
  if (progress.some(({ stage, active }) => stage === 'no_speech' && active === 'busy')) return [];
  const spoken = new Set(
    progress.filter(({ speech }) => speech.lines > 0).map(({ shotId }) => shotId),
  );
  const ready = quote.items.filter(
    ({ speech, video, shots }) => video && !speech && shots.some(({ id }) => spoken.has(id)),
  );
  const first = ready[0]?.shots[0];
  const price = priceOf(quote);
  if (!first || !price || !numberOf.has(first.id)) return [];
  return [
    {
      key: 'videos',
      icon: Zap,
      tone: undefined,
      text: '配音好了，接着生成视频',
      which: `${describeCount(quote)} · ${price.text}`,
      target: { kind: 'shot', id: first.id },
      expands: false,
      path: null,
      fills: true,
    },
  ];
}
