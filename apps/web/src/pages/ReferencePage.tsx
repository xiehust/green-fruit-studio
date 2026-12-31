import {
  type ApprovedReference,
  IMAGE_PURPOSE_LABELS,
  LOCATION_SOUND_MAX_LENGTH,
  missingPurposes,
  REFERENCE_KIND_LABELS,
  type Reference,
  type ReferenceKind,
} from '@green-fruit/shared';
import { BadgeCheck, Lock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApprovalBadge } from '../ApprovalBadge.tsx';
import { ApiFailure, api } from '../api.ts';
import { ItemActions } from '../ItemActions.tsx';
import { ImagePanel } from '../images/ImagePanel.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { Problem } from '../Problems.tsx';
import { Picture, ReferenceImages } from '../ReferenceImages.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { SettingFields, type SettingForm } from '../SettingFields.tsx';
import { Workspace } from '../shell/Page.tsx';
import { useEnterWork } from '../shell/place.tsx';
import { Button } from '../ui/Button.tsx';
import { TextArea } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { changesInWork, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { useVersionedForm } from '../useVersionedForm.ts';

const PATHS: Record<ReferenceKind, string> = { look: 'looks', location: 'locations' };

/** 一个造型或地点：改描述、传参考图、定稿、看历史定稿。 */
export function ReferencePage({ kind }: { kind: ReferenceKind }) {
  const { id = '' } = useParams();
  const url = `/api/${PATHS[kind]}/${encodeURIComponent(id)}`;
  const { state, reload } = useLoad<Reference>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(reference) => <LatestReference key={reference.id} loaded={reference} url={url} />}
    </LoadedView>
  );
}

/** 定稿时发现内容已被别人改过，就换成最新内容，从头显示。 */
function LatestReference({ loaded, url }: { loaded: Reference; url: string }) {
  const [shown, setShown] = useState({ reference: loaded, notice: '', round: 0 });
  return (
    <ReferenceEditor
      key={shown.round}
      loaded={shown.reference}
      url={url}
      notice={shown.notice}
      onOutdated={(reference, notice) => setShown({ reference, notice, round: shown.round + 1 })}
    />
  );
}

/** 地点另外有一项：听得到什么。造型的是空的，也不显示。 */
interface ReferenceForm extends SettingForm {
  sound: string;
}
const toForm = ({ name, description, sound }: Reference): ReferenceForm => ({
  ...{ name, description, sound },
});

/** 只提交改过的字段。 */
function toChanges(form: ReferenceForm, saved: Reference) {
  const next = {
    name: form.name.trim(),
    description: form.description.trim(),
    sound: form.sound.trim(),
  };
  const changed = Object.entries(next).filter(
    ([field, value]) => value !== saved[field as keyof ReferenceForm],
  );
  return { changes: Object.fromEntries(changed) };
}

const describe = (reference: Reference) => [
  { label: '名称', value: reference.name },
  { label: '描述', value: reference.description },
  ...(reference.kind === 'location'
    ? [{ label: '听得到什么', value: reference.sound || '（空）' }]
    : []),
];

