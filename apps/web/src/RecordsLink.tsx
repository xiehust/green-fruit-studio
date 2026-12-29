import type { RecordsPlace } from '@green-fruit/shared';
import { Link } from 'react-router';
import { recordsLink } from './links.ts';
import { usePlace } from './shell/place.tsx';

/**
 * 没有做成、要先去“生成记录”处理时，直接过去的链接。放在 Problem 里，place 由 useAction 给出。
 * newTab：这一页写到一半的只在页面上，在新标签页打开才不会丢。
 */
export function RecordsLink({
  place,
  newTab = false,
}: {
  place: RecordsPlace | null;
  newTab?: boolean;
}) {
  const { workId } = usePlace();
  if (!workId || !place) return null;
  const { to, text } = recordsLink(workId, place);
  return (
    <p>
      <Link to={to} {...(newTab && { target: '_blank' })}>
        {text}
        {newTab && <span className="visually-hidden">（在新标签页打开）</span>}
      </Link>
    </p>
  );
}
