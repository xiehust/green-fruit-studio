import {
  mediaUrl,
  PICTURE_NOTE_MAX_LENGTH,
  PICTURES_AT_ONCE_MAX,
  type Picture,
  type PictureSlot,
  PLATE_SIDE_LABELS,
  pictureActivity,
  type ScenePictures,
} from '@green-fruit/shared';
import { Check, ImagePlus, PencilLine } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { BudgetMissing } from '../BudgetSummary.tsx';
import { MachineStatus } from '../generate/MachineStatus.tsx';
import { modelSettingsPath } from '../links.ts';
import { Picture as Thumbnail } from '../MediaPlayer.tsx';
import { Problem } from '../Problems.tsx';
import { useSession } from '../session.tsx';
import { UnconfirmedNotice } from '../UnconfirmedNotice.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { TextField } from '../ui/Field.tsx';
import { Modal } from '../ui/Modal.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Panel } from '../ui/Panel.tsx';
import { Select } from '../ui/Select.tsx';
import { isOf, type PictureKey, type Pictures, slotOf } from './usePictures.ts';

/** 没有接上图片机器、没有读到、没有预算，和上次没有收到回答，在一处说一遍。 */
export function PictureProblems({ pictures }: { pictures: Pictures }) {
  const { data, problem, failure, submission } = pictures;
  const { pathname } = useLocation();
  const isAdmin = useSession().user.role === 'admin';
  return (
    <>
      <Problem text={problem && `没有读到空景和开场图：${problem}`} />
      <Problem text={failure} />
      <Problem text={submission.problem} />
      <UnconfirmedNotice unconfirmed={submission.unconfirmed} busy={submission.busy} />
      {data?.problem && (
        <Notice tone="info">
          <p>
            {data.problem}。
            {isAdmin && <Link to={modelSettingsPath('image', pathname)}>去“模型”页处理</Link>}
          </p>
        </Notice>
      )}
      {data && !data.problem && data.budget.limitCents === null && (
        <BudgetMissing workId={data.workId} />
      )}
      {data?.model && <MachineStatus model={data.model.id} />}
    </>
  );
}

/** 一面空景，或者一个镜头的开场图：出过的几张、选哪一张、再出。 */
export function PicturePanel({
  pictureKey,
  title,
  about,
  pictures,
  data,
  isUnsaved,
  shown,
  onShow,
}: {
  pictureKey: PictureKey;
  title: string;
  /** 标题下面的一句说明。 */
  about: ReactNode;
  pictures: Pictures;
  data: ScenePictures;
  /** 舞台有没保存的修改：出图照保存好的画，先存了再出。 */
  isUnsaved: boolean;
  /** 大图里正在看的那一张。 */
  shown?: string | null;
  onShow?: (jobId: string) => void;
}) {
  const slot = slotOf(data, pictureKey);
  const [note, setNote] = useState('');
  const [count, setCount] = useState('1');
  /** 照着哪一张改。 */
  const [revising, setRevising] = useState<Picture | null>(null);
  if (!slot) return null;
  const { problem, candidates, chosen, changes } = slot;
  const own = data.jobs.filter((job) => isOf(pictureKey, job));
  const active = pictureActivity(own);
  const [latest] = own;
  const what = pictureKey.kind === 'plate' ? '空景' : '开场图';
  const isBlocked = pictures.busy || pictures.submission.blocked || data.budget.limitCents === null;
  return (
    <Panel title={title} aria-label={title}>
      <div className="stand-about muted">{about}</div>
      {changes.length > 0 && (
        <Notice tone="warning">
          <p>
            选的这一张之后，{changes.join('、')}
            ，可能对不上了。{data.problem ? '' : '再出一张，或者'}看过没有问题，就再选它一次。
          </p>
        </Notice>
      )}
      {candidates.length > 0 && (
        <ul className="stand-pictures">
          {candidates.toReversed().map((one) => (
            <Candidate
              key={one.jobId}
              picture={one}
              what={what}
              isChosen={one.jobId === chosen}
              isShown={one.jobId === shown}
              busy={pictures.busy}
              onShow={onShow && (() => onShow(one.jobId))}
              onChoose={(jobId) => void pictures.choose(pictureKey, jobId)}
              needsAgain={one.jobId === chosen && changes.length > 0}
              onRevise={data.problem ? null : () => setRevising(one)}
            />
          ))}
        </ul>
      )}
      {active && (
        <p role="status">
          <Badge tone={active.tone}>{active.text}</Badge>
        </p>
      )}
      {!active && latest?.status === 'failed' && (
        <Problem text={`上一次没有画成：${latest.problem}`} />
      )}
      {!data.problem && (
        <form
          className="stand-draw"
          onSubmit={(event) => {
            event.preventDefault();
            pictures.draw([pictureKey], { count: Number(count), note }, `${title} ${count} 张`);
          }}
        >
          <TextField
            label="另外要说的（可以不写）"
            value={note}
            onChange={setNote}
            maxLength={PICTURE_NOTE_MAX_LENGTH}
            placeholder={
              pictureKey.kind === 'plate' ? '例如：把长椅上的伞拿走' : '例如：手里的伞是收着的'
            }
          />
          <Select
            label="几张"
            value={count}
            options={Array.from({ length: PICTURES_AT_ONCE_MAX }, (_, index) => ({
              ...{ value: String(index + 1), label: `${index + 1} 张` },
            }))}
            onChange={setCount}
          />
          <Button
            type="submit"
            icon={ImagePlus}
            disabled={isBlocked || problem !== null || isUnsaved}
          >
            {candidates.length > 0 ? '再出' : '出'}
            {what}
          </Button>
          {(problem || isUnsaved) && (
            <p className="hint">{problem ?? '舞台有没保存的修改，先保存再出。'}</p>
          )}
        </form>
      )}
      <Revise
        key={revising?.jobId}
        picture={revising}
        what={what}
        busy={isBlocked}
        onClose={() => setRevising(null)}
        onSend={(text) => {
          pictures.draw(
            [pictureKey],
            { count: 1, note: text, reviseJobId: revising?.jobId ?? null },
            `${title}，在第 ${revising?.number} 张上改`,
          );
          setRevising(null);
        }}
      />
    </Panel>
  );
}

