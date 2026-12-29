import {
  completeConnectionTest,
  isVideoProtocol,
  type ModelSettings,
  PROTOCOLS,
  type Protocol,
  type Provider,
  type TextModelSettings,
} from '@green-fruit/shared';
import { ArrowLeft, Check, CircleHelp, ShieldCheck, Undo2 } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';
import { api } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import {
  defaultModelId,
  describeProvider,
  latestTest,
  modelToTest,
  returnPath,
  useNow,
} from '../models/describe.ts';
import { InView } from '../models/InView.tsx';
import { keepFocus } from '../models/keepFocus.ts';
import { ModelTable } from '../models/ModelTable.tsx';
import { ChooseProtocol, NewProvider } from '../models/NewProvider.tsx';
import { ProviderMark } from '../models/ProviderMark.tsx';
import { ProviderPanel } from '../models/ProviderPanel.tsx';
import { PurposePanel } from '../models/PurposePanel.tsx';
import { settleTest, startTest, useTesting } from '../models/testing.ts';
import { useProviderEditor } from '../models/useProviderEditor.ts';
import { VideoProviderPanel } from '../models/VideoProviderPanel.tsx';
import { Problem } from '../Problems.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { useTitle } from '../shell/Page.tsx';
import { PageBoundary } from '../shell/PageBoundary.tsx';
import { Badge, type Tone } from '../ui/Badge.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { useConfirm } from '../ui/Dialog.tsx';
import { Notice } from '../ui/Notice.tsx';
import { notify } from '../ui/Toast.tsx';
import { discardUnsaved } from '../unsaved.tsx';
import { ignoreNotFound, useAction } from '../useAction.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';

const URL = '/api/model-settings';

export function ModelsPage() {
  const { state, reload } = useLoad<ModelSettings>(URL);
  useTitle('模型');
  return (
    <LoadedView state={state} reload={reload}>
      {(settings) => <Models loaded={settings} />}
    </LoadedView>
  );
}

function Models({ loaded }: { loaded: ModelSettings }) {
  const { latest, refresh, problem } = useLatest(loaded, URL);
  const settings = useMemo(() => completeSettings(latest), [latest]);
  const { pathname, search } = useLocation();
  const testing = useTesting();
  // 有了结果就读最新内容，读到之后才算测试结束，中间不会闪一下旧的结果。
  useEffect(() => {
    if (testing.finished) void refresh().then(settleTest);
  }, [testing.finished, refresh]);
  const now = useNow();
  const { providers } = settings;
  const added = providers.map(({ protocol }) => protocol);
  const hasText = added.some((protocol) => !isVideoProtocol(protocol));
  const usedId = defaultModelId(settings);
  const first =
    providers.find(({ models }) => models.some(({ id }) => id === usedId)) ?? providers[0];
  const purposes = <PurposePanel settings={settings} onChanged={refresh} />;
  return (
    <div className="models">
      <ProviderList providers={providers} search={search} now={now} />
      <div className="page-scroll" tabIndex={-1}>
        <div className="models-main">
          <RefreshProblem problem={problem} refresh={refresh} />
          <PageBoundary resetKey={pathname} onRetry={refresh}>
            <Routes>
              <Route
                index
                element={
                  first ? (
                    <Navigate to={{ pathname: `/models/${first.id}`, search }} replace />
                  ) : (
                    <ChooseProtocol first search={search} added={added} />
                  )
                }
              />
              <Route
                path="new"
                element={<ChooseProtocol first={!hasText} search={search} added={added} />}
              />
              {PROTOCOLS.map((protocol: Protocol) => (
                <Route
                  key={protocol}
                  path={`new/${protocol}`}
                  element={
                    <NewProvider
                      key={protocol}
                      protocol={protocol}
                      settings={settings}
                      search={search}
                      onCreated={refresh}
                    />
                  }
                />
              ))}
              <Route
                path="simulated"
                element={
                  <>
                    <SimulatedModel />
                    {purposes}
                  </>
                }
              />
              <Route
                path=":id"
                element={
                  <SelectedProvider settings={settings} refresh={refresh} search={search} now={now}>
                    {purposes}
                  </SelectedProvider>
                }
              />
            </Routes>
          </PageBoundary>
        </div>
      </div>
    </div>
  );
}

