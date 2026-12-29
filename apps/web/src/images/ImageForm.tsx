import {
  hasSheet,
  IMAGE_NOTE_MAX_LENGTH,
  IMAGE_SCENARIOS,
  IMAGE_TARGET_LABELS,
  IMAGE_TEXT_MAX_LENGTH,
  IMAGES_AT_ONCE_MAX,
  type ImageGeneration,
  type ImagePromptSubmission,
  type ImageSubmission,
  type ImageTarget,
  type Reference,
  type Scenario,
  SHEET_FIGURES,
  SHEET_HAIRS,
  SHEET_LABELS,
  SHEET_OUTFITS,
  type SheetChoice,
} from '@green-fruit/shared';
import { Languages, Sparkles, Wallet } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { BudgetSummary } from '../BudgetSummary.tsx';
import { useRealModelConfirm } from '../generate/useRealModelConfirm.ts';
import { imageModelSettingsPath } from '../links.ts';
import { formatPrice, formatYuan } from '../money.ts';
import { Problem } from '../Problems.tsx';
import { ScenarioSelect } from '../ScenarioSelect.tsx';
import { useSession } from '../session.tsx';
import { UnconfirmedNotice } from '../UnconfirmedNotice.tsx';
import { Button } from '../ui/Button.tsx';
import { Segmented, TextArea, TextField } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { useUnsaved } from '../unsaved.tsx';
import { useSubmission } from '../useSubmission.ts';
import { sheetUrl } from './sheets.ts';

export const COUNTS = Array.from({ length: IMAGES_AT_ONCE_MAX }, (_, index) => ({
  value: String(index + 1),
  label: `${index + 1} 张`,
}));

type Draft = ImageGeneration['draft'];
type Written = Pick<Draft, 'description' | 'avoid' | 'sheet'>;
const writtenOf = ({ description, avoid, sheet }: Draft): Written => ({
  description,
  avoid,
  sheet,
});
const isSame = (one: Written, other: Written) => JSON.stringify(one) === JSON.stringify(other);

