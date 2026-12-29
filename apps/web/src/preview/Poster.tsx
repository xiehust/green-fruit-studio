import type { AspectRatio, TimelinePicture } from '@green-fruit/shared';
import { useEffect, useRef, useState } from 'react';
import { posterOf, requestPoster } from './posters.ts';

const RATIOS: Record<AspectRatio, number> = { '9:16': 9 / 16, '16:9': 16 / 9 };

/** 时间条里一格的画面，格子宽时重复铺满。滚到看得见的地方才去取。 */
export function Poster({
  picture,
  aspectRatio,
  width,
}: {
  picture: TimelinePicture;
  aspectRatio: AspectRatio;
  /** 格子多宽。变了要重画。 */
  width: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [isNear, setIsNear] = useState(false);
  useEffect(() => {
    if (!canvas.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setIsNear(true);
      },
      { rootMargin: '0px 400px' },
    );
    observer.observe(canvas.current);
    return () => observer.disconnect();
  }, []);

  // 每次读取都是新的对象，内容没变就不用重画。
  const content = JSON.stringify(picture);
  useEffect(() => {
    if (!isNear || width <= 0) return;
    const wanted = JSON.parse(content) as TimelinePicture;
    const aspect = RATIOS[aspectRatio];
    const draw = () => {
      const poster = posterOf(wanted, aspect);
      if (poster && canvas.current) tile(canvas.current, poster);
      return poster !== null;
    };
    if (!draw()) return requestPoster(wanted, aspect, draw);
  }, [content, aspectRatio, width, isNear]);
  return <canvas ref={canvas} className="timeline-poster" data-kind={picture.kind} />;
}

function tile(canvas: HTMLCanvasElement, poster: ImageBitmap) {
  const { clientWidth, clientHeight } = canvas;
  canvas.width = Math.max(1, Math.round(clientWidth * devicePixelRatio));
  canvas.height = Math.max(1, Math.round(clientHeight * devicePixelRatio));
  const pen = canvas.getContext('2d');
  if (!pen) return;
  const step = Math.max(1, (canvas.height * poster.width) / poster.height);
  for (let left = 0; left < canvas.width; left += step) {
    pen.drawImage(poster, left, 0, step, canvas.height);
  }
}
