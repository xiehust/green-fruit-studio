import {
  type FinalSettings,
  isSoundPending,
  type SoundItem,
  type SoundOptions,
  type SoundQuote,
  type SoundState,
  soundName,
  soundStateLabel,
} from '@green-fruit/shared';
import { AudioLines, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { AgentCanWriteSounds } from '../agent/AgentSetup.tsx';
import { ApiFailure, api } from '../api.ts';
import { recordPath, shotPagePath, voicesPath, writeSoundPath } from '../links.ts';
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
  covered: 'ok',
  doubtful: 'warn',
  unchecked: 'warn',
  failed: 'warn',
  fallback: 'warn',
  off: 'warn',
  stalled: 'warn',
  waiting: 'warn',
  attention: 'bad',
  busy: 'run',
  checking: 'run',
};
/** 点一下就能做的。用着的要点“重做”。 */
const isMissing = ({ state }: SoundItem) =>
  state === 'none' ||
  state === 'failed' ||
  state === 'talking' ||
  state === 'silent' ||
  state === 'doubtful' ||
  state === 'unchecked';
const isUsed = ({ state }: SoundItem) =>
  state === 'done' || state === 'stale' || state === 'fallback' || state === 'replaced';
const rowId = ({ kind, id }: Pick<SoundItem, 'kind' | 'id'>) => `sound-${kind}-${id}`;

/** 补现场声和环境声，或者照标准音重说台词。 */
type What = Required<Pick<SoundOptions, 'fields' | 'beds' | 'voices'>>;
const SOUNDS: What = { fields: true, beds: true, voices: false };
const VOICES: What = { fields: false, beds: false, voices: true };

