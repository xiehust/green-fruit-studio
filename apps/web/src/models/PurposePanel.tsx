import type { ModelSettings, PurposeSettings } from '@green-fruit/shared';
import { FileText } from 'lucide-react';
import { useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { Problem } from '../Problems.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Select } from '../ui/Select.tsx';
import { notify } from '../ui/Toast.tsx';
import { isOff } from './describe.ts';

/** 每一步用哪个模型。选了马上生效。 */
export function PurposePanel({
  settings,
  onChanged,
}: {
  settings: ModelSettings;
  onChanged: () => Promise<void>;
}) {
  return (
    <section className="purposes" aria-labelledby="purposes-title">
      <header className="section-title">
        <h2 id="purposes-title">每一步用哪个模型</h2>
        <span className="muted">选了马上生效，不影响已经拆好的</span>
      </header>
      <div className="purpose-cards">
        {settings.purposes
          .filter(({ purpose }) => purpose === 'split_script')
          .map((purpose) => (
            <SplitScript
              key={purpose.purpose}
              purpose={purpose}
              settings={settings}
              onChanged={onChanged}
            />
          ))}
      </div>
    </section>
  );
}

function SplitScript({
  purpose,
  settings,
  onChanged,
}: {
  purpose: PurposeSettings;
  settings: ModelSettings;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const models = settings.providers.flatMap((provider) =>
    provider.models.map((model) => ({ provider, model, off: isOff(provider, model) })),
  );
  const current = models.find(({ model }) => model.id === purpose.modelId);

  async function choose(id: string) {
    if (id === (purpose.modelId ?? '')) return;
    setBusy(true);
    setProblem('');
    try {
      await api('PATCH', `/api/purposes/${purpose.purpose}`, {
        body: {
          version: purpose.version,
          saveId: crypto.randomUUID(),
          modelId: id === '' ? null : id,
        },
      });
      const chosen = models.find(({ model }) => model.id === id);
      notify(`拆剧本改用${chosen ? ` ${chosen.model.name}` : '模拟模型'}`);
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setProblem(
        error.code === 'version_conflict'
          ? '刚在别的页面改过，下面是最新的选择。要换的话请再选一次。'
          : error.uncertain
            ? `不确定有没有改成功，请看下面现在的选择：${error.message}`
            : `没有改成功：${error.message}`,
      );
    }
    await onChanged();
    setBusy(false);
  }

  return (
    <section className="purpose" aria-label="拆剧本" inert={busy}>
      <h3>
        <FileText size={15} aria-hidden />
        拆剧本
      </h3>
      <p className="muted">把剧本拆成场和镜头。台词由程序逐字核对，模型改不了原文。</p>
      <Problem text={problem} />
      <Select
        label="用哪个模型"
        value={purpose.modelId ?? ''}
        options={[
          { value: '', label: '模拟模型（不联网，不花钱）' },
          ...models
            .filter(({ model, off }) => !off || model.id === purpose.modelId)
            .map(({ provider, model, off }) => ({
              value: model.id,
              label: `${provider.name} · ${model.name}${off ? '（已停用）' : ''}`,
            })),
        ]}
        onChange={(id) => void choose(id)}
      />
      {!current && (
        <p className="hint">
          还没有选模型，所以用模拟模型：它只认剧本的格式，不理解剧情，画面描述直接照抄原文。
        </p>
      )}
      {current?.off && (
        <Notice tone="warning">
          <p>这个模型或它的供应商已经停用，现在不能拆剧本。请恢复它，或者换一个。</p>
        </Notice>
      )}
      {current && !current.off && !current.model.lastTest?.ok && (
        <p className="hint warning-text">
          {current.model.lastTest ? '这个模型最近一次测试没有通过' : '这个模型还没有测试过'}
          ，先测试连接再用更稳妥。
        </p>
      )}
      {current?.model.lastTest?.ok && !current.off && (
        <p className="hint">
          {current.model.inputPerMillionCents === null ||
          current.model.outputPerMillionCents === null
            ? '没有填齐单价，只记用量，不算花费。'
            : '花费按你填的单价和实际用量算。'}
        </p>
      )}
    </section>
  );
}
