import {
  type ApprovedReference,
  IMAGE_PURPOSE_LABELS,
  missingPurposes,
  REFERENCE_KIND_LABELS,
  type Reference,
  type ReferenceKind,
} from '@green-fruit/shared';
import { useCallback, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApprovalBadge } from '../ApprovalBadge.tsx';
import { ApiFailure, api } from '../api.ts';
import { ItemActions } from '../ItemActions.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { Picture, ReferenceImages } from '../ReferenceImages.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { SettingFields, type SettingForm } from '../SettingFields.tsx';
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

const toForm = ({ name, description }: Reference): SettingForm => ({ name, description });

/** 只提交改过的字段。 */
function toChanges(form: SettingForm, saved: Reference) {
  const next = { name: form.name.trim(), description: form.description.trim() };
  const changed = Object.entries(next).filter(
    ([field, value]) => value !== saved[field as keyof SettingForm],
  );
  return { changes: Object.fromEntries(changed) };
}

const describe = (reference: Reference) => [
  { label: '名称', value: reference.name },
  { label: '描述', value: reference.description },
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
  // 名称和描述以表单为准，其余内容以这里为准。
  const { latest, refresh, problem: refreshProblem } = useLatest(loaded, url);
  const [approving, setApproving] = useState(false);
  const editor = useVersionedForm<Reference, SettingForm>({
    loaded,
    toForm,
    toChanges,
    send: async (body) => {
      try {
        return await api<Reference>('PATCH', url, { body });
      } finally {
        void refresh();
      }
    },
  });
  const parent = latest.character
    ? { path: `/characters/${latest.character.id}`, name: latest.characterName }
    : { path: `/works/${latest.work.id}/settings`, name: `${latest.work.name}：角色和地点` };

  return (
    <div inert={approving}>
      <p>
        <Link to={parent.path}>← {parent.name}</Link>
      </p>
      <h1>
        {latest.characterName && `${latest.characterName} · `}
        {editor.saved.name}{' '}
        <ApprovalBadge status={latest.status} disabled={latest.disabledAt !== null} />
      </h1>
      {notice && (
        <p className="notice error" role="alert">
          {notice}
        </p>
      )}
      {refreshProblem && (
        <div className="notice error" role="alert">
          <p>没有读到最新内容，下面显示的可能不是最新的：{refreshProblem}</p>
          <button type="button" onClick={() => void refresh()}>
            重新读取
          </button>
        </div>
      )}

      <form
        className="card wide block"
        onSubmit={(event) => {
          event.preventDefault();
          void editor.save();
        }}
      >
        {latest.character && (
          <p>
            关键外貌：{latest.characterAppearance || <span className="muted">还没有填写</span>}{' '}
            <Link to={parent.path}>去角色页修改</Link>
          </p>
        )}
        <SettingFields kind={loaded.kind} form={editor.form} onChange={editor.edit} />
        <SaveSection editor={editor} describe={describe} />
      </form>

      <ReferenceImages reference={latest} url={url} onChanged={refresh} />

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
    </div>
  );
}

/** 每次操作后重新读取。只采用最后一次读取的结果，先发后到的不会盖掉新的。 */
function useLatest(loaded: Reference, url: string) {
  const [latest, setLatest] = useState(loaded);
  const [problem, setProblem] = useState('');
  const current = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    try {
      const reference = await api<Reference>('GET', url, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setLatest(reference);
      setProblem('');
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (!controller.signal.aborted) setProblem(error.message);
    }
  }, [url]);
  return { latest, refresh, problem };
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
    <section className="card wide block">
      <h2>定稿</h2>
      {status === 'none' && <p>还没有定稿，镜头还不能使用。</p>}
      {status === 'approved' && <p>当前内容就是第 {current?.number} 版定稿。</p>}
      {status === 'changed' && (
        <p className="notice warning">
          有改动，还没有重新定稿。镜头用的仍然是第 {current?.number} 版定稿。
        </p>
      )}
      {status !== 'approved' && (
        <>
          <p className="muted">
            定稿会把上面的文字和图片存成新的一版，之后不能修改。以后再改描述或换图，不影响已有的定稿。
          </p>
          {problem && (
            <p className="notice error" role="alert">
              {problem}
            </p>
          )}
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={obstacle !== '' || approving}
              onClick={() => void approve()}
            >
              确认定稿
            </button>
            {obstacle && <span className="muted">{obstacle}</span>}
          </div>
        </>
      )}
    </section>
  );
}

function ApprovedVersions({ versions }: { versions: ApprovedReference[] }) {
  if (versions.length === 0) return null;
  return (
    <section className="card wide block">
      <h2>定稿版本</h2>
      {versions.map((version, index) => (
        <details key={version.id} open={index === 0}>
          <summary>
            第 {version.number} 版{index === 0 && '（当前定稿）'}
            <span className="muted">
              {' '}
              {new Date(version.approvedAt).toLocaleString('zh-CN')}，{version.approvedBy} 确认
            </span>
          </summary>
          <dl>
            {version.characterName !== null && (
              <>
                <dt>角色</dt>
                <dd>{version.characterName}</dd>
                <dt>关键外貌</dt>
                <dd>{version.characterAppearance || '（空）'}</dd>
              </>
            )}
            <dt>名称</dt>
            <dd>{version.name}</dd>
            <dt>描述</dt>
            <dd>{version.description || '（空）'}</dd>
          </dl>
          <div className="images small">
            {version.images.map((image) => (
              <figure key={image.id}>
                <Picture image={image} />
                <figcaption>{IMAGE_PURPOSE_LABELS[image.purpose]}</figcaption>
              </figure>
            ))}
          </div>
        </details>
      ))}
    </section>
  );
}