/** 以前保存的测试结果里可能缺少后来才加的内容，先补齐，后面各处就不用再管。 */
const completeSettings = (settings: ModelSettings): ModelSettings => ({
  ...settings,
  providers: settings.providers.map((provider) => ({
    ...provider,
    models: provider.models.map((model) => ({
      ...model,
      lastTest: completeConnectionTest(model.lastTest),
    })),
  })),
});

/** 左边的列表。以后加了别的种类的供应商，也排在这里。 */
function ProviderList({
  providers,
  search,
  now,
}: {
  providers: Provider[];
  search: string;
  now: number;
}) {
  const back = returnPath(search);
  return (
    <nav className="side providers" aria-label="供应商">
      <header className="providers-title">
        {back && (
          <Link to={back} className="back-link">
            <ArrowLeft size={14} aria-hidden />
            回到剧本
          </Link>
        )}
        <p className="providers-name">模型</p>
        <p className="muted">接入供应商，决定每一步用谁</p>
      </header>
      <div className="side-heading">
        <h2>供应商</h2>
      </div>
      <div className="providers-list">
        {providers.map((provider) => {
          const { tone, short } = describeProvider(provider, now);
          const count = provider.models.length;
          return (
            <ListLink
              key={provider.id}
              to={`/models/${provider.id}`}
              search={search}
              mark={<ProviderMark kind={provider.protocol} name={provider.name} />}
              name={provider.name}
              note={
                isVideoProtocol(provider.protocol)
                  ? '视频，MAGI-2'
                  : count === 0
                    ? '还没有模型'
                    : `文字，${count} 个模型`
              }
              badge={{ tone, text: short }}
            />
          );
        })}
        <ListLink
          to="/models/simulated"
          search={search}
          mark={<ProviderMark kind="simulated" name="模拟" />}
          name="模拟模型"
          note="不联网，不花钱"
          badge={{ text: '内置' }}
        />
      </div>
      <hr className="providers-line" />
      <ListLink
        to="/models/new"
        search={search}
        mark={<ProviderMark kind="add" />}
        name="添加供应商"
        note="文字模型，或者真实的视频模型"
      />
    </nav>
  );
}

function ListLink({
  to,
  search,
  mark,
  name,
  note,
  badge,
}: {
  to: string;
  search: string;
  mark: ReactNode;
  name: string;
  note: string;
  badge?: { tone?: Tone | undefined; text: string };
}) {
  const { pathname } = useLocation();
  const active = pathname === to || pathname.startsWith(`${to}/`);
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (active) link.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  return (
    <Link
      ref={link}
      to={{ pathname: to, search }}
      className={classes('side-item', active && 'active')}
      aria-current={active ? 'page' : undefined}
    >
      {mark}
      <span className="side-text">
        <span className="side-name">{name}</span>
        <span className="side-note cut">{note}</span>
      </span>
      {badge && <Badge tone={badge.tone}>{badge.text}</Badge>}
    </Link>
  );
}

function SelectedProvider({
  settings,
  refresh,
  search,
  now,
  children,
}: {
  settings: ModelSettings;
  refresh: () => Promise<void>;
  search: string;
  now: number;
  children: ReactNode;
}) {
  const { id } = useParams();
  const provider = settings.providers.find((one) => one.id === id);
  if (!provider) {
    return (
      <div className="group">
        <h1>没有这个供应商</h1>
        <p>它可能刚被删除。请在左边选一个，或者添加新的。</p>
      </div>
    );
  }
  return (
    <ProviderDetail
      key={provider.id}
      provider={provider}
      settings={settings}
      refresh={refresh}
      search={search}
      now={now}
    >
      {children}
    </ProviderDetail>
  );
}