function Candidate({
  picture: { mediaId, number, changes, note, prompt },
  picture,
  what,
  isChosen,
  isShown,
  needsAgain,
  busy,
  onShow,
  onChoose,
  onRevise,
}: {
  picture: Picture;
  what: string;
  isChosen: boolean;
  isShown: boolean;
  /** 选了之后变过，再选一次就是看过了。 */
  needsAgain: boolean;
  busy: boolean;
  onShow: (() => void) | undefined;
  onChoose: (jobId: string | null) => void;
  /** 没有机器的不能改，为 null。 */
  onRevise: (() => void) | null;
}) {
  const name = `第 ${number} 张${what}`;
  const image = <Thumbnail id={mediaId} width={320} />;
  return (
    <li className={classes('stand-picture', isChosen && 'chosen', isShown && 'shown')}>
      {onShow ? (
        <button type="button" aria-label={`放大看${name}`} aria-pressed={isShown} onClick={onShow}>
          {image}
        </button>
      ) : (
        <a href={mediaUrl(mediaId)} target="_blank" rel="noreferrer" aria-label={`打开${name}`}>
          {image}
        </a>
      )}
      <p>
        第 {number} 张{' '}
        {isChosen && (
          <Badge tone="ok" icon={Check}>
            选中的
          </Badge>
        )}{' '}
        {changes.length > 0 && !isChosen && <Badge tone="warn">之后改过</Badge>}
      </p>
      {changes.length > 0 && !isChosen && <p className="muted">{changes.join('、')}</p>}
      {note && <p className="muted">{note}</p>}
      <div className="actions">
        {(!isChosen || needsAgain) && (
          <Button size="small" disabled={busy} onClick={() => onChoose(picture.jobId)}>
            {needsAgain ? '看过了，还用它' : '选它'}
          </Button>
        )}
        {isChosen && (
          <Button size="small" variant="quiet" disabled={busy} onClick={() => onChoose(null)}>
            不用了
          </Button>
        )}
        <Button
          size="small"
          variant="quiet"
          icon={PencilLine}
          disabled={busy || !onRevise}
          onClick={onRevise ?? undefined}
        >
          改一处
        </Button>
      </div>
      <details>
        <summary>发出去的提示词</summary>
        <pre className="prompt">{prompt}</pre>
      </details>
    </li>
  );
}

/** 照着一张只改一处。 */
function Revise({
  picture,
  what,
  busy,
  onClose,
  onSend,
}: {
  picture: Picture | null;
  what: string;
  busy: boolean;
  onClose: () => void;
  onSend: (note: string) => void;
}) {
  const [note, setNote] = useState('');
  return (
    <Modal open={picture !== null} onClose={onClose} title={`在第 ${picture?.number} 张上改一处`}>
      <form
        className="modal-body form"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onSend(note);
        }}
      >
        <p className="muted">别的地方照原来的，改好的是新的一张{what}，原来那张还在。</p>
        <TextField
          label="改哪里"
          value={note}
          onChange={setNote}
          required
          data-first-focus
          maxLength={PICTURE_NOTE_MAX_LENGTH}
          placeholder="例如：左边的人手再高一点"
        />
        <div className="actions">
          <Button type="submit" variant="primary" disabled={busy || note.trim() === ''}>
            出一张
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** 没有机器的时候，出过的照样能看、能选，没有出过的不用占地方。 */
export const isWorthShowing =
  ({ problem }: ScenePictures) =>
  ({ candidates }: Pick<PictureSlot, 'candidates'>) =>
    !problem || candidates.length > 0;

/** 两面空景，放在最下面：先有正面的，正反打才用得上反方向的。 */
export function PlatePanels({ pictures, data }: { pictures: Pictures; data: ScenePictures }) {
  return (
    <div className="stand-plates">
      {data.plates.filter(isWorthShowing(data)).map(({ side, current }) => (
        <PicturePanel
          key={side}
          pictureKey={{ kind: 'plate', side }}
          title={`${PLATE_SIDE_LABELS[side]}的空景`}
          about={
            side === 'front' ? (
              <>
                <p>
                  开场图的背景。
                  {current?.isLocation &&
                    '现在直接用地点的定稿图；里面有人、光线不对的，再另外出一张。'}
                </p>
                {current?.isLocation && <Thumbnail id={current.mediaId} width={320} />}
              </>
            ) : (
              <p>正反打时，朝另一头拍的镜头用它，照着正面的空景画。没有这种镜头不用出。</p>
            )
          }
          pictures={pictures}
          data={data}
          isUnsaved={false}
        />
      ))}
    </div>
  );
}
