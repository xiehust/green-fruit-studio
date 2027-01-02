import {
  isSameLyrics,
  LYRICS_MAX_LENGTH,
  lyricsProblem,
  MUSIC_COUNT,
  MUSIC_MAKES_LABELS,
  MUSIC_NAME_MAX_LENGTH,
  type MusicMakes,
  type MusicModelOption,
  type MusicPiece,
  type MusicRequest,
  SCORE_SECONDS,
  SONG_SECTIONS,
  STYLE_MAX_LENGTH,
} from '@green-fruit/shared';
import { MicVocal, Music, Settings2, Sparkles } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useLocation } from 'react-router';
import { AgentCanWriteSong } from '../agent/AgentSetup.tsx';
import { MachineStatus } from '../generate/MachineStatus.tsx';
import { modelSettingsPath } from '../links.ts';
import { formatPrice } from '../money.ts';
import { Problem } from '../Problems.tsx';
import { useSession } from '../session.tsx';
import { UnconfirmedNotice } from '../UnconfirmedNotice.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { Segmented, TextArea, TextField } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Panel } from '../ui/Panel.tsx';
import { useUnsaved } from '../unsaved.tsx';
import { useSubmission } from '../useSubmission.ts';

/** 请求编号由 useSubmission 加上。 */
type Without<Request> = Request extends unknown ? Omit<Request, 'requestId'> : never;

interface Draft {
  name: string;
  lyrics: string;
  style: string;
  seconds: string;
  count: string;
}
const COUNTS = ['1', '2', '4', '6'].filter((count) => Number(count) <= MUSIC_COUNT.max);
const EXAMPLE = {
  song: 'Mandarin pop ballad, young female vocal, clear diction, solo piano intro, warm strings in the chorus, 74 BPM',
  score: 'tense low strings, slow pulse, no melody, lots of space, 70 BPM',
};
/** 自己的机器怎样开，写在 deploy 里各自的说明里。 */
const HOW_TO_START: Record<MusicMakes, string> = { song: 'deploy/yue2', score: 'deploy/music' };

/** 接着上一次的写：多半是改几个字再出几首。 */
const draftFrom = (makes: MusicMakes, last: MusicPiece | undefined): Draft => ({
  name: last?.name ?? '',
  lyrics: last?.lyrics ?? '',
  style: last?.style ?? '',
  seconds: String(
    (makes === 'score' && last?.job.result && Math.round(last.job.result.durationMs / 1000)) ||
      SCORE_SECONDS.usual,
  ),
  count: String(MUSIC_COUNT.usual),
});
const isSameDraft = (one: Draft, other: Draft) =>
  one.name === other.name &&
  one.style.trim() === other.style.trim() &&
  one.lyrics.trim() === other.lyrics.trim();

/** 出歌，或者出配乐：写什么样的，几首，一个按钮。两边写到一半的都留着。 */
export function MakeMusic({
  url,
  models,
  pieces,
  read,
}: {
  url: string;
  models: readonly MusicModelOption[];
  pieces: readonly MusicPiece[];
  read: () => Promise<boolean>;
}) {
  const [makes, setMakes] = useState<MusicMakes>('song');
  return (
    <Panel className="make-music" title="做一首" aria-label="做一首">
      <Segmented
        label="做什么"
        hideLabel
        value={makes}
        options={[
          { value: 'song', label: '歌，有人唱', icon: MicVocal },
          { value: 'score', label: '配乐，没有人声', icon: Music },
        ]}
        onChange={setMakes}
      />
      {(['song', 'score'] as const).map((one) => (
        <div key={one} hidden={one !== makes}>
          <MakeForm
            makes={one}
            isShown={one === makes}
            model={models.find((model) => model.makes === one)}
            pieces={pieces.filter((piece) => piece.makes === one)}
            {...{ url, read }}
          />
        </div>
      ))}
    </Panel>
  );
}

