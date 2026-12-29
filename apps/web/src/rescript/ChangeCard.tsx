import {
  EPISODE_TITLE_MAX_LENGTH,
  type LineWords,
  type Rescript,
  type RescriptChange,
  type RescriptChoice,
  SCENE_TIME_MAX_LENGTH,
  SETTING_NAME_MAX_LENGTH,
  SHOT_ACTION_MAX_LENGTH,
} from '@green-fruit/shared';
import { ExternalLink, TriangleAlert } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { useConfirm } from '../ui/Dialog.tsx';
import { Segmented, TextArea, TextField } from '../ui/Field.tsx';
import { type Decisions, hasWritten, linesOf, type OwnDraft } from './decisions.ts';
import { OwnLines } from './OwnLines.tsx';
import { OwnShotsForm } from './OwnShotsForm.tsx';
import {
  choiceLabel,
  describeEffect,
  describeLeftSpeaker,
  describePlace,
  isOnlyHeading,
  kindLabel,
  namesOf,
  problemText,
  titleOf,
} from './words.ts';

type Actions = Pick<Decisions, 'choose' | 'write' | 'writeAction'>;

/** 要决定的一处：影响哪个镜头、会怎样，和怎么选。 */
export const ChangeCard = memo(function ChangeCard({
  change,
  rescript,
  choice,
  isStale,
  draft,
  actionText,
  combined,
  onChoose,
  onWrite,
  onWriteAction,
  onSplit,
}: {
  change: RescriptChange;
  rescript: Rescript;
  choice: RescriptChoice | null;
  /** 决定之后又在别处变过。 */
  isStale: boolean;
  draft: OwnDraft | undefined;
  /** 这个镜头自己写的动作。 */
  actionText: string | undefined;
  /** 这个镜头几处动作合起来的样子，见 useDecisions 的 combinedOf。 */
  combined: string | null | undefined;
  onChoose: Actions['choose'];
  onWrite: Actions['write'];
  onWriteAction: Actions['writeAction'];
  /** 交给模型拆这几段。 */
  onSplit: (key: string) => void;
}) {
  const left = describeLeftSpeaker(change, rescript);
  const effects = [
    ...describeEffect(rescript.effects[change.key]),
    ...(left && change.choices.includes('follow') ? [left] : []),
  ];
  const ask = useConfirm();
  const title = titleOf(change, rescript);
  return (
    <section
      className={classes('rescript-card', choice === null && 'open')}
      aria-label={title}
      data-change={change.key}
      tabIndex={-1}
    >
      <header>
        <h3>
          <Target change={change} rescript={rescript} />
          {kindLabel(change)}
        </h3>
        {choice === null && (
          <Badge tone="warn">{isStale ? '刚在别处变过，请重新决定' : '还没决定'}</Badge>
        )}
      </header>
      <Details change={change} rescript={rescript} />
      {change.problems.map((problem) => (
        <p key={problem} className="rescript-problem">
          <TriangleAlert size={14} aria-hidden />
          <span>{problemText(change, problem)}</span>
        </p>
      ))}
      {effects.map((text) => (
        <p key={text} className="rescript-effect">
          {text}
        </p>
      ))}
      <Segmented<RescriptChoice | ''>
        label={`怎么处理：${title}`}
        hideLabel
        value={choice ?? ''}
        options={change.choices.map((one) => ({ value: one, label: choiceLabel(change, one) }))}
        onChange={(next) => next && onChoose(change, next)}
      />
      {change.kind === 'added' && !isOnlyHeading(change) && (
        <SplitOffer
          change={change}
          rescript={rescript}
          onSplit={onSplit}
          onUse={async (shots) => {
            const given = [change.draft, rescript.split.proposals[change.key]?.shots];
            if (hasWritten(draft?.shots, given)) {
              const confirmed = await ask({
                title: '换成模型拆的？',
                body: '你在这里写过的会没有，不能找回。',
                confirm: '换成模型拆的',
                cancel: '留着我写的',
                danger: true,
              });
              if (!confirmed) return;
            }
            onWrite(change, { shots });
            onChoose(change, 'own');
          }}
        />
      )}
      {choice === 'own' && (
        <OwnEditor
          change={change}
          rescript={rescript}
          draft={draft}
          actionText={actionText}
          onWrite={(next) => onWrite(change, next)}
          onWriteAction={onWriteAction}
        />
      )}
      {change.kind === 'action' && choice === 'own' && combined !== undefined && (
        <Combined change={change} rescript={rescript} text={combined} onChoose={onChoose} />
      )}
    </section>
  );
});

