import { ACTIVE_STATUSES, type SpeakerVoice, voiceStepOf } from '@green-fruit/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { usePolling } from '../usePolling.ts';

/** 同时做几个。服务器也是两段两段地做，多发的只会占着连接。 */
const AT_ONCE = 2;
/** 刷新之前交出去的，可能还在路上，等这么久再看有没有收到。 */
const LANDING_MS = 4000;
const RETRY_MS = 2000;

/** 刷新之后还要接着做的，记在这个窗口里。 */
interface Kept {
  /** 正在给谁做，照哪个音色：角色的编号对音色的编号。 */
  plan: Record<string, string>;
  /** 每个音色交出去、还没有收到回答的那一次试听。再试时原样重发，服务器认得编号，不会扣两次钱。 */
  sent: Record<string, { requestId: string; fingerprint: string }>;
  /** 每个人还没有收到回答的那一次样本，同上。 */
  makes: Record<string, string>;
}
interface Progress extends Kept {
  /** 正在交试听的音色。 */
  sending: readonly string[];
  /** 谁没有做成、为什么。 */
  problems: Record<string, string>;
  total: number;
  failed: number;
  said: string;
}

const keyOf = (workId: string) => `prepare-voices:${workId}`;
const NOTHING: Kept = { plan: {}, sent: {}, makes: {} };
function load(workId: string): Kept {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(keyOf(workId)) ?? '{}');
    return { ...NOTHING, ...(stored as Partial<Kept>) };
  } catch {
    return NOTHING;
  }
}
function keep(workId: string, { plan, sent, makes }: Kept) {
  try {
    sessionStorage.setItem(keyOf(workId), JSON.stringify({ plan, sent, makes }));
  } catch {
    // 浏览器不让存，刷新之后就要再点一次。
  }
}
const without = <Value>(from: Record<string, Value>, key: string): Record<string, Value> =>
  Object.fromEntries(Object.entries(from).filter(([one]) => one !== key));
/** 做试听的那个任务还在做，等着就行。 */
export const isAuditioning = ({ audition }: SpeakerVoice): boolean =>
  audition?.pending != null && ACTIVE_STATUSES.includes(audition.pending.status);

/**
 * 点一次，做好几个人的声音：音色没有试听的先做试听（要花钱），做好了接着照它做出样本，停在等人听。
 *
 * 走到哪一步只看服务器上的，这里只记着还要给谁做，所以刷新之后接得上；同一个音色几个人用，试听只交一次。一个人没有做成，
 * 原因记在他自己那里，不影响别人。
 */
