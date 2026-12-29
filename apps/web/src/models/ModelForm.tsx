import { type Protocol, type TextModelSettings, YUAN_PER_USD } from '@green-fruit/shared';
import { type FormEvent, useEffect, useState } from 'react';
import { api } from '../api.ts';
import { budgetToInput } from '../budget.ts';
import { CreateProblems } from '../Problems.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { Button } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { Checkbox, Segmented, TextField } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { useCreate } from '../useCreate.ts';
import { useVersionedForm } from '../useVersionedForm.ts';
import { PROTOCOL_GUIDES } from './describe.ts';
import {
  formatUsd,
  type OfficialPrice,
  type PriceForm,
  parseUnitPrice,
  suspectPrice,
} from './unit-price.ts';

interface ModelForm {
  name: string;
  seesImages: boolean;
  /**
   * 金额、币种和汇率放在同一个字段里。合并别处的修改时是一个字段一个字段挑的，分开放就会把存下的 40 元
   * 配上还没保存的“美元”，又乘一次汇率。
   */
  price: PriceForm;
}
/** 存下来的总是人民币，所以打开时也按人民币显示。 */
const inYuan = (input: number | null, output: number | null): PriceForm => ({
  currency: 'cny',
  rate: String(YUAN_PER_USD),
  input: budgetToInput(input),
  output: budgetToInput(output),
});
const EMPTY: ModelForm = { name: '', seesImages: false, price: inYuan(null, null) };

const toForm = (model: TextModelSettings): ModelForm => ({
  name: model.name,
  seesImages: model.seesImages,
  price: inYuan(model.inputPerMillionCents, model.outputPerMillionCents),
});

type Content = Pick<
  TextModelSettings,
  'name' | 'seesImages' | 'inputPerMillionCents' | 'outputPerMillionCents'
>;
function toContent(form: ModelForm): { content: Content } | { problem: string } {
  const { price } = form;
  const input = parseUnitPrice(price.input, '输入单价', price);
  if ('problem' in input) return input;
  const output = parseUnitPrice(price.output, '输出单价', price);
  if ('problem' in output) return output;
  return {
    content: {
      name: form.name.trim(),
      seesImages: form.seesImages,
      inputPerMillionCents: input.cents,
      outputPerMillionCents: output.cents,
    },
  };
}

function toChanges(form: ModelForm, saved: TextModelSettings) {
  const result = toContent(form);
  if ('problem' in result) return result;
  const changed = Object.entries(result.content).filter(
    ([field, value]) => value !== saved[field as keyof Content],
  );
  return { changes: Object.fromEntries(changed) };
}

export const formatUnitPrice = (cents: number | null) =>
  cents === null ? '没填' : `${budgetToInput(cents)} 元`;

const describe = (model: TextModelSettings) => [
  { label: '模型名', value: model.name },
  { label: '能看图', value: model.seesImages ? '能' : '不能' },
  { label: '输入单价', value: formatUnitPrice(model.inputPerMillionCents) },
  { label: '输出单价', value: formatUnitPrice(model.outputPerMillionCents) },
];

/** 单价旁边的提醒的编号，用途的卡片上能直接跳过来。 */
export const priceNoticeId = (modelId: string) => `price-${modelId}`;

/** 填的单价比官方的低很多，多半是把美元当成了元。只提醒，不拦着：可能有自己谈的折扣。 */
export function PriceNotice({
  official,
  id,
  onFix,
}: {
  official: OfficialPrice;
  id?: string;
  onFix: () => void;
}) {
  return (
    <div id={id} tabIndex={id ? -1 : undefined} className="price-notice">
      <Notice tone="warning">
        <p>
          <strong>单价可能填成了美元。</strong>
          这里的单位是元。官方价格是每百万 token 输入 {formatUsd(official.input)}、输出{' '}
          {formatUsd(official.output)}，约 {formatUnitPrice(official.input * YUAN_PER_USD)}和{' '}
          {formatUnitPrice(official.output * YUAN_PER_USD)}
          。按现在填的算，花费只显示实际的几分之一。
        </p>
        <div className="actions">
          <Button size="small" onClick={onFix}>
            这是美元，帮我换算
          </Button>
        </div>
      </Notice>
    </div>
  );
}