const shotOf = ({ shots }: Rescript, id: string) => shots.find((shot) => shot.id === id);

/** 是哪个镜头。在新标签页打开，这里写到一半的不会丢。 */
function Target({ change, rescript }: { change: RescriptChange; rescript: Rescript }) {
  if (!('shotId' in change)) return null;
  const shot = shotOf(rescript, change.shotId);
  if (!shot) return null;
  return (
    <Link to={`/shots/${shot.id}`} target="_blank" className="rescript-target">
      镜头 {shot.number}
      <ExternalLink size={12} aria-hidden />
      <span className="visually-hidden">（在新标签页打开）</span>
    </Link>
  );
}

function Details({ change, rescript }: { change: RescriptChange; rescript: Rescript }) {
  const nameOf = (id: string) =>
    rescript.known.characters.find((one) => one.id === id)?.name ?? '不知道是谁';
  const speak = ({ characterId, text, tone, offscreen }: LineWords) => (
    <>
      <span className="muted">
        {[nameOf(characterId), [offscreen && '画外音', tone].filter(Boolean).join('，')]
          .filter(Boolean)
          .join(' · ')}
        ：
      </span>
      {text}
    </>
  );
  switch (change.kind) {
    case 'title':
      return <Compare before={change.before || '没有标题'} after={change.after || '没有标题'} />;
    case 'scene': {
      const show = ({ location, time }: { location: string; time: string }) =>
        [location, time].filter(Boolean).join(' · ');
      const scene = rescript.scenes.find((one) => one.id === change.sceneId);
      return (
        <>
          <p className="muted">{scene?.label.split(' · ')[0]}</p>
          <Compare before={show(change.before)} after={show(change.after)} />
        </>
      );
    }
    case 'line':
      return (
        <>
          {change.problems.includes('mixed') ? (
            <Unclear before={speak(change.before)} change={change} rescript={rescript} />
          ) : (
            <Compare before={speak(change.before)} after={speak(change.after)} />
          )}
          {change.edited && (
            <p className="rescript-problem">
              <TriangleAlert size={14} aria-hidden />
              <span>这一句在镜头里改过，和原来的剧本已经不同。</span>
            </p>
          )}
        </>
      );
    case 'line_gone':
      return <Compare before={speak(change.before)} after={null} />;
    case 'line_added':
      return change.problems.includes('mixed') ? (
        <Unclear before={null} change={change} rescript={rescript} />
      ) : (
        <Compare before={null} after={speak(change.after)} />
      );
    case 'action':
      return (
        <Compare
          before={change.before || '没有写动作'}
          after={change.after === '' ? <span className="muted">（整段去掉）</span> : change.after}
        />
      );
    case 'shot_gone': {
      const shot = shotOf(rescript, change.shotId);
      const words = [shot?.action, ...(shot?.lines.map((line) => line.text) ?? [])];
      return (
        <>
          <p>{words.filter(Boolean).join(' ')}</p>
          {shot && shot.mates.length > 0 && (
            <p className="rescript-effect">
              它和镜头 {shot.mates.join('、')} 合成了一段，删掉之后那一段要重新生成
            </p>
          )}
        </>
      );
    }
    case 'added':
      return (
        <p className="muted">
          第 {change.next.join('、')} 段{change.next.length > 1 && `，共 ${change.next.length} 段`}
          {change.place && `，建议放在${describePlace(rescript, change.place)}`}
          {change.joins.length > 0 &&
            `。照新剧本，后面的${namesOf(change.joins, rescript)}也在这新的一场里`}
        </p>
      );
    case 'moved':
      return <MovedDetails change={change} rescript={rescript} />;
    case 'line_order': {
      const shot = shotOf(rescript, change.shotId);
      const lines = change.lineIds.flatMap(
        (id) => shot?.lines.find((line) => line.id === id) ?? [],
      );
      return (
        <ol className="rescript-order">
          {lines.map((line) => (
            <li key={line.id}>{speak(line)}</li>
          ))}
        </ol>
      );
    }
  }
}

