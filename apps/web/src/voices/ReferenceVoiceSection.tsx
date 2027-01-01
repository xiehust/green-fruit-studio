import {
  REFERENCE_VOICE_MS,
  REFERENCE_VOICE_TAKES_MAX,
  type ReferenceVoice,
  type ReferenceVoiceSource,
  type ReferenceVoices,
  voiceStepOf,
} from '@green-fruit/shared';
import { AudioLines, Check } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { api } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import { voicesPath } from '../links.ts';
import { Problem } from '../Problems.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { WavePlayer } from '../shot/WavePlayer.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { Checkbox } from '../ui/Field.tsx';
import { PanelHeader } from '../ui/Panel.tsx';
import { useAction } from '../useAction.ts';
import { changesInWork, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { STEP_WORDS } from './words.ts';

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} 秒`;

/** 角色的标准音，见 ADR 0031：做一段，听过定稿，之后台词照它重说。 */
export function ReferenceVoiceSection({
  workId,
  characterId,
}: {
  workId: string;
  characterId: string;
}) {
  const url = `/api/characters/${characterId}/reference-voice`;
  const { state, reload } = useLoad<ReferenceVoices>(url);
  return (
    <section className="group" aria-labelledby={`voice-${characterId}`}>
      <PanelHeader
        title={<span id={`voice-${characterId}`}>定下声音</span>}
        actions={
          <ButtonLink to={voicesPath(workId, characterId)} size="small">
            看全部角色的声音
          </ButtonLink>
        }
      />
      <p className="hint">
        右边选好音色、保存之后，照它做出几秒样本，听过觉得对就定稿。拍的时候这个角色就照这段样本说话，前后像同一个人。别处把它叫“标准音”。换了以后，照以前那段说过的会标出来，不会删。
      </p>
      <LoadedView state={state} reload={reload}>
        {(loaded) => <Editor loaded={loaded} url={url} workId={workId} />}
      </LoadedView>
    </section>
  );
}

function Editor({ loaded, url, workId }: { loaded: ReferenceVoices; url: string; workId: string }) {
  const { latest, read, refresh, problem } = useLatest(loaded, url);
  useKeepFresh(read, changesInWork(workId, 'settings', 'jobs', 'shots'), { loaded });
  const { approved, draft, sample, sampleProblem, isVoiceChanged, isDraftOld, takes } = latest;
  const step = voiceStepOf(latest);
  const make = useAction();
  const approve = useAction();
  const [chosen, setChosen] = useState<string[]>([]);
  const chosenLabel = useId();
  const current = useRef<HTMLDivElement>(null);
  /** 没收到回答时再点，还是同一次，不会多做一段。 */
  const pending = useRef<{ key: string; requestId: string } | null>(null);
  const picked = takes.filter(({ jobId }) => chosen.includes(jobId));
  const pickedMs = picked.reduce((sum, { durationMs }) => sum + durationMs, 0);

  const create = (source: ReferenceVoiceSource) =>
    make.run('做好', async () => {
      const key = JSON.stringify(source);
      if (pending.current?.key !== key) pending.current = { key, requestId: crypto.randomUUID() };
      const { requestId } = pending.current;
      await api('POST', `${url}s`, { body: { requestId, source } });
      pending.current = null;
      setChosen([]);
      await read();
    });
  return (
    <>
      <RefreshProblem problem={problem} refresh={refresh} />
      <p>
        <Badge tone={step === 'ready' ? 'ok' : 'warn'}>{STEP_WORDS[step]}</Badge>
      </p>
      {approved ? (
        <div ref={current} tabIndex={-1} className="group">
          <Voice voice={approved} label="正在用的标准音" />
        </div>
      ) : (
        <p className="muted">还没有定稿的样本。照标准音说的镜头，要有它才拍得了。</p>
      )}
      {isVoiceChanged && (
        <p className="warning-text">做标准音之后换过音色。要照新的音色说，再做一段、定稿。</p>
      )}
      {draft && (
        <div className="group">
          <Voice voice={draft} label="刚做好、还没有定稿的标准音" />
          {isDraftOld && (
            <p className="warning-text">这一段是照以前的音色做的。要照现在的，在下面再做一段。</p>
          )}
          <Problem text={approve.problem} />
          <div className="actions">
            <Button
              variant="primary"
              icon={Check}
              disabled={approve.busy}
              onClick={() =>
                void approve.run('定稿', async () => {
                  await api('POST', `${url}s/${draft.id}/approve`, { body: {} });
                  await read();
                  // 这个按钮没有了，用键盘的接着从这里走。
                  requestAnimationFrame(() => current.current?.focus());
                })
              }
            >
              听过了，定稿
            </Button>
            <span className="muted">从现在起用这一段。</span>
          </div>
        </div>
      )}
      <Problem text={make.problem} />
      <div className="actions">
        <Button
          icon={AudioLines}
          disabled={make.busy || !sample}
          onClick={() => void create({ kind: 'sample' })}
        >
          用音色的试听做一段
        </Button>
        {sampleProblem && <span className="muted">{sampleProblem}。</span>}
      </div>
      {takes.length > 0 && (
        <details>
          <summary>或者用几句配音接成一段</summary>
          <div className="fields">
            <p className="hint" id={chosenLabel}>
              勾上就能先听。挑平平常常说话的几句，不要喊叫、耳语的，加起来 5 到 8 秒最好，最少{' '}
              {seconds(REFERENCE_VOICE_MS.min)}、最多 {seconds(REFERENCE_VOICE_MS.max)}。
            </p>
            <fieldset className="voice-takes" aria-describedby={chosenLabel}>
              <legend className="visually-hidden">用哪几句配音</legend>
              {takes.map(({ jobId, mediaId, text, durationMs, shotNumber }) => (
                <div key={jobId} className="group">
                  <Checkbox
                    checked={chosen.includes(jobId)}
                    onChange={(isOn) =>
                      setChosen(isOn ? [...chosen, jobId] : chosen.filter((id) => id !== jobId))
                    }
                  >
                    {text}
                    <span className="muted">
                      {' '}
                      {shotNumber !== null && `镜头 ${shotNumber} · `}
                      {seconds(durationMs)}
                    </span>
                  </Checkbox>
                  {chosen.includes(jobId) && (
                    <WavePlayer
                      result={{ mediaId, durationMs, contentType: 'audio/wav' }}
                      label={`配音：${text}`}
                      color="var(--accent)"
                    />
                  )}
                </div>
              ))}
            </fieldset>
            <div className="actions">
              <Button
                icon={AudioLines}
                disabled={
                  make.busy || picked.length === 0 || picked.length > REFERENCE_VOICE_TAKES_MAX
                }
                onClick={() => void create({ kind: 'takes', jobIds: chosen })}
              >
                用这 {picked.length} 句做一段
              </Button>
              {picked.length > 0 && (
                <span className="muted">
                  {picked.length > REFERENCE_VOICE_TAKES_MAX
                    ? `最多选 ${REFERENCE_VOICE_TAKES_MAX} 句`
                    : `大约 ${seconds(pickedMs)}`}
                </span>
              )}
            </div>
          </div>
        </details>
      )}
    </>
  );
}

const SOURCES = { sample: '来自音色的试听', takes: '来自挑的几句配音' };
const Voice = ({ voice, label }: { voice: ReferenceVoice; label: string }) => (
  <>
    <p>
      {label}
      <span className="muted">
        （{seconds(voice.durationMs)}，{SOURCES[voice.source]}）
      </span>
    </p>
    <WavePlayer
      result={{ mediaId: voice.mediaId, durationMs: voice.durationMs, contentType: 'audio/wav' }}
      label={label}
      color="var(--accent)"
    />
  </>
);
