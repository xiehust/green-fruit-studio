import { type JobResult, mediaUrl, seconds } from '@green-fruit/shared';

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
export function VideoThumb({ videoId }: { videoId: string | null | undefined }) {
  if (!videoId) return <span className="thumb blank" />;
  // 从开头一点点的地方取一帧，避免有的视频第一帧是黑的。
  return (
    <video
      className="thumb"
      src={`${mediaUrl(videoId)}#t=0.1`}
      preload="metadata"
      muted
      playsInline
      tabIndex={-1}
      aria-hidden="true"
    />
  );
}

/** 列表里的一小格参考图。名字就在旁边，所以不用再念一遍。 */
export function ImageThumb({ imageId }: { imageId: string | null }) {
  if (!imageId) return <span className="thumb blank" />;
  return <img className="thumb" src={mediaUrl(imageId)} alt="" loading="lazy" />;
}
