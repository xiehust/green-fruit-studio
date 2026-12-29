import type { AgentActivity } from '@green-fruit/shared';
import { Bot, X } from 'lucide-react';
import { useState } from 'react';
import { agentPath } from '../links.ts';
import { ButtonLink, IconButton } from '../ui/Button.tsx';
import { useAgent } from './AgentProvider.tsx';

/** 超过这么久的不再弹，那一栏里还找得到。 */
const FRESH_MS = 10 * 60_000;

/** agent 想带主人去看什么。只弹一条，点了才去，不替主人换页。 */
export function AgentInvite() {
  const { data } = useAgent();
  /** 打开页面之前的不弹。按服务器的时间比，两边的钟可能不一样。 */
  const [since, setSince] = useState<string | null>(null);
  const [closed, setClosed] = useState<string | null>(null);
  if (!data) return null;
  if (since === null) {
    setSince(data.activities[0]?.at ?? '');
    return null;
  }
  const waiting = new Set(data.approvals.here.map(({ id }) => id));
  const invite = data.activities.find((activity): activity is Invite =>
    isInvite(activity, waiting),
  );
  if (!invite || invite.at <= since || invite.id === closed) return null;
  if (Date.now() - Date.parse(invite.at) > FRESH_MS) return null;
  const close = () => setClosed(invite.id);
  return (
    <section className="popup agent-invite" aria-label="agent 想带你看">
      <Bot size={16} aria-hidden />
      <p role="status">
        {invite.tool === 'show_owner' ? 'agent 想带你看：' : 'agent '}
        <b>{invite.summary}</b>
      </p>
      <ButtonLink to={agentPath(invite.target)} size="small" variant="primary" onClick={close}>
        去看
      </ButtonLink>
      <IconButton icon={X} label="不看了" size="small" onClick={close} />
    </section>
  );
}

type Invite = AgentActivity & { target: NonNullable<AgentActivity['target']> };
/** 它特地请主人看的，和还等着批准的。 */
const isInvite = ({ tool, target }: AgentActivity, waiting: ReadonlySet<string>): boolean =>
  target?.page === 'approval' ? waiting.has(target.id) : tool === 'show_owner' && target !== null;