function MakeForm({
  makes,
  isShown,
  url,
  model,
  pieces,
  read,
}: {
  makes: MusicMakes;
  isShown: boolean;
  url: string;
  model: MusicModelOption | undefined;
  /** 这一种的，新的在前。 */
  pieces: readonly MusicPiece[];
  read: () => Promise<boolean>;
}) {
  const { pathname } = useLocation();
  const { user } = useSession();
  const [saved, setSaved] = useState(() => draftFrom(makes, pieces[0]));
  const [form, setForm] = useState(saved);
  const [problem, setProblem] = useState('');
  const change = (changes: Partial<Draft>) => {
    setProblem('');
    setForm((now) => ({ ...now, ...changes }));
  };
  useUnsaved(!isSameDraft(form, saved));
  const jobs = pieces.map(({ job }) => job);
  const submission = useSubmission(`${url}/pieces`, jobs, read, () => setSaved(form));
  const what = MUSIC_MAKES_LABELS[makes];
  const unit = makes === 'song' ? '首' : '段';

  function check(): string | null {
    if (!form.name.trim()) return '还没有写名字';
    if (makes === 'song') {
      const wrong = lyricsProblem(form.lyrics);
      if (wrong) return wrong;
    }
    if (!form.style.trim()) return makes === 'song' ? '还没有写风格' : '还没有写要什么样的';
    const seconds = Number(form.seconds);
    const isInRange = seconds >= SCORE_SECONDS.min && seconds <= SCORE_SECONDS.max;
    return makes === 'song' || (Number.isInteger(seconds) && isInRange)
      ? null
      : `秒数要是 ${SCORE_SECONDS.min} 到 ${SCORE_SECONDS.max} 的整数`;
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    const wrong = check();
    setProblem(wrong ?? '');
    if (wrong || !model) return;
    submission.settle();
    const common = { name: form.name.trim(), model: model.id, cents: model.cents };
    const body: Without<MusicRequest> =
      makes === 'song'
        ? { ...common, makes, lyrics: form.lyrics, style: form.style, count: Number(form.count) }
        : {
            ...common,
            makes,
            ...{ description: form.style, seconds: Number(form.seconds) },
            count: Number(form.count),
          };
    await submission.submit(body, {
      what: `${form.count} ${unit}${what}“${common.name}”`,
      isReal: !model.free,
    });
  }

  const hasNew = makes === 'song' && pieces.length > 0 && !isSameLyrics(form.lyrics, saved.lyrics);
  return (
    <form className="form" onSubmit={submit} inert={submission.busy} noValidate>
      <TextField
        label="名字"
        value={form.name}
        maxLength={MUSIC_NAME_MAX_LENGTH}
        placeholder={makes === 'song' ? '只用来认，不会唱出来' : '例如 紧张、重逢'}
        autoComplete="off"
        onChange={(name) => change({ name })}
      />
      {makes === 'song' && (
        <TextArea
          label="歌词"
          value={form.lyrics}
          rows={12}
          maxLength={LYRICS_MAX_LENGTH}
          placeholder={'[主歌]\n一行写一句\n\n[副歌]\n…'}
          hint={`段落单独写一行：${SONG_SECTIONS.map(({ label }) => `[${label}]`).join(' ')}。写在里面的每一行都会唱，所以歌名不要写进去。`}
          onChange={(lyrics) => change({ lyrics })}
        />
      )}
      <TextArea
        label={makes === 'song' ? '风格' : '要什么样的'}
        value={form.style}
        rows={4}
        maxLength={STYLE_MAX_LENGTH}
        placeholder={EXAMPLE[makes]}
        hint={
          makes === 'song'
            ? '用英文写：语言、曲风、嗓音、乐器、情绪和速度。'
            : '用英文写：风格、乐器、情绪和速度。垫在台词下面的，写上 no melody, lots of space。'
        }
        onChange={(style) => change({ style })}
      />
      <div className="make-numbers">
        {makes === 'score' && (
          <TextField
            label="多少秒"
            type="number"
            inputMode="numeric"
            min={SCORE_SECONDS.min}
            max={SCORE_SECONDS.max}
            value={form.seconds}
            onChange={(seconds) => change({ seconds })}
          />
        )}
        <Segmented
          label={`一次出几${unit}`}
          value={form.count}
          options={COUNTS.map((value) => ({ value, label: value }))}
          onChange={(count) => change({ count })}
        />
      </div>
      {makes === 'song' && (
        <p className="hint">
          多长由歌词和模型定，不能指定。同一份词每次唱得都不一样，多出几首再挑。
        </p>
      )}
      <AgentCanWriteSong makes={makes} />
      {model?.problem ? (
        <Notice tone="warning">
          <p>
            <strong>还不能做{what}。</strong>
            {model.problem}。
          </p>
          {user.role === 'admin' && (
            <div className="actions">
              <ButtonLink to={modelSettingsPath('music', pathname)} size="small" icon={Settings2}>
                去“模型”页设置
              </ButtonLink>
            </div>
          )}
        </Notice>
      ) : (
        model &&
        isShown && (
          <MachineStatus
            model={model.id}
            howTo={
              <>
                开机：在仓库的 <code>{HOW_TO_START[makes]}</code> 里运行 <code>./up.sh</code>
                ，再开着 <code>./tunnel.sh</code>。用完运行 <code>./down.sh</code>，不然一直计费。
              </>
            }
          />
        )
      )}
      <UnconfirmedNotice unconfirmed={submission.unconfirmed} busy={submission.busy} />
      <Problem text={problem || submission.problem} />
      <div className="actions">
        <Button
          type="submit"
          variant="primary"
          icon={Sparkles}
          disabled={!model || model.problem !== null || submission.busy || submission.blocked}
        >
          {submission.busy
            ? '正在提交…'
            : `${hasNew ? '照新的词' : pieces.length > 0 ? '再' : ''}出 ${form.count} ${unit}`}
        </Button>
        {model && <span className="muted">{formatPrice(model.cents, false, model.free)}</span>}
      </div>
    </form>
  );
}
