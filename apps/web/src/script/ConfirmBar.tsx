import {
  type Breakdown,
  type BreakdownIssue,
  type Budget,
  type Episode,
  episodeLabel,
  locationsOf,
  matchKnown,
  shotsOf,
} from '@green-fruit/shared';
import { ArrowRight, BadgeCheck, CircleAlert, CircleCheck, FileUp } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiFailure, api } from '../api.ts';
import { formatBudget } from '../budget.ts';
import { canvasPath, comparePath } from '../links.ts';
import { formatYuan } from '../money.ts';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { useConfirm } from '../ui/Dialog.tsx';
import { Popover } from '../ui/Popover.tsx';
import { notify } from '../ui/Toast.tsx';
import { ImportDialog } from './ImportDialog.tsx';
import type { BreakdownEditor } from './useBreakdown.ts';

/** 会新建什么，用上哪些已有的。对上作品里已有的不算新建。 */
function describeNew({ content, saved: { known } }: BreakdownEditor): string {
  const people = content.characters.filter((one) => matchKnown(known, one).length === 0).length;
  const locations = locationsOf(content);
  const places = locations.filter(
    (name) => !known.locations.some((one) => one.name === name),
  ).length;
  const count = (characters: number, locationCount: number) => [
    ...(characters > 0 ? [`${characters} 个角色`] : []),
    ...(locationCount > 0 ? [`${locationCount} 个地点`] : []),
  ];
  const matched = count(content.characters.length - people, locations.length - places).join('、');
  return [
    '1 集',
    `${content.scenes.length} 场`,
    `${shotsOf(content).length} 个镜头`,
    ...count(people, places),
  ]
    .join('、')
    .concat(matched && `，用上已有的 ${matched}`);
}

/** 确认一：把拆分稿变成正式的集、场和镜头。还有必须处理的问题时，说清差什么。 */
export function ConfirmBar({
  editor,
  issues,
  budget,
  confirmedElsewhere,
  usedBy,
  isEditing,
  onShowIssue,
  onShowEditing,
  onChanged,
}: {
  editor: BreakdownEditor;
  issues: readonly BreakdownIssue[];
  budget: Budget;
  confirmedElsewhere: string;
  /** 现在用着这份剧本的那一集。换成别的剧本之后为 null。 */
  usedBy: string | null;
  /** 还有镜头正在改写，没有点“改好了”。 */
  isEditing: boolean;
  onShowIssue: (issue: BreakdownIssue) => void;
  onShowEditing: () => void;
  /** 在别处改过或确认过，要重新读取。 */
  onChanged: () => void;
}) {
  const navigate = useNavigate();
  const ask = useConfirm();
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const { saved } = editor;
  const blocking = issues.filter((issue) => issue.blocking);
  const [first] = blocking;

  if (saved.confirmed) return <Confirmed saved={saved} usedBy={usedBy} />;

  async function send(draft: Breakdown, again: boolean): Promise<void> {
    try {
      const episode = await api<Episode>('POST', `/api/breakdowns/${draft.id}/confirm`, {
        body: { requestId, version: draft.version, again },
      });
      notify(`${episodeLabel(episode.order, episode.title)}建好了，接着给角色和地点定稿`);
      await navigate(`/works/${draft.work.id}/settings`);
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (error.code === 'already_confirmed' && !again) {
        if (await askAgain()) await send(draft, true);
        return;
      }
      if (error.uncertain) {
        setProblem(`不确定有没有建好，请再点一次“确认”，不会重复建：${error.message}`);
        return;
      }
      setProblem(error.message);
      setRequestId(crypto.randomUUID());
      if (error.latest) onChanged();
    }
  }
  const askAgain = () =>
    ask({
      title: '再加一集？',
      body: '这一集剧本的另一份拆分稿已经确认过，建成了一集。再确认会多出一集，不会改动原来的。',
      confirm: '再加一集',
    });

  /** 改了剧本再导入的，主人很可能以为会替换原来的。 */
  const askSame = () =>
    ask({
      title: '再加一集？',
      body: `之前导入的剧本里，${confirmedElsewhere}已经确认过，建成了一集。再确认会多出一集，不会替换，也不会改动原来的。想更新原来的，请到那一份剧本里点“换剧本”。`,
      confirm: '再加一集',
    });

  async function confirm() {
    if (isEditing) {
      setProblem('还有一个镜头正在改写，请先点“改好了”或者“取消”');
      onShowEditing();
      return;
    }
    setBusy(true);
    setProblem('');
    const draft = await editor.settle();
    if (!draft) setProblem('有修改没有保存，请先处理上面的提示');
    else if (draft.otherEpisodeId) {
      if (await askAgain()) await send(draft, true);
    } else if (!confirmedElsewhere || (await askSame())) await send(draft, false);
    setBusy(false);
  }

  return (
    <section className="action-bar script-confirm" aria-label="确认一">
      <span className={classes('script-confirm-icon', first && 'blocked')} aria-hidden="true">
        {first ? <CircleAlert size={20} /> : <BadgeCheck size={20} />}
      </span>
      <div className="script-confirm-text">
        <h2>确认一：剧本和镜头</h2>
        {problem ? (
          <p role="alert" className="script-confirm-problem">
            {problem}
          </p>
        ) : first ? (
          <p>
            还差 {blocking.length} 处必须处理：{first.title}
            {blocking.length > 1 && ' 等'}
          </p>
        ) : (
          <p>会新建 {describeNew(editor)}。确认本身不花钱</p>
        )}
      </div>
      <Popover
        title="整集大约要花多少"
        trigger={
          <button type="button" className="script-estimate">
            <span>整集预计</span>
            <span>
              <strong>约 {Math.round(saved.estimate.cents / 100)} 元</strong>
              {budget.limitCents !== null && ` / 上限 ${formatBudget(budget.limitCents)}`}
            </span>
          </button>
        }
      >
        <dl className="script-estimate-parts">
          {saved.estimate.parts.map(({ label, cents }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{formatYuan(cents)}</dd>
            </div>
          ))}
        </dl>
        <p className="muted">只是按现在的镜头估计。之后每次生成前，都会先写明价格再让你点。</p>
      </Popover>
      {first ? (
        <Button unlocked size="large" onClick={() => onShowIssue(first)}>
          去处理
        </Button>
      ) : (
        <Button
          size="large"
          variant="primary"
          icon={ArrowRight}
          className="icon-end"
          disabled={busy}
          onClick={() => void confirm()}
        >
          确认，去做设定
        </Button>
      )}
    </section>
  );
}

