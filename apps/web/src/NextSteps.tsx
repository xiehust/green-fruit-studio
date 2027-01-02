import type { Candidate, Job, SegmentPreview, ShotJobs } from '@green-fruit/shared';
import { Link } from 'react-router';
import { summarizeChanges } from './FreshnessNotice.tsx';
import { JumpButton } from './JumpButton.tsx';
import { voicesPath } from './links.ts';
import { usePlace } from './shell/place.tsx';
import { Badge } from './ui/Badge.tsx';
import { Panel } from './ui/Panel.tsx';

/** 候选的名字。先生成的是候选 1，之后再生成也不会变。 */
export const candidateName = (candidates: Candidate[], candidate: Candidate) =>
  `候选 ${candidates.length - candidates.indexOf(candidate)}`;

/** 需要人处理的过期候选：选用的那个；没有选用时，全部都过期了才算，取最新的。 */
export function expiredCandidate({ candidates, selection }: ShotJobs): Candidate | undefined {
  const selected = candidates.find(({ jobId }) => jobId === selection?.jobId);
  const current = selected ?? (candidates.every((one) => one.expired) ? candidates[0] : undefined);
  return current?.expired ? current : undefined;
}

/** 视频过期之后怎么办：先看有没有影响，有影响时按配音、生成、选用的顺序做，写明现在到哪一步。 */
export function NextSteps({
  jobs,
  speaking,
  isOpened,
  isPaid,
  generating,
  paused,
  unsettled,
}: {
  jobs: ShotJobs;
  /** 有台词的怎么拍。照标准音说的不用配音，不能请他花这份钱。 */
  speaking: SegmentPreview['speaking'];
  /** 从开场图开始拍：台词只能照标准音说，不能让人去配音。 */
  isOpened: boolean;
  /** 现在选的视频模型收费，要有预算上限。 */
  isPaid: boolean;
  generating: boolean;
  /** 上一次的停着，等不到结果。 */
  paused: Job | undefined;
  /** 上一次生成还等人处理，先处理它，免得付两次钱。 */
  unsettled: Job | undefined;
}) {
  const { candidates, selection, lines, budget } = jobs;
  const { workId } = usePlace();
  const expired = expiredCandidate(jobs);
  if (!expired) return null;
  const name = candidateName(candidates, expired);
  const fresh = candidates.find((one) => !one.expired);
  const noBudget = isPaid && budget.limitCents === null;
  const isUnspoken = lines.some((line) => !line.take && !line.sung);
  const wantsOwn = speaking !== null && (speaking.own ?? speaking.workDefault) === 'own';
  /** 想照标准音说，还差东西，配音又用不上：先补齐，不是去配音。 */
  const lacks =
    speaking === null || speaking.isUsed || !(isUnspoken || isOpened)
      ? []
      : wantsOwn
        ? speaking.missing
        : isOpened
          ? ['在“台词怎么拍”里换成照标准音说']
          : [];
  const isDubbed = lines.length > 0 && !speaking?.isUsed && lacks.length === 0;
  const steps = [
    ...(lacks.length > 0
      ? [
          {
            what: '补齐音色和英文',
            how: `这一段照标准音说，不用配音。还差：${lacks.join('；')}`,
            to: 'generate',
            done: false,
            needsVoice: lacks.some((text) => text.includes('标准音')),
          },
        ]
      : []),
    ...(isDubbed
      ? [
          {
            what: '处理配音',
            how: '每句过期的配音，选“没影响，继续用”或者“有影响，重做”',
            to: 'speech',
            done: !isUnspoken,
          },
        ]
      : []),
    unsettled && !fresh
      ? {
          what: '处理上一次生成',
          how: '它可能已经花了钱，处理好再决定要不要重新生成',
          to: `job-${unsettled.id}`,
          done: false,
        }
      : paused && !generating && !fresh
        ? {
            what: '处理停着的视频',
            how: '它等不到结果。先看它为什么停着，免得付两次钱',
            to: `job-${paused.id}`,
            done: false,
          }
        : {
            what: '生成视频',
            how: generating
              ? '正在生成，好了会多一个候选'
              : noBudget
                ? '现在选的模型是收费的，还没有设置预算上限，在“生成视频”那里填好就能生成'
                : '按现在的内容再生成一个候选',
            // 正在生成时等着就行。没有预算的，过去当场就能填。
            to: generating ? '' : noBudget ? 'generate-budget' : 'generate',
            done: fresh !== undefined,
          },
    {
      what: '选用新的候选',
      how: fresh ? `看过${candidateName(candidates, fresh)}，满意就选用它` : '新候选不会自动换上',
      to: 'candidates',
      done: false,
    },
  ];
  // 已经有没过期的候选时，前面几步不用再管。
  const current = fresh ? steps.length - 1 : steps.findIndex((step) => !step.done);
  return (
    <Panel
      id="next"
      tabIndex={-1}
      className="next"
      aria-label="下一步"
      title={selection ? `选用的${name} 可能过期了` : '候选都可能过期了'}
    >
      <p>改动：{summarizeChanges(expired)}。先想一想，改动对画面和声音有没有影响：</p>
      <p>
        <strong>没影响</strong>：在{name} 里点“没影响，继续用”就行，下面几步都不用做。{' '}
        <JumpButton to={`candidate-${expired.jobId}`}>去看{name}</JumpButton>
      </p>
      <p>
        <strong>有影响</strong>：按顺序做。
      </p>
      <ol className="next-steps">
        {steps.map(({ what, how, to, done, ...more }, index) => (
          <li key={what} aria-current={index === current ? 'step' : undefined}>
            <strong>{what}</strong>
            {done ? (
              <Badge tone="ok">已完成</Badge>
            ) : (
              <span className={index === current ? '' : 'muted'}>{how}</span>
            )}
            {index === current && 'needsVoice' in more && more.needsVoice && workId && (
              <Link to={voicesPath(workId)}>去给角色定音色</Link>
            )}
            {index === current && to && <JumpButton to={to}>去{what}</JumpButton>}
          </li>
        ))}
      </ol>
      {unsettled && fresh && (
        <p>
          另外，还有一次生成没有处理，它可能已经花了钱。不影响选用新的候选，但别忘了处理。{' '}
          <JumpButton to={`job-${unsettled.id}`}>去处理那一次生成</JumpButton>
        </p>
      )}
      {isDubbed && (
        <p className="muted">
          配音和视频是分开的：配音的“继续用”只表示可以拿它去生成视频；视频候选的“继续用”只管这一个视频。
        </p>
      )}
    </Panel>
  );
}
