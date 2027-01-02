import {
  DEFAULT_MUSIC,
  DEFAULT_SONG,
  type FinalSettings,
  isSong,
  MUSIC_FORMATS,
  MUSIC_LIMITS,
  type TimedMusic,
} from '@green-fruit/shared';
import { Sparkles, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { ApiFailure, api } from '../api.ts';
import { musicPath } from '../links.ts';
import { MUSIC_MAX_MB, UploadMusic } from '../music/UploadMusic.tsx';
import { Problem } from '../Problems.tsx';
import { clock } from '../preview/words.ts';
import { ButtonLink, IconButton } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { Segmented, Switch } from '../ui/Field.tsx';
import { useLocked } from '../ui/locked.ts';
import { SecondsField } from '../ui/SecondsField.tsx';
import { Slider } from '../ui/Slider.tsx';

/** 拖起点时每次动这么多。 */
const FROM_STEP_MS = 100;

type Chosen = FinalSettings['music'];
type Role = 'background' | 'song';

/** 背景音乐，或者这一集的歌：上传、挑一段，选从哪里开始、多大声。 */
export function MusicPanel({
  workId,
  isMv,
  musics,
  music,
  durationMs,
  onChange,
  refresh,
}: {
  workId: string;
  /** MV 的歌在“歌”那一步换，从头放到尾，这里只管多响、渐不渐弱。 */
  isMv: boolean;
  musics: readonly TimedMusic[];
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
  const isMain = isSong(music);
  /** 换成另一种用法时，音量和渐弱从那一种平常的样子开始，从哪里放起不变。 */
  const setRole = (role: Role) => {
    if (!music || (role === 'song') === isMain) return;
    const { musicId, fromMs, atMs } = music;
    const usual = role === 'song' ? DEFAULT_SONG : DEFAULT_MUSIC;
    onChange({ ...usual, musicId, fromMs, ...(atMs ? { atMs } : {}) });
  };
  const startMs = music?.atMs ?? 0;

  async function remove({ id, name: title }: TimedMusic) {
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
      {isMv && (
        <div className="inspector-section">
          <h2>{chosen?.name}</h2>
          <p className="muted">
            整支照着这首歌，从头放到尾，字幕照歌里对好的时间出。要换歌，去
            <Link to={musicPath(workId)}>“歌”那一步</Link>，切点会跟着挪。
          </p>
        </div>
      )}
      {!isMv && (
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
                  <span className="muted">
                    {one.phrases && '对过歌词 · '}
                    {clock(one.durationMs)}
                  </span>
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
          <ButtonLink to={musicPath(workId)} size="small" icon={Sparkles}>
            做一首歌，或者配乐
          </ButtonLink>
          <UploadMusic
            workId={workId}
            done="已经上传，放进了成片，还没有保存"
            onUploaded={async (id) => {
              await refresh();
              choose(id);
            }}
          />
          {problem && <Problem text={problem} />}
          <p className="hint">
            {MUSIC_FORMATS}，最长 {MUSIC_LIMITS.maxMs / 60_000} 分钟，不超过 {MUSIC_MAX_MB} MB。
            <strong className="plain">只能用你有权使用的音乐。</strong>
          </p>
        </div>
      )}
      {music && chosen && (
        <div className="inspector-section">
          {!isMv && (
            <>
              <Segmented<Role>
                label="当什么用"
                value={isMain ? 'song' : 'background'}
                options={[
                  { value: 'background', label: '背景音乐' },
                  { value: 'song', label: '这一集的歌' },
                ]}
                onChange={setRole}
                hint={
                  isMain
                    ? '歌是主声：不因为有人说话变小，镜头自己的声音和环境声平常都不放。要放哪个镜头的，在“镜头”里单独打开。'
                    : '垫在台词下面。做 MV，或者这一集跟着一首歌走时，选“这一集的歌”。'
                }
              />
              <div className="final-range">
                <span>从{isMain ? '歌' : '音乐'}的哪里开始</span>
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
                  {startMs + chosen.durationMs - music.fromMs < durationMs
                    ? `放到 ${clock(startMs + chosen.durationMs - music.fromMs)} 就没有了，不会重复`
                    : '一直放到结尾'}
                </span>
              </div>
              <SecondsField
                label="成片放到第几秒才开始"
                value={startMs}
                max={Math.max(0, durationMs - 1000)}
                onChange={(next) => {
                  const { atMs: _, ...rest } = music;
                  onChange(next > 0 ? { ...rest, atMs: next } : rest);
                }}
              />
            </>
          )}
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
          {!isMain && (
            <Switch checked={music.ducks} onChange={(ducks) => onChange({ ...music, ducks })}>
              有人说话时自动变小
            </Switch>
          )}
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
