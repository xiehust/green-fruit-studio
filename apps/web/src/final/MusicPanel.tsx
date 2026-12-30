import {
  DEFAULT_MUSIC,
  type FinalSettings,
  MUSIC_LIMITS,
  MUSIC_NAME_MAX_LENGTH,
  type Music,
  RECORDING_ACCEPT,
  RECORDING_FORMATS,
} from '@green-fruit/shared';
import { RotateCw, Trash2, Upload } from 'lucide-react';
import { useId, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { Problem } from '../Problems.tsx';
import { clock } from '../preview/words.ts';
import { Button, IconButton } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { Switch } from '../ui/Field.tsx';
import { useLocked } from '../ui/locked.ts';
import { Slider } from '../ui/Slider.tsx';
import { notify } from '../ui/Toast.tsx';

const MAX_MB = MUSIC_LIMITS.maxBytes / 1024 / 1024;
/** 拖起点时每次动这么多。 */
const FROM_STEP_MS = 100;

type Chosen = FinalSettings['music'];

/** 背景音乐：上传、挑一段，选从哪里开始、多大声。 */
export function MusicPanel({
  workId,
  musics,
  music,
  durationMs,
  onChange,
  refresh,
}: {
  workId: string;
  musics: readonly Music[];
  music: Chosen;
  /** 成片有多长。 */
  durationMs: number;
  onChange: (music: Chosen) => void;
  refresh: () => Promise<void>;
}) {
  const isLocked = useLocked(false);
  const name = useId();
  const confirm = useConfirm();
  const [problem, setProblem] = useState('');
  const chosen = musics.find(({ id }) => id === music?.musicId);
  const choose = (musicId: string) => onChange({ ...DEFAULT_MUSIC, ...music, musicId, fromMs: 0 });

  async function remove({ id, name: title }: Music) {
    const isSure = await confirm({
      title: `删掉“${title}”？`,
      body: '这部作品的别的集也不能再用它，要用得重新上传。',
      confirm: '删掉',
      danger: true,
    });
    if (!isSure) return;
    setProblem('');
    try {
      await api('DELETE', `/api/musics/${id}`);
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setProblem(`没有删掉：${error.message}`);
    } finally {
      await refresh();
    }
  }

  return (
    <>
      <div className="inspector-section">
        <fieldset className="final-musics" disabled={isLocked}>
          <legend className="visually-hidden">用哪一段音乐</legend>
          <label className="final-music">
            <input
              type="radio"
              name={name}
              checked={music === null}
              onChange={() => onChange(null)}
            />
            <span>不放音乐</span>
          </label>
          {musics.map((one) => (
            <div key={one.id} className="final-music">
              <label>
                <input
                  type="radio"
                  name={name}
                  checked={one.id === music?.musicId}
                  onChange={() => choose(one.id)}
                />
                <span className="cut" title={one.name}>
                  {one.name}
                </span>
                <span className="muted">{clock(one.durationMs)}</span>
              </label>
              {one.id !== music?.musicId && (
                <IconButton
                  icon={Trash2}
                  label={`删掉“${one.name}”`}
                  size="small"
                  onClick={() => void remove(one)}
                />
              )}
            </div>
          ))}
        </fieldset>
        <UploadMusic
          workId={workId}
          onUploaded={async (id) => {
            await refresh();
            choose(id);
          }}
        />
        {problem && <Problem text={problem} />}
        <p className="hint">
          {RECORDING_FORMATS}，最长 {MUSIC_LIMITS.maxMs / 60_000} 分钟，不超过 {MAX_MB} MB。
          <strong className="plain">只能用你有权使用的音乐。</strong>
        </p>
      </div>
      {music && chosen && (
        <div className="inspector-section">
          <div className="final-range">
            <span>从哪里开始</span>
            <b>{clock(music.fromMs)}</b>
            <Slider
              label="从音乐的哪里开始"
              value={music.fromMs}
              max={Math.max(FROM_STEP_MS, chosen.durationMs - 1000)}
              step={FROM_STEP_MS}
              format={clock}
              onChange={(fromMs) => onChange({ ...music, fromMs })}
            />
            <span className="hint">
              {chosen.durationMs - music.fromMs < durationMs
                ? `放到 ${clock(chosen.durationMs - music.fromMs)} 就没有了，不会重复`
                : '一直放到结尾'}
            </span>
          </div>
          <div className="final-range">
            <span>音量</span>
            <b>{music.volume}%</b>
            <Slider
              label="音乐的音量"
              value={music.volume}
              max={100}
              step={5}
              format={(value) => `${value}%`}
              onChange={(volume) => onChange({ ...music, volume })}
            />
          </div>
          <Switch checked={music.ducks} onChange={(ducks) => onChange({ ...music, ducks })}>
            有人说话时自动变小
          </Switch>
          <Switch
            checked={music.fadesOut}
            onChange={(fadesOut) => onChange({ ...music, fadesOut })}
          >
            结尾渐弱
          </Switch>
        </div>
      )}
    </>
  );
}

/** 一次上传。重试时用同一个编号，不会多出一段。 */
interface Attempt {
  file: File;
  requestId: string;
}

function UploadMusic({
  workId,
  onUploaded,
}: {
  workId: string;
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
      return setProblem(`文件太大，不能超过 ${MAX_MB} MB`);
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
      notify(`“${music.name}”已经上传，放进了成片，还没有保存`);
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
          accept={RECORDING_ACCEPT}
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
