import {
  type FinalSettings,
  SOUND_STATE_LABELS,
  type SoundItem,
  type SoundOptions,
  type SoundQuote,
  type SoundState,
  soundName,
} from '@green-fruit/shared';
import { AudioLines, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiFailure, api } from '../api.ts';
import { shotPagePath } from '../links.ts';
import { Problem } from '../Problems.tsx';
import { Badge, type Tone } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { Slider } from '../ui/Slider.tsx';
import { changesInEpisode, useKeepFresh } from '../useKeepFresh.ts';

const TONES: Partial<Record<SoundState, Tone>> = {
  done: 'ok',
  stale: 'warn',
  talking: 'warn',
  silent: 'warn',
  failed: 'warn',
  busy: 'run',
  checking: 'run',
};
/** 点一下就能做的。用着的要点“重做”。 */
const isMissing = ({ state }: SoundItem) =>
  state === 'none' || state === 'failed' || state === 'talking' || state === 'silent';
const isUsed = ({ state }: SoundItem) => state === 'done' || state === 'stale';

/** 现在各是什么样。写过、别处变了，都重新读。 */
function useSounds(workId: string, episodeId: string) {
  const [quote, setQuote] = useState<SoundQuote | null>(null);
  const [problem, setProblem] = useState('');
  const latest = useRef(0);
  const read = useCallback(async () => {
    latest.current += 1;
    const own = latest.current;
    try {
      const scope = { kind: 'episode', id: episodeId };
      const answer = await api<SoundQuote>('POST', '/api/sounds/quote', {
        body: { scope },
        isRead: true,
      });
      if (own !== latest.current) return true;
      setQuote(answer);
      setProblem('');
      return true;
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (own === latest.current) setProblem(error.message);
      return false;
    }
  }, [episodeId]);
  useEffect(() => void read(), [read]);
  useKeepFresh(read, changesInEpisode(workId, episodeId, 'jobs', 'shots', 'settings', 'choices'), {
    loaded: quote,
    afterWrites: true,
  });
  return { quote, problem, read };
}

/** 视频自己的声音、补的现场声和地点的环境声：各放多响，还差哪些，在这里补。 */
export function SoundPanel({
  workId,
  episodeId,
  form,
  onChange,
}: {
  workId: string;
  episodeId: string;
  form: FinalSettings;
  onChange: (changes: Partial<FinalSettings>) => void;
}) {
  const { quote, problem, read } = useSounds(workId, episodeId);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');

  /**
   * 先看现在能做哪些，再照着交。没收到回答时重新读一次就知道：交上去的会写着正在做，同一条也不会做两遍，所以可以放心
   * 再点。
   */
  async function make(options: Partial<SoundOptions>) {
    setBusy(true);
    setFailure('');
    try {
      const body = { scope: { kind: 'episode', id: episodeId }, ...options };
      const { fingerprint } = await api<SoundQuote>('POST', '/api/sounds/quote', {
        body,
        isRead: true,
      });
      if (!fingerprint) setFailure('刚刚在别处变了，没有要做的');
      else {
        const requestId = crypto.randomUUID();
        await api('POST', '/api/sounds', { body: { ...body, requestId, fingerprint } });
      }
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setFailure(
        error.uncertain
          ? `不确定有没有提交，看下面有没有写着正在做：${error.message}`
          : error.message,
      );
    }
    await read();
    setBusy(false);
  }
  const items = quote?.items ?? [];
  const missing = items.filter((item) => item.included);
  /** 只做这一条。 */
  const only = (item: SoundItem) =>
    make({
      ...(item.kind === 'field' ? { beds: false } : { fields: false }),
      remake: isUsed(item),
      exclude: items.flatMap(({ kind, id }) => (kind === item.kind && id !== item.id ? [id] : [])),
    });

  return (
    <>
      <div className="inspector-section">
        <Volume
          label="补的现场声"
          value={form.fieldSoundVolume}
          onChange={(fieldSoundVolume) => onChange({ fieldSoundVolume })}
        />
        <Volume
          label="地点的环境声"
          value={form.bedVolume}
          onChange={(bedVolume) => onChange({ bedVolume })}
        />
        <Volume
          label="视频自己的声音"
          value={form.ownSoundVolume}
          onChange={(ownSoundVolume) => onChange({ ownSoundVolume })}
        />
        <p className="hint">
          都叠在配音下面。没有台词的镜头平常就放视频自己的声音，单个镜头在“镜头”里开关。
        </p>
      </div>
      <div className="inspector-section">
        <h2>补声音</h2>
        <p className="hint">
          有台词的视频里只有人声。补的时候画面不变：每段补上脚步、衣服这些现场声，每个地点做一条环境声垫在下面，听起来就不断。
        </p>
        <Problem text={problem && `没有读到现在的情况：${problem}`} />
        <Problem text={quote?.problem ?? ''} />
        <Problem text={failure} />
        {quote && !quote.problem && missing.length > 0 && (
          <>
            <div className="actions">
              <Button
                variant="primary"
                icon={AudioLines}
                disabled={busy}
                onClick={() => void make({})}
              >
                补齐 {missing.length} 条
              </Button>
            </div>
            <p className="hint">
              用{quote.modelLabel}
              ，不另外计费。机器上要放着原版的权重，每条和拍一段差不多久，一条一条地做。
            </p>
          </>
        )}
        {quote && items.length === 0 && <p className="muted">这一集还没有要补的。</p>}
        <ul className="final-sounds" aria-label="现场声和环境声">
          {items.map((item) => (
            <li key={item.id}>
              <span className="final-sound-name">
                {soundName(item)}
                <Badge tone={TONES[item.state]}>{SOUND_STATE_LABELS[item.state]}</Badge>
              </span>
              {!quote?.problem && item.state !== 'blocked' && (isMissing(item) || isUsed(item)) && (
                <Button
                  size="small"
                  icon={isUsed(item) ? RotateCw : AudioLines}
                  disabled={busy}
                  onClick={() => void only(item)}
                >
                  {isUsed(item) ? '重做' : '补这一条'}
                </Button>
              )}
              {item.state === 'talking' && item.kind === 'field' && (
                <p className="hint">也可能听错了：在“镜头”里打开听一遍，没有的话就留着。</p>
              )}
              {item.problem && (
                <p className="hint">
                  {item.problem}。
                  {item.place?.kind === 'location' && item.place.id && (
                    <Link to={`/locations/${item.place.id}`}>去写</Link>
                  )}
                  {item.kind === 'field' && item.shots[0] && (
                    <Link to={shotPagePath(item.shots[0].id)}>去镜头 {item.shots[0].number}</Link>
                  )}
                </p>
              )}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

function Volume({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="final-range">
      <span>{label}</span>
      <b>{value > 0 ? `${value}%` : '都不放'}</b>
      <Slider
        label={`${label}放多响`}
        value={value}
        max={100}
        step={5}
        format={(percent) => `${percent}%`}
        onChange={onChange}
      />
    </div>
  );
}
