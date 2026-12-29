import type { Protocol, TextModelSettings } from '@green-fruit/shared';
import { type FormEvent, useState } from 'react';
import { api } from '../api.ts';
import { budgetToInput, parseYuan } from '../budget.ts';
import { CreateProblems } from '../Problems.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { Button } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { Checkbox, TextField } from '../ui/Field.tsx';
import { useCreate } from '../useCreate.ts';
import { useVersionedForm } from '../useVersionedForm.ts';
import { PROTOCOL_GUIDES } from './describe.ts';

interface ModelForm {
  name: string;
  seesImages: boolean;
  /** 每百万 token 多少元。 */
  inputYuan: string;
  outputYuan: string;
}
const EMPTY: ModelForm = { name: '', seesImages: false, inputYuan: '', outputYuan: '' };

const toForm = (model: TextModelSettings): ModelForm => ({
  name: model.name,
  seesImages: model.seesImages,
  inputYuan: budgetToInput(model.inputPerMillionCents),
  outputYuan: budgetToInput(model.outputPerMillionCents),
});

type Content = Pick<
  TextModelSettings,
  'name' | 'seesImages' | 'inputPerMillionCents' | 'outputPerMillionCents'
>;
function toContent(form: ModelForm): { content: Content } | { problem: string } {
  const input = parseYuan(form.inputYuan, '输入单价');
  if ('problem' in input) return input;
  const output = parseYuan(form.outputYuan, '输出单价');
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

function ModelFields({
  form,
  onChange,
  protocol,
}: {
  form: ModelForm;
  onChange: (form: ModelForm) => void;
  protocol: Protocol;
}) {
  return (
    <>
      <div className="model-fields">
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
        <TextField
          label="输入单价（元/百万 token）"
          value={form.inputYuan}
          hint="可以不填"
          inputMode="decimal"
          autoComplete="off"
          onChange={(inputYuan) => onChange({ ...form, inputYuan })}
        />
        <TextField
          label="输出单价（元/百万 token）"
          value={form.outputYuan}
          hint="可以不填"
          inputMode="decimal"
          autoComplete="off"
          onChange={(outputYuan) => onChange({ ...form, outputYuan })}
        />
      </div>
      <p className="hint">
        单价照供应商的价目表填，按美元收费的先换算成人民币。两项都填了才能算出花费；不填就只记用量。
      </p>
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
        earlier={earlier && { name: earlier.name, path: `/models/${providerId}` }}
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
  onSaved,
  onClose,
}: {
  model: TextModelSettings;
  protocol: Protocol;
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
      <ModelFields form={editor.form} onChange={editor.edit} protocol={protocol} />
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
