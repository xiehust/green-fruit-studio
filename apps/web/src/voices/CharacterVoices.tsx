import {
  ACTIVE_STATUSES,
  type Audition,
  type Character,
  lacksVoice,
  type SpeakerVoice,
  type VoiceStep,
  voiceStepOf,
  type WorkSettings,
} from '@green-fruit/shared';
import { AudioLines, Check, ChevronDown, ChevronUp, CircleCheck, Mic, Wallet } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { ApiFailure, api } from '../api.ts';
import { BudgetMissing } from '../BudgetSummary.tsx';
import { useRealModelConfirm } from '../generate/useRealModelConfirm.ts';
import { moveTo } from '../jump.ts';
import { jobPath, modelSettingsPath, VOICES_ID, voiceRowId } from '../links.ts';
import { formatYuan } from '../money.ts';
import { type Offer, PriceHold } from '../PriceHold.tsx';
import { Problem } from '../Problems.tsx';
import { usePlace } from '../shell/place.tsx';
import { WavePlayer } from '../shot/WavePlayer.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { PanelHeader } from '../ui/Panel.tsx';
import { isAuditioning, needed, usePrepare } from './usePrepare.ts';
import { VoiceDialog } from './VoiceDialog.tsx';
import { listNames, STEP_WORDS } from './words.ts';
import './voices.css';

/** 同时定稿几个。 */
const AT_ONCE = 2;

/**
 * 设定页的“角色的声音”：有台词的每个人一行，选音色、做好、听、定稿都在这里，不用一个一个进角色页。点一次就做好：音色没有试听的
 * 先做试听，那要花几分钱，所以按钮上写着价格。一个没有做成不影响别人，见 usePrepare。
 */
