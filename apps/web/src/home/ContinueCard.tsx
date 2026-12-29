import {
  ASPECT_RATIO_LABELS,
  episodeLabel,
  type LatestEpisode,
  mediaUrl,
  SHOT_STAGE_LABELS,
  STYLE_TYPE_LABELS,
  spentCents,
} from '@green-fruit/shared';
import { ArrowRight, CircleAlert, CircleCheck } from 'lucide-react';
import { Link } from 'react-router';
import { VideoThumb } from '../MediaPlayer.tsx';
import { formatYuan, SIMULATED_NOTE } from '../money.ts';
import { STEPS } from '../shell/steps.ts';
import { STAGE_LOOKS } from '../stages.ts';
import { ButtonLink } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { findStop } from './words.ts';

/** 接着上次做：最近改过的一集，停在哪里，一下就能接着做。 */
export function ContinueCard({ latest }: { latest: LatestEpisode }) {
  const { episode, summary, progress, shots, coverId } = latest;
  const { shotId, jobId, text } = findStop(latest);
  const here = `/episodes/${episode.id}`;
  const target = shotId ? `/shots/${shotId}${jobId ? `#job-${jobId}` : ''}` : here;
  const { simulated, real } = progress.spending;
  return (
    <section className="panel continue" aria-label="接着上次做">
      <div className={classes('continue-cover', !coverId && 'blank')}>
        {coverId && <img src={mediaUrl(coverId)} alt="" />}
        <div className="continue-work">
          <strong>{summary.work.name}</strong>
          <span>
            {ASPECT_RATIO_LABELS[latest.aspectRatio]} · {STYLE_TYPE_LABELS[latest.styleType]}
          </span>
        </div>
      </div>
      <div className="continue-body">
        <header>
          <div>
            <p className="muted">接着上次做</p>
            <h2>
              <Link to={here} className="strong-link">
                {episodeLabel(episode.order, episode.title)}
              </Link>
            </h2>
            <p>{text}</p>
          </div>
          <ButtonLink to={target} variant="primary" icon={ArrowRight} className="icon-end">
            继续
          </ButtonLink>
        </header>
        {shots.length > 0 && (
          <ol className="strip" aria-label="这一集的镜头">
            {shots.map((shot, index) => {
              const found = progress.shots[index];
              const tone = found?.attentionJobId
                ? 'warn'
                : found?.active
                  ? 'run'
                  : found && STAGE_LOOKS[found.stage].tone;
              const state = found?.active ? '正在生成' : found && SHOT_STAGE_LABELS[found.stage];
              const name = `镜头 ${shot.number}：${state ?? ''}`;
              return (
                <li key={shot.id} style={{ flexGrow: shot.durationMs }}>
                  <Link
                    to={`/shots/${shot.id}`}
                    className={classes(tone, shot.id === shotId && 'current')}
                    aria-label={name}
                    title={name}
                  >
                    <VideoThumb videoId={found?.videoId} />
                    <span className="strip-number" aria-hidden="true">
                      {shot.number}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        )}
        <footer>
          <ul className="continue-steps">
            {STEPS.map(({ label, icon: Icon, mark }) => {
              const found = mark({
                workId: summary.work.id,
                episodeId: episode.id,
                summary,
                progress,
              });
              const [Mark, tone] =
                found?.kind === 'done'
                  ? [CircleCheck, 'tone-ok']
                  : found?.kind === 'todo'
                    ? [CircleAlert, 'tone-warn']
                    : [Icon, 'tone-none'];
              return (
                <li key={label}>
                  <Mark size={15} strokeWidth={2.1} className={tone} aria-hidden />
                  {label} {found && <span className="muted">{found.text}</span>}
                </li>
              );
            })}
          </ul>
          <p>
            {spentCents(real) > 0 && (
              <>
                这一集花了 <strong>{formatYuan(spentCents(real))}</strong>，另有模拟的{' '}
              </>
            )}
            {spentCents(real) === 0 && '这一集花了 '}
            <strong>{formatYuan(spentCents(simulated))}</strong>
            <span className="muted">（{SIMULATED_NOTE}）</span>
          </p>
        </footer>
      </div>
    </section>
  );
}