function ProviderDetail({
  provider,
  settings,
  refresh,
  search,
  now,
  children,
}: {
  provider: Provider;
  settings: ModelSettings;
  refresh: () => Promise<void>;
  search: string;
  now: number;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { run, busy, problem } = useAction();
  const editor = useProviderEditor(provider);
  const { modelId: testingId, failure } = useTesting();
  const isHere = (id: string | null) => provider.models.some((model) => model.id === id);
  /** 被拒绝的删除：用过的只能停用，在这里说明并给出停用。 */
  const [kept, setKept] = useState<{ what: Item; reason: string } | null>(null);
  const defaultId = defaultModelId(settings);
  const shown =
    provider.models.find((model) => model.id === testingId) ?? latestTest(provider)?.model ?? null;

  const testModel = modelToTest(provider, defaultId);
  const cannotTest = editor.changed
    ? '有修改还没保存，先保存再测试'
    : testingId && !isHere(testingId)
      ? '正在测试另一个供应商的模型，结束之后再测试这一个'
      : !testModel
        ? '先加一个模型，才能测试'
        : null;
  const test = (model: TextModelSettings) => {
    setKept(null);
    void startTest(model.id);
  };

  type Item = { label: '供应商' | '模型'; name: string; url: string; isDefault: boolean };
  const providerItem: Item = {
    label: '供应商',
    name: provider.name,
    url: `/api/providers/${provider.id}`,
    isDefault: provider.models.some((model) => model.id === defaultId),
  };
  const itemOf = (model: TextModelSettings): Item => ({
    label: '模型',
    name: model.name,
    url: `/api/text-models/${model.id}`,
    isDefault: model.id === defaultId,
  });

  async function setDisabled(what: Item, disable: boolean) {
    if (disable && what.isDefault) {
      const confirmed = await confirm({
        title: `停用${what.label}“${what.name}”？`,
        body: '“拆剧本”正在用它。停用后不能拆剧本，直到恢复它或换一个模型；不会自动换成模拟模型。',
        confirm: '停用',
      });
      if (!confirmed) return;
    }
    if (disable && isVideo) {
      const confirmed = await confirm({
        title: `停用${what.label}“${what.name}”？`,
        body: '停用后不能再提交新的视频任务。还在排队、没有发给供应商的会马上结束，不花钱；已经提交的照常查询和下载。',
        confirm: '停用',
      });
      if (!confirmed) return;
    }
    setKept(null);
    await run(disable ? '停用' : '恢复', () =>
      api('POST', `${what.url}/${disable ? 'disable' : 'restore'}`),
    );
    await refresh();
  }

  async function remove(what: Item) {
    const confirmed = await confirm({
      title: `删除${what.label}“${what.name}”？`,
      body:
        what.label === '供应商'
          ? '它的模型和保存的密钥会一起删除，不能恢复。用过的不能删除，只能停用。'
          : '不能恢复。用过的模型不能删除，只能停用。',
      confirm: `删除${what.label}`,
      danger: true,
    });
    if (!confirmed) return;
    setKept(null);
    await run('删除', async () => {
      try {
        await api('DELETE', what.url).catch(ignoreNotFound);
      } catch (error) {
        const { code, message } = error as { code?: string; message: string };
        if (code !== 'in_use') throw error;
        setKept({ what, reason: message });
        return;
      }
      if (what.label === '供应商') {
        // 已经确认过删除，写到一半的内容也不要了。
        discardUnsaved();
        await navigate({ pathname: '/models', search }, { replace: true });
      }
      notify(`已删除${what.label}“${what.name}”`);
    });
    await refresh();
  }

  const isVideo = isVideoProtocol(provider.protocol);
  return (
    <>
      {!isVideo && <NextStep provider={provider} defaultId={defaultId} search={search} />}
      <Problem text={problem} />
      <Problem text={failure && isHere(failure.modelId) ? failure.text : ''} />
      {kept && (
        <InView>
          <Notice tone="warning" role="alert">
            <p>
              <strong>
                没有删除{kept.what.label}“{kept.what.name}”。
              </strong>
              {kept.reason}。
              {!kept.what.isDefault &&
                '以前的记录要靠它说明用的是哪个模型、花了多少。停用后不会再被选到，以前的记录不变，随时可以恢复。'}
            </p>
            {!kept.what.isDefault && (
              <div className="actions">
                <Button
                  size="small"
                  disabled={busy}
                  onClick={() => void setDisabled(kept.what, true)}
                >
                  改为停用
                </Button>
              </div>
            )}
          </Notice>
        </InView>
      )}
      {isVideo ? (
        <VideoProviderPanel
          provider={provider}
          editor={editor}
          keyProblem={settings.keyProblem}
          busy={busy}
          now={now}
          onSaved={() => void refresh()}
          onSetDisabled={(disable) => void setDisabled(providerItem, disable)}
          onRemove={() => void remove(providerItem)}
        />
      ) : (
        <>
          <ProviderPanel
            provider={provider}
            editor={editor}
            keyProblem={settings.keyProblem}
            testModel={testModel}
            shownModel={shown}
            testing={isHere(testingId)}
            cannotTest={cannotTest}
            busy={busy}
            now={now}
            onSaved={() => void refresh()}
            onTest={test}
            onSetDisabled={(disable) => void setDisabled(providerItem, disable)}
            onRemove={() => void remove(providerItem)}
          />
          <ModelTable
            provider={provider}
            defaultId={defaultId}
            testingId={testingId}
            cannotTest={cannotTest !== null}
            busy={busy}
            now={now}
            onChanged={() => void refresh()}
            onTest={test}
            onSetDisabled={(model, disable) =>
              void keepFocus(() => setDisabled(itemOf(model), disable))
            }
            onRemove={(model) => void remove(itemOf(model))}
          />
          {children}
        </>
      )}
      {!isVideo && <Promises />}
    </>
  );
}

/** 从添加到能用还差哪一步。都做完了，就告诉从剧本过来的人可以回去了。 */
function NextStep({
  provider,
  defaultId,
  search,
}: {
  provider: Provider;
  defaultId: string | null;
  search: string;
}) {
  const back = returnPath(search);
  if (provider.disabledAt) return null;
  const usable = provider.models.filter((model) => !model.disabledAt);
  const chosen = usable.find((model) => model.id === defaultId);
  if (chosen?.lastTest?.ok) {
    return back ? (
      <Notice tone="success" label="下一步">
        <div className="setup-done">
          <p>
            设置好了，拆剧本会用 <strong>{chosen.name}</strong>。
          </p>
          <ButtonLink to={back} size="small" variant="primary" icon={Undo2}>
            回到剧本
          </ButtonLink>
        </div>
      </Notice>
    ) : null;
  }
  const steps = [
    { text: '添加供应商', done: true },
    { text: '加一个模型', done: usable.length > 0 },
    { text: '测试连接', done: usable.some((model) => model.lastTest?.ok) },
    { text: '让“拆剧本”用它', done: chosen !== undefined },
  ];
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

function SimulatedModel() {
  return (
    <section className="panel provider" aria-label="模拟模型">
      <header className="provider-header">
        <ProviderMark kind="simulated" name="模拟" size="large" />
        <div className="provider-title">
          <h1>
            模拟模型<Badge>内置</Badge>
          </h1>
          <p className="muted">不联网，不花钱，用来试流程。不用设置，也不能删除。</p>
        </div>
      </header>
      <dl className="pairs">
        <div>
          <dt>拆剧本</dt>
          <dd>只认剧本的格式，按“场”和台词的写法拆。不理解剧情，画面描述直接照抄原文。</dd>
        </div>
        <div>
          <dt>配音</dt>
          <dd>起伏的单音，不是说话。长度和真的差不多。</dd>
        </div>
        <div>
          <dt>视频</dt>
          <dd>写着“模拟画面”的画面，不代表真实效果。</dd>
        </div>
      </dl>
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