function ReferenceEditor({
  loaded,
  url,
  notice,
  onOutdated,
}: {
  loaded: Reference;
  url: string;
  notice: string;
  onOutdated: (latest: Reference, notice: string) => void;
}) {
  const label = REFERENCE_KIND_LABELS[loaded.kind];
  useEnterWork(loaded.work.id);
  // 名称和描述以表单为准，其余内容以这里为准。
  const { latest, read, refresh, problem: refreshProblem } = useLatest(loaded, url);
  useKeepFresh(read, changesInWork(loaded.work.id, 'settings'), { loaded });
  const [approving, setApproving] = useState(false);
  /** 在这一页保存过几次。 */
  const [saves, setSaves] = useState(0);
  const editor = useVersionedForm<Reference, ReferenceForm>({
    loaded,
    toForm,
    toChanges,
    send: async (body) => {
      try {
        const saved = await api<Reference>('PATCH', url, { body });
        setSaves((times) => times + 1);
        return saved;
      } finally {
        void refresh();
      }
    },
  });
  // 在别处改过、这里没有写到一半的，直接换成最新的。
  useEffect(() => editor.adopt(latest));
  const parent = latest.character
    ? { path: `/characters/${latest.character.id}`, name: latest.characterName }
    : { path: `/works/${latest.work.id}/settings`, name: `${latest.work.name}：角色和地点` };

  const name = [latest.characterName, editor.saved.name].filter(Boolean).join(' · ');

  return (
    <Workspace
      title={name}
      inert={approving}
      inspectorLabel={`${label}资料`}
      inspector={
        <>
          <form
            className="inspector-section"
            onSubmit={(event) => {
              event.preventDefault();
              void editor.save();
            }}
          >
            <h2>固定资料</h2>
            {latest.character && (
              <div className="inherited">
                <p>
                  关键外貌：
                  {latest.characterAppearance || <span className="muted">还没有填写</span>}
                </p>
                <Link to={parent.path}>去角色页修改</Link>
              </div>
            )}
            <SettingFields
              kind={loaded.kind}
              form={editor.form}
              onChange={(form) => editor.edit({ ...editor.form, ...form })}
            />
            {loaded.kind === 'location' && (
              <TextArea
                label="听得到什么（英文）"
                hint="没有人的时候这里有什么声音，做环境声时用，见成片页的“现场声”。只能写英文，中文会被念出来。不影响定稿。"
                value={editor.form.sound}
                onChange={(sound) => editor.edit({ ...editor.form, sound })}
                maxLength={LOCATION_SOUND_MAX_LENGTH}
                placeholder="strong cold mountain wind, dry grass hissing, a few pebbles rolling"
              />
            )}
            <SaveSection editor={editor} describe={describe} />
          </form>
          <ApprovedVersions versions={latest.approved} />
          <ItemActions
            label={label}
            name={editor.saved.name}
            url={url}
            disabled={latest.disabledAt !== null}
            hasApproved={latest.approved.length > 0}
            parentPath={parent.path}
            onChanged={() => void refresh()}
          />
        </>
      }
      footer={
        <Approval
          reference={latest}
          url={url}
          seenVersion={editor.saved.version}
          unsaved={editor.changed || editor.saving || editor.conflict !== null}
          approving={approving}
          setApproving={setApproving}
          onApproved={refresh}
          onOutdated={onOutdated}
        />
      }
    >
      <div className="back">
        <Link to={parent.path}>← {parent.name}</Link>
      </div>
      <header className="page-header">
        <h1>
          {name}
          <ApprovalBadge status={latest.status} disabled={latest.disabledAt !== null} />
        </h1>
      </header>
      {notice && (
        <Notice tone="error">
          <p>{notice}</p>
        </Notice>
      )}
      <RefreshProblem problem={refreshProblem} refresh={refresh} />
      {latest.status === 'changed' && (
        <Notice tone="warning">
          <p>
            有改动，还没有重新定稿。镜头仍用原来的定稿（第 {latest.approved[0]?.number}{' '}
            版），重新定稿后，用到它的镜头才会提示可能过期。
          </p>
        </Notice>
      )}
      <ImagePanel
        reference={latest}
        url={url}
        unsaved={editor.changed || editor.saving || editor.conflict !== null}
        saves={saves}
        onChanged={refresh}
      >
        <ReferenceImages reference={latest} url={url} onChanged={refresh} />
      </ImagePanel>
    </Workspace>
  );
}

