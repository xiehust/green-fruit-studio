import type { Provider, TextModelSettings } from '@green-fruit/shared';
import { CircleAlert, CircleCheck, Cpu, Pencil, Plug, Plus, Trash2 } from 'lucide-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import { Badge } from '../ui/Badge.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Switch } from '../ui/Field.tsx';
import { PanelHeader } from '../ui/Panel.tsx';
import { ago } from './describe.ts';
import {
  EditModelForm,
  formatUnitPrice,
  NewModelForm,
  PriceNotice,
  priceNoticeId,
} from './ModelForm.tsx';
import { type OfficialPrice, suspectPrice } from './unit-price.ts';

/** 一个供应商的模型。 */
export function ModelTable({
  provider,
  usedFor,
  testingId,
  cannotTest,
  busy,
  now,
  onChanged,
  onTest,
  onSetDisabled,
  onRemove,
}: {
  provider: Provider;
  /** 这个模型用在哪些用途上。 */
  usedFor: (model: TextModelSettings) => string[];
  testingId: string | null;
  /** 有别的原因现在不能测试，例如上面的修改还没保存。 */
  cannotTest: boolean;
  busy: boolean;
  now: number;
  onChanged: () => void;
  onTest: (model: TextModelSettings) => void;
  onSetDisabled: (model: TextModelSettings, disabled: boolean) => void;
  onRemove: (model: TextModelSettings) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<{ id: string; asUsd: boolean } | null>(null);
  const { models } = provider;
  /** 收起表单之后，焦点要回到哪个按钮：打开它的那一个。 */
  const returnTo = useRef<string | null>(null);
  const table = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 表单收起、按钮重新出现之后才能移过去
  useEffect(() => {
    const label = returnTo.current;
    if (!label) return;
    returnTo.current = null;
    for (const button of table.current?.querySelectorAll('button') ?? []) {
      if ((button.ariaLabel ?? button.textContent) === label) return button.focus();
    }
  }, [adding, editing]);
  return (
    <section ref={table} className="models-part" aria-label={`${provider.name} 的语言模型`}>
      <PanelHeader
        heading="h4"
        title="语言模型"
        note="单价由你填写，用来算花费；不填就只记用量"
        actions={
          !adding && (
            <Button size="small" icon={Plus} onClick={() => setAdding(true)}>
              添加模型
            </Button>
          )
        }
      />
      {adding && (
        <NewModelForm
          providerId={provider.id}
          protocol={provider.protocol}
          onDone={(created) => {
            setAdding(false);
            returnTo.current = '添加模型';
            if (created) onChanged();
          }}
        />
      )}
      {models.length === 0 && !adding && (
        <EmptyState icon={Cpu}>
          还没有模型。点“添加模型”，填供应商文档里的模型名，再测试连接。
        </EmptyState>
      )}
      {models.length > 0 && (
        <table className="table models-table">
          <thead>
            <tr>
              <th>模型</th>
              <th>能看图</th>
              <th>输入，元/百万 token</th>
              <th>输出，元/百万 token</th>
              <th>最近一次测试</th>
              <th>启用</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {models.map((model) => (
              <Fragment key={model.id}>
                <tr className={model.disabledAt ? 'off' : undefined}>
                  <td>
                    <span className="badges">
                      <strong>{model.name}</strong>
                      {usedFor(model).map((purpose) => (
                        <Badge key={purpose} tone="ok">
                          {purpose}
                        </Badge>
                      ))}
                    </span>
                  </td>
                  <td>{model.seesImages ? '能' : '不能'}</td>
                  <td className="nowrap">
                    <Price cents={model.inputPerMillionCents} />
                  </td>
                  <td className="nowrap">
                    <Price cents={model.outputPerMillionCents} />
                  </td>
                  <td>
                    <TestBadge model={model} testing={testingId === model.id} now={now} />
                  </td>
                  <td>
                    <Switch
                      checked={!model.disabledAt}
                      disabled={busy || testingId !== null}
                      onChange={(enabled) => onSetDisabled(model, !enabled)}
                    >
                      <span className="visually-hidden">启用 {model.name}</span>
                    </Switch>
                  </td>
                  <td>
                    <div className="row-actions">
                      <IconButton
                        icon={Plug}
                        size="small"
                        label={`测试 ${model.name}`}
                        disabled={
                          cannotTest || busy || testingId !== null || model.disabledAt !== null
                        }
                        onClick={() => onTest(model)}
                      />
                      <IconButton
                        icon={Pencil}
                        size="small"
                        label={`修改 ${model.name}`}
                        aria-expanded={editing?.id === model.id}
                        disabled={editing !== null}
                        onClick={() => setEditing({ id: model.id, asUsd: false })}
                      />
                      <IconButton
                        icon={Trash2}
                        size="small"
                        label={`删除 ${model.name}`}
                        disabled={busy || testingId !== null}
                        onClick={() => onRemove(model)}
                      />
                    </div>
                  </td>
                </tr>
                {editing?.id !== model.id && suspectPrice(model) && (
                  <tr className="model-note">
                    <td colSpan={7}>
                      <PriceNotice
                        id={priceNoticeId(model.id)}
                        official={suspectPrice(model) as OfficialPrice}
                        onFix={() => setEditing({ id: model.id, asUsd: true })}
                      />
                    </td>
                  </tr>
                )}
                {editing?.id === model.id && (
                  <tr className="model-edit">
                    <td colSpan={7}>
                      <EditModelForm
                        model={model}
                        protocol={provider.protocol}
                        asUsd={editing.asUsd}
                        onSaved={onChanged}
                        onClose={() => {
                          setEditing(null);
                          returnTo.current = `修改 ${model.name}`;
                        }}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

const Price = ({ cents }: { cents: number | null }) =>
  cents === null ? <span className="muted">没填</span> : formatUnitPrice(cents);

function TestBadge({
  model,
  testing,
  now,
}: {
  model: TextModelSettings;
  testing: boolean;
  now: number;
}) {
  if (testing) return <Badge tone="run">正在测试</Badge>;
  const test = model.lastTest;
  if (!test) return <span className="muted">没测试过</span>;
  return (
    <span className="badges">
      <Badge tone={test.ok ? 'ok' : 'bad'} icon={test.ok ? CircleCheck : CircleAlert}>
        {test.ok ? '正常' : '没有通过'}
      </Badge>
      <span className="muted nowrap">{ago(test.testedAt, now)}</span>
    </span>
  );
}
