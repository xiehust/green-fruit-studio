import type { Approval, ApprovalDetails, ApprovalItem } from '@green-fruit/shared';
import { ChevronDown, TriangleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { agentPath } from '../links.ts';
import { Picture } from '../MediaPlayer.tsx';
import { PrevizPeople } from '../previz/PrevizPeople.tsx';
import { PrevizPlayer } from '../previz/PrevizPlayer.tsx';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { describeItemCost } from './words.ts';

/** 超过这么多项时，先只列有提醒的，其余的点一下再看。 */
const ALL_SHOWN_MAX = 8;

interface Entry {
  item: ApprovalItem;
  details: ApprovalDetails | null;
  index: number;
}

/** 要做的每一项。点开看得到买的到底是什么：提示词、用的定稿和台词。 */
export function Items({
  approval: { items, kind },
  details,
}: {
  approval: Approval;
  /** 还没有读到时为 null。 */
  details: readonly (ApprovalDetails | null)[] | null;
}) {
  const [isAll, setAll] = useState(items.length <= ALL_SHOWN_MAX);
  const entries = items.map(
    (item, index): Entry => ({
      item,
      index,
      details: details?.[index] ?? null,
    }),
  );
  const warned = entries.filter(({ item }) => item.warnings.length > 0);
  const shown = isAll ? entries : warned;
  return (
    <section className="panel approval-items" aria-label="要做的">
      <h2 className="visually-hidden">要做的</h2>
      {!isAll && (
        <header className="approval-more">
          <p>
            一共 {items.length} 项
            {warned.length > 0 ? `，下面 ${warned.length} 项有要注意的` : '，都没有要特别注意的'}。
          </p>
          <Button size="small" icon={ChevronDown} onClick={() => setAll(true)}>
            看全部 {items.length} 项
          </Button>
        </header>
      )}
      <ul>
        {shown.map((entry) => (
          <Item key={entry.index} {...entry} kind={kind} />
        ))}
      </ul>
    </section>
  );
}

function Item({ item, details, kind }: Entry & { kind: Approval['kind'] }) {
  const { name, note, modelLabel, how, warnings, target, hasDetails } = item;
  const [isOpen, setOpen] = useState(false);
  const id = useId();
  const lines = details?.lines ?? [];
  return (
    <li className="approval-item">
      <div className="approval-row">
        {hasDetails && <Picture id={coverOf(details)} width={160} className="approval-cover" />}
        <div className="approval-about">
          <p>
            {target ? <Link to={agentPath(target)}>{name}</Link> : <strong>{name}</strong>}{' '}
            <span className="muted">{note}</span>
          </p>
          <p>
            {modelLabel} · {how}
          </p>
          {lines[0] && (
            <p className="muted">
              “{lines[0].text}”{lines.length > 1 && ` 等 ${lines.length} 句`}
            </p>
          )}
          {warnings.map((warning) => (
            <p key={warning} className="warning-text">
              <TriangleAlert size={14} aria-hidden /> {warning}
            </p>
          ))}
          {hasDetails && (
            <button
              type="button"
              className="approval-toggle"
              aria-expanded={isOpen}
              aria-controls={id}
              onClick={() => setOpen(!isOpen)}
            >
              <ChevronDown size={14} className={classes(isOpen && 'open')} aria-hidden />
              {isOpen ? '收起' : `看提示词、定稿${details?.previz ? '、白模' : ''}和台词`}
              <span className="visually-hidden">：{name}</span>
            </button>
          )}
        </div>
        <b className="approval-price">{describeItemCost(item, kind)}</b>
      </div>
      <div id={id} hidden={!isOpen}>
        {isOpen && (details ? <Details details={details} /> : <p className="muted">正在读取…</p>)}
      </div>
    </li>
  );
}

/** 先挑有脸的那一张，最好认。 */
const coverOf = (details: ApprovalDetails | null) =>
  (details?.references.find(({ label }) => label.endsWith('脸部特写')) ?? details?.references[0])
    ?.mediaId;

function Details({
  details: { references, lines, previz, prompt, notes },
}: {
  details: ApprovalDetails;
}) {
  return (
    <div className="approval-details">
      {previz && (
        <div className="approval-previz">
          <h3>照着拍的白模</h3>
          <PrevizPlayer previz={previz} aspectRatio={previz.aspectRatio} />
          <PrevizPeople people={previz.people} />
        </div>
      )}
      {references.length > 0 && (
        <ul className="approval-references" aria-label="参考的图">
          {references.map(({ mediaId, label }) => (
            <li key={mediaId}>
              <Picture id={mediaId} width={160} />
              <span className="muted">{label}</span>
            </li>
          ))}
        </ul>
      )}
      {lines.length > 0 && (
        <ul className="approval-lines" aria-label="台词">
          {lines.map(({ speaker, text }, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 提出来之后不会再变
            <li key={index}>
              <span className="muted">{speaker}：</span>
              {text}
            </li>
          ))}
        </ul>
      )}
      {notes.map((note) => (
        <p key={note} className="muted">
          {note}
        </p>
      ))}
      {prompt && (
        <>
          <h3>发给模型的提示词</h3>
          <pre className="prompt">{prompt}</pre>
        </>
      )}
    </div>
  );
}