/** 写提示词，看报价，出图。英文可以由文字模型整理，也可以自己写。 */
export function ImageForm({
  state,
  reference,
  target,
  url,
  unsaved,
  stale,
  read,
}: {
  state: ImageGeneration;
  reference: Reference;
  target: ImageTarget;
  url: string;
  unsaved: boolean;
  stale: string;
  read: () => Promise<boolean>;
}) {
  const { model, writer, draft, budget, jobs } = state;
  const quote = state.targets.find((one) => one.target === target);
  const workId = reference.work.id;

  // 表单从哪一份英文开始写的。整理好了新的就换过去；自己正在写的，不会被别处的改动盖掉。
  const [base, setBase] = useState(draft);
  const [written, setWritten] = useState(() => writtenOf(draft));
  const [layout, setLayout] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [count, setCount] = useState('2');
  const [scenario, setScenario] = useState<Scenario>('success');
  const lastPrompt = jobs.find((job) => job.kind === 'image_prompt');
  const isWriting = lastPrompt?.status === 'queued' || lastPrompt?.status === 'submitting';
  /** 在这一页点过“整理”，写好之后要换上去。 */
  const [isExpecting, setExpecting] = useState(false);
  const changed = !isSame(written, writtenOf(base));
  useUnsaved(changed || note !== '');
  if (draft.jobId !== base.jobId) {
    // 出过图之后，草稿就是刚才用的那一份，不再算没保存。
    if (!changed || isExpecting || isSame(written, writtenOf(draft))) {
      setBase(draft);
      setWritten(writtenOf(draft));
      if (isExpecting) setNote('');
      setExpecting(false);
    }
  } else if (isExpecting && lastPrompt?.status === 'failed') setExpecting(false);
  const change = (next: Partial<Written>) => setWritten({ ...written, ...next });

  const defaultLayout = quote?.layouts[written.sheet.figure] ?? '';
  // 换一种图，版式也要跟着换。
  // biome-ignore lint/correctness/useExhaustiveDependencies: target 变化表示要重新开始
  useEffect(() => setLayout(null), [target]);

  const confirmReal = useRealModelConfirm(workId, budget.limitCents);
  const prompts = useSubmission(`${url}/image-prompts`, jobs, read);
  const images = useSubmission(`${url}/generated-images`, jobs, read);
  const blocked = stale !== '' || prompts.blocked || images.blocked;
  const busy = prompts.busy || images.busy;
  const cents = (quote?.cents ?? 0) * Number(count);
  const isReal = !model.simulated;

  async function write() {
    if (!writer) return;
    const { description, avoid } = written;
    const body: Omit<ImagePromptSubmission, 'requestId'> = {
      fingerprint: writer.fingerprint,
      note: note.trim(),
      current: { description, avoid },
    };
    setExpecting(true);
    await prompts.submit(body, `整理提示词，${describeWriting(writer.cents)}`);
  }
  async function generate() {
    if (!quote) return;
    const pay = `花 ${formatYuan(cents)} 出图`;
    const agree = await confirmReal(model, { risks: '', confirm: pay });
    if (!agree) return;
    agree.remember();
    const body: Omit<ImageSubmission, 'requestId'> = {
      fingerprint: quote.fingerprint,
      target,
      description: written.description.trim(),
      layout: (layout ?? defaultLayout).trim(),
      avoid: written.avoid.trim(),
      sheet: target === 'sheet' ? written.sheet : null,
      count: Number(count),
      ...(isReal ? {} : { scenario }),
    };
    const price = formatPrice(cents, model.simulated);
    await images.submit(body, `${IMAGE_TARGET_LABELS[target]} ${count} 张，${price}`);
  }

  const obstacle = quote?.problem ?? '';
  const isEmpty = written.description.trim() === '';
  return (
    <div className="image-form">
      {state.sourceProblem && (
        <Notice tone="error">
          <p>{state.sourceProblem}。</p>
        </Notice>
      )}
      <section className="stack" aria-label="提示词">
        <header className="section-title">
          <h3>提示词</h3>
          <span className="muted">图片模型只认英文</span>
        </header>
        {writer ? (
          <div className="image-writer">
            <TextField
              label={
                written.description ? '想改哪里（可以写中文）' : '另外的要求（可以写中文，可不填）'
              }
              value={note}
              onChange={setNote}
              maxLength={IMAGE_NOTE_MAX_LENGTH}
              placeholder="例如：大衣再长一点，领子立起来"
            />
            <Button
              icon={Languages}
              variant={writer.cents ? 'paid' : undefined}
              disabled={
                blocked ||
                busy ||
                isWriting ||
                unsaved ||
                writer.problem !== null ||
                state.sourceProblem !== null ||
                budget.limitCents === null
              }
              onClick={() => void write()}
            >
              {isWriting
                ? '正在整理…'
                : written.description
                  ? '重新整理成英文'
                  : '把描述整理成英文'}
            </Button>
            <p className="hint">
              用 {writer.label}，{describeWriting(writer.cents)}。发出去之后不能取消
              {unsaved && '。描述有没保存的修改，请先保存'}
              {writer.problem && `。现在用不了：${writer.problem}`}
            </p>
          </div>
        ) : (
          <p className="hint">
            还没有选语言模型，请自己写英文。
            <SettingsLink reference={reference}>去选一个，让它把中文整理成英文</SettingsLink>
          </p>
        )}
        {lastPrompt?.status === 'failed' && (
          <Notice tone="error">
            <p>
              没有整理好：{lastPrompt.problem}。
              {lastPrompt.costState === 'released'
                ? '没有花钱。'
                : `记下花费 ${formatYuan(lastPrompt.costCents)}。`}
            </p>
          </Notice>
        )}
        {draft.outdated && !isWriting && (
          <Notice tone="warning">
            <p>描述或画风改过了，下面的英文还是按以前的写的。</p>
          </Notice>
        )}
        <Problem text={prompts.problem} />
        <UnconfirmedNotice unconfirmed={prompts.unconfirmed} busy={busy} />
        <TextArea
          label={reference.kind === 'look' ? '长什么样，穿什么（英文）' : '是什么地方（英文）'}
          hint="用逗号隔开的短语。要紧的写成 (red scarf:1.4)，数字越大越听话，最多 1.6 左右。"
          rows={4}
          value={written.description}
          onChange={(description) => change({ description })}
          maxLength={IMAGE_TEXT_MAX_LENGTH}
          readOnly={isWriting}
          lang="en"
          placeholder={
            reference.kind === 'look'
              ? 'young woman aged 20, (long straight black hair:1.4), (beige wool coat:1.5), white sneakers'
              : 'old railway platform after rain, night, (one warm lamp:1.3), rusty bench'
          }
        />
        <TextArea
          label="不要出现的（英文）"
          value={written.avoid}
          onChange={(avoid) => change({ avoid })}
          maxLength={IMAGE_TEXT_MAX_LENGTH}
          readOnly={isWriting}
          lang="en"
        />
        <details>
          <summary>版式和画法，一般不用改</summary>
          <div className="stack below">
            <TextArea
              label="版式和画法（英文）"
              hint="加在最前面。画风按作品的画风类型写；画风描述里的内容，整理时写进上面那一段。"
              rows={3}
              value={layout ?? defaultLayout}
              onChange={setLayout}
              maxLength={IMAGE_TEXT_MAX_LENGTH}
              lang="en"
            />
            {layout !== null && layout !== defaultLayout && (
              <div className="actions">
                <Button size="small" onClick={() => setLayout(null)}>
                  恢复原来的
                </Button>
              </div>
            )}
          </div>
        </details>
      </section>
      {target === 'sheet' ? (
        <SheetPicker value={written.sheet} onChange={(sheet) => change({ sheet })} />
      ) : (
        quote?.basis && <p className="muted">{quote.basis}画，这样全剧的画风一致。</p>
      )}
      <section className="stack" aria-label="报价">
        <Segmented label="一次出几张" value={count} options={COUNTS} onChange={setCount} />
        {model.notice && (
          <Notice tone="warning">
            <p>{model.notice}。</p>
          </Notice>
        )}
        <p className="muted">
          用 {model.label}
          {model.where && `（${model.where}）`}，{model.priceNote}。
          {model.simulated && (
            <>
              现在是模拟的，图只用来走通流程。
              <SettingsLink reference={reference}>去选真实的图片模型</SettingsLink>
            </>
          )}
        </p>
        <BudgetSummary budget={budget} workId={workId} real={isReal} />
        <Problem text={images.problem} />
        <UnconfirmedNotice unconfirmed={images.unconfirmed} busy={busy} />
        {obstacle && !state.sourceProblem && (
          <Notice tone="warning">
            <p>现在不能出图：{obstacle}。</p>
          </Notice>
        )}
        {isReal && (
          <p className="paid-note">
            <Wallet size={15} aria-hidden />
            <span>
              <strong>这是真实花费：</strong>每出好一张，从供应商账户扣{' '}
              {formatYuan(quote?.cents ?? 0)}
              。还在排队的能取消，发出去之后不能。
            </span>
          </p>
        )}
        <div className="actions submit">
          <Button
            size="large"
            icon={isReal ? Wallet : Sparkles}
            variant={isReal ? 'paid' : 'primary'}
            disabled={
              blocked ||
              busy ||
              isWriting ||
              isEmpty ||
              obstacle !== '' ||
              budget.limitCents === null
            }
            onClick={() => void generate()}
          >
            {isReal
              ? `花 ${formatYuan(cents)} 出 ${count} 张${IMAGE_TARGET_LABELS[target]}`
              : `出 ${count} 张${IMAGE_TARGET_LABELS[target]}，预计 ${formatPrice(cents, true)}`}
          </Button>
          {!isReal && (
            <ScenarioSelect options={IMAGE_SCENARIOS} value={scenario} onChange={setScenario} />
          )}
          {isEmpty && <span className="muted">先写好英文的提示词</span>}
        </div>
      </section>
    </div>
  );
}

