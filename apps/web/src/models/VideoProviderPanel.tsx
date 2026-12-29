import {
  PROTOCOL_LABELS,
  type Provider,
  type VideoModelOption,
  type VideoProviderTest,
} from '@green-fruit/shared';
import { Ban, CircleAlert, CircleCheck, Ellipsis, Plug, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { describeModel } from '../generate/VideoModels.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { formatYuan } from '../money.ts';
import { Problem } from '../Problems.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { Menu, MenuItem } from '../ui/Menu.tsx';
import { Notice } from '../ui/Notice.tsx';
import { useLoad } from '../useLoad.ts';
import { describeProvider } from './describe.ts';
import { KeyFields, ProviderFields } from './ProviderFields.tsx';
import { ProviderMark } from './ProviderMark.tsx';
import { describeSaved } from './ProviderPanel.tsx';
import { type ProviderEditor, toForm } from './useProviderEditor.ts';

/** 选中的视频供应商。地址和模型都是固定的，所以只有名称和密钥，测试只查余额，不花钱。 */
export function VideoProviderPanel({
  provider,
  editor,
  keyProblem,
  busy,
  now,
  onSaved,
  onSetDisabled,
  onRemove,
}: {
  provider: Provider;
  editor: ProviderEditor;
  keyProblem: string | null;
  busy: boolean;
  now: number;
  onSaved: () => void;
  onSetDisabled: (disabled: boolean) => void;
  onRemove: () => void;
}) {
  const { tone, full } = describeProvider(provider, now);
  const disabled = provider.disabledAt !== null;
  const [testing, setTesting] = useState(false);
  const [problem, setProblem] = useState('');
  /** 最近一次测试，以及测的是哪一版设置。换了密钥之后，以前的结果不算。 */
  const [test, setTest] = useState<{ version: number; result: VideoProviderTest } | null>(null);
  const result = test?.version === provider.version ? test.result : null;

  async function runTest() {
    setTesting(true);
    setProblem('');
    setTest(null);
    try {
      const { version } = provider;
      const found = await api<VideoProviderTest>('POST', `/api/providers/${provider.id}/test`);
      setTest({ version, result: found });
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setProblem(`没有测成：${error.message}。查余额不花钱，可以再试一次`);
    } finally {
      setTesting(false);
    }
  }

  return (
    <>
      <section className="panel provider" aria-label="连接方式">
        <header className="provider-header">
          <ProviderMark kind={provider.protocol} name={provider.name} size="large" />
          <div className="provider-title">
            <h1>
              {provider.name}
              <Badge tone={tone} icon={tone === 'bad' ? CircleAlert : undefined}>
                {full}
              </Badge>
            </h1>
            <p className="muted">
              {PROTOCOL_LABELS[provider.protocol]} · {provider.baseUrl}
            </p>
          </div>
          <Button
            icon={Plug}
            disabled={testing || busy || editor.changed}
            aria-describedby="test-note"
            onClick={() => void runTest()}
          >
            {testing ? '正在查余额…' : '测试连接'}
          </Button>
          <Menu
            align="end"
            trigger={<IconButton icon={Ellipsis} label="更多操作" disabled={busy || testing} />}
          >
            <MenuItem icon={disabled ? RotateCcw : Ban} onSelect={() => onSetDisabled(!disabled)}>
              {disabled ? '恢复使用' : '停用供应商'}
            </MenuItem>
            <MenuItem icon={Trash2} danger onSelect={onRemove}>
              删除供应商
            </MenuItem>
          </Menu>
        </header>
        <p className="hint test-note" id="test-note">
          {editor.changed ? '有修改还没保存，先保存再测试' : '测试只查一次账户余额，不花钱。'}
        </p>
        {/* 始终是同一个元素，只换里面的内容，读屏软件才会念出来。 */}
        <div role="status">
          {result && (
            <p className={result.ok ? 'balance' : 'balance failed'}>
              {result.ok ? (
                <CircleCheck size={16} aria-hidden />
              ) : (
                <CircleAlert size={16} aria-hidden />
              )}
              <span>
                {result.message}
                {result.balanceCents !== null && (
                  <>
                    ，账户余额 <strong>{formatYuan(result.balanceCents)}</strong>
                  </>
                )}
              </span>
            </p>
          )}
        </div>
        <Problem text={problem} />
        {disabled && (
          <Notice tone="info">
            <p>
              停用之后不能再提交新的任务，还在排队、没有发给供应商的也会结束。已经提交的照常查询和下载，因为可能已经花了钱。
            </p>
          </Notice>
        )}
        <form
          className="group"
          onSubmit={async (event) => {
            event.preventDefault();
            await editor.save();
            onSaved();
          }}
        >
          <ProviderFields
            form={editor.form}
            original={toForm(editor.saved)}
            onChange={editor.edit}
          />
          <KeyFields
            auth={editor.form.auth}
            protocol={editor.form.protocol}
            saved={editor.saved.key}
            keyProblem={keyProblem}
            value={editor.key}
            onChange={editor.changeKey}
            replacing={editor.replacing}
            onReplace={editor.replace}
            onKeep={editor.keepSavedKey}
          />
          {editor.replacing && (
            <p className="hint">
              还有任务在等结果时，请只换同一个账户的密钥。换成别的账户，正在等的任务会查不到，要换回来才能接着查。
            </p>
          )}
          <SaveSection editor={editor} describe={describeSaved} />
        </form>
      </section>
      <VideoModelList />
    </>
  );
}

/** 有哪些模型、怎么收费。去哪里选也写在这里。 */
function VideoModelList() {
  const { state, reload } = useLoad<VideoModelOption[]>('/api/video-models');
  return (
    <section className="panel" aria-labelledby="video-models-title">
      <header className="panel-header">
        <h2 id="video-models-title">视频模型</h2>
        <span className="muted">在作品设置里选默认的，也可以在镜头里另选</span>
      </header>
      <LoadedView state={state} reload={reload}>
        {(models) => (
          <>
            {models
              .filter((model) => !model.simulated)
              .map((model) => (
                <article key={model.id} className="video-model" aria-label={model.label}>
                  <h3>{model.label}</h3>
                  <p className="muted">{describeModel(model)}</p>
                  <dl className="pairs">
                    {model.modes.map((mode) => (
                      <div key={mode.mode}>
                        <dt>{mode.label}</dt>
                        <dd>
                          {mode.priceNote}。{mode.waitNote}
                          {mode.maxWaitHours !== null && `，最晚 ${mode.maxWaitHours} 小时`}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </article>
              ))}
          </>
        )}
      </LoadedView>
    </section>
  );
}
