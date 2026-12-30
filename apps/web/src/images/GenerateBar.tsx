import {
  type AutoPrompt,
  IMAGE_SCENARIOS,
  IMAGE_TARGET_LABELS,
  type ImageGeneration,
  type ImageTarget,
  type ImageTargetQuote,
  type Job,
  jobStatusLabel,
  type ManualPrompt,
  type Reference,
  type Scenario,
  type SheetChoice,
  TARGETS_OF,
  thumbnailUrl,
} from '@green-fruit/shared';
import { Sparkles, Wallet } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { BudgetMissing } from '../BudgetSummary.tsx';
import { modelSettingsPath, referencePath } from '../links.ts';
import type { ModelKind } from '../models/kinds.ts';
import { formatPrice, formatYuan } from '../money.ts';
import { type Offer, PriceHold } from '../PriceHold.tsx';
import { ScenarioSelect } from '../ScenarioSelect.tsx';
import { useSession } from '../session.tsx';
import { Button } from '../ui/Button.tsx';
import { Checkbox, Segmented } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { ProgressBar } from '../ui/Progress.tsx';
import { SheetPicker } from './SheetPicker.tsx';
import { countsOf, unitOf } from './words.ts';

/** 这样出图要花多少，为什么现在不能。 */
export interface Plan {
  /** 每张多少分，参考图全部带上的，不算整理。 */
  each: number;
  /** 要先把描述整理成英文。 */
  isToWrite: boolean;
  imageCents: number;
  writingCents: number;
  cents: number;
  obstacle: string | null;
  disabled: boolean;
}