const describeWriting = (cents: number | null) =>
  cents === null ? '没有填单价，只记用量' : `大约 ${formatYuan(cents)}`;

/** 只有管理员能设置，别人看不到链接。 */
function SettingsLink({ reference, children }: { reference: Reference; children: string }) {
  const { user } = useSession();
  if (user.role !== 'admin') return null;
  return <Link to={imageModelSettingsPath(reference)}>{children}</Link>;
}

/** 底图决定身材、衣服的长短和头发的轮廓，出来的图跟着它走。 */
function SheetPicker({
  value,
  onChange,
}: {
  value: SheetChoice;
  onChange: (sheet: SheetChoice) => void;
}) {
  const pick = (part: Partial<SheetChoice>) => {
    const next = { ...value, ...part };
    onChange(hasSheet(next) ? next : { ...next, outfit: 'coat' });
  };
  return (
    <section className="sheet-picker" aria-label="底图">
      <img src={sheetUrl(value)} alt="现在的底图" width={1800} height={1200} />
      <div className="stack">
        <h3>底图</h3>
        <p className="hint">人的身材、衣服的长短和头发的轮廓照着它画，请选最像的。</p>
        <Segmented
          label="谁"
          value={value.figure}
          options={SHEET_FIGURES.map((one) => ({ value: one, label: SHEET_LABELS.figure[one] }))}
          onChange={(figure) => pick({ figure })}
        />
        <Segmented
          label="衣服"
          value={value.outfit}
          options={SHEET_OUTFITS.filter((outfit) => hasSheet({ ...value, outfit })).map((one) => ({
            value: one,
            label: SHEET_LABELS.outfit[one],
          }))}
          onChange={(outfit) => pick({ outfit })}
        />
        <Segmented
          label="头发"
          value={value.hair}
          options={SHEET_HAIRS.map((one) => ({ value: one, label: SHEET_LABELS.hair[one] }))}
          onChange={(hair) => pick({ hair })}
        />
      </div>
    </section>
  );
}
