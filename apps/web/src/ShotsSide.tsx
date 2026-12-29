import {
  type Episode,
  SHOT_SIZE_LABELS,
  SHOT_STAGE_LABELS,
  type ShotProgress,
  type ShotSummary,
  sceneLabel,
  seconds,
} from '@green-fruit/shared';
import { Volume2 } from 'lucide-react';
import { Link } from 'react-router';
import { episodeShotsPath } from './links.ts';
import { VideoThumb } from './MediaPlayer.tsx';
import { usePlayingShot } from './preview/usePreviewPlayer.ts';
import { SideLink } from './SettingsSide.tsx';
import { useBackground } from './shell/background.ts';
import { NotLoaded } from './shell/NotLoaded.tsx';
import { usePlace } from './shell/place.tsx';
import { ACTIVITY_LABELS, STAGE_LOOKS } from './stages.ts';

/** 镜头页左边的列表：这一集的全部镜头，按场分开，写明各自做到哪一步。 */
export function ShotsSide() {
  const { episodeId, progress } = usePlace();
  const playingShot = usePlayingShot();
  const {
    data: episode,
    failed,
    retry,
  } = useBackground<Episode>(episodeId && `/api/episodes/${episodeId}`);
  const count = episode?.scenes.reduce((sum, scene) => sum + scene.shots.length, 0);
  const title = count === undefined ? '镜头' : `${count} 个镜头`;
  return (
    <nav className="side" aria-label="这一集的镜头">
      <header className="side-header">
        {episodeId ? <Link to={episodeShotsPath(episodeId)}>{title}</Link> : title}
      </header>
      {failed && <NotLoaded what={episode ? '最新的列表' : '列表'} onRetry={retry} />}
      {episode?.scenes.map((scene, index) => (
        <div key={scene.id} className="side-group">
          <div className="side-heading">
            <h2 className="cut">{sceneLabel(index + 1, scene.location.name, scene.time)}</h2>
            <span className="muted">
              {seconds(scene.shots.reduce((sum, shot) => sum + shot.durationMs, 0))} 秒
            </span>
          </div>
          {scene.shots.map((shot) => (
            <Item
              key={shot.id}
              shot={shot}
              isPlaying={shot.id === playingShot}
              progress={progress?.shots.find((one) => one.shotId === shot.id)}
            />
          ))}
        </div>
      ))}
    </nav>
  );
}

function Item({
  shot,
  isPlaying,
  progress,
}: {
  shot: ShotSummary;
  /** 整集预演正放到它。和选中是两回事：放的时候选中的不变。 */
  isPlaying: boolean;
  progress: ShotProgress | undefined;
}) {
  const look = progress && STAGE_LOOKS[progress.stage];
  const tone = progress?.attentionJobId ? 'warn' : progress?.active ? 'run' : look?.tone;
  return (
    <SideLink to={`/shots/${shot.id}`} className="side-item">
      <VideoThumb videoId={progress?.videoId} atMs={progress?.videoAtMs} />
      <span className="side-text">
        <span className="side-row">
          <span className="side-name">
            {shot.number}
            {shot.size && ` · ${SHOT_SIZE_LABELS[shot.size]}`}
          </span>
          {isPlaying && (
            <span className="side-playing">
              <Volume2 size={12} aria-hidden />
              正在放
            </span>
          )}
          <span className="side-note">{seconds(shot.durationMs)} 秒</span>
        </span>
        <span className="side-note cut">{shot.action || '还没有填写动作'}</span>
        {/* 进度比列表晚到，先占住这一行，不然列表变高，当前的镜头会被挤出去。 */}
        <span className={`side-stage tone-${tone ?? 'none'}`}>
          {progress && look ? (
            <>
              <look.icon size={13} aria-hidden />
              {progress.active
                ? ACTIVITY_LABELS[progress.active]
                : SHOT_STAGE_LABELS[progress.stage]}
              {progress.attentionJobId && '，有任务等你处理'}
            </>
          ) : (
            '…'
          )}
        </span>
      </span>
    </SideLink>
  );
}
