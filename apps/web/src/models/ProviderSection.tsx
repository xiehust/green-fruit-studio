import {
  AUTH_METHOD_LABELS,
  isSelfHosted,
  type ModelSettings,
  type MusicMakes,
  needsKey,
  PICTURE_PURPOSES,
  PROTOCOL_LABELS,
  type Provider,
  PURPOSE_LABELS,
  type SelfHostedProtocol,
  type TextModelSettings,
  type VideoProviderTest,
} from '@green-fruit/shared';
import { CircleAlert, CircleCheck, Plug, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiFailure, api } from '../api.ts';
import { describeModel } from '../generate/VideoModels.tsx';
import { formatYuan } from '../money.ts';
import { Problem } from '../Problems.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, ButtonLink, IconButton } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { useConfirm } from '../ui/Dialog.tsx';
import { Switch } from '../ui/Field.tsx';
import { scrollByPage } from '../ui/movement.ts';
import { Notice } from '../ui/Notice.tsx';
import { PanelHeader } from '../ui/Panel.tsx';
import { notify } from '../ui/Toast.tsx';
import { discardUnsaved } from '../unsaved.tsx';
import { ignoreNotFound, useAction } from '../useAction.ts';
import { Connection, describeKey } from './Connection.tsx';
import {
  defaultModelId,
  describeAddress,
  describeImagePrice,
  describeProvider,
  latestTest,
  modelToTest,
} from './describe.ts';
import { InView } from './InView.tsx';
import { keepFocus } from './keepFocus.ts';
import { allUses, KIND_LABELS, kindsOf, type ModelKind, type Uses, usesOf } from './kinds.ts';
import { ModelTable } from './ModelTable.tsx';
import { ProviderMark } from './ProviderMark.tsx';
import { TestResult } from './TestResult.tsx';
import { startTest, useTesting } from './testing.ts';

/** 测试自己部署的机器时看什么。 */
const SERVED: Record<SelfHostedProtocol, string> = {
  self_hosted_magi: '有没有 MAGI-2',
  self_hosted_h3: '是 FastH3（草稿）还是原版 H3（定稿）',
  self_hosted_h3_image: '有没有 H3-Image',
  self_hosted_yue2: '是不是 YuE2、会不会对歌词',
  self_hosted_stable_audio: '是不是 Stable Audio 3',
};

interface Props {
  kind: ModelKind;
  provider: Provider;
  settings: ModelSettings;
  refresh: () => Promise<void>;
  /** 正在看怎么连接，地址里有它的编号。 */
  open: boolean;
  search: string;
  now: number;
}

/** 可以停用和删除的：供应商，或者它的一个语言模型。 */
interface Item {
  label: '供应商' | '模型';
  name: string;
  url: string;
  uses: Uses;
}

