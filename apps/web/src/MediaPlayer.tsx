import { type JobResult, mediaUrl, seconds } from '@green-fruit/shared';
import { useEffect, useRef } from 'react';
import { frameOf } from './video-frames.ts';

/** 播放生成的配音或视频。 */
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
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    if (!videoId || !element) return;
    let gone = false;
    const show = async () => {
      const frame = await frameOf(videoId);
      if (gone || !frame) return;
      element.width = frame.width;
      element.height = frame.height;
      element.getContext('2d')?.drawImage(frame, 0, 0);
    };
    // 滚到附近才去读。
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        void show();
      },
      { rootMargin: '300px' },
    );
    observer.observe(element);
    return () => {
      gone = true;
      observer.disconnect();
    };
  }, [videoId]);
  if (!videoId) return <span className="thumb blank" />;
  return <canvas ref={canvas} className="thumb" />;
}

/** 列表里的一小格参考图。名字就在旁边，所以不用再念一遍。 */
export function ImageThumb({ imageId }: { imageId: string | null }) {
  if (!imageId) return <span className="thumb blank" />;
  return <img className="thumb" src={mediaUrl(imageId)} alt="" loading="lazy" />;
}
