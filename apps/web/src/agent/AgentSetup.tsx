import type { MusicMakes } from '@green-fruit/shared';
import { type ReactNode, useState } from 'react';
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
  return (
    <AgentCan say={say}>
      <strong>不设置也能真的拆：</strong>在 Claude Code 或 Codex 里说“{say}
      ”，它会读懂剧情再拆，拆好出现在这里。
    </AgentCan>
  );
}

/** 手上还是小说，没有剧本。 */
export function AgentCanAdapt() {
  // 写明存进哪里：电脑上还装着别的写剧本的 skill 时，才知道是用这一个。
  const say = '把这本小说改成剧本，存进漫剧 studio';
  return (
    <div className="muted">
      <AgentCan say={say}>
        <strong>手上是小说？</strong>在 Claude Code 或 Codex 里说“{say}
        ”，把文件给它。它一集一集写好，你看过说可以，就存进来。
      </AgentCan>
    </div>
  );
}

/** 不会写词，或者不想写英文的风格。 */
export function AgentCanWriteSong({ makes }: { makes: MusicMakes }) {
  const say =
    makes === 'song'
      ? '给我正在看的这部作品写一首歌的词，我看过说可以，再出几首'
      : '给我正在看的这部作品出几段配乐，先问我要什么感觉';
  return (
    <div className="muted">
      <AgentCan say={say}>
        <strong>不用自己写{makes === 'song' ? '' : '英文'}：</strong>在 Claude Code 或 Codex 里说“
        {say}
        ”。{makes === 'song' ? '你点过头它才拿去唱。' : ''}
      </AgentCan>
    </div>
  );
}

/** 照歌切的一版也能由它来提：拍什么、谁在唱一起写好。 */
export function AgentCanCut() {
  const say = '照我正在看的这首歌切一版镜头，拍什么、谁在唱也写好';
  return (
    <AgentCan say={say}>
      <strong>也可以让 agent 提一版：</strong>在 Claude Code 或 Codex 里说“{say}
      ”。切好了你在这里接着改，不花钱。
    </AgentCan>
  );
}

/** 写英文的声音，再补上：不懂英文的主人交给它。 */
export function AgentCanWriteSounds() {
  const say = '把我正在看的这一集要有的声音写好，补上现场声';
  return (
    <AgentCan say={say}>
      <strong>不用自己写英文：</strong>在 Claude Code 或 Codex 里说“{say}
      ”，它写好就交给你自己的机器做，不收费。
    </AgentCan>
  );
}

/** 白模由 agent 写，也由它改。isMade 是已经有了，说的是怎样改。 */
export function AgentCanPrevisualize({ isMade }: { isMade: boolean }) {
  const say = isMade ? '跳高一点，镜头再低一点' : '给我正在看的这个镜头写一份白模';
  return (
    <AgentCan say={say}>
      <strong>{isMade ? '哪里不对，直接说：' : '让 agent 写一份：'}</strong>在 Claude Code 或 Codex
      里说“{say}”，{isMade ? '它改好这里马上跟着变。' : '写好出现在这里，不花钱。'}
    </AgentCan>
  );
}

function AgentCan({ say, children }: { say: string; children: ReactNode }) {
  const { data } = useAgent();
  const [open, setOpen] = useState(false);
  if (!data?.canConnect) return null;
  return (
    <>
      <p>{children}</p>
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
