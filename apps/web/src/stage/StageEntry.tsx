import { ChevronRight, Theater } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { stagePath } from '../links.ts';
import { usePlace } from '../shell/place.tsx';
import { lookOfStage } from './scenes.ts';
import './entry.css';

/** 去一场的舞台，占一整行。分镜页每一场的标题下面、镜头页的最上面都有。 */
export function StageEntry({
  sceneId,
  shotId,
  name,
}: {
  sceneId: string;
  shotId?: string;
  /** 例如“第 1 场”，读屏软件念的名字里用。 */
  name: string;
}) {
  const { progress } = usePlace();
  const { pathname } = useLocation();
  const scene = progress?.scenes.find((one) => one.sceneId === sceneId);
  // 摆得了、还没有动过的，写它是做什么的。没有人出场的摆不了，照实写。
  const isUntouched = !scene || (scene.hasPeople && !scene.arranged && scene.openings === 0);
  const text = isUntouched ? '摆站位、出开场图' : lookOfStage(scene).text;
  const isHere = pathname === stagePath(sceneId);
  return (
    <Link
      to={stagePath(sceneId, shotId)}
      className="stage-entry"
      aria-current={isHere ? 'page' : undefined}
      aria-label={`${name}的舞台：${text}`}
      title="这一场的人站在哪里，每个镜头从哪边拍，开场是什么样"
    >
      <Theater size={16} aria-hidden />
      <span className="cut">
        <strong>舞台：</strong>
        {text}
      </span>
      <ChevronRight size={15} aria-hidden />
    </Link>
  );
}
