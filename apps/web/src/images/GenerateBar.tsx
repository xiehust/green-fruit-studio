import {
  IMAGE_SCENARIOS,
  IMAGE_TARGET_LABELS,
  type ImageGeneration,
  type ImageTarget,
  type ImageTargetQuote,
  isPaidModel,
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
import { MachineStatus } from '../generate/MachineStatus.tsx';
import { modelSettingsPath, referencePath } from '../links.ts';
import { FREE_NOTE, formatPrice, formatYuan } from '../money.ts';
import { type Offer, PriceHold } from '../PriceHold.tsx';
import { ScenarioSelect } from '../ScenarioSelect.tsx';
import { useSession } from '../session.tsx';
import { Button } from '../ui/Button.tsx';
import { Checkbox, Segmented } from '../ui/Field.tsx';
import { ProgressBar } from '../ui/Progress.tsx';
import { SheetPicker } from './SheetPicker.tsx';
import { countsOf, unitOf } from './words.ts';

/** 这样出图要花多少，为什么现在不能。 */
export interface Plan {
  /** 每张多少分，参考图全部带上的。 */
  each: number;
  cents: number;
  obstacle: string | null;
  disabled: boolean;
}

/** 出图的一条：照着什么画、几张、一共多少钱，一个按钮。其余的都自动做好。 */
export function GenerateBar({
  reference,
  state: { model, targets, budget },
  plan,
  offer,
  target,
  count,
  scenario,
  manual,
  sheet,
  isPicked,
  without,
  onWithout,
  isFirst,
  running,
  workerRunning,
  onTarget,
  onCount,
  onScenario,
  onPick,
  onAutomatic,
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
  isPicked: boolean;
  /** 去掉的参考图。 */
  without: readonly string[];
  onWithout: (mediaIds: string[]) => void;
  /** 还没有出过。 */
  isFirst: boolean;
  /** 还没有出来的，不管是哪一种。 */
  running: readonly Job[];
  workerRunning: boolean;
  onTarget: (target: ImageTarget) => void;
  onCount: (count: string) => void;
  onScenario: (scenario: Scenario) => void;
  onPick: (sheet: SheetChoice | null) => void;
  /** 不用自己改过的提示词了。 */
  onAutomatic: () => void;
  onGenerate: () => void;
  /** 在这里设好了预算，要重新读取。 */
  onBudget: () => unknown;
  /** 上一次为什么没有做成，紧跟着按钮，矮的屏幕上也看得到。 */
  children: ReactNode;
}) {
  const isReal = !model.simulated;
  const isPaid = isPaidModel(model);
  /** 自己的机器没有开，或者查不到进展。 */
  const idle = running.every(({ stall }) => stall !== null);
  /** 排着的里面有没有官方的。看任务，不看现在选的模型：交了之后可能换过。 */
  const hasOfficial = running.some(isPaidModel);
  const unit = unitOf(target);
  const kinds = TARGETS_OF[reference.kind];
  const quote = targets.find((one) => one.target === target);
  const basis = quote?.basis;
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
        <References {...{ quote, without }} isFree={model.free} onChange={onWithout} />
      )}
      <div className="image-count">
        <Segmented
          label={`一次出几${unit}`}
          hideLabel
          value={count}
          options={countsOf(target)}
          onChange={onCount}
        />
        {!isReal && !model.missing && (
          <ScenarioSelect options={IMAGE_SCENARIOS} value={scenario} onChange={onScenario} />
        )}
      </div>
      {manual && (
        <p className="image-manual">
          用的是你改过的提示词
          {manual.outdated && '，描述后来改过，它没有跟着变'}。
          <Button size="small" variant="quiet" onClick={onAutomatic}>
            改回自动的
          </Button>
        </p>
      )}
      <PriceHold offer={offer}>
        <Button
          size="large"
          icon={isPaid ? Wallet : Sparkles}
          variant={isPaid ? 'paid' : 'primary'}
          disabled={plan.disabled}
          aria-describedby="image-price"
          onClick={onGenerate}
        >
          {isPaid
            ? `花 ${formatYuan(plan.cents)} 出 ${count} ${unit}`
            : model.free
              ? `出 ${count} ${unit}（不另外计费）`
              : // 要重新选模型的，还不知道多少钱。
                `出 ${count} ${unit}${model.missing ? '' : `，预计 ${formatPrice(plan.cents, true)}`}`}
        </Button>
      </PriceHold>
      {children}
      {model.free && <MachineStatus model={model.id} />}
      {/* 点完之后就在按钮旁边看得到，免得以为没有点上，再花一次。 */}
      <div role="status" className="image-status">
        {running.length > 0 && (
          <div className="image-progress">
            <p>
              <strong>
                {idle ? '机器没开，还有' : '已提交，正在出'} {running.length} {unit}
                {idle ? '在排着' : ''}：
              </strong>
              {idle ? '开好就自动接着画' : [...new Set(running.map(jobStatusLabel))].join('、')}
              {workerRunning
                ? idle
                  ? ''
                  : '，好了就显示在下面'
                : '。后台任务进程没有在运行，要先启动它'}
              。{hasOfficial && workerRunning && '一般半分钟，忙的时候要几分钟。'}
            </p>
            {/* 例如供应商限流，不写出来只看得到一直在排队。 */}
            {[...new Set(running.map(({ problem }) => problem))].filter(Boolean).map((problem) => (
              <p key={problem} className="warning-text">
                {problem}。
              </p>
            ))}
            {!idle && <ProgressBar label="正在出图" value={null} />}
          </div>
        )}
      </div>
      {isPaid && budget.limitCents === null ? (
        <BudgetMissing workId={reference.work.id} paid={`${model.label} `} onSaved={onBudget} />
      ) : (
        plan.obstacle && (
          <p className="warning-text" role="status">
            {plan.obstacle}。
          </p>
        )
      )}
      <p id="image-price" className="hint">
        {isPaid ? (
          '真实花费，发出去之后不能取消。'
        ) : model.free ? (
          `${FREE_NOTE}。一次只画一张，多的排队，还在排队的能取消。`
        ) : (
          <>
            {model.missing ? '以前出好的图都还在。' : '现在是模拟的，图只用来走通流程，不看描述。'}
            <SettingsLink reference={reference}>
              {model.missing ? '去重新选图片模型' : '去选真实的图片模型'}
            </SettingsLink>
          </>
        )}
      </p>
    </section>
  );
}

/** 换造型时带上同一个人已经定稿的样子。写清楚是哪几张、多多少钱，能去掉。 */
function References({
  quote: { references, referenceCents },
  without,
  isFree,
  onChange,
}: {
  quote: ImageTargetQuote;
  isFree: boolean;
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
      <p className="hint">
        只照长相，不照衣服。{!isFree && `每带一张，每套多 ${formatYuan(referenceCents)}`}
      </p>
    </fieldset>
  );
}

/** 只有管理员能设置，别人看不到链接。 */
function SettingsLink({ reference, children }: { reference: Reference; children: string }) {
  const { user } = useSession();
  if (user.role !== 'admin') return null;
  return <Link to={modelSettingsPath('image', referencePath(reference))}>{children}</Link>;
}
