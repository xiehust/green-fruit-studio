import {
  ASPECT_RATIO_LABELS,
  episodeLabel,
  type LatestEpisode,
  STYLE_TYPE_LABELS,
  spentCents,
  thumbnailUrl,
} from '@green-fruit/shared';
import { ArrowRight, CircleAlert, CircleCheck } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { attentionPath, canvasPath, cutPath, musicPath, voicesPath } from '../links.ts';
import { VideoThumb } from '../MediaPlayer.tsx';
import { formatYuan, SIMULATED_NOTE } from '../money.ts';
import { stepsOf } from '../shell/steps.ts';
import { lookOfShot } from '../stages.ts';
import { ButtonLink } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { findStop } from './words.ts';

/** 接着上次做：最近改过的一集，停在哪里，一下就能接着做。 */
export function ContinueCard({ latest }: { latest: LatestEpisode }) {
  const { episode, summary, progress, shots, coverId } = latest;
  const { shotId, jobId, waiting, text } = findStop(latest);
  const { voices } = summary;
  // MV 还没有切镜头时，画布是空的，先去选歌或者照歌切。
  const here =
    summary.work.kind === 'mv' && shots.length === 0
      ? summary.song?.isTimed
        ? cutPath(episode.id)
        : musicPath(summary.work.id)
      : canvasPath(episode.id);
  const target =
    (waiting && attentionPath(summary.work.id, waiting)) ??
    (shotId ? `/shots/${shotId}${jobId ? `#job-${jobId}` : ''}` : here);
  const { simulated, real } = progress.spending;
  const spendingOf = summary.work.kind === 'mv' ? '这支 MV 的视频' : '这一集的视频和配音';
  // 镜头多时要横着滚动，先露出停下的那一个。只动这一条，不带着整页滚。
  const strip = useRef<HTMLOListElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 停下的镜头变了才重新露出来
  useEffect(() => {
    const list = strip.current;
    const item = list?.querySelector<HTMLElement>('.here');
    if (!list || !item) return;
    list.scrollLeft = item.offsetLeft - (list.clientWidth - item.offsetWidth) / 2;
  }, [shotId, shots.length]);
  return (
    <section className="panel continue" aria-label="接着上次做">
      <div className={classes('continue-cover', !coverId && 'blank')}>
        {coverId && <img src={thumbnailUrl(coverId, 640)} alt="" />}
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
                {episodeLabel(episode.order, episode.title, summary.work.kind)}
              </Link>
            </h2>
            <p>{text}</p>
            {voices.missing > 0 && !summary.archived && (
              <p>
                <Link to={voicesPath(summary.work.id)} className="warn-link">
                  还差 {voices.missing} 个人的音色没定，{voices.shots} 个有台词的镜头等着
                </Link>
              </p>
            )}
          </div>
          <ButtonLink to={target} variant="primary" icon={ArrowRight} className="icon-end">
            继续
          </ButtonLink>
        </header>
        {shots.length > 0 && (
          <ol className="strip" aria-label="这一集的镜头" ref={strip}>
            {shots.map((shot, index) => {
              const found = progress.shots[index];
              const look = found && lookOfShot(found);
              const name = `镜头 ${shot.number}：${look?.text ?? ''}`;
              return (
                <li
                  key={shot.id}
                  className={classes(shot.id === shotId && 'here')}
                  style={{ flexGrow: shot.durationMs }}
                >
                  <Link
                    to={(found && attentionPath(summary.work.id, found)) ?? `/shots/${shot.id}`}
                    className={classes(look?.tone, shot.id === shotId && 'current')}
                    aria-label={name}
                    title={name}
                  >
                    <VideoThumb videoId={found?.videoId} atMs={found?.videoAtMs} />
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
            {stepsOf(summary)
              .filter(({ isOverview }) => !isOverview)
              .map(({ label, icon: Icon, mark }) => {
                const found = mark({
                  workId: summary.work.id,
                  episodeId: episode.id,
                  shotId: null,
                  summary,
                  script: summary.scripts.find((one) => one.episodeId === episode.id) ?? null,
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
          {spentCents(real) + spentCents(simulated) === 0 ? (
            <p>{spendingOf}还没有花费</p>
          ) : (
            <p>
              {spendingOf}花了{' '}
              {spentCents(real) > 0 && <strong>{formatYuan(spentCents(real))}</strong>}
              {spentCents(real) > 0 && spentCents(simulated) > 0 && '，另有模拟的 '}
              {spentCents(simulated) > 0 && (
                <>
                  <strong>{formatYuan(spentCents(simulated))}</strong>
                  <span className="muted">（{SIMULATED_NOTE}）</span>
                </>
              )}
            </p>
          )}
        </footer>
      </div>
    </section>
  );
}