/** 现在各是什么样。写过、别处变了，都重新读。 */
function useSounds(workId: string, episodeId: string, what: What) {
  const [quote, setQuote] = useState<SoundQuote | null>(null);
  const [problem, setProblem] = useState('');
  const latest = useRef(0);
  const read = useCallback(async () => {
    latest.current += 1;
    const own = latest.current;
    try {
      const scope = { kind: 'episode', id: episodeId };
      const answer = await api<SoundQuote>('POST', '/api/sounds/quote', {
        body: { scope, ...what },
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
  }, [episodeId, what]);
  useEffect(() => void read(), [read]);
  useKeepFresh(
    read,
    changesInEpisode(workId, episodeId, 'jobs', 'shots', 'settings', 'choices', 'final'),
    {
      loaded: quote,
      afterWrites: true,
    },
  );
  return { quote, problem, read };
}

/** 视频自己的声音、补的现场声和地点的环境声各放多响；台词照角色的声音重说、补声音，也在这里。 */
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
      <SoundList
        workId={workId}
        episodeId={episodeId}
        what={VOICES}
        title="照角色的声音重说"
        label="照角色的声音重说"
        about="拍好的视频画面不变，把台词照角色定稿的标准音重说一遍，现场声一起出来，前后就像同一个人。做完自动听写核对：没有问题的直接放进成片；有问题的自动再做一次，还不行就先不放，请你听一遍。原来的配音和声音都留着，单个镜头在“镜头”里随时能换。"
        cost={(model) =>
          `用${model}，不另外计费。机器上要放着原版的权重，一段里几个人说话就做几条，每条和拍一段差不多久。`
        }
      />
      <SoundList
        workId={workId}
        episodeId={episodeId}
        what={SOUNDS}
        title="补声音"
        label="现场声和环境声"
        about="有台词的视频里只有人声。补的时候画面不变：每段补上脚步、衣服这些现场声，每个地点做一条环境声垫在下面，听起来就不断。照角色的声音重说过的，里面已经有现场声。"
        cost={(model) =>
          `用${model}，不另外计费。机器上要放着原版的权重，每条比拍一段快一些，一条一条地做。`
        }
      />
    </>
  );
}

/** 一类声音各是什么样，缺的一次补齐，也能一条一条地做。 */
function SoundList({
  workId,
  episodeId,
  what,
  title,
  label,
  about,
  cost,
}: {
  workId: string;
  episodeId: string;
  what: What;
  title: string;
  label: string;
  about: string;
  /** 用哪个模型，费用和要多久怎么说。 */
  cost: (modelLabel: string) => string;
}) {
  const { quote, problem, read } = useSounds(workId, episodeId, what);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');

  /**
   * 先看现在能做哪些，再照着交。没收到回答时重新读一次就知道：交上去的会写着正在做，同一条也不会做两遍，所以可以放心
   * 再点。
   */
  async function make(options: Partial<SoundOptions>, focusId: string) {
    setBusy(true);
    setFailure('');
    try {
      const body = { scope: { kind: 'episode', id: episodeId }, ...what, ...options };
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
        error.uncertain ? `不确定有没有提交，看下面它有没有变：${error.message}` : error.message,
      );
    }
    await read();
    setBusy(false);
    // 点过的按钮多半没有了，焦点放到它那一条上，用键盘的才接得下去。
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) document.getElementById(focusId)?.focus();
    });
  }
  const items = quote?.items ?? [];
  const missing = items.filter((item) => item.included);
  /** 换了标准音之后，一条一条点太费事。 */
  const outdated = what.voices
    ? items.filter(({ state, place }) => state === 'stale' && !place)
    : [];
  /** 只做这一条。 */
  const only = (item: SoundItem) =>
    make(
      {
        ...(item.kind === 'field' ? { beds: false } : item.kind === 'bed' ? { fields: false } : {}),
        // 没有核对的要点了才重做，不会一起补齐。
        remake: isUsed(item) || item.state === 'unchecked',
        exclude: items.flatMap(({ kind, id }) =>
          kind === item.kind && id !== item.id ? [id] : [],
        ),
      },
      rowId(item),
    );

  const listId = what.voices ? 'voices' : 'sounds';
  const verb = what.voices ? '重说' : '补';
  return (
    <div className="inspector-section">
      <h2>{title}</h2>
      <p className="hint">{about}</p>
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
              onClick={() => void make({}, listId)}
            >
              {what.voices ? `重说 ${missing.length} 段` : `补齐 ${missing.length} 条`}
            </Button>
          </div>
          <p className="hint">{cost(quote.modelLabel)}</p>
        </>
      )}
      {quote && !quote.problem && outdated.length > 1 && (
        <div className="actions">
          <Button
            icon={RotateCw}
            disabled={busy}
            onClick={() =>
              void make(
                {
                  remake: true,
                  exclude: items.flatMap((item) => (outdated.includes(item) ? [] : [item.id])),
                },
                listId,
              )
            }
          >
            {outdated.length} 段后来换过，都照现在的重说
          </Button>
        </div>
      )}
      {!what.voices && items.some(({ state }) => state === 'blocked') && <AgentCanWriteSounds />}
      {quote && items.length === 0 && <p className="muted">这一集还没有要做的。</p>}
      <ul id={listId} tabIndex={-1} className="final-sounds" aria-label={label}>
        {items.map((item) => (
          <li key={item.id} id={rowId(item)} tabIndex={-1}>
            <span className="final-sound-name">
              {soundName(item)}
              <Badge tone={TONES[item.state]}>{soundStateLabel(item)}</Badge>
            </span>
            {!quote?.problem &&
              item.state !== 'blocked' &&
              !item.place &&
              (isMissing(item) || isUsed(item)) && (
                <Button
                  size="small"
                  icon={isUsed(item) ? RotateCw : AudioLines}
                  aria-label={`${isUsed(item) ? '重做' : `${verb}这一条`}：${soundName(item)}`}
                  disabled={busy}
                  onClick={() => void only(item)}
                >
                  {isUsed(item) ? '重做' : `${verb}这一条`}
                </Button>
              )}
            {item.state === 'talking' && item.kind === 'field' && (
              <p className="hint">也可能听错了：在“镜头”里打开听一遍，没有的话就留着。</p>
            )}
            {(item.state === 'doubtful' || item.state === 'unchecked') && (
              <p className="hint">
                {item.isPlaying ? '没有别的声音能放，成片里先放着它。' : ''}
                在“镜头”里把台词的声音选成“{item.isNative ? '视频的' : '重说的'}
                ”，听一遍，对的话留着{item.isPlaying ? '，不对就再说一遍。' : '就用上了。'}
              </p>
            )}
            {item.details?.map((detail) => (
              <p key={detail} className="hint">
                {detail}
              </p>
            ))}
            {(item.problem || isSoundPending(item.state)) && (
              <p className="hint">
                {item.problem && `${item.problem.replace(/。$/, '')}。`}
                <Place workId={workId} item={item} />
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 去哪里处理：交上去了的到它的任务，做不了的去写好。 */
function Place({ workId, item }: { workId: string; item: SoundItem }) {
  const { state, jobId, place, kind, shots } = item;
  if (jobId && (isSoundPending(state) || state === 'failed' || state === 'fallback')) {
    return (
      <Link to={recordPath(workId, jobId)}>
        {state === 'attention' ? '去处理' : '去看生成记录'}
      </Link>
    );
  }
  if (place?.kind === 'location' && place.id) {
    return <Link to={`/locations/${place.id}`}>去写</Link>;
  }
  if (place?.kind === 'voice' && place.id) {
    return <Link to={voicesPath(place.id)}>去给角色定音色</Link>;
  }
  const [first] = shots;
  if (kind === 'voice' && place && first) {
    return <Link to={shotPagePath(first.id)}>去镜头 {first.number}</Link>;
  }
  return kind === 'field' && first ? (
    <Link to={writeSoundPath(first.id)}>去镜头 {first.number}</Link>
  ) : null;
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
