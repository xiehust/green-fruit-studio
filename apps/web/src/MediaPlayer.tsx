import {
  type JobResult,
  mediaUrl,
  seconds,
  type ThumbnailWidth,
  thumbnailUrl,
} from '@green-fruit/shared';
import { useEffect, useState } from 'react';
import { classes } from './ui/classes.ts';

/** 播放生成的配音或视频，图片就直接显示。 */
export function MediaPlayer({
  result,
  label,
  src = mediaUrl(result.mediaId),
  showDuration = true,
}: {
  result: JobResult;
  label: string;
  src?: string;
  /** 时长已经写在别处时不用再写。 */
  showDuration?: boolean;
}) {
  if (result.contentType.startsWith('image/')) {
    return (
      <a href={src} target="_blank" rel="noreferrer" className="job-picture">
        <img src={src} alt={label} loading="lazy" />
      </a>
    );
  }
  const source = { src, controls: true, preload: 'metadata' as const };
  return (
    <div className="player">
      {result.contentType.startsWith('video/') ? (
        <video {...source} aria-label={label} />
      ) : (
        <audio {...source} aria-label={label} />
      )}
      {showDuration && <span className="muted">{seconds(result.durationMs)} 秒</span>}
    </div>
  );
}

/** 列表里的一小格画面，只给人认，不能播放。没有视频时是空格子。 */
export const VideoThumb = ({
  videoId,
  atMs = 0,
}: {
  videoId: string | null | undefined;
  /** 这个镜头在视频里从哪里开始，见 ShotProgress.videoAtMs。 */
  atMs?: number | undefined;
}) => <Picture id={videoId} width={160} atMs={atMs} className="thumb" />;

/** 列表里的一小格参考图。 */
export const ImageThumb = ({ imageId }: { imageId: string | null }) => (
  <Picture id={imageId} width={160} className="thumb" />
);

/**
 * 图片或视频的小图，由服务器缩小，不下载原图。没有内容、或者小图做不出来时是空格子。
 * 旁边都写着它是什么，所以不用再念一遍。width 至少要有显示宽度的两倍，高分屏上才清楚。
 */
export function Picture({
  id,
  width,
  atMs = 0,
  className,
}: {
  id: string | null | undefined;
  width: ThumbnailWidth;
  /** 从视频的哪里取。几个镜头合成一段时，各取自己那一截。 */
  atMs?: number;
  className?: string;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  const src = id && thumbnailUrl(id, width, atMs);
  const isBroken = broken !== null && broken === src;
  // 可能只是断网：网好了，或者回到这个页面时再试一次。
  useEffect(() => {
    if (!isBroken) return;
    const retry = () => {
      if (document.visibilityState === 'visible') setBroken(null);
    };
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', retry);
    return () => {
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', retry);
    };
  }, [isBroken]);
  if (!src || isBroken) return <span className={classes(className, 'blank')} />;
  return (
    <img
      className={className}
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setBroken(src)}
    />
  );
}