function MovedDetails({
  change,
  rescript,
}: {
  change: Extract<RescriptChange, { kind: 'moved' }>;
  rescript: Rescript;
}) {
  const { to, sceneId, shotIds, splits, problems, cause } = change;
  if (problems.length > 0) return <p>{namesOf(shotIds, rescript)}</p>;
  const sceneOf = (id: string | null) => rescript.scenes.find((one) => one.id === id)?.label ?? '';
  const target =
    to && 'afterSceneId' in to
      ? to.afterSceneId
        ? `${sceneOf(to.afterSceneId)}的后面`
        : '最前面'
      : describePlace(rescript, to);
  return (
    <>
      <p>
        {sceneId ? `整场：${sceneOf(sceneId)}` : namesOf(shotIds, rescript)}，
        {cause === 'heading' ? '场次标题变了，照新剧本应该在' : '挪到'}
        {target}
      </p>
      {splits.length > 0 && (
        <p className="rescript-problem">
          <TriangleAlert size={14} aria-hidden />
          <span>
            {namesOf(splits, rescript)}
            和别的镜头合成了一段。挪开之后会单独成一段，要重新生成
          </span>
        </p>
      )}
    </>
  );
}

/** 自己写的这一份，和同一个镜头别处照新的改的，合起来的样子。合不起来时请主人写在一起。 */
function Combined({
  change,
  rescript,
  text,
  onChoose,
}: {
  change: Extract<RescriptChange, { kind: 'action' }>;
  rescript: Rescript;
  text: string | null;
  onChoose: Actions['choose'];
}) {
  if (text !== null) {
    return (
      <p className="rescript-combined" role="status">
        <span className="muted">和这个镜头别处的合起来：</span>
        {text}
      </p>
    );
  }
  const others = rescript.plan.changes.flatMap((one) =>
    one.kind === 'action' && one.shotId === change.shotId && one.key !== change.key ? one : [],
  );
  const words = others.flatMap((one) => one.edits?.map((edit) => edit.text) ?? []).filter(Boolean);
  return (
    <div className="rescript-combined">
      <p className="rescript-problem" role="alert">
        <TriangleAlert size={14} aria-hidden />
        <span>
          和这个镜头别处改到了同一个地方，合不起来。请写在一起
          {words.length > 0 && `，别处要改成的是：“${words.join('')}”`}
        </span>
      </p>
      <Button
        size="small"
        onClick={() => {
          for (const one of others) onChoose(one, 'own');
        }}
      >
        都用我写的这一份
      </Button>
    </div>
  );
}

/** 程序分不清时不给建议，把新旧两边的整段都摆出来。 */
function Unclear({
  before,
  change,
  rescript: { old, next },
}: {
  before: ReactNode;
  change: RescriptChange;
  rescript: Rescript;
}) {
  const textOf = (paragraphs: readonly string[], numbers: readonly number[]) =>
    numbers.map((one) => paragraphs[one - 1]?.trim()).join('');
  const sides = [
    { label: '现在', text: before },
    { label: '旧的这一段', text: textOf(old.paragraphs, change.old) },
    { label: '新的这一段', text: textOf(next.paragraphs, change.next) },
  ];
  return (
    <dl className="rescript-compare unclear">
      {sides.map(
        ({ label, text }) =>
          text !== null && (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{text}</dd>
            </div>
          ),
      )}
    </dl>
  );
}

/** 原来的和改成的，上下对着看。 */
function Compare({ before, after }: { before: ReactNode; after: ReactNode }) {
  return (
    <dl className="rescript-compare">
      {before !== null && (
        <div>
          <dt>现在</dt>
          <dd>{before}</dd>
        </div>
      )}
      {after !== null && (
        <div>
          <dt>改成</dt>
          <dd>{after}</dd>
        </div>
      )}
    </dl>
  );
}

