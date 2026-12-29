import type { EpisodeRescripts, RescriptRecord } from '@green-fruit/shared';
import { Undo2 } from 'lucide-react';
import { api } from '../api.ts';
import { scriptPath } from '../links.ts';
import { Problem } from '../Problems.tsx';
import { RecordsLink } from '../RecordsLink.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { Panel } from '../ui/Panel.tsx';
import { notify } from '../ui/Toast.tsx';
import { useAction } from '../useAction.ts';
import { Summary } from './Summary.tsx';
import { countSummary } from './words.ts';

/** 换过的每一次改了什么。最近一次之后没有再改过时，可以整个撤销。 */
export function Records({
  workId,
  records,
  onChanged,
}: {
  workId: string;
  records: readonly RescriptRecord[];
  onChanged: () => Promise<void>;
}) {
  const { run, busy, problem, place } = useAction();
  const ask = useConfirm();
  async function undo(record: RescriptRecord) {
    const added = record.summary.shots.filter((shot) => shot.what.includes('added')).length;
    const confirmed = await ask({
      title: '撤销这一次换剧本？',
      // 会花钱的写在最前面。
      body: `${(record.undo?.turnsReal ?? []).map((text) => `${text}。`).join('')}镜头、台词和先后都回到换之前的样子，删掉的镜头也会回来，连同它的候选和选用。${
        added > 0 ? `新加的 ${added} 个镜头会删掉；它们生成过的结果和花费留在“生成记录”里。` : ''
      }新建的角色和地点留着。`,
      confirm: '撤销',
      danger: added > 0,
    });
    if (!confirmed) return;
    await run('撤销', async () => {
      try {
        await api<EpisodeRescripts>('POST', `/api/rescripts/${record.id}/undo`, { body: {} });
        notify('已经撤销，这一集和换之前一样');
      } finally {
        await onChanged();
      }
    });
  }
  return (
    <div className="rescript-records">
      <Problem text={problem}>
        <RecordsLink place={place} />
      </Problem>
      {records.map((record) => {
        const { id, from, to, at, by, summary, undone, undo: undoing } = record;
        return (
          <Panel
            key={id}
            title={`${from || '粘贴的剧本'} → ${to || '粘贴的剧本'}`}
            note={`${by}，${new Date(at).toLocaleString('zh-CN')}`}
            actions={undone && <Badge>已撤销</Badge>}
          >
            <p>{countSummary(summary)}。</p>
            <Summary summary={summary} linked={!undone} />
            {undone && (
              <p className="muted">
                {undone.by} 在 {new Date(undone.at).toLocaleString('zh-CN')} 撤销了这一次。
              </p>
            )}
            <div className="actions">
              <ButtonLink size="small" to={scriptPath(workId, record.toScriptEpisodeId)}>
                看新剧本
              </ButtonLink>
              <ButtonLink size="small" to={scriptPath(workId, record.fromScriptEpisodeId)}>
                看原来的剧本
              </ButtonLink>
              {undoing?.can && (
                <Button size="small" icon={Undo2} disabled={busy} onClick={() => void undo(record)}>
                  撤销这一次
                </Button>
              )}
              {undoing && !undoing.can && <span className="muted">不能撤销：{undoing.why}。</span>}
            </div>
            <RecordsLink place={undoing?.place ?? null} />
          </Panel>
        );
      })}
    </div>
  );
}