/** 两个单价，按人民币或者美元填。存下来的总是人民币。 */
function PriceFields({
  form,
  onChange,
  isSaved,
}: {
  form: ModelForm;
  onChange: (form: ModelForm) => void;
  /** 改的是已经在用的模型。 */
  isSaved: boolean;
}) {
  const { price } = form;
  const change = (changes: Partial<PriceForm>) =>
    onChange({ ...form, price: { ...price, ...changes } });
  const isUsd = price.currency === 'usd';
  const unit = isUsd ? '美元/百万 token' : '元/百万 token';
  const hintOf = (text: string) => {
    const parsed = parseUnitPrice(text, '', price);
    if (!isUsd || text.trim() === '') return '可以不填';
    return 'cents' in parsed ? `存成 ${formatUnitPrice(parsed.cents)}` : '还不能换算';
  };
  const content = toContent(form);
  const official = !isUsd && 'content' in content ? suspectPrice(content.content) : null;
  return (
    <>
      <div className="price-fields">
        <Segmented
          label="单价按什么填"
          value={price.currency}
          options={[
            { value: 'cny', label: '人民币' },
            { value: 'usd', label: '美元' },
          ]}
          // 数字不动，只换单位：多半是照着美元的价目表填好了才发现。
          onChange={(currency) => change({ currency })}
        />
        <TextField
          label={`输入单价（${unit}）`}
          value={price.input}
          hint={hintOf(price.input)}
          inputMode="decimal"
          autoComplete="off"
          onChange={(input) => change({ input })}
        />
        <TextField
          label={`输出单价（${unit}）`}
          value={price.output}
          hint={hintOf(price.output)}
          inputMode="decimal"
          autoComplete="off"
          onChange={(output) => change({ output })}
        />
        {isUsd && (
          <TextField
            label="汇率（1 美元等于多少元）"
            value={price.rate}
            hint="比实际的高一点，宁可多算"
            inputMode="decimal"
            autoComplete="off"
            onChange={(rate) => change({ rate })}
          />
        )}
      </div>
      {official && <PriceNotice official={official} onFix={() => change({ currency: 'usd' })} />}
      <p className="hint">
        照供应商的价目表填，是每一百万 token 的价钱。两项都填了才能算出花费；不填就只记用量。
        {isSaved && '改了只影响以后的花费，已经记下的不会重算。'}
      </p>
    </>
  );
}

function ModelFields({
  form,
  onChange,
  protocol,
  isSaved = false,
}: {
  form: ModelForm;
  onChange: (form: ModelForm) => void;
  protocol: Protocol;
  isSaved?: boolean;
}) {
  return (
    <>
      <div>
        <TextField
          label="模型名"
          value={form.name}
          hint={PROTOCOL_GUIDES[protocol].model}
          autoComplete="off"
          spellCheck={false}
          maxLength={300}
          required
          // 是用户自己点了“添加模型”或“修改”，接着就要填。
          autoFocus
          onChange={(name) => onChange({ ...form, name })}
        />
      </div>
      <PriceFields form={form} onChange={onChange} isSaved={isSaved} />
      <Checkbox
        checked={form.seesImages}
        onChange={(seesImages) => onChange({ ...form, seesImages })}
      >
        这个模型能看图
      </Checkbox>
    </>
  );
}

export function NewModelForm({
  providerId,
  protocol,
  onDone,
}: {
  providerId: string;
  protocol: Protocol;
  /** 建好或取消之后。 */
  onDone: (created: boolean) => void;
}) {
  const [form, setForm] = useState(EMPTY);
  const { create, busy, problem, setProblem, earlier } = useCreate<TextModelSettings>(
    `/api/providers/${providerId}/models`,
    form,
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    const result = toContent(form);
    if ('problem' in result) return setProblem(result.problem);
    if (await create(result.content)) onDone(true);
  }
  return (
    <form className="model-form" aria-label="添加模型" onSubmit={submit} inert={busy}>
      <ModelFields form={form} onChange={setForm} protocol={protocol} />
      <CreateProblems
        problem={problem}
        earlier={earlier && { name: earlier.name, path: `/models/text/${providerId}` }}
      />
      <div className="actions">
        <Button type="submit" variant="primary" disabled={busy}>
          添加
        </Button>
        <Button variant="quiet" onClick={() => onDone(false)}>
          取消
        </Button>
      </div>
    </form>
  );
}

export function EditModelForm({
  model,
  protocol,
  asUsd,
  onSaved,
  onClose,
}: {
  model: TextModelSettings;
  protocol: Protocol;
  /** 打开时就把填过的数字当成美元。 */
  asUsd: boolean;
  onSaved: () => void;
  onClose: () => void;
}) {
  const confirm = useConfirm();
  const editor = useVersionedForm<TextModelSettings, ModelForm>({
    loaded: model,
    toForm,
    toChanges,
    send: (body) => api('PATCH', `/api/text-models/${model.id}`, { body }),
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在打开时换一次
  useEffect(() => {
    const { form, edit } = editor;
    if (asUsd) edit({ ...form, price: { ...form.price, currency: 'usd' } });
  }, []);
  return (
    <form
      className="model-form"
      aria-label={`修改 ${model.name}`}
      onSubmit={async (event) => {
        event.preventDefault();
        await editor.save();
        onSaved();
      }}
    >
      <ModelFields form={editor.form} onChange={editor.edit} protocol={protocol} isSaved />
      <SaveSection editor={editor} describe={describe} />
      <div className="actions">
        <Button
          variant="quiet"
          disabled={editor.saving}
          onClick={async () => {
            if (
              editor.changed &&
              !(await confirm({
                title: '有未保存的修改',
                body: '关闭后会丢失。确定要关闭吗？',
                confirm: '关闭，不保存',
                cancel: '接着改',
                danger: true,
              }))
            )
              return;
            onClose();
          }}
        >
          关闭
        </Button>
      </div>
    </form>
  );
}
