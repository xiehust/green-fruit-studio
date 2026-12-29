import type { AgentOverview } from '@green-fruit/shared';
import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { type Background, useBackground } from '../shell/background.ts';
import { usePlace } from '../shell/place.tsx';
import { changesInWork } from '../useKeepFresh.ts';
import { useRemembered } from '../useRemembered.ts';

interface Agent extends Background<AgentOverview> {
  /** 右边那一栏开着没有。记在这个浏览器里。 */
  isOpen: boolean;
  setOpen: (open: boolean) => void;
}
const AgentContext = createContext<Agent | null>(null);

export function useAgent(): Agent {
  const agent = useContext(AgentContext);
  if (!agent) throw new Error('只能在外壳里使用');
  return agent;
}

/** 窗口够宽时，那一栏放在旁边不挤别的，所以第一次就打开。 */
const isWide = () => window.innerWidth >= 1600;

/** agent 做了什么。在一部作品里时只看这一部的；从来没有连过 agent 的人，什么都不显示。 */
export function AgentProvider({ children }: { children: ReactNode }) {
  const { workId } = usePlace();
  const overview = useBackground<AgentOverview>(
    workId ? `/api/agent?workId=${encodeURIComponent(workId)}` : '/api/agent',
    changesInWork(workId, 'agent'),
    // 连着的时候随时会有新的一步。
    ({ connected }) => (connected.length > 0 ? 'busy' : null),
  );
  const [isOpen, setOpen] = useRemembered('agent-panel', isWide());
  const value = useMemo(() => ({ ...overview, isOpen, setOpen }), [overview, isOpen, setOpen]);
  return <AgentContext value={value}>{children}</AgentContext>;
}
