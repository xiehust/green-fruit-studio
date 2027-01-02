import type { ModelSettings, Provider } from '@green-fruit/shared';
import { Check, CircleHelp, Plus, ShieldCheck, Undo2 } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { useNow } from '../ago.ts';
import { PageBoundary } from '../shell/PageBoundary.tsx';
import { Badge } from '../ui/Badge.tsx';
import { ButtonLink } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { Notice } from '../ui/Notice.tsx';
import { defaultModelId, describeReturn, returnPath } from './describe.ts';
import {
  isSpeechBroken,
  KIND_LABELS,
  kindsOf,
  type ModelKind,
  musicProviders,
  speechProvider,
} from './kinds.ts';
import { ProviderMark } from './ProviderMark.tsx';
import { ProviderSection } from './ProviderSection.tsx';
import { PurposeCards } from './PurposeCards.tsx';

/** 一类模型：每个用途用哪个在前，能提供这一类的供应商和模型在后。 */
export function KindPage({
  kind,
  settings,
  refresh,
  search,
}: {
  kind: ModelKind;
  settings: ModelSettings;
  refresh: () => Promise<void>;
  search: string;
}) {
  const { id } = useParams();
  const now = useNow();
  const label = KIND_LABELS[kind];
  const providers = settings.providers.filter(({ protocol }) =>
    kindsOf(protocol, settings).includes(kind),
  );
  const opened = providers.find((provider) => provider.id === id);
  return (
    <>
      <Ready kind={kind} settings={settings} search={search} />
      <PurposeCards kind={kind} settings={settings} onChanged={refresh} />
      <section className="purposes" aria-labelledby="providers-title">
        <header className="section-title">
          <h2 id="providers-title">
            {label}供应商{kind === 'speech' || kind === 'music' ? '' : '和模型'}
          </h2>
          <div className="section-actions">
            <ButtonLink to={{ pathname: `/models/${kind}/new`, search }} size="small" icon={Plus}>
              添加供应商
            </ButtonLink>
          </div>
        </header>
        {id && !opened && (
          <Notice tone="warning">
            <p>
              没有这个供应商，它可能刚被删除，或者不提供{label}模型。
              <Link to={{ pathname: `/models/${kind}`, search }}>看现在有的</Link>
            </p>
          </Notice>
        )}
        {kind === 'text' && opened && (
          <SetupSteps provider={opened} defaultId={defaultModelId(settings)} />
        )}
        {providers.map((provider) => (
          // 一家显示不出来时，不影响别的。
          <PageBoundary key={provider.id} resetKey={`${kind}/${id}`} onRetry={refresh}>
            <ProviderSection
              kind={kind}
              provider={provider}
              settings={settings}
              refresh={refresh}
              open={provider === opened}
              search={search}
              now={now}
            />
          </PageBoundary>
        ))}
        {kind !== 'music' && <SimulatedModel kind={kind} />}
      </section>
      {providers.length > 0 && <Promises />}
    </>
  );
}

const speechReady = (settings: ModelSettings) => {
  const provider = speechProvider(settings);
  return provider !== undefined && !isSpeechBroken(provider);
};

/** 从别的页面过来设置的，设置好了就告诉他可以回去。 */
function Ready({
  kind,
  settings,
  search,
}: {
  kind: ModelKind;
  settings: ModelSettings;
  search: string;
}) {
  const back = returnPath(search);
  if (!back) return null;
  const splitter = settings.providers
    .filter(({ disabledAt }) => !disabledAt)
    .flatMap(({ models }) => models)
    .find(({ id, disabledAt }) => id === defaultModelId(settings) && !disabledAt);
  const done: Record<ModelKind, string | false | undefined> = {
    text: splitter?.lastTest?.ok && `拆剧本会用 ${splitter.name}。`,
    image: settings.purposes.some(({ image }) => image) && '出图会用选好的模型。',
    video:
      settings.videoModels.some(({ simulated, available }) => !simulated && available) &&
      '现在可以选真实的视频模型了。',
    music:
      musicProviders(settings).some(({ disabledAt }) => !disabledAt) && '现在可以在“音乐”页做了。',
    speech: speechReady(settings) && '现在可以给角色选真的音色了，选好之后生成的配音就是真的声音。',
  };
  if (!done[kind]) return null;
  return (
    <Notice tone="success" label="下一步">
      <div className="setup-done">
        <p>设置好了，{done[kind]}</p>
        <ButtonLink to={back} size="small" variant="primary" icon={Undo2}>
          {describeReturn(back)}
        </ButtonLink>
      </div>
    </Notice>
  );
}

/** 从添加供应商到能拆剧本，还差哪一步。 */
function SetupSteps({ provider, defaultId }: { provider: Provider; defaultId: string | null }) {
  if (provider.disabledAt) return null;
  const usable = provider.models.filter((model) => !model.disabledAt);
  const chosen = usable.find((model) => model.id === defaultId);
  const steps = [
    { text: '添加供应商', done: true },
    { text: '加一个模型', done: usable.length > 0 },
    { text: '测试连接', done: usable.some((model) => model.lastTest?.ok) },
    { text: '让“拆剧本”用它', done: chosen !== undefined },
  ];
  if (chosen?.lastTest?.ok) return null;
  // 已经在用别家的模型时，这一家不是非用不可，测试通过就不催了。
  if (defaultId !== null && !chosen && steps[2]?.done) return null;
  const next = steps.findIndex((step) => !step.done);
  return (
    <ol className="setup-steps" aria-label="设置进度">
      {steps.map(({ text, done }, index) => (
        <li
          key={text}
          className={classes(done && 'done', index === next && 'current')}
          aria-current={index === next ? 'step' : undefined}
        >
          <span className="setup-mark" aria-hidden="true">
            {done ? <Check size={12} strokeWidth={2.6} /> : index + 1}
          </span>
          {text}
          {done && <span className="visually-hidden">（已完成）</span>}
        </li>
      ))}
    </ol>
  );
}

const SIMULATED_NOTES: Record<Exclude<ModelKind, 'music'>, string> = {
  text: '只认剧本的格式，按“场”和台词的写法拆。不理解剧情，画面描述直接照抄原文。',
  image: '不会真的画，出来的图只用来试流程。',
  video: '出来的是写着“模拟画面”的画面，不代表真实效果。',
  speech: '出来的是起伏的单音，不是说话，时长按字数算。',
};

function SimulatedModel({ kind }: { kind: keyof typeof SIMULATED_NOTES }) {
  return (
    <section className="panel provider" aria-label="模拟模型">
      <header className="provider-header">
        <ProviderMark kind="simulated" name="模拟" size="large" />
        <div className="provider-title">
          <h3>
            模拟模型<Badge>内置</Badge>
          </h3>
          <p className="muted">不联网，不花钱，不用设置。{SIMULATED_NOTES[kind]}</p>
        </div>
      </header>
    </section>
  );
}

/** 用真实模型时始终遵守的规则。 */
function Promises() {
  return (
    <ul className="promises" aria-label="用真实模型时的规则">
      <li>
        <CircleHelp size={17} aria-hidden />
        <div>
          <h3>不确定有没有扣费时</h3>
          <p>停下来告诉你，绝不自动重新提交</p>
        </div>
      </li>
      <li>
        <ShieldCheck size={17} aria-hidden />
        <div>
          <h3>供应商出故障时</h3>
          <p>不会悄悄换成别家，换不换由你定</p>
        </div>
      </li>
    </ul>
  );
}
