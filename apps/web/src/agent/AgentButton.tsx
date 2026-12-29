import { Bot } from 'lucide-react';
import { classes } from '../ui/classes.ts';
import { useAgent } from './AgentProvider.tsx';

/** 窄栏里的入口：打开和收起那一栏，颜色和文字写明现在连着没有。没有连过 agent 的人看不到。 */
export function AgentButton() {
  const { data, isOpen, setOpen } = useAgent();
  if (!data?.hasConnected) return null;
  const state = data.stopped ? '停着' : data.connected.length > 0 ? '已连接' : '没有连着';
  return (
    <button
      type="button"
      className={classes('rail-item', 'agent-button', isOpen && 'active')}
      aria-expanded={isOpen}
      aria-label={`agent 在做什么，${state}`}
      onClick={() => setOpen(!isOpen)}
    >
      <Bot size={19} strokeWidth={1.8} aria-hidden />
      agent
      <span
        className={classes(
          'agent-dot',
          data.stopped ? 'stopped' : data.connected.length > 0 && 'connected',
        )}
        aria-hidden="true"
      />
    </button>
  );
}
