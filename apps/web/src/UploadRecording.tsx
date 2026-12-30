import {
  type LineSpeech,
  RECORDING_ACCEPT,
  RECORDING_FORMATS,
  RECORDING_LIMITS,
} from '@green-fruit/shared';
import { RotateCw, Upload } from 'lucide-react';
import { useState } from 'react';
import { ApiFailure, api } from './api.ts';
import { Problem } from './Problems.tsx';
import { Button } from './ui/Button.tsx';
import { useLocked } from './ui/locked.ts';
import { notify } from './ui/Toast.tsx';

const MAX_MB = RECORDING_LIMITS.maxBytes / 1024 / 1024;

/** 能上传什么、能用谁的声音。放在配音面板的开头，只写一次。 */
export function RecordingRules() {
  return (
    <p className="muted">
      也可以给每一句上传自己的录音：{RECORDING_FORMATS}，最长 {RECORDING_LIMITS.maxMs / 1000}{' '}
      秒，不花钱。
      <strong className="plain">只能用你自己的声音，或者本人同意你使用的声音。</strong>
    </p>
  );
}

/** 一次上传。重试时用同一个编号，不会多出一个候选。 */
interface Attempt {
  file: File;
  requestId: string;
  fingerprint: string;
}

/** 给一句台词上传录音。传好之后是一个新的配音候选。放在 .actions 里，和别的按钮一排。 */
export function UploadRecording({
  speech: { lineId, fingerprint, selection },
  text,
  disabled,
  onChanged,
}: {
  speech: LineSpeech;
  text: string;
  /** 有没保存的改动时不能传，录的可能不是保存的那句。 */
  disabled: boolean;
  onChanged: () => Promise<void>;
}) {
  const isLocked = useLocked(false);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState<Attempt | null>(null);

  async function upload(attempt: Attempt) {
    setUnconfirmed(null);
    if (attempt.file.size > RECORDING_LIMITS.maxBytes) {
      return setProblem(`文件太大，不能超过 ${MAX_MB} MB`);
    }
    setBusy(true);
    setProblem('');
    const { file, ...query } = attempt;
    try {
      await api('POST', `/api/lines/${lineId}/recordings?${new URLSearchParams({ ...query })}`, {
        body: file,
      });
      notify(selection ? '录音已上传。要用它，请选用这个新的候选' : '录音已上传，已经用上');
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (error.uncertain) setUnconfirmed(attempt);
      setProblem(`${error.uncertain ? '不确定有没有上传成功' : '没有上传成功'}：${error.message}`);
    } finally {
      await onChanged();
      setBusy(false);
    }
  }

  return (
    <>
      {/* 上传途中也留着，只换文字。拿掉的话，用键盘的人会丢掉焦点，要从页面开头走回来。 */}
      <label className="button small" aria-disabled={disabled || isLocked || busy || undefined}>
        <Upload size={14} aria-hidden />
        {busy ? '正在上传并检查录音…' : '上传录音'}
        <input
          type="file"
          className="visually-hidden"
          aria-label={`给“${text}”上传录音`}
          accept={RECORDING_ACCEPT}
          disabled={disabled || isLocked}
          onClick={(event) => {
            if (busy) event.preventDefault();
          }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            // 清空后，再选同一个文件也会触发。
            event.target.value = '';
            if (file && !busy) void upload({ file, requestId: crypto.randomUUID(), fingerprint });
          }}
        />
      </label>
      {busy && (
        <span className="visually-hidden" role="status">
          正在上传并检查录音
        </span>
      )}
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
    </>
  );
}
