import { NavLink } from 'react-router';

/** 一部作品里各个部分的入口。 */
export function WorkTabs({ workId }: { workId: string }) {
  return (
    <nav className="tabs" aria-label="作品内容">
      <NavLink to={`/works/${workId}`} end>
        作品设置
      </NavLink>
      <NavLink to={`/works/${workId}/settings`}>角色和地点</NavLink>
      <NavLink to={`/works/${workId}/episodes`}>集和镜头</NavLink>
      <NavLink to={`/works/${workId}/jobs`}>生成记录</NavLink>
    </nav>
  );
}
