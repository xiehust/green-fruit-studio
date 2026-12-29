import { useState } from 'react';
import { Button } from '../ui/Button.tsx';
import { Modal } from '../ui/Modal.tsx';
import { useAgent } from './AgentProvider.tsx';

/** 和 docs/install.md 的“接上 agent”一样，由 plugin.test.ts 核对。 */
const COMMANDS = [
  {
    name: 'Claude Code',
    lines: [
      'claude plugin marketplace add xiehust/green-fruit-studio',
      'claude plugin install green-fruit@green-fruit',
    ],
  },
  {
    name: 'Codex',
    lines: [
      'codex plugin marketplace add xiehust/green-fruit-studio',
      'codex plugin add green-fruit@green-fruit',
    ],
  },
];
const GUIDE =
  'https://github.com/xiehust/green-fruit-studio/blob/main/docs/install.md#接上-claude-code-或-codex';

/**
 * 不设置语言模型，也能让正在对话的 agent 拆剧本。say 是可以对它说的一句话。
 * 从代码启动的没有给 agent 用的门，这时不显示。
 */
export function AgentCanSplit({ say }: { say: string }) {
  const { data } = useAgent();
  const [open, setOpen] = useState(false);
  if (!data?.canConnect) return null;
  return (
    <>
      <p>
        <strong>不设置也能真的拆：</strong>在 Claude Code 或 Codex 里说“{say}
        ”，它会读懂剧情再拆，拆好出现在这里。
      </p>
      {!data.hasConnected && (
        <p>
          <Button size="small" onClick={() => setOpen(true)}>
            怎样接上
          </Button>
        </p>
      )}
      <Modal open={open} onClose={() => setOpen(false)} title="接上 Claude Code 或 Codex">
        <div className="modal-body agent-setup">
          <p>在装了 studio 的这台电脑上打开终端，用哪一家就执行哪两条：</p>
          {COMMANDS.map(({ name, lines }) => (
            <section key={name} aria-label={name}>
              <h3>{name}</h3>
              <pre className="prompt">{lines.join('\n')}</pre>
            </section>
          ))}
          <p>然后新开一个对话，说“{say}”。它做的每一步，网页右边都看得到，不花钱的能改回去。</p>
          <p>
            <a href={GUIDE} target="_blank" rel="noreferrer">
              怎样让它不用每次都问，和别的说明
            </a>
          </p>
        </div>
      </Modal>
    </>
  );
}