/** 出图的一条：照着什么画、几张、一共多少钱，一个按钮。其余的都自动做好。 */
export function GenerateBar({
  reference,
  state: { model, writer, draft, targets, budget },
  plan,
  offer,
  target,
  count,
  scenario,
  manual,
  sheet,
  ready,
  isCarrying,
  isPicked,
  without,
  onWithout,
  isFirst,
  running,
  isWriting,
  workerRunning,
  onTarget,
  onCount,
  onScenario,
  onPick,
  onAutomatic,
  onCarry,
  onGenerate,
  onBudget,
  children,
}: {
  reference: Reference;
  state: ImageGeneration;
  plan: Plan;
  offer: Offer;
  target: ImageTarget;
  count: string;
  scenario: Scenario;
  manual: (ManualPrompt & { outdated?: boolean }) | null;
  sheet: SheetChoice;
  /** 自动整理好的、这一次会用的英文。 */
  ready: AutoPrompt | null;
  /** 带着上次说过的要求。 */
  isCarrying: boolean;
  isPicked: boolean;
  /** 去掉的参考图。 */
  without: readonly string[];
  onWithout: (mediaIds: string[]) => void;
  /** 还没有出过。 */
  isFirst: boolean;
  /** 还没有出来的，不管是哪一种。 */
  running: readonly Job[];
  /** 正在把描述整理成英文。 */
  isWriting: boolean;
  workerRunning: boolean;
  onTarget: (target: ImageTarget) => void;
  onCount: (count: string) => void;
  onScenario: (scenario: Scenario) => void;
  onPick: (sheet: SheetChoice | null) => void;
  /** 不用自己改过的英文了。 */
  onAutomatic: () => void;
  onCarry: (isWanted: boolean) => void;
  onGenerate: () => void;
  /** 在这里设好了预算，要重新读取。 */
  onBudget: () => unknown;
  /** 上一次为什么没有做成，紧跟着按钮，矮的屏幕上也看得到。 */
  children: ReactNode;
}) {
  const isReal = !model.simulated;
  const unit = unitOf(target);
  const kinds = TARGETS_OF[reference.kind];
  const quote = targets.find((one) => one.target === target);
  const basis = quote?.basis;
  const isDirect = model.language === 'zh';
  return (
    <section className="image-bar" aria-label="出图">
      <header>
        <h2>
          {target === 'sheet'
            ? isFirst
              ? '生成三张图'
              : '再出几套'
            : `${isFirst ? '生成' : '再出几张'}${IMAGE_TARGET_LABELS[target]}`}
        </h2>
        {target === 'sheet' && <span className="muted">三张一起画，是同一个人</span>}
      </header>
      {kinds.length > 1 && (
        <Segmented
          label="画什么"
          hideLabel
          value={target}
          options={kinds.map((value) => ({ value, label: IMAGE_TARGET_LABELS[value] }))}
          onChange={onTarget}
        />
      )}
      {target === 'sheet' ? (
        <SheetPicker sheet={sheet} isPicked={isPicked} onPick={onPick} />
      ) : (
        basis && <p className="muted">{basis}画，全剧的画风才一致。</p>
      )}
      {quote && quote.references.length > 0 && (
        <References quote={quote} without={without} onChange={onWithout} />
      )}
      <div className="image-count">
        <Segmented
          label={`一次出几${unit}`}
          hideLabel
          value={count}
          options={countsOf(target)}
          onChange={onCount}
        />
        {!isReal && (
          <ScenarioSelect options={IMAGE_SCENARIOS} value={scenario} onChange={onScenario} />
        )}
      </div>
      {manual && (
        <p className="image-manual">
          用的是你改过的{isDirect ? '' : '英文'}提示词
          {manual.outdated && '，描述后来改过，它没有跟着变'}。
          <Button size="small" variant="quiet" onClick={onAutomatic}>
            改回自动的
          </Button>
        </p>
      )}
      {!manual && isReal && draft.requested && (
        <p className="image-manual">
          {isCarrying ? '这次带着你说过的' : '按描述画，不带你上次说的'}
          {draft.requested.notes.map((one) => `“${one}”`).join('、')}。
          <Button size="small" variant="quiet" onClick={() => onCarry(!isCarrying)}>
            {isCarrying ? '去掉，只按描述画' : '带上它'}
          </Button>
        </p>
      )}
      {isReal && ready && (ready.assumedOrigin || ready.faint.length > 0) && (
        <p className="hint">
          {ready.assumedOrigin && '没有写哪里人，按东亚人画。'}
          {ready.faint.length > 0 &&
            `要画的比较多，这几样可能画不出来：${ready.faint.join('、')}。`}
        </p>
      )}
      <PriceHold offer={offer}>
        <Button
          size="large"
          icon={isReal ? Wallet : Sparkles}
          variant={isReal ? 'paid' : 'primary'}
          disabled={plan.disabled}
          aria-describedby="image-price"
          onClick={onGenerate}
        >
          {isReal
            ? `花 ${formatYuan(plan.cents)} 出 ${count} ${unit}`
            : `出 ${count} ${unit}，预计 ${formatPrice(plan.cents, true)}`}
        </Button>
      </PriceHold>
      {children}
      {/* 点完之后就在按钮旁边看得到，免得以为没有点上，再花一次。 */}
      <div role="status" className="image-status">
        {(running.length > 0 || isWriting) && (
          <div className="image-progress">
            <p>
              {running.length > 0 ? (
                <>
                  <strong>
                    已提交，正在出 {running.length} {unit}：
                  </strong>
                  {[...new Set(running.map(jobStatusLabel))].join('、')}
                </>
              ) : (
                '正在把描述整理成英文'
              )}
              {workerRunning ? '，好了就显示在下面' : '。后台任务进程没有在运行，要先启动它'}。
            </p>
            {/* 例如供应商限流，不写出来只看得到一直在排队。 */}
            {[...new Set(running.map(({ problem }) => problem))].filter(Boolean).map((problem) => (
              <p key={problem} className="warning-text">
                {problem}。
              </p>
            ))}
            <ProgressBar label="正在出图" value={null} />
          </div>
        )}
      </div>
      {budget.limitCents === null ? (
        <BudgetMissing workId={reference.work.id} onSaved={onBudget} />
      ) : (
        plan.obstacle && (
          <p className="warning-text" role="status">
            {plan.obstacle}。
            {plan.isToWrite && !writer && (
              <>
                可以打开下面的“提示词”自己写，
                <SettingsLink kind="text" reference={reference}>
                  或者去选一个
                </SettingsLink>
              </>
            )}
          </p>
        )
      )}
      <p id="image-price" className="hint">
        {isReal ? (
          <>
            {plan.isToWrite &&
              (writer?.cents == null
                ? '先整理成英文，它没有填单价，花费另算；'
                : `先整理成英文，约 ${formatYuan(plan.writingCents)}；`)}
            出图 {formatYuan(plan.imageCents)}。真实花费，发出去之后不能取消。
          </>
        ) : (
          <>
            现在是模拟的，图只用来走通流程，不看描述。
            <SettingsLink kind="image" reference={reference}>
              去选真实的图片模型
            </SettingsLink>
          </>
        )}
      </p>
      {model.notice &&
        (model.notice.urgent ? (
          <Notice tone="warning">
            <p>{model.notice.text}。</p>
          </Notice>
        ) : (
          <p className="hint">{model.notice.text}。</p>
        ))}
    </section>
  );
}

/** 换造型时带上同一个人已经定稿的样子。写清楚是哪几张、多多少钱，能去掉。 */
function References({
  quote: { references, referenceCents },
  without,
  onChange,
}: {
  quote: ImageTargetQuote;
  without: readonly string[];
  onChange: (mediaIds: string[]) => void;
}) {
  return (
    <fieldset className="image-references">
      <legend>带上这几张，画出来才是同一个人</legend>
      {references.map(({ mediaId, label }) => (
        <Checkbox
          key={mediaId}
          checked={!without.includes(mediaId)}
          onChange={(isWanted) =>
            onChange(isWanted ? without.filter((id) => id !== mediaId) : [...without, mediaId])
          }
        >
          <img src={thumbnailUrl(mediaId, 160)} alt="" />
          <span>{label}</span>
        </Checkbox>
      ))}
      <p className="hint">只照长相，不照衣服。每带一张，每套多 {formatYuan(referenceCents)}</p>
    </fieldset>
  );
}

/** 只有管理员能设置，别人看不到链接。 */
function SettingsLink({
  kind,
  reference,
  children,
}: {
  kind: ModelKind;
  reference: Reference;
  children: string;
}) {
  const { user } = useSession();
  if (user.role !== 'admin') return null;
  return <Link to={modelSettingsPath(kind, referencePath(reference))}>{children}</Link>;
}
