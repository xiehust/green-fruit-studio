import {
  ACTIVE_STATUSES,
  VOICE_GROUP_LABELS,
  VOICE_GROUPS,
  type Voice,
  type VoiceSample,
} from '@green-fruit/shared';
import { Wallet } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { BudgetMissing } from '../BudgetSummary.tsx';
import { useRealModelConfirm } from '../generate/useRealModelConfirm.ts';
import { jobPath, modelSettingsPath } from '../links.ts';
import { formatYuan } from '../money.ts';
import { nothingToPay, PriceHold, type PriceMemory, PriceMemoryContext } from '../PriceHold.tsx';
import { Problem } from '../Problems.tsx';
import { usePlace } from '../shell/place.tsx';
import { WavePlayer } from '../shot/WavePlayer.tsx';
import { UnconfirmedNotice } from '../UnconfirmedNotice.tsx';
import { Button } from '../ui/Button.tsx';
import { Notice } from '../ui/Notice.tsx';
import { SearchSelect } from '../ui/SearchSelect.tsx';
import { useSubmission } from '../useSubmission.ts';

const GONE = '原来的音色已不在列表里，请重新选择';
export const voiceName = (voices: readonly Voice[], id: string | null) =>
  id ? (voices.find((voice) => voice.id === id)?.name ?? GONE) : '暂不选';

/** 给角色选音色：真的在前，按男女分开。选了真的能先试听。 */
export function VoiceField({
  workId,
  voices,
  value,
  onChange,
  read,
  from,
}: {
  workId: string;
  voices: readonly Voice[];
  value: string;
  onChange: (voiceId: string) => void;
  /** 重新读取音色和试听，返回有没有真的读到。 */
  read: () => Promise<boolean>;
  /** 现在的地址，去设置供应商之后回来。 */
  from: string;
}) {
  /** 在这里选了第几次。别处改了音色，试听的价格跟着变时，付费按钮要停住。 */
  const [picks, setPicks] = useState({ count: 0, id: '' });
  const voice = voices.find((one) => one.id === value);
  const real = voices.filter((one) => !one.simulated);
  const isHeard = ({ sample }: Voice) => Boolean(sample?.result);
  const optionOf = (one: Voice, group: string) => ({
    ...{ value: one.id, group },
    label: one.simulated
      ? `［模拟］${one.name}：${one.description}`
      : `${one.name}${isHeard(one) ? '（听过）' : ''}`,
  });
  // 没有付费按钮时也记下来，别处把音色换成真的、按钮自己冒出来时才会先停住。
  const price: PriceMemory = useRef(null);
  const canPay = Boolean(voice?.sample?.fingerprint);
  /** 自己选的真的音色，正在做试听时按钮也会收起来，还是看过的那个价格。 */
  const isWaiting = Boolean(voice?.sample) && picks.id === value;
  useEffect(() => {
    if (!canPay && !isWaiting) price.current = nothingToPay('没有要花钱的试听');
  }, [canPay, isWaiting]);
  return (
    <div className="group voice-field">
      <SearchSelect
        label="音色"
        searchLabel="找音色，例如“温润”"
        value={value}
        options={[
          { value: '', label: '暂不选' },
          ...(value && !voice ? [{ value, label: GONE }] : []),
          ...VOICE_GROUPS.flatMap((group) =>
            real
              .filter((one) => one.group === group)
              // 听过的排在前面，不用再找一遍。
              .toSorted((a, b) => Number(isHeard(b)) - Number(isHeard(a)))
              .map((one) => optionOf(one, `真的声音 · ${VOICE_GROUP_LABELS[group]}`)),
          ),
          ...voices
            .filter((one) => one.simulated)
            .map((one) => optionOf(one, '模拟的提示音，不花钱')),
        ]}
        onChange={(id) => {
          setPicks(({ count }) => ({ count: count + 1, id }));
          // 自己选的，按钮出来时不用先停住。
          const isSampled = voices.some((one) => one.id === id && one.sample);
          price.current = isSampled ? null : nothingToPay('没有要花钱的试听');
          onChange(id);
        }}
        hint={
          voice && !voice.simulated
            ? `给这个角色配音会真的花钱：${voice.priceNote}。换音色后，已有的配音要重做。`
            : '标有“模拟”的音色只用来走通流程：能听出是不同的人，但只是起伏的单音，不是说话。换音色后，已有的配音要重做。'
        }
      />
      {real.length === 0 && (
        <p className="hint">
          想要真的声音，先<Link to={modelSettingsPath('speech', from)}>添加配音供应商</Link>
          ，或者在镜头里上传自己的录音。
        </p>
      )}
      {voice?.problem && (
        <Notice tone="warning">
          <p>
            <strong>这个音色现在不能用。</strong>
            {voice.problem}。<Link to={modelSettingsPath('speech', from)}>去配音供应商</Link>
          </p>
        </Notice>
      )}
      {voice?.sample && (
        <PriceMemoryContext value={price}>
          <Sample
            workId={workId}
            voice={voice}
            sample={voice.sample}
            voices={voices}
            picks={picks}
            read={read}
          />
        </PriceMemoryContext>
      )}
    </div>
  );
}

