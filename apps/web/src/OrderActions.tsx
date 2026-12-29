import type { RecordsPlace } from '@green-fruit/shared';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { ApiFailure, api } from './api.ts';
import { recordsLink } from './links.ts';
import { Problem } from './Problems.tsx';
import { usePlace } from './shell/place.tsx';
import { IconButton } from './ui/Button.tsx';
import { useConfirm } from './ui/Dialog.tsx';
import { ignoreNotFound, useAction } from './useAction.ts';

/** 一集、一场或一个镜头的上移、下移和删除。 */
export function OrderActions({
  url,
  name,
  index,
  siblings,
  warning,
  onChanged,
}: {
  url: string;
  /** 用在按钮的说明里，例如“镜头 3”。 */
  name: string;
  index: number;
  /** 同一级全部内容的编号，按现在的顺序。 */
  siblings: string[];
  /** 删除前的提醒。 */
  warning: string;
  onChanged: () => Promise<void>;
}) {
  const { run, busy, problem } = useAction();
  const confirm = useConfirm();
  const { workId } = usePlace();
  /** 没有做成、要先去别处处理时，去哪里。 */
  const [place, setPlace] = useState<RecordsPlace | null>(null);
  const link = workId && place ? recordsLink(workId, place) : null;
  const move = (after: string | null) =>
    run('移动', async () => {
      setPlace(null);
      await api('POST', `${url}/move`, { body: { after } });
      await onChanged();
    });
  async function remove() {
    const confirmed = await confirm({
      title: `删除${name}？`,
      body: warning,
      confirm: '删除',
      danger: true,
    });
    if (!confirmed) return;
    await run('删除', async () => {
      setPlace(null);
      await api('DELETE', url).catch((error) => {
        if (error instanceof ApiFailure) setPlace(error.place ?? null);
        ignoreNotFound(error);
      });
      await onChanged();
    });
  }
  return (
    <div className="order">
      <div className="order-buttons">
        <IconButton
          icon={ArrowUp}
          size="small"
          label={`上移${name}`}
          disabled={busy || index === 0}
          onClick={() => void move(siblings[index - 2] ?? null)}
        />
        <IconButton
          icon={ArrowDown}
          size="small"
          label={`下移${name}`}
          disabled={busy || index === siblings.length - 1}
          onClick={() => void move(siblings[index + 1] ?? null)}
        />
        <IconButton
          icon={Trash2}
          size="small"
          label={`删除${name}`}
          disabled={busy}
          onClick={() => void remove()}
        />
      </div>
      <Problem text={problem}>
        {link && (
          <p>
            <Link to={link.to}>{link.text}</Link>
          </p>
        )}
      </Problem>
    </div>
  );
}
