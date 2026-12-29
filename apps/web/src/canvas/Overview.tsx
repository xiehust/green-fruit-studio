import {
  type EpisodeCanvas,
  type EpisodeProgress,
  SHOT_STAGE_LABELS,
  SHOT_STAGES,
  type ShotProgress,
  type ShotStage,
} from '@green-fruit/shared';
import {
  ChevronRight,
  CircleAlert,
  Clapperboard,
  FileUp,
  type LucideIcon,
  UsersRound,
} from 'lucide-react';
import { Fragment } from 'react';
import { BudgetMissing } from '../BudgetSummary.tsx';
import { attentionPath, comparePath, episodeShotsPath } from '../links.ts';
import { describeBoth } from '../money.ts';
import { STAGE_LOOKS } from '../stages.ts';
import { Badge, type Tone } from '../ui/Badge.tsx';
import { ButtonLink } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import type { Target } from './state.ts';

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
}

/** 没有选中镜头时，右边写这一集做到哪里、下一步做什么。 */
export function Overview({
  canvas,
  progress,
  onSelect,
  onAttend,
}: {
  canvas: EpisodeCanvas;
  progress: EpisodeProgress;
  onSelect: (target: Target, expand?: boolean) => void;
  /** 直接去处理一个任务。 */
  onAttend: (path: string) => void;
}) {
  const { episode } = canvas;
  const { shots } = progress;
  const steps = nextSteps(canvas, shots);
  const counts = SHOT_STAGES.map((stage) => ({
    stage,
    count: shots.filter((shot) => shot.stage === stage).length,
  })).filter(({ count }) => count > 0);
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
            {shots.map(({ shotId, stage }) => (
              <span key={shotId} className={STAGE_LOOKS[stage].tone} />
            ))}
          </div>
        )}
        <div className="badges">
          {counts.map(({ stage, count }) => (
            <Badge key={stage} tone={STAGE_LOOKS[stage].tone} icon={STAGE_LOOKS[stage].icon}>
              {SHOT_STAGE_LABELS[stage]} {count}
            </Badge>
          ))}
        </div>
        <p>
          {describeBoth(progress.spending)}
          <span className="muted">。已删除镜头的花费在作品的“生成记录”里</span>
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
                <button
                  type="button"
                  className={classes('canvas-step', index === 0 && 'first')}
                  onClick={() =>
                    step.path ? onAttend(step.path) : onSelect(step.target, step.expands)
                  }
                >
                  <step.icon size={16} aria-hidden className={`tone-${step.tone ?? 'none'}`} />
                  <span>
                    {step.text}
                    <span className="muted">{step.which}</span>
                  </span>
                  <ChevronRight size={15} aria-hidden />
                </button>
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
    ...steps.filter((one) => !isUrgent(one)),
  ];
}