function Approval({
  reference,
  url,
  seenVersion,
  unsaved,
  approving,
  setApproving,
  onApproved,
  onOutdated,
}: {
  reference: Reference;
  url: string;
  /** 表单里显示的名称和描述的版本。 */
  seenVersion: number;
  unsaved: boolean;
  approving: boolean;
  setApproving: (approving: boolean) => void;
  onApproved: () => Promise<void>;
  onOutdated: (latest: Reference, notice: string) => void;
}) {
  const [problem, setProblem] = useState('');
  const { status, images, character } = reference;
  const current = reference.approved[0];
  const missing = missingPurposes(reference.kind, images);
  const obstacle = findObstacle();

  function findObstacle(): string {
    if (reference.disabledAt) return '已停用，恢复使用后才能定稿。';
    if (character?.disabledAt) return '所属的角色已停用，恢复使用后才能定稿。';
    if (missing.length > 0) {
      return `还缺${missing.map((purpose) => IMAGE_PURPOSE_LABELS[purpose]).join('、')}图，不能定稿。`;
    }
    if (unsaved) return '有未保存的修改，保存后才能定稿。';
    return '';
  }

  async function approve() {
    setApproving(true);
    setProblem('');
    try {
      await api('POST', `${url}/approvals`, {
        body: {
          version: seenVersion,
          ...(character ? { characterVersion: character.version } : {}),
          imageIds: images.map((image) => image.id),
        },
      });
      await onApproved();
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (error.code === 'version_conflict') {
        return onOutdated(error.latest as Reference, error.message);
      }
      setProblem(
        error.uncertain
          ? `不确定有没有定稿成功，请再点一次，不会重复定稿：${error.message}`
          : `没有定稿：${error.message}`,
      );
    } finally {
      setApproving(false);
    }
  }

  return (
    <section className="action-bar" aria-label="定稿">
      <span className={`action-icon ${status}`}>
        <BadgeCheck size={20} aria-hidden />
      </span>
      <div className="action-text">
        {status === 'none' && (
          <p>
            <strong>还没有定稿，镜头还不能使用。</strong>
          </p>
        )}
        {status === 'approved' && (
          <p>
            <strong>当前内容就是第 {current?.number} 版定稿。</strong>
          </p>
        )}
        {status === 'changed' && (
          <p>
            <strong>有改动，还没有重新定稿。镜头用的仍然是第 {current?.number} 版定稿。</strong>
          </p>
        )}
        <p className="muted">
          {status === 'approved'
            ? '以后再改描述或换图，要重新定稿才会用到镜头里。'
            : '定稿会把现在的文字和图片存成新的一版，之后不能修改。以后再改描述或换图，不影响已有的定稿。'}
        </p>
        <Problem text={problem} />
      </div>
      {status !== 'approved' && (
        <>
          {obstacle && <span className="obstacle">{obstacle}</span>}
          <Button
            variant="primary"
            size="large"
            icon={Lock}
            disabled={obstacle !== '' || approving}
            onClick={() => void approve()}
          >
            确认定稿
          </Button>
        </>
      )}
    </section>
  );
}

function ApprovedVersions({ versions }: { versions: ApprovedReference[] }) {
  if (versions.length === 0) return null;
  return (
    <section className="inspector-section">
      <h2>定稿版本</h2>
      {versions.map((version, index) => (
        <details key={version.id} open={index === 0}>
          <summary>
            第 {version.number} 版{index === 0 && '（当前定稿）'}
            <span className="muted version-note">
              {new Date(version.approvedAt).toLocaleString('zh-CN')}，{version.approvedBy} 确认
            </span>
          </summary>
          <dl className="pairs">
            {version.characterName !== null && (
              <>
                <div>
                  <dt>角色</dt>
                  <dd>{version.characterName}</dd>
                </div>
                <div>
                  <dt>关键外貌</dt>
                  <dd>{version.characterAppearance || '（空）'}</dd>
                </div>
              </>
            )}
            <div>
              <dt>名称</dt>
              <dd>{version.name}</dd>
            </div>
            <div>
              <dt>描述</dt>
              <dd>{version.description || '（空）'}</dd>
            </div>
          </dl>
          <div className="version-images">
            {version.images.map((image) => (
              <figure key={image.id}>
                <Picture image={image} />
                <figcaption className="muted">{IMAGE_PURPOSE_LABELS[image.purpose]}</figcaption>
              </figure>
            ))}
          </div>
        </details>
      ))}
    </section>
  );
}