export function CharacterVoices({
  settings: { work, characters, voices },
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
  const prepare = usePrepare(work.id, people, read);
  const paying = usePaying(work.id, people, read, prepare);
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
  const listening = at('listen');
  const isWanting = (one: SpeakerVoice) => lacksVoice(one) || !isNeeded;
  const unpicked = at('pick').filter(isWanting);
  const unheard = at('audition', 'make').filter(isWanting);
  const making = unheard.filter((one) => isMakeable(one) && !prepare.isMaking(one));
  const blocked = Map.groupBy(
    at('audition', 'remake').filter(({ audition }) => audition?.blocked),
    ({ audition }) => audition?.blocked ?? '',
  );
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
          <PriceHold offer={paying.offer}>
            {paying.isBudgetMissing && (
              <BudgetMissing workId={work.id} paid="真的音色的试听" onSaved={read} />
            )}
            {(making.length > 0 || listening.length > 0 || unpicked.length > 0 || all) && (
              <div className="actions speakers-all">
                {making.length > 0 && (
                  <PrepareButton
                    people={making}
                    text={`给 ${making.length} 个人做好声音`}
                    isPrimary={listening.length === 0}
                    paying={paying}
                    onDone={() => section.current?.focus({ preventScroll: true })}
                  />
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
            {paying.offer.isReal && !prepare.going && (
              <p className="muted">
                没有做过试听的音色先做一次试听，每个约 {formatYuan(paying.centsEach)}
                ，几个人用同一个只做一次。做好就停下，等你听过再定稿。发出去之后不能取消。
              </p>
            )}
            {[...blocked].map(([reason, own]) => (
              <p key={reason} className="warning-text">
                {listNames(
                  own.map(({ name }) => name),
                  4,
                )}
                的音色现在做不了试听：{reason}。
                <Link to={modelSettingsPath('speech', `/works/${work.id}/settings`)}>
                  去配音供应商
                </Link>
              </p>
            ))}
            <p role="status" className={all || prepare.going ? 'muted' : 'visually-hidden'}>
              {prepare.going
                ? `正在给 ${prepare.going.total} 个人做声音，好了 ${prepare.going.done} 个${prepare.going.failed > 0 ? `，没有成功 ${prepare.going.failed} 个` : ''}…`
                : all
                  ? `正在${all.what} ${all.done} / ${all.total}…`
                  : each.said || prepare.said}
            </p>
            <ul className="speaker-list">
              {people.map((one) => {
                const step = steps.get(one.characterId) ?? 'pick';
                return (
                  <Speaker
                    key={one.characterId}
                    speaker={one}
                    step={step}
                    isNeeded={isNeeded}
                    isBusy={each.busy.has(one.characterId) || prepare.isMaking(one)}
                    isSending={prepare.isSending(one)}
                    problem={
                      each.problems.get(one.characterId) ??
                      (step === 'listen' || step === 'ready' ? '' : prepare.problemOf(one))
                    }
                    paying={paying}
                    onPick={() => setPicking(one.characterId)}
                    onApprove={() => void approve(one)}
                  />
                );
              })}
            </ul>
          </PriceHold>
        </>
      )}
      <VoiceDialog
        character={characters.find(({ id }: Character) => id === picking) ?? null}
        onClose={() => setPicking(null)}
        onSaved={(voiceId) => paying.onPicked(picking, voiceId)}
      />
    </section>
  );
}

/** 点一下就能做好的：有试听，或者能做试听。等人处理的、没有密钥的不行。 */
const isMakeable = ({ sample, audition }: SpeakerVoice) =>
  sample !== null || (audition !== null && !audition.blocked && !isStuck(audition));
/** 上一次的试听不知道做成没有，要人去处理。 */
const isStuck = ({ pending }: Audition) =>
  pending !== null && !ACTIVE_STATUSES.includes(pending.status);

/** 这一块里会花钱的按钮：全部音色的试听一共多少钱，不是人在这里改出来的就一起停住。 */
function usePaying(
  workId: string,
  people: readonly SpeakerVoice[],
  read: () => Promise<boolean>,
  prepare: ReturnType<typeof usePrepare>,
) {
  const { summary } = usePlace();
  const limitCents = summary?.budget.limitCents ?? null;
  const confirmReal = useRealModelConfirm(workId, limitCents);
  /** 在这里选过的音色，和动过几次。存好、重新读到之前，价格是旧的。 */
  const [picks, setPicks] = useState({
    ...{ count: 0, isReading: false },
    voices: new Map<string, string | null>(),
  });
  const isAsking = useRef(false);
  const waiting = people.filter((one) => {
    const step = voiceStepOf(one);
    return step !== 'listen' && step !== 'ready' && isMakeable(one);
  });
  const voices = needed(waiting);
  const cents = voices.reduce((sum, voice) => sum + voice.cents, 0);
  const centsEach = voices[0]?.cents ?? 0;
  const isPicked = ({ characterId, voiceId }: SpeakerVoice) =>
    picks.voices.has(characterId) && picks.voices.get(characterId) === voiceId;
  const offer: Offer = {
    text:
      prepare.going || picks.isReading
        ? null
        : voices.length > 0
          ? `${voices.length} 个音色各做一次试听，一共 ${formatYuan(cents)}`
          : '没有要花钱的试听',
    items: voices.map((voice) => [voice.voiceId, voice.cents]),
    isReal: voices.length > 0,
    isPicked: waiting.filter((one) => one.audition?.fingerprint).every(isPicked),
    choice: String(picks.count),
    facts: {
      people: { name: '有台词的人', value: `${people.length} 个` },
      ...(centsEach > 0 ? { price: { name: '一次试听的价格', value: formatYuan(centsEach) } } : {}),
      ...Object.fromEntries(
        people.map((one) => [
          `${one.characterId} voice`,
          {
            ...{ name: `${one.name}的音色`, value: one.voiceName ?? '还没选' },
            ...{ basis: one.voiceId ?? '', isPicked: isPicked(one) },
          },
        ]),
      ),
    },
  };
  return {
    offer,
    centsEach,
    isBudgetMissing: voices.length > 0 && summary !== null && limitCents === null,
    /** 花钱的正在做，或者还没有预算，先不能再点花钱的。 */
    isBlocked: prepare.going !== null || limitCents === null,
    centsOf: prepare.centsOf,
    async start(wanted: readonly SpeakerVoice[]): Promise<boolean> {
      const price = prepare.centsOf(wanted);
      if (price > 0) {
        if (isAsking.current) return false;
        isAsking.current = true;
        const agree = await confirmReal(
          { label: '真的音色', simulated: false },
          {
            risks: '这一次只做试听，同一个音色只做一次，以后再听不花钱。',
            confirm: `花约 ${formatYuan(price)} 做好声音`,
          },
        );
        isAsking.current = false;
        if (!agree) return false;
        agree.remember();
      }
      setPicks((now) => ({ ...now, count: now.count + 1 }));
      prepare.start(wanted);
      return true;
    },
    /** 在这里给一个人换了音色，或者在那个框里做了试听。 */
    async onPicked(characterId: string | null, voiceId: string | null) {
      setPicks((now) => ({ ...now, isReading: true }));
      await read();
      setPicks(({ count, voices: before }) => ({
        ...{ count: count + 1, isReading: false },
        voices: characterId ? new Map([...before, [characterId, voiceId]]) : before,
      }));
    },
  };
}
type Paying = ReturnType<typeof usePaying>;

/** 做好这几个人的声音。要先做试听的写明价格，用付费的按钮；都有试听的不写价格。 */
function PrepareButton({
  people,
  text,
  label,
  isPrimary = false,
  isSmall = false,
  isBusy = false,
  paying,
  onDone,
}: {
  people: readonly SpeakerVoice[];
  text: string;
  /** 读屏软件念的，写明是谁。 */
  label?: string;
  isPrimary?: boolean;
  isSmall?: boolean;
  isBusy?: boolean;
  paying: Paying;
  /** 开始做了。这个按钮会收起来的，由外面把焦点放好。 */
  onDone?: () => void;
}) {
  const cents = paying.centsOf(people);
  const shown = cents > 0 ? `${text}（约 ${formatYuan(cents)}）` : text;
  return (
    <Button
      size={isSmall ? 'small' : undefined}
      variant={cents > 0 ? 'paid' : isPrimary ? 'primary' : undefined}
      icon={cents > 0 ? Wallet : AudioLines}
      disabled={isBusy || (cents > 0 && paying.isBlocked)}
      aria-label={label && `${shown}：${label}`}
      onClick={async () => {
        if (await paying.start(people)) onDone?.();
      }}
    >
      {shown}
    </Button>
  );
}

function Speaker({
  speaker,
  step,
  isNeeded,
  isBusy,
  isSending,
  problem,
  paying,
  onPick,
  onApprove,
}: {
  speaker: SpeakerVoice;
  step: VoiceStep;
  isNeeded: boolean;
  isBusy: boolean;
  /** 正在把试听交出去。 */
  isSending: boolean;
  problem: string;
  paying: Paying;
  onPick: () => void;
  onApprove: () => void;
}) {
  const { characterId, name, voiceName, sample, audition, shots, approved, draft } = speaker;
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
  const needsPick = step === 'pick';
  const canMake = step === 'audition' || step === 'make' || step === 'remake';
  const isHearing = canMake && (isSending || isAuditioning(speaker));
  const stuck = canMake && audition && isStuck(audition) ? audition.pending : null;
  const pickText = voiceName ? '换音色' : '选音色';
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
          {needsPick && voiceName && '（模拟的提示音，要换成真的）'}
          {canMake && audition && !isHearing && '，还没有做过试听'}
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
          aria-label={`${pickText}：${name}`}
          onClick={onPick}
        >
          {pickText}
        </Button>
      </div>
      <div className={classes('speaker-take', !shown && 'is-silent')}>
        <Badge
          tone={isReady ? 'ok' : isNeeded && (shots > 0 || draft) ? 'warn' : undefined}
          icon={isReady ? CircleCheck : undefined}
        >
          {isHearing ? '正在做试听…' : isBusy ? '正在处理…' : STEP_WORDS[step]}
        </Badge>
        {shown && (
          <WavePlayer
            result={{ ...shown, contentType: 'audio/wav' }}
            label={step === 'listen' ? `${name}刚做好的样本` : `${name}正在用的样本`}
            color="var(--accent)"
          />
        )}
        {step === 'remake' && <span className="muted">重做之前还用着原来的。</span>}
        <div className="actions">
          {canMake && isMakeable(speaker) && (
            <PrepareButton
              people={[speaker]}
              text={problem ? '再试一次' : step === 'remake' ? '照新音色重做' : '做好他的声音'}
              label={name}
              isSmall
              isBusy={isBusy || isHearing}
              paying={paying}
            />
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
          {(step === 'audition' || (needsPick && voiceName)) && !isBusy && (
            <Link to={`/characters/${characterId}`} className="muted">
              或者用几句配音接成一段
            </Link>
          )}
        </div>
        {stuck && (
          <p className="warning-text">
            上一次的试听不知道做成没有，等你处理。
            <Link to={jobPath(stuck.workId, { id: stuck.jobId, shotId: null, reference: null })}>
              去处理
            </Link>
          </p>
        )}
        {canMake && !problem && !isHearing && audition?.problem && (
          <p className="warning-text">上一次试听没有做成：{audition.problem}</p>
        )}
        <Problem text={problem} />
      </div>
    </li>
  );
}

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
