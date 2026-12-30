import { isSameWorkName, WORK_NAME_MAX_LENGTH, type WorkContents } from '@green-fruit/shared';
import { Trash2 } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiFailure, api } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import { describeBoth, formatBytes } from '../money.ts';
import { Problem } from '../Problems.tsx';
import { Button } from '../ui/Button.tsx';
import { TextField } from '../ui/Field.tsx';
import { Modal } from '../ui/Modal.tsx';
import { Notice } from '../ui/Notice.tsx';
import { notify } from '../ui/Toast.tsx';
import { useAction } from '../useAction.ts';
import { changesInWork, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';

/** 删除一部归档了的作品。先写清会删掉什么，把名称打对了才能点。 */
export function DeleteDialog({
  work,
  onClose,
  onDeleted,
}: {
  /** 要删哪一部。null 是没有打开。 */
  work: { id: string; name: string } | null;
  onClose: () => void;
  onDeleted: () => unknown;
}) {
  return (
    <Modal open={work !== null} onClose={onClose} title={work ? `删除“${work.name}”` : ''}>
      {work && <Loader key={work.id} id={work.id} onClose={onClose} onDeleted={onDeleted} />}
    </Modal>
  );
}

interface Handlers {
  onClose: () => void;
  onDeleted: () => unknown;
}

function Loader({ id, ...handlers }: Handlers & { id: string }) {
  const url = `/api/works/${id}/contents`;
  const { state, reload } = useLoad<WorkContents>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Confirm loaded={loaded} url={url} {...handlers} />}
    </LoadedView>
  );
}

/** 会删掉什么。没有的不写。 */
function describeContents(contents: WorkContents): string {
  const { episodes, shots, characters, locations, videos, files, bytes } = contents;
  const parts = [
    episodes > 0 && `${episodes} 集`,
    shots > 0 && `${shots} 个镜头`,
    characters > 0 && `${characters} 个角色`,
    locations > 0 && `${locations} 个地点`,
    videos > 0 && `${videos} 个视频`,
    files > 0 && `图片、视频和声音一共 ${files} 个文件，${formatBytes(bytes)}`,
  ].filter((part) => part !== false);
  return parts.length > 0 ? parts.join('，') : '里面还没有内容';
}

function Confirm({
  loaded,
  url,
  onClose,
  onDeleted,
}: Handlers & { loaded: WorkContents; url: string }) {
  const { latest, read } = useLatest(loaded, url);
  useKeepFresh(read, changesInWork(loaded.id, 'works', 'jobs', 'exports'), { loaded });
  const [name, setName] = useState('');
  const { run, busy, problem } = useAction();
  const { id, blocked, unsent, spending } = latest;
  const isBlocked = blocked.length > 0;
  const isSame = isSameWorkName(name, latest.name);
  // 内容读到之后才有这个框，对话框打开时还没有。
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);

  async function remove(event: FormEvent) {
    event.preventDefault();
    await run('删除', async () => {
      try {
        await api('POST', `/api/works/${id}/deletion`, { body: { name } });
      } catch (error) {
        // 钱没有结清之类的，马上换成最新的说明。
        if (error instanceof ApiFailure && !error.uncertain) void read();
        throw error;
      }
      onClose();
      notify(`已删除“${latest.name}”`);
      await onDeleted();
    });
  }

  return (
    <form className="delete-work" onSubmit={(event) => void remove(event)}>
      <p>{describeContents(latest)}，会全部删掉。</p>
      <ul>
        <li>
          <strong>删了找不回来。</strong>以前做的备份里还有它，恢复那份备份就又会出现。
        </li>
        <li>花过的钱照样算在每个月的花费里：{describeBoth(spending)}。</li>
        {unsent > 0 && <li>还没有交出去的 {unsent} 个生成不再做，没有花钱。</li>}
      </ul>
      {isBlocked ? (
        <Notice tone="warning" label="现在不能删">
          <p>现在还不能删：</p>
          <ul>
            {blocked.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p>
            <Link to={`/works/${id}/jobs`} onClick={onClose}>
              去生成记录
            </Link>
          </p>
        </Notice>
      ) : (
        <TextField
          label={`确定要删，请把作品的名称“${latest.name}”打一遍`}
          value={name}
          onChange={setName}
          maxLength={WORK_NAME_MAX_LENGTH}
          autoComplete="off"
          hint={
            name.trim() && !isSame ? '和作品的名称还不一样，标点和全角半角也要一样。' : undefined
          }
          ref={field}
        />
      )}
      <Problem text={problem} />
      <div className="dialog-actions">
        <Button onClick={onClose}>不删了</Button>
        {!isBlocked && (
          <Button type="submit" variant="danger" icon={Trash2} disabled={busy || !isSame}>
            永久删除
          </Button>
        )}
      </div>
    </form>
  );
}