/** 一家供应商：现在怎样，它在这一类里有哪些模型，以及怎么连接。 */
export function ProviderSection({ kind, provider, settings, refresh, open, search, now }: Props) {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { run, busy, problem } = useAction();
  const { modelId: testingId, recentId, failure } = useTesting();
  const balance = useBalance(provider);
  const [editing, setEditing] = useState(false);
  /** 没有删除的原因，以及能不能改为停用。 */
  const [kept, setKept] = useState<{ what: Item; reason: string; canDisable: boolean } | null>(
    null,
  );
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open) scrollByPage(section.current, { block: 'nearest' });
  }, [open]);

  const isHere = (id: string | null) => provider.models.some((model) => model.id === id);
  const testing = isHere(testingId) || balance.testing;
  const { tone, text: state } = describeProvider(provider, now);
  const alsoIn = kindsOf(provider.protocol, settings)
    .filter((one) => one !== kind)
    .map((one) => KIND_LABELS[one]);
  const page = { pathname: `/models/${kind}`, search };

  const providerItem: Item = {
    label: '供应商',
    name: provider.name,
    url: `/api/providers/${provider.id}`,
    uses: usesOf(settings, provider),
  };
  const itemOf = (model: TextModelSettings): Item => ({
    label: '模型',
    name: model.name,
    url: `/api/text-models/${model.id}`,
    uses: usesOf(settings, provider, model.id),
  });

  async function setDisabled(what: Item, disable: boolean) {
    const uses = allUses(what.uses);
    const isVideo = what.label === '供应商' && kind === 'video';
    const isMinimax = what.label === '供应商' && provider.protocol === 'minimax';
    const isOwnImage = what.label === '供应商' && provider.protocol === 'self_hosted_h3_image';
    const isMusic = what.label === '供应商' && kind === 'music';
    if (disable && (uses || isVideo || isMinimax || isOwnImage || isMusic)) {
      const confirmed = await confirm({
        title: `停用${what.label}“${what.name}”？`,
        body: [
          uses && `会影响：${uses}。停用后都不能用，直到恢复它或换一个；不会自动换成模拟模型。`,
          isVideo &&
            '单独选了它的镜头也不能再生成。还在排队、没有发给供应商的视频会马上结束，不花钱；已经提交的照常查询和下载。',
          isMinimax && '还在排队、没有发给供应商的配音和图会马上结束，不花钱。做好的照样能用。',
          isOwnImage && '还在排队、没有交给机器的图会马上结束。画好的照样能用。',
          isMusic && '还在排队、没有交给机器的会马上结束。做好的照样能用。',
        ]
          .filter(Boolean)
          .join(''),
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
    const { chosen, others } = what.uses;
    if (chosen.length > 0) {
      const reason = `正在用它的：${chosen.join('、')}。请先在上面换一个，再删除`;
      return setKept({ what, reason, canDisable: false });
    }
    const confirmed = await confirm({
      title: `删除${what.label}“${what.name}”？`,
      body: [
        others.length > 0 && `会影响：${others.join('、')}。删除后都不能生成，直到换一个。`,
        what.label === '供应商' && kind === 'video' && '单独选了它的镜头也不能再生成。',
        what.label === '供应商'
          ? '它的模型和保存的密钥会一起删除，不能恢复。用过的不能删除，只能停用。'
          : '不能恢复。用过的模型不能删除，只能停用。',
      ]
        .filter(Boolean)
        .join(''),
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
        setKept({ what, reason: message, canDisable: !/默认模型/.test(message) });
        return;
      }
      if (what.label === '供应商' && open) {
        // 已经确认过删除，写到一半的内容也不要了。
        discardUnsaved();
        await navigate(page, { replace: true });
      }
      notify(`已删除${what.label}“${what.name}”`);
    });
    await refresh();
  }

  const testModel = modelToTest(provider, defaultModelId(settings));
  const cannotTest = editing
    ? '有修改还没保存，先保存再测试'
    : testingId && !isHere(testingId)
      ? '正在测试另一个供应商的模型，结束之后再测试这一个'
      : kind === 'text' && !testModel
        ? '先加一个模型，才能测试'
        : null;
  const testNote =
    kind === 'text'
      ? `测试会用“${testModel?.name}”发一到三次很短的请求，按供应商的价格收一点点钱，通常不到一分。`
      : isSelfHosted(provider.protocol)
        ? `测试只看连不连得上、机器上${SERVED[provider.protocol]}，不生成。`
        : provider.protocol === 'minimax'
          ? '测试只查一次有哪些音色，看密钥能不能用，不花钱。'
          : '测试只查一次账户余额，不花钱。';
  const test = (model: TextModelSettings) => {
    setKept(null);
    void startTest(model.id);
  };
  const shown =
    provider.models.find(({ id }) => id === testingId) ??
    provider.models.find(({ id }) => id === recentId) ??
    (open ? latestTest(provider)?.model : null) ??
    null;
  const noteId = `test-note-${provider.id}`;

  return (
    <section
      ref={section}
      className={classes('panel provider', open && 'open', provider.disabledAt !== null && 'off')}
      aria-label={provider.name}
    >
      <header className="provider-header">
        <ProviderMark kind={provider.protocol} name={provider.name} size="large" />
        <div className="provider-title">
          <h3>
            {provider.name}
            <Badge
              tone={tone}
              icon={tone === 'ok' ? CircleCheck : tone === 'bad' ? CircleAlert : undefined}
            >
              {state}
            </Badge>
            {alsoIn.length > 0 && <Badge>也用在{alsoIn.join('、')}里</Badge>}
          </h3>
          <p className="muted">
            {[
              PROTOCOL_LABELS[provider.protocol],
              describeAddress(provider),
              needsKey(provider.auth)
                ? `密钥${describeKey(provider.key)}`
                : AUTH_METHOD_LABELS[provider.auth],
            ].join(' · ')}
          </p>
        </div>
        <Button
          icon={Plug}
          disabled={testing || busy || cannotTest !== null}
          aria-describedby={noteId}
          onClick={() => {
            if (kind !== 'text') void balance.run();
            else if (testModel) test(testModel);
          }}
        >
          {testing ? '正在测试…' : '测试连接'}
        </Button>
        <ButtonLink
          to={open ? page : { pathname: `/models/${kind}/${provider.id}`, search }}
          icon={SlidersHorizontal}
          aria-expanded={open}
        >
          {open ? '收起连接' : '修改连接'}
        </ButtonLink>
        <Switch
          checked={!provider.disabledAt}
          disabled={busy || testing}
          onChange={(enabled) => void keepFocus(() => setDisabled(providerItem, !enabled))}
        >
          <span className="visually-hidden">启用 {provider.name}</span>
        </Switch>
        <IconButton
          icon={Trash2}
          label={`删除 ${provider.name}`}
          disabled={busy || testing}
          onClick={() => void remove(providerItem)}
        />
      </header>
      {(open || cannotTest) && (
        <p className="hint test-note" id={noteId}>
          {cannotTest ?? testNote}
        </p>
      )}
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
              {kept.canDisable &&
                '以前的记录要靠它说明用的是哪个模型、花了多少。停用后不会再被选到，以前的记录不变，随时可以恢复。'}
            </p>
            {kept.canDisable && (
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
      {provider.disabledAt && kind === 'video' && (
        <Notice tone="info">
          <p>
            停用之后不能再提交新的任务，还在排队、没有发给供应商的也会结束。已经提交的照常查询和下载，因为可能已经花了钱。
          </p>
        </Notice>
      )}
      {open && (
        <Connection
          key={provider.id}
          provider={provider}
          alsoIn={alsoIn}
          uses={allUses(providerItem.uses)}
          keyProblem={settings.keyProblem}
          now={now}
          onEditing={setEditing}
          onSaved={() => void refresh()}
        />
      )}
      {kind === 'text' && (
        <TestResult provider={provider.name} model={shown} testing={isHere(testingId)} now={now} />
      )}
      {kind !== 'text' && <BalanceResult {...balance} />}
      {kind === 'text' && (
        <ModelTable
          provider={provider}
          usedFor={(model) => usesOf(settings, provider, model.id).chosen}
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
      )}
      {kind === 'image' && <ImageModels provider={provider} settings={settings} />}
      {kind === 'video' && <VideoModels provider={provider} settings={settings} />}
      {kind === 'music' && <MusicModels provider={provider} settings={settings} />}
      {kind === 'speech' && <SpeechModels provider={provider} settings={settings} />}
    </section>
  );
}

/** 查一次模型固定的供应商，例如余额。结果不保存，换了密钥之后以前的不算。 */
function useBalance(provider: Provider) {
  const [testing, setTesting] = useState(false);
  const [problem, setProblem] = useState('');
  const [test, setTest] = useState<{ version: number; result: VideoProviderTest } | null>(null);
  async function run() {
    setTesting(true);
    setProblem('');
    setTest(null);
    try {
      const { version } = provider;
      const result = await api<VideoProviderTest>('POST', `/api/providers/${provider.id}/test`);
      setTest({ version, result });
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setProblem(`没有测成：${error.message}。测试不花钱，可以再试一次`);
    } finally {
      setTesting(false);
    }
  }
  return {
    testing,
    problem,
    result: test?.version === provider.version ? test.result : null,
    run,
  };
}

function BalanceResult({
  problem,
  result,
}: Pick<ReturnType<typeof useBalance>, 'problem' | 'result'>) {
  return (
    <>
      {/* 始终是同一个元素，只换里面的内容，读屏软件才会念出来。 */}
      <div role="status" className={result ? undefined : 'visually-hidden'}>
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
    </>
  );
}

/** 图片模型的列表写在程序里，不用另外添加。 */
function ImageModels({ provider, settings }: { provider: Provider; settings: ModelSettings }) {
  const models = settings.imageModels.filter(({ protocol }) => protocol === provider.protocol);
  const isFree = models.every(({ free }) => free);
  const usedFor = (id: string) =>
    settings.purposes.filter(
      ({ image }) => image?.providerId === provider.id && image.modelId === id,
    );
  return (
    <section className="models-part" aria-label={`${provider.name} 的图片模型`}>
      <PanelHeader
        heading="h4"
        title="图片模型"
        note={isFree ? undefined : '价格是估的，结算按实际用量'}
      />
      <table className="table models-table">
        <thead>
          <tr>
            <th>模型</th>
            {PICTURE_PURPOSES.map((purpose) => (
              <th key={purpose}>{PURPOSE_LABELS[purpose]}，每张</th>
            ))}
            <th>怎么算的</th>
            <th>在哪里</th>
          </tr>
        </thead>
        <tbody>
          {models.map((model) => (
            <tr key={model.id}>
              <td>
                <span className="badges">
                  <strong>{model.label}</strong>
                  {usedFor(model.id).map(({ purpose }) => (
                    <Badge key={purpose} tone="ok">
                      {PURPOSE_LABELS[purpose]}
                    </Badge>
                  ))}
                </span>
              </td>
              {PICTURE_PURPOSES.map((purpose) => (
                <td key={purpose} className="nowrap">
                  {describeImagePrice(model, purpose) ?? <span className="muted">画不了</span>}
                </td>
              ))}
              <td className="muted">{model.priceNote}</td>
              <td className="nowrap">{model.region}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!isFree && (
        <p className="hint">
          “测试连接”只看密钥能不能用，账号能不能出图，第一次出图时才知道；用不了时会说明原因，不花钱。
        </p>
      )}
    </section>
  );
}

/** 做音乐的一种接口只有一个模型。 */
function MusicModels({ provider, settings }: { provider: Provider; settings: ModelSettings }) {
  const models = settings.musicModels.filter(({ protocol }) => protocol === provider.protocol);
  return (
    <section className="models-part" aria-label={`${provider.name} 的音乐模型`}>
      <PanelHeader heading="h4" title="音乐模型" />
      <table className="table models-table">
        <thead>
          <tr>
            <th>模型</th>
            <th>做什么</th>
            <th>怎么算的</th>
          </tr>
        </thead>
        <tbody>
          {models.map((model) => (
            <tr key={model.id}>
              <td>
                <strong>{model.label}</strong>
              </td>
              <td>{MUSIC_NOTES[model.makes]}</td>
              <td className="muted">{model.priceNote}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
const MUSIC_NOTES: Record<MusicMakes, string> = {
  song: '带人声的歌；给歌对歌词、分人声',
  score: '没有人声的配乐，5 到 380 秒',
};

/** 配音的模型也是固定的，用哪个声音在角色的页面选。 */
function SpeechModels({ provider, settings }: { provider: Provider; settings: ModelSettings }) {
  const models = settings.speech.models.filter(
    ({ protocol, site }) => protocol === provider.protocol && site === provider.region,
  );
  return (
    <section className="models-part" aria-label={`${provider.name} 的配音模型`}>
      <PanelHeader heading="h4" title="配音模型" note="单价来自官方价目，不用自己填" />
      <table className="table models-table">
        <thead>
          <tr>
            <th>模型</th>
            <th>单价</th>
            <th>音色</th>
            <th>最快</th>
          </tr>
        </thead>
        <tbody>
          {models.map((model) => (
            <tr key={model.label}>
              <td>
                <strong>{model.label}</strong>
              </td>
              <td>{model.priceNote}</td>
              <td className="nowrap">{model.voices} 个</td>
              <td className="nowrap">每分钟 {model.requestsPerMinute} 句</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">
        没有充值过的账号更慢，国内站每分钟只有 10 句。一次配很多句时，有的可能等满 10
        分钟没有做，不扣费，再生成一次就行。
      </p>
    </section>
  );
}

/** 视频模型的列表也写在程序里。 */
function VideoModels({ provider, settings }: { provider: Provider; settings: ModelSettings }) {
  const models = settings.videoModels.filter(({ protocol }) => protocol === provider.protocol);
  return (
    <section className="models-part" aria-label={`${provider.name} 的视频模型`}>
      <PanelHeader
        heading="h4"
        title="视频模型"
        note={models.every(({ free }) => free) ? undefined : '单价来自官方价目，不用自己填'}
      />
      <table className="table models-table">
        <thead>
          <tr>
            <th>模型</th>
            <th>生成方式</th>
            <th>单价</th>
            <th>要等多久</th>
          </tr>
        </thead>
        <tbody>
          {models.flatMap((model) =>
            model.modes.map((mode, index) => (
              <tr key={`${model.id}/${mode.mode}`}>
                {index === 0 && (
                  <td rowSpan={model.modes.length}>
                    <span className="badges">
                      <strong>{model.label}</strong>
                      {model.id === settings.videoDefault.videoModel && (
                        <Badge tone="ok">新作品默认</Badge>
                      )}
                    </span>
                    <p className="muted">{describeModel(model)}</p>
                  </td>
                )}
                <td className="nowrap">{mode.label}</td>
                <td>{mode.priceNote}</td>
                <td>
                  {mode.waitNote}
                  {mode.maxWaitHours !== null && `，最晚 ${mode.maxWaitHours} 小时`}
                </td>
              </tr>
            )),
          )}
        </tbody>
      </table>
    </section>
  );
}
