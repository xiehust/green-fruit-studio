import {
  type Character,
  lacksVoice,
  type SpeakerVoice,
  type VoiceStep,
  voiceStepOf,
  type WorkSettings,
} from '@green-fruit/shared';
import { AudioLines, Check, ChevronDown, ChevronUp, CircleCheck, Mic } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { ApiFailure, api } from '../api.ts';
import { moveTo } from '../jump.ts';
import { VOICES_ID, voiceRowId } from '../links.ts';
import { Problem } from '../Problems.tsx';
import { WavePlayer } from '../shot/WavePlayer.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { PanelHeader } from '../ui/Panel.tsx';
import { VoiceDialog } from './VoiceDialog.tsx';
import { listNames, STEP_WORDS } from './words.ts';
import './voices.css';

/** 同时做几段。服务器也是两段两段地做，多发的只会占着连接。 */
const AT_ONCE = 2;

/**
 * 设定页的“角色的声音”：有台词的每个人一行，选音色、做一段、听、定稿都在这里，不用一个一个进角色页。一起做的时候也是一个人一个
 * 请求，一个没有做成不影响别人。
 */
export function CharacterVoices({
  settings: { characters, voices },
  read,
}: {
  settings: WorkSettings;
  read: () => Promise<boolean>;
}) {
  const people = voices?.people ?? [];
  const isNeeded = voices?.isNeeded ?? false;
  const steps = new Map(people.map((one) => [one.characterId, voiceStepOf(one)]));
  const at = (...wanted: VoiceStep[]) =>
    people.filter(({ characterId }) => wanted.includes(steps.get(characterId) ?? 'pick'));
  const lacking = people.filter(lacksVoice);
  const { hash, key } = useLocation();
  const isWanted = hash === `#${VOICES_ID}` || people.some((one) => hash === `#${voiceRowId(one)}`);
  // 都定好了就先收起来，不占着最上面；正在做的时候不会自己收。
  const [isOpen, setOpen] = useState(
    lacking.length > 0 || people.some(({ draft }) => draft !== null),
  );
  const [picking, setPicking] = useState<string | null>(null);
  const { works, all, each } = useEach(read);
  const section = useRef<HTMLElement>(null);
  const titleId = useId();

  // 从别处点过来的，直接到这一块，或者那个人的一行。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 又点了一次同一个地方时，也要再过去
  useEffect(() => {
    if (!isWanted) return;
    setOpen(true);
    requestAnimationFrame(() => moveTo(document.getElementById(hash.slice(1)), 'instant'));
  }, [hash, key, isWanted]);

  if (people.length === 0) return null;
  const making = at('make');
  const listening = at('listen');
  const unpicked = at('pick', 'audition').filter((one) => lacksVoice(one) || !isNeeded);
  const make = (one: SpeakerVoice) => each(one.characterId, '做好', makeVoice(one));
  const approve = (one: SpeakerVoice) => each(one.characterId, '定稿', approveVoice(one));
  return (
    <section
      ref={section}
      id={VOICES_ID}
      tabIndex={-1}
      className="group speakers"
      aria-labelledby={titleId}
    >
      <PanelHeader
        title={<span id={titleId}>角色的声音</span>}
        note={
          lacking.length > 0
            ? `还有 ${lacking.length} 个人的音色没有定`
            : isNeeded
              ? '都定好了'
              : undefined
        }
        actions={
          <Button
            unlocked
            size="small"
            variant="quiet"
            icon={isOpen ? ChevronUp : ChevronDown}
            aria-expanded={isOpen}
            onClick={() => setOpen(!isOpen)}
          >
            {isOpen ? '收起' : `展开 ${people.length} 个人`}
          </Button>
        }
      />
      {isOpen && (
        <>
          <p className="speakers-about">
            每个人三步：<strong>选音色，听一下，定稿</strong>
            。音色是选哪种嗓子；选好之后照它做出几秒样本，拍的时候人物就照这段样本说话
            <span className="muted">（别处叫“标准音”）</span>。
            {!isNeeded &&
              '这部作品现在照配音拍，不定也能拍；只有在成片页“照角色的声音重说”时才用得上。'}
          </p>
          {(making.length > 0 || listening.length > 0 || unpicked.length > 0 || all) && (
            <div className="actions speakers-all">
              {making.length > 0 && (
                <Button
                  variant={listening.length === 0 ? 'primary' : undefined}
                  icon={AudioLines}
                  disabled={all !== null}
                  onClick={() => void works(making, '做', make)}
                >
                  给还没有的 {making.length} 个人都做一段
                </Button>
              )}
              {listening.length > 0 && (
                <Button
                  variant="primary"
                  icon={Check}
                  disabled={all !== null}
                  onClick={async () => {
                    await works(listening, '定稿', approve);
                    // 这个按钮没有了，用键盘的接着从这一块走。
                    section.current?.focus({ preventScroll: true });
                  }}
                >
                  {listening.length === 1
                    ? '听过了，定稿这 1 个'
                    : `都听过了，全部定稿（${listening.length} 个）`}
                </Button>
              )}
              {unpicked.length > 0 && (
                <span className="muted">
                  {listNames(
                    unpicked.map(({ name }) => name),
                    4,
                  )}
                  要先选音色，不影响别人。
                </span>
              )}
            </div>
          )}
          <p role="status" className={all ? 'muted' : 'visually-hidden'}>
            {all ? `正在${all.what} ${all.done} / ${all.total}…` : each.said}
          </p>
          <ul className="speaker-list">
            {people.map((one) => (
              <Speaker
                key={one.characterId}
                speaker={one}
                step={steps.get(one.characterId) ?? 'pick'}
                isNeeded={isNeeded}
                isBusy={each.busy.has(one.characterId)}
                problem={each.problems.get(one.characterId) ?? ''}
                onPick={() => setPicking(one.characterId)}
                onMake={() => void make(one)}
                onApprove={() => void approve(one)}
              />
            ))}
          </ul>
        </>
      )}
      <VoiceDialog
        character={characters.find(({ id }: Character) => id === picking) ?? null}
        onClose={() => setPicking(null)}
        onSaved={read}
      />
    </section>
  );
}

