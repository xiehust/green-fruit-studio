import type { RecordsPlace } from '@green-fruit/shared';
import { Link } from 'react-router';
import { recordsLink } from './links.ts';
import { usePlace } from './shell/place.tsx';

/** 没有做成、要先去“生成记录”处理时，直接过去的链接。放在 Problem 里，place 由 useAction 给出。 */
export function RecordsLink({ place }: { place: RecordsPlace | null }) {
  const { workId } = usePlace();
  if (!workId || !place) return null;
  const { to, text } = recordsLink(workId, place);
  return (
    <p>
      <Link to={to}>{text}</Link>
    </p>
  );
}