function Confirmed({ saved, usedBy }: { saved: Breakdown; usedBy: string | null }) {
  const [importing, setImporting] = useState(false);
  if (!saved.confirmed) return null;
  const { episodeId, at, by } = saved.confirmed;
  const { work, scriptEpisode } = saved;
  const isReplaced = usedBy !== episodeId;
  return (
    <section className="action-bar script-confirm" aria-label="确认一">
      <span className="script-confirm-icon done" aria-hidden="true">
        <CircleCheck size={20} />
      </span>
      <div className="script-confirm-text">
        <h2>已经确认，镜头建好了</h2>
        <p>
          {isReplaced
            ? '后来换过剧本，镜头现在对应的不是这一份'
            : `${by} 在 ${new Date(at).toLocaleString('zh-CN')} 确认。镜头直接在“分镜”里改；剧本改了，用“换剧本”`}
        </p>
      </div>
      {isReplaced ? (
        <>
          <ButtonLink size="large" to={comparePath(work.id, episodeId)}>
            看换了什么
          </ButtonLink>
          <ButtonLink edits size="large" to={comparePath(work.id, episodeId, scriptEpisode.id)}>
            换回这一份
          </ButtonLink>
        </>
      ) : (
        <>
          <Button size="large" icon={FileUp} onClick={() => setImporting(true)}>
            换剧本
          </Button>
          <ButtonLink size="large" to={`/works/${work.id}/settings`}>
            去做设定
          </ButtonLink>
        </>
      )}
      <ButtonLink
        size="large"
        variant="primary"
        icon={ArrowRight}
        className="icon-end"
        to={canvasPath(episodeId)}
      >
        去看镜头
      </ButtonLink>
      <ImportDialog
        open={importing}
        workId={work.id}
        replaces={{
          id: episodeId,
          label: episodeLabel(scriptEpisode.order, saved.content.title),
          order: scriptEpisode.order,
          title: scriptEpisode.title,
        }}
        onClose={() => setImporting(false)}
        onImported={() => {}}
      />
    </section>
  );
}