function Speaker({
  speaker,
  step,
  isNeeded,
  isBusy,
  problem,
  onPick,
  onMake,
  onApprove,
}: {
  speaker: SpeakerVoice;
  step: VoiceStep;
  isNeeded: boolean;
  isBusy: boolean;
  problem: string;
  onPick: () => void;
  onMake: () => void;
  onApprove: () => void;
}) {
  const { characterId, name, voiceName, sample, sampleProblem, shots, approved, draft } = speaker;
  const row = useRef<HTMLLIElement>(null);
  const isReady = step === 'ready';
  const shown = step === 'listen' ? draft : approved;
  // 点过的按钮没有了时，焦点留在这一行，用键盘的接着往下走。
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !isBusy && document.activeElement === document.body) {
      row.current?.focus({ preventScroll: true });
    }
    wasBusy.current = isBusy;
  }, [isBusy]);
  const needsPick = step === 'pick' || step === 'audition';
  return (
    <li ref={row} id={voiceRowId(speaker)} tabIndex={-1} className="speaker" aria-label={name}>
      <div className="speaker-name">
        <Link to={`/characters/${characterId}`} className="strong-link named-link">
          {name}
        </Link>
        {shots > 0 && !approved && <span className="muted">{shots} 个镜头在等</span>}
      </div>
      <div className="speaker-voice">
        <p>
          <span className="muted">音色：</span>
          {voiceName ?? '还没选'}
        </p>
        {sample && (
          <WavePlayer
            result={{ ...sample, contentType: 'audio/wav' }}
            label={`${name}的音色试听`}
            color="var(--text-3)"
          />
        )}
        <Button
          size="small"
          icon={Mic}
          variant={needsPick && isNeeded ? 'primary' : undefined}
          aria-label={`${step === 'audition' ? '选音色、做试听' : voiceName ? '换音色' : '选音色'}：${name}`}
          onClick={onPick}
        >
          {step === 'audition' ? '选音色、做试听' : voiceName ? '换音色' : '选音色'}
        </Button>
      </div>
      <div className="speaker-take">
        <Badge
          tone={isReady ? 'ok' : isNeeded && (shots > 0 || draft) ? 'warn' : undefined}
          icon={isReady ? CircleCheck : undefined}
        >
          {isBusy ? '正在处理…' : STEP_WORDS[step]}
        </Badge>
        {shown && (
          <WavePlayer
            result={{ ...shown, contentType: 'audio/wav' }}
            label={step === 'listen' ? `${name}刚做好的样本` : `${name}正在用的样本`}
            color="var(--accent)"
          />
        )}
        {step === 'audition' && (
          <span className="muted">
            {sampleProblem}。<Link to={`/characters/${characterId}`}>或者用几句配音接成一段</Link>
          </span>
        )}
        {step === 'remake' && <span className="muted">重做之前还用着原来的。</span>}
        <div className="actions">
          {(step === 'make' || step === 'remake') && (
            <Button
              size="small"
              icon={AudioLines}
              disabled={isBusy}
              aria-label={`${step === 'make' ? '做一段听听' : '照新音色重做'}：${name}`}
              onClick={onMake}
            >
              {problem ? '再试一次' : step === 'make' ? '做一段听听' : '照新音色重做'}
            </Button>
          )}
          {step === 'listen' && (
            <Button
              size="small"
              variant="primary"
              icon={Check}
              disabled={isBusy}
              aria-label={`听过了，定稿：${name}`}
              onClick={onApprove}
            >
              听过了，定稿
            </Button>
          )}
        </div>
        <Problem text={problem} />
      </div>
    </li>
  );
}