/** 新加的几段：正在拆、拆好了，或者可以交给模型。 */
function SplitOffer({
  change,
  rescript: { split },
  onSplit,
  onUse,
}: {
  change: Extract<RescriptChange, { kind: 'added' }>;
  rescript: Rescript;
  onSplit: (key: string) => void;
  onUse: (shots: Rescript['split']['proposals'][string]['shots']) => Promise<void>;
}) {
  const { job, proposals } = split;
  const proposal = proposals[change.key];
  const isWaiting = job !== null && (job.status === 'queued' || job.status === 'submitting');
  const isMine = job?.paragraphs?.some((one) => change.next.includes(one)) ?? false;
  if (isWaiting && isMine) {
    return (
      <p className="muted" role="status">
        模型正在拆这几段。可以先处理别的
      </p>
    );
  }
  const count = proposal?.shots.groups.reduce((sum, group) => sum + group.shots.length, 0) ?? 0;
  return (
    <div className="rescript-split">
      {proposal && (
        <>
          <p>模型拆成了 {count} 个镜头，用上之后还能改。</p>
          {proposal.notes.length > 0 && (
            <ul>
              {proposal.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="actions">
        {proposal && count > 0 && (
          <Button size="small" onClick={() => void onUse(proposal.shots)}>
            用模型拆的
          </Button>
        )}
        <Button
          size="small"
          variant="quiet"
          disabled={isWaiting}
          onClick={() => onSplit(change.key)}
        >
          {proposal ? '让模型再拆一次' : '交给模型拆'}
        </Button>
      </div>
    </div>
  );
}

function OwnEditor({
  change,
  rescript,
  draft,
  actionText,
  onWrite,
  onWriteAction,
}: {
  change: RescriptChange;
  rescript: Rescript;
  draft: OwnDraft | undefined;
  actionText: string | undefined;
  onWrite: (draft: OwnDraft) => void;
  onWriteAction: Actions['writeAction'];
}) {
  const ask = useConfirm();
  switch (change.kind) {
    case 'title':
      return (
        <TextField
          label="集名"
          value={draft?.title ?? change.after}
          onChange={(title) => onWrite({ title })}
          maxLength={EPISODE_TITLE_MAX_LENGTH}
        />
      );
    case 'scene': {
      const scene = draft?.scene ?? change.after;
      return (
        <div className="rescript-line-head">
          <TextField
            label="地点"
            value={scene.location}
            onChange={(location) => onWrite({ scene: { ...scene, location } })}
            maxLength={SETTING_NAME_MAX_LENGTH}
            hint="和已有的地点写得一样，就用已有的"
          />
          <TextField
            label="时间和光线"
            value={scene.time}
            onChange={(time) => onWrite({ scene: { ...scene, time } })}
            maxLength={SCENE_TIME_MAX_LENGTH}
          />
        </div>
      );
    }
    case 'line':
    case 'line_gone':
    case 'line_added':
      return (
        <OwnLines
          lines={linesOf(change, draft)}
          known={rescript.known}
          emptyNote="一句都没有，就是从镜头里删掉这一句"
          onChange={(lines) => onWrite({ lines })}
        />
      );
    case 'action': {
      const text = actionText ?? change.after ?? change.before;
      const others = rescript.plan.changes.filter(
        (one) => one.kind === 'action' && one.shotId === change.shotId,
      );
      const words = change.next
        .map((one) => rescript.next.paragraphs[one - 1]?.trim())
        .join('')
        .slice(0, SHOT_ACTION_MAX_LENGTH);
      const replace = async () => {
        const isWritten = ![change.after ?? change.before, words, ''].includes(text.trim());
        const confirmed =
          !isWritten ||
          (await ask({
            title: '换成新剧本的这一段？',
            body: '你在这里写过的动作会没有，不能找回。',
            confirm: '换成新剧本的',
            cancel: '留着我写的',
            danger: true,
          }));
        if (confirmed) onWriteAction(change.shotId, words);
      };
      return (
        <div className="rescript-own-action">
          <TextArea
            label="动作"
            value={text}
            rows={3}
            onChange={(next) => onWriteAction(change.shotId, next)}
            maxLength={SHOT_ACTION_MAX_LENGTH}
            hint={others.length > 1 ? '这个镜头有几处动作要改，自己写的是同一份' : undefined}
          />
          {words && (
            <Button size="small" variant="quiet" onClick={() => void replace()}>
              换成新剧本的这一段
            </Button>
          )}
        </div>
      );
    }
    case 'added':
      return (
        <OwnShotsForm
          change={change}
          rescript={rescript}
          value={draft?.shots ?? change.draft}
          onChange={(shots) => onWrite({ shots })}
        />
      );
    default:
      return null;
  }
}
