import type { VideoModelOption } from '@green-fruit/shared';
import { Link, useLocation } from 'react-router';
import { modelSettingsPath } from '../links.ts';
import { FREE_NOTE } from '../money.ts';
import { useSession } from '../session.tsx';

/** 选中的模型能做什么。 */
export const describeModel = ({
  resolution,
  minSeconds,
  maxSeconds,
  maxImages,
  simulated,
  free,
}: VideoModelOption) =>
  [
    simulated && '不联网，不花钱，画面不代表真实效果',
    free && FREE_NOTE,
    resolution,
    `一次 ${minSeconds}–${maxSeconds} 秒`,
    `最多 ${maxImages} 张参考图`,
  ]
    .filter(Boolean)
    .join(' · ');

/** 现在不能选的模型，各自写明原因和怎么办。 */
export function UnavailableModels({ models }: { models: VideoModelOption[] }) {
  const isAdmin = useSession().user.role === 'admin';
  const { pathname } = useLocation();
  const blocked = models.filter(({ available }) => !available);
  if (blocked.length === 0) return null;
  return (
    <ul className="plain-list">
      {blocked.map(({ id, problem }) => (
        <li key={id} className="muted">
          {problem} {isAdmin && <Link to={modelSettingsPath('video', pathname)}>去“模型”页</Link>}
        </li>
      ))}
    </ul>
  );
}
