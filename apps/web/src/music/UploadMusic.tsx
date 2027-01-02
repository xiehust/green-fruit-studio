import { MUSIC_ACCEPT, MUSIC_LIMITS, MUSIC_NAME_MAX_LENGTH, type Music } from '@green-fruit/shared';
import { RotateCw, Upload } from 'lucide-react';
import { useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { Problem } from '../Problems.tsx';
import { Button } from '../ui/Button.tsx';
import { useLocked } from '../ui/locked.ts';
import { notify } from '../ui/Toast.tsx';

export const MUSIC_MAX_MB = MUSIC_LIMITS.maxBytes / 1024 / 1024;

/** 一次上传。重试时用同一个编号，不会多出一段。 */
interface Attempt {
  file: File;
  requestId: string;
}

/** 上传一段现成的音乐，成片页和“音乐”页用同一个。 */
export function UploadMusic({
  workId,
  done,
  onUploaded,
}: {
  workId: string;
  /** 传好之后说一声，接在名字后面，例如“已经上传”。 */
  done: string;
  onUploaded: (id: string) => Promise<void>;
}) {
  const isLocked = useLocked(false);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState<Attempt | null>(null);

  async function upload(attempt: Attempt) {
    const { file, requestId } = attempt;
    setUnconfirmed(null);
    if (file.size > MUSIC_LIMITS.maxBytes) {
      return setProblem(`文件太大，不能超过 ${MUSIC_MAX_MB} MB`);
    }
    setBusy(true);
    setProblem('');
    const title = file.name.replace(/\.[^.]+$/, '').trim() || '音乐';
    const query = new URLSearchParams({ requestId, name: title.slice(0, MUSIC_NAME_MAX_LENGTH) });
    try {
      const music = await api<Music>('POST', `/api/works/${workId}/musics?${query}`, {
        body: file,
      });
      await onUploaded(music.id);
      notify(`“${music.name}”${done}`);
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (error.uncertain) setUnconfirmed(attempt);
      setProblem(`${error.uncertain ? '不确定有没有上传成功' : '没有上传成功'}：${error.message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="actions">
      <label className="button small" aria-disabled={busy || isLocked || undefined}>
        <Upload size={14} aria-hidden />
        {busy ? '正在上传并检查…' : '上传音乐'}
        <input
          type="file"
          className="visually-hidden"
          aria-label="上传音乐"
          accept={MUSIC_ACCEPT}
          disabled={isLocked}
          onClick={(event) => {
            if (busy) event.preventDefault();
          }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            // 清空后，再选同一个文件也会触发。
            event.target.value = '';
            if (file && !busy) void upload({ file, requestId: crypto.randomUUID() });
          }}
        />
      </label>
      {unconfirmed && !busy && (
        <Button size="small" icon={RotateCw} onClick={() => void upload(unconfirmed)}>
          再试一次
        </Button>
      )}
      {problem && (
        <div className="full-row">
          <Problem text={problem} />
        </div>
      )}
    </div>
  );
}