export function usePrepare(
  workId: string,
  people: readonly SpeakerVoice[],
  read: () => Promise<boolean>,
) {
  const [progress, setProgress] = useState<Progress>(() => {
    const kept = load(workId);
    const voices = new Set(Object.values(kept.plan));
    return {
      ...kept,
      sending: [...voices].filter((id) => kept.sent[id]),
      ...{ problems: {}, total: Object.keys(kept.plan).length, failed: 0, said: '' },
    };
  });
  /** 最新的一份。连点两下、几个请求一起回来时，不能照旧的算。 */
  const now = useRef(progress);
  const isHere = useRef(true);
  const change = (next: Partial<Progress>) => {
    // 离开这一页之后，由下次打开的接着做。
    if (!isHere.current) return;
    now.current = { ...now.current, ...next };
    keep(workId, now.current);
    setProgress(now.current);
  };
  /** 交试听时被拒绝的原因，按音色。 */
  const refusals = useRef(new Map<string, string>());
  const making = useRef(new Set<string>());

  // 要写在最前面：后面的先看人还在不在这一页。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在打开时看一次刷新之前交出去的
  useEffect(() => {
    isHere.current = true;
    const landing = now.current.sending;
    const timer =
      landing.length > 0
        ? setTimeout(async () => {
            await read();
            change({ sending: now.current.sending.filter((id) => !landing.includes(id)) });
          }, LANDING_MS)
        : undefined;
    return () => {
      isHere.current = false;
      clearTimeout(timer);
    };
  }, []);

  function finish(characterId: string, problem: string | null) {
    const { plan, problems, total } = now.current;
    const rest = without(plan, characterId);
    const failed = now.current.failed + (problem === null ? 0 : 1);
    const others = without(problems, characterId);
    change({
      ...{ plan: rest, failed },
      problems: problem ? { ...others, [characterId]: problem } : others,
      ...(Object.keys(rest).length === 0
        ? {
            said: `${total - failed} 个人的声音做好了，等你听${failed > 0 ? `；${failed} 个没有成功，原因写在各自那一行` : ''}`,
          }
        : {}),
    });
  }

  async function submit(voiceId: string, fingerprint: string) {
    if (!isHere.current) return;
    const { sent } = now.current;
    const attempt = sent[voiceId] ?? { requestId: crypto.randomUUID(), fingerprint };
    change({ sent: { ...sent, [voiceId]: attempt } });
    let problem = '';
    try {
      await api('POST', `/api/works/${workId}/voice-samples`, { body: { ...attempt, voiceId } });
      change({ sent: without(now.current.sent, voiceId) });
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (error.uncertain) problem = UNSURE;
      else {
        problem = `没有做试听：${error.message}`;
        change({ sent: without(now.current.sent, voiceId) });
      }
    }
    refusals.current.set(voiceId, problem);
    // 交上去了的，要真的读到才往下看，不然会当成没有做。
    while (!(await read()) && !problem && isHere.current) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
    change({ sending: now.current.sending.filter((id) => id !== voiceId) });
  }

  async function make({ characterId, voiceId }: SpeakerVoice) {
    const key = `${characterId} ${voiceId}`;
    const requestId = now.current.makes[key] ?? crypto.randomUUID();
    making.current.add(characterId);
    change({ makes: { ...now.current.makes, [key]: requestId } });
    let problem: string | null = null;
    let isUnsure = false;
    try {
      await api('POST', `/api/characters/${characterId}/reference-voices`, {
        body: { requestId, source: { kind: 'sample' } },
      });
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      isUnsure = error.uncertain;
      problem = isUnsure
        ? `不确定有没有做好，请再试一次：${error.message}`
        : `没有做好：${error.message}`;
    }
    if (!isUnsure) change({ makes: without(now.current.makes, key) });
    await read();
    making.current.delete(characterId);
    finish(characterId, problem);
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: 读到新的、或者做完一步时，才往下走
  useEffect(() => {
    for (const [characterId, voiceId] of Object.entries(now.current.plan)) {
      if (now.current.sending.includes(voiceId) || making.current.has(characterId)) continue;
      const one = people.find((other) => other.characterId === characterId);
      const step = one && voiceStepOf(one);
      if (!one || step === 'listen' || step === 'ready') {
        finish(characterId, null);
      } else if (one.voiceId !== voiceId) {
        finish(characterId, '途中换了音色，没有接着做，请再点一次');
      } else if (one.sample || isAuditioning(one)) {
        // 收到了。以后再做就是另一次。
        refusals.current.delete(voiceId);
        if (now.current.sent[voiceId]) change({ sent: without(now.current.sent, voiceId) });
        if (one.sample && making.current.size < AT_ONCE) void make(one);
      } else {
        finish(characterId, whyNotMade(one));
      }
    }
  }, [people, progress]);
  function whyNotMade({ voiceId, audition }: SpeakerVoice): string {
    // 等人处理的，那一行自己会写明去哪里处理。
    if (audition?.pending) return '';
    const refused = refusals.current.get(voiceId ?? '');
    if (refused) return refused;
    if (now.current.sent[voiceId ?? '']) return UNSURE;
    return audition?.problem
      ? `试听没有做成：${audition.problem}`
      : // 走到这里，多半是试听已经做好了，这一页还没有读到。不能说成没有交出去、没有花钱。
        '还没有看到试听，可能已经做好了。请再点一次，做好的不会再花钱';
  }

  const { plan, sending, problems, total, failed, said } = progress;
  const left = Object.keys(plan).length;
  const refresh = useCallback(async () => {
    await read();
  }, [read]);
  usePolling(left > 0 || people.some(isAuditioning) ? 'busy' : null, refresh);

  /** 开始给这几个人做。已经在做的不会再做一遍。 */
  function start(wanted: readonly SpeakerVoice[]) {
    const fresh = wanted.filter(({ characterId }) => !(characterId in now.current.plan));
    if (fresh.length === 0) return;
    const isGoing = Object.keys(now.current.plan).length > 0;
    const voices = needed(fresh, now.current.sending);
    for (const { voiceId } of voices) refusals.current.delete(voiceId);
    const ids = new Set(fresh.map(({ characterId }) => characterId));
    change({
      plan: {
        ...now.current.plan,
        ...Object.fromEntries(fresh.map((one) => [one.characterId, one.voiceId ?? ''])),
      },
      sending: [...now.current.sending, ...voices.map(({ voiceId }) => voiceId)],
      problems: Object.fromEntries(
        Object.entries(now.current.problems).filter(([id]) => !ids.has(id)),
      ),
      total: (isGoing ? now.current.total : 0) + fresh.length,
      failed: isGoing ? now.current.failed : 0,
      said: '',
    });
    const next = async (): Promise<void> => {
      const one = voices.shift();
      if (!one) return;
      await submit(one.voiceId, one.fingerprint);
      return next();
    };
    for (let i = 0; i < AT_ONCE; i += 1) void next();
  }
  return {
    start,
    isMaking: ({ characterId }: SpeakerVoice) => characterId in plan,
    isSending: ({ voiceId }: SpeakerVoice) => voiceId !== null && sending.includes(voiceId),
    problemOf: ({ characterId }: SpeakerVoice) => problems[characterId] ?? '',
    /** 给这几个人做，要花多少钱。正在交的不再算。 */
    centsOf: (wanted: readonly SpeakerVoice[]) =>
      needed(wanted, sending).reduce((sum, { cents }) => sum + cents, 0),
    going: left > 0 ? { done: total - left - failed, failed, total } : null,
    said,
  };
}
const UNSURE = '不确定试听交出去没有，请再点一次。还是同一次，不会重复扣钱';

/** 这几个人的音色里，还要花钱做试听的，同一个音色只算一次。 */
export function needed(people: readonly SpeakerVoice[], except: readonly string[] = []) {
  const voices = new Map<string, { voiceId: string; fingerprint: string; cents: number }>();
  for (const { voiceId, audition } of people) {
    if (!voiceId || !audition?.fingerprint || except.includes(voiceId)) continue;
    voices.set(voiceId, { voiceId, fingerprint: audition.fingerprint, cents: audition.cents });
  }
  return [...voices.values()];
}
