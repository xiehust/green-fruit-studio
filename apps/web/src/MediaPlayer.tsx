import { type JobResult, mediaUrl, seconds } from '@green-fruit/shared';

/** 播放生成的配音或视频。 */
export function MediaPlayer({ result, label }: { result: JobResult; label: string }) {
  const source = { src: mediaUrl(result.mediaId), controls: true, preload: 'metadata' as const };
  return (
    <div className="player">
      {result.contentType.startsWith('video/') ? (
        <video {...source} aria-label={label} />
      ) : (
        <audio {...source} aria-label={label} />
      )}
      <span className="muted">{seconds(result.durationMs)} 秒</span>
    </div>
  );
}