/** 试听一个真的音色。做过一次之后，全部作品都能听。 */
function Sample({
  workId,
  voice,
  sample,
  voices,
  picks,
  read,
}: {
  workId: string;
  voice: Voice;
  sample: VoiceSample;
  voices: readonly Voice[];
  picks: { count: number; id: string };
  read: () => Promise<boolean>;
}) {
  const { result, pending, problem: lastProblem, cents, fingerprint } = sample;
  const { summary } = usePlace();
  const limitCents = summary?.budget.limitCents ?? null;
  const confirmReal = useRealModelConfirm(workId, limitCents);
  const { submit, busy, problem, unconfirmed, blocked } = useSubmission(
    `/api/works/${workId}/voice-samples`,
    voices.flatMap(({ sample: one }) => [one?.result, one?.pending].filter((job) => job != null)),
    read,
  );
  const price = formatYuan(cents);
  const what = `试听“${voice.name}”，${price}`;

  async function make() {
    if (!fingerprint) return;
    const agree = await confirmReal(
      { label: '真的音色', simulated: false },
      { risks: '', confirm: `花 ${price} 做试听` },
    );
    if (!agree) return;
    agree.remember();
    await submit({ voiceId: voice.id, fingerprint }, { what, isReal: true });
  }
  return (
    <section className="group voice-sample" aria-label={`试听：${voice.name}`}>
      {result && (
        <WavePlayer
          result={{ ...result, contentType: 'audio/wav' }}
          label={`试听：${voice.name}`}
          color="var(--accent)"
        />
      )}
      {pending && (
        <p role="status">
          {ACTIVE_STATUSES.includes(pending.status) ? (
            '正在做试听，好了就能听…'
          ) : (
            <>
              上一次的试听不知道做成没有，等你处理。
              <Link
                to={jobPath(pending.workId, { id: pending.jobId, shotId: null, reference: null })}
              >
                去处理
              </Link>
            </>
          )}
        </p>
      )}
      {lastProblem && <p className="warning-text">上一次没有做成：{lastProblem}</p>}
      <Problem text={problem} />
      <UnconfirmedNotice unconfirmed={unconfirmed} busy={busy} />
      {fingerprint && summary && limitCents === null && (
        <BudgetMissing workId={workId} paid="真的音色的试听" />
      )}
      {fingerprint && (
        <PriceHold
          offer={{
            text: busy ? null : what,
            items: [voice.id],
            isReal: true,
            isPicked: picks.id === voice.id,
            choice: String(picks.count),
            facts: {
              [`${voice.id} price`]: { name: '试听的价格', value: price },
              voice: {
                ...{ name: '音色', value: voice.name, basis: voice.id },
                isPicked: picks.id === voice.id,
              },
            },
          }}
        >
          <div className="actions">
            <Button
              size="small"
              variant="paid"
              icon={Wallet}
              disabled={busy || blocked || limitCents === null}
              onClick={() => void make()}
            >
              花 {price} 做试听
            </Button>
            <span className="muted">
              每个音色念同一句话，方便比较。做一次就够，全部作品都能听，再听不花钱。发出去之后不能取消。
            </span>
          </div>
        </PriceHold>
      )}
    </section>
  );
}