/** 每个人上一次没收到回答的请求。再试还是同一次，不会多做一段。 */
const pending = new Map<string, string>();
const makeVoice = (speaker: SpeakerVoice) => async () => {
  const { characterId, voiceId } = speaker;
  const key = `${characterId} ${voiceId}`;
  const requestId = pending.get(key) ?? crypto.randomUUID();
  pending.set(key, requestId);
  await api('POST', `/api/characters/${characterId}/reference-voices`, {
    body: { requestId, source: { kind: 'sample' } },
  });
  pending.delete(key);
};
const approveVoice =
  ({ characterId, draft }: SpeakerVoice) =>
  async () => {
    if (!draft) return;
    await api('POST', `/api/characters/${characterId}/reference-voices/${draft.id}/approve`, {
      body: {},
    });
  };

interface All {
  what: string;
  done: number;
  total: number;
}
/** 一个人一个人地做，各记各的：谁正在做，谁没有做成、为什么。 */
function useEach(read: () => Promise<boolean>) {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [problems, setProblems] = useState<ReadonlyMap<string, string>>(new Map());
  const [all, setAll] = useState<All | null>(null);
  const [said, setSaid] = useState('');
  const each = async (id: string, what: string, action: () => Promise<void>) => {
    setBusy((now) => new Set([...now, id]));
    setProblems((now) => new Map([...now].filter(([one]) => one !== id)));
    let isDone = true;
    try {
      await action();
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      isDone = false;
      const text = error.uncertain
        ? `不确定有没有${what}，请再试一次：${error.message}`
        : `没有${what}：${error.message}`;
      setProblems((now) => new Map([...now, [id, text]]));
    } finally {
      await read();
      setBusy((now) => new Set([...now].filter((one) => one !== id)));
    }
    return isDone;
  };
  /** 一起做。每做完一个，那一行马上就变。 */
  const works = async (
    people: readonly SpeakerVoice[],
    what: string,
    act: (one: SpeakerVoice) => Promise<boolean>,
  ) => {
    const rest = [...people];
    let [done, failed] = [0, 0];
    setAll({ what, done, total: people.length });
    const next = async (): Promise<void> => {
      const one = rest.shift();
      if (!one) return;
      if (!(await act(one))) failed += 1;
      done += 1;
      setAll({ what, done, total: people.length });
      return next();
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
    setAll(null);
    setSaid(
      `${done - failed} 个${what}好了${failed > 0 ? `，${failed} 个没有成功，原因写在各自那一行` : ''}`,
    );
  };
  return { works, all, each: Object.assign(each, { busy, problems, said }) };
}
