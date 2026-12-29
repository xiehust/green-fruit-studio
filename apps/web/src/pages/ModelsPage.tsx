import {
  completeConnectionTest,
  type ModelSettings,
  PROTOCOLS,
  type Protocol,
} from '@green-fruit/shared';
import { ArrowLeft } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useParams } from 'react-router';
import { LoadedView } from '../LoadedView.tsx';
import { describeReturn, returnPath } from '../models/describe.ts';
import { KindPage } from '../models/KindPage.tsx';
import {
  isModelKind,
  KIND_LABELS,
  kindsOf,
  type ModelKind,
  troubleIn,
  visibleKinds,
} from '../models/kinds.ts';
import { ChooseProtocol, NewProvider } from '../models/NewProvider.tsx';
import { settleTest, useTesting } from '../models/testing.ts';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { useTitle } from '../shell/Page.tsx';
import { PageBoundary } from '../shell/PageBoundary.tsx';
import { Badge } from '../ui/Badge.tsx';
import { PageTabs } from '../ui/Tabs.tsx';
import { changesOf, useKeepFresh } from '../useKeepFresh.ts';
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
  const { latest, read, refresh, problem } = useLatest(loaded, URL);
  // 哪部作品在用它们，也写在这一页。
  useKeepFresh(read, changesOf('models', 'works'), { loaded });
  const settings = useMemo(() => completeSettings(latest), [latest]);
  const { pathname, search } = useLocation();
  const testing = useTesting();
  // 有了结果就读最新内容，读到之后才算测试结束，中间不会闪一下旧的结果。
  useEffect(() => {
    if (testing.finished) void refresh().then(settleTest);
  }, [testing.finished, refresh]);
  const back = returnPath(search);
  return (
    <div className="page-scroll" tabIndex={-1}>
      <div className="models-main">
        <header className="models-header">
          {back && (
            <Link to={back} className="back-link">
              <ArrowLeft size={14} aria-hidden />
              {describeReturn(back)}
            </Link>
          )}
          <h1>模型</h1>
          <PageTabs
            label="模型类别"
            tabs={visibleKinds(settings).map((kind) => ({
              to: `/models/${kind}${search}`,
              label: KIND_LABELS[kind],
              owns: true,
              badge: TROUBLES[troubleIn(settings, kind) ?? 'none'],
            }))}
          />
        </header>
        <RefreshProblem problem={problem} refresh={refresh} />
        <PageBoundary resetKey={pathname} onRetry={refresh}>
          <Routes>
            <Route path=":kind/new/:protocol?" element={<Adding {...{ settings, refresh }} />} />
            <Route path=":kind/:id?" element={<Viewing {...{ settings, refresh }} />} />
            <Route
              path="*"
              element={<Navigate to={{ pathname: '/models/text', search }} replace />}
            />
          </Routes>
        </PageBoundary>
      </div>
    </div>
  );
}

/** 标签上的记号，不用点进去就看得见。 */
const TROUBLES = {
  broken: <Badge tone="bad">有不能用的</Badge>,
  simulated: <Badge tone="warn">有模拟的</Badge>,
  none: null,
};

interface Loaded {
  settings: ModelSettings;
  refresh: () => Promise<void>;
}

/** 地址里是哪一类。不认识的，或者现在不显示的，去第一类。 */
function useKind(settings: ModelSettings): ModelKind | null {
  const { kind } = useParams();
  return isModelKind(kind) && visibleKinds(settings).includes(kind) ? kind : null;
}
const ToFirst = () => {
  const { search } = useLocation();
  return <Navigate to={{ pathname: '/models/text', search }} replace />;
};

function Viewing({ settings, refresh }: Loaded) {
  const kind = useKind(settings);
  const { search } = useLocation();
  if (!kind) return <ToFirst />;
  return <KindPage key={kind} {...{ kind, settings, refresh, search }} />;
}

function Adding({ settings, refresh }: Loaded) {
  const kind = useKind(settings);
  const { search } = useLocation();
  const { protocol } = useParams();
  if (!kind) return <ToFirst />;
  const known = PROTOCOLS.find((one: Protocol) => one === protocol);
  if (!known || !kindsOf(known, settings).includes(kind)) {
    return <ChooseProtocol {...{ kind, settings, search }} />;
  }
  return (
    <NewProvider key={known} protocol={known} onCreated={refresh} {...{ kind, settings, search }} />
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
