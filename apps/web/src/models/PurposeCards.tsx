import {
  isPaidModel,
  isPicturePurpose,
  type ModelSettings,
  type MusicMakes,
  type PicturePurpose,
  type Provider,
  PURPOSE_LABELS,
  type PurposeSettings,
  type TextModelSettings,
  type TextPurpose,
  type VideoDefaultChanges,
} from '@green-fruit/shared';
import {
  CircleCheck,
  FileText,
  type LucideIcon,
  MapPin,
  Mic,
  MicVocal,
  Music,
  Plus,
  UserRound,
  Video,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { AgentCanSplit } from '../agent/AgentSetup.tsx';
import { ApiFailure, api } from '../api.ts';
import { ModeChoice, videoOption } from '../generate/VideoDefaults.tsx';
import { JumpButton } from '../JumpButton.tsx';
import { FREE_NOTE } from '../money.ts';
import { Problem } from '../Problems.tsx';
import { Badge, type Tone } from '../ui/Badge.tsx';
import { ButtonLink } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Select } from '../ui/Select.tsx';
import { notify } from '../ui/Toast.tsx';
import { describeImagePrice } from './describe.ts';
import {
  defaultVideoModel,
  isImageBroken,
  isOff,
  isSpeechBroken,
  isTextBroken,
  KIND_LABELS,
  kindsOf,
  type ModelKind,
  speechProvider,
} from './kinds.ts';
import { formatUnitPrice, priceNoticeId } from './ModelForm.tsx';
import { suspectPrice } from './unit-price.ts';

interface CardProps {
  settings: ModelSettings;
  onChanged: () => Promise<void>;
}

/** 这一类的每个用途一张卡片：做什么用，现在用哪个，多少钱，能不能用。选了马上生效。 */
export function PurposeCards({ kind, settings, onChanged }: CardProps & { kind: ModelKind }) {
  const purposes = settings.purposes.filter(
    ({ purpose }) => isPicturePurpose(purpose) === (kind === 'image'),
  );
  /** 没有要选的，只说现在能不能用。 */
  const isFixed = kind === 'speech' || kind === 'music';
  return (
    <section className="purposes" aria-labelledby="purposes-title">
      <header className="section-title">
        <h2 id="purposes-title">{isFixed ? '现在怎样' : '每个用途用哪个模型'}</h2>
        {!isFixed && (
          <span className="muted">
            {kind === 'video' ? '选了马上生效' : '选了马上生效，不影响已经做好的'}
          </span>
        )}
      </header>
      <div className="purpose-cards">
        {kind === 'music' ? (
          <MusicCards settings={settings} />
        ) : kind === 'speech' ? (
          <SpeechCard settings={settings} />
        ) : kind === 'video' ? (
          <VideoCard settings={settings} onChanged={onChanged} />
        ) : (
          purposes.map((one) =>
            isPicturePurpose(one.purpose) ? (
              <PictureCard
                key={one.purpose}
                purpose={one.purpose}
                saved={one}
                settings={settings}
                onChanged={onChanged}
              />
            ) : (
              <TextCard
                key={one.purpose}
                purpose={one.purpose}
                saved={one}
                settings={settings}
                onChanged={onChanged}
              />
            ),
          )
        )}
      </div>
    </section>
  );
}

const SIMULATED = { tone: 'warn', text: '模拟的' } as const;
const USABLE = { tone: 'ok', text: '可以用' } as const;
const UNUSABLE = { tone: 'bad', text: '现在不能用' } as const;

function Card({
  title,
  what,
  icon: Icon,
  state,
  busy,
  problem,
  children,
}: {
  title: string;
  what: string;
  icon: LucideIcon;
  /** 现在能不能用。说不准时不写。 */
  state?: { tone?: Tone; text: string } | undefined;
  busy: boolean;
  problem: string;
  children: ReactNode;
}) {
  return (
    <section className="purpose" aria-label={title} inert={busy}>
      <header>
        <h3>
          <Icon size={15} aria-hidden />
          {title}
        </h3>
        {state && (
          <Badge tone={state.tone} icon={state.tone === 'ok' ? CircleCheck : undefined}>
            {state.text}
          </Badge>
        )}
      </header>
      <p className="muted">{what}</p>
      <Problem text={problem} />
      {children}
    </section>
  );
}

/** 配音没有要选的：用真的还是模拟的，由每个角色的音色决定。 */
function SpeechCard({ settings }: { settings: ModelSettings }) {
  const provider = speechProvider(settings);
  const { characters } = settings.speech;
  return (
    <Card
      title="角色的配音"
      what="每个角色固定用一个音色。真的声音做好之后，视频可以照着它对口型。"
      icon={Mic}
      state={!provider ? SIMULATED : isSpeechBroken(provider) ? UNUSABLE : USABLE}
      busy={false}
      problem=""
    >
      {provider ? (
        <p>
          到作品的“设定”里打开角色，就能选真的音色，也能先试听。
          {characters > 0 ? `现在有 ${characters} 个角色用真的音色。` : '还没有角色用真的音色。'}
        </p>
      ) : (
        <>
          <p>现在只有模拟的提示音，不是说话。也可以在镜头里上传自己的录音，不花钱。</p>
          <AddFirst kind="speech" settings={settings} />
        </>
      )}
    </Card>
  );
}

/** 保存一次选择。没有成功时写明现在是什么情况，再读一次最新的。 */
function useSaveChoice(onChanged: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  async function save(
    url: string,
    { version }: { version: number },
    changes: object,
    done: string,
  ): Promise<void> {
    setBusy(true);
    setProblem('');
    try {
      const body = { version, saveId: crypto.randomUUID(), ...changes };
      await api('PATCH', url, { body });
      notify(done);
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
  return { save, busy, problem };
}

/** 还没有可以选的真实模型时，直接给出下一步。 */
function AddFirst({ kind, settings }: { kind: ModelKind; settings: ModelSettings }) {
  const { search } = useLocation();
  const provider = settings.providers.find(
    ({ protocol, disabledAt }) => !disabledAt && kindsOf(protocol, settings).includes(kind),
  );
  return (
    <div className="actions">
      {provider && kind === 'text' ? (
        <ButtonLink to={{ pathname: `/models/text/${provider.id}`, search }} variant="primary">
          给“{provider.name}”加一个模型
        </ButtonLink>
      ) : (
        <ButtonLink to={{ pathname: `/models/${kind}/new`, search }} variant="primary" icon={Plus}>
          添加{KIND_LABELS[kind]}供应商
        </ButtonLink>
      )}
    </div>
  );
}

const TEXT_PURPOSE_NOTES: Record<TextPurpose, { icon: LucideIcon; what: string }> = {
  split_script: {
    icon: FileText,
    what: '把剧本拆成场和镜头。台词由程序逐字核对，模型改不了原文。',
  },
};

function TextCard({
  purpose,
  saved,
  settings,
  onChanged,
}: CardProps & { purpose: TextPurpose; saved: PurposeSettings }) {
  const { save, busy, problem } = useSaveChoice(onChanged);
  const { icon, what } = TEXT_PURPOSE_NOTES[purpose];
  const title = PURPOSE_LABELS[purpose];
  const models = settings.providers.flatMap((provider) =>
    provider.models.map((model) => ({ provider, model, off: isOff(provider, model) })),
  );
  const own = saved.modelId;
  const used = models.find(({ model }) => model.id === own);
  const options = models.filter(({ model, off }) => !off || model.id === own);

  const choose = (id: string) => {
    if (id === (own ?? '')) return;
    const chosen = models.find(({ model }) => model.id === id);
    const to = chosen ? `改用 ${chosen.model.name}` : '改用模拟模型';
    void save(`/api/purposes/${purpose}`, saved, { modelId: id || null }, `${title}${to}`);
  };
  return (
    <Card {...{ title, what, icon, busy, problem }} state={textState(used)}>
      {!used && (
        <Notice tone="warning">
          <p>
            <strong>现在是模拟的，不会真的拆。</strong>
            它只认剧本的格式，不理解剧情，画面描述直接照抄原文。
          </p>
          <AgentCanSplit say="启动漫剧 studio，帮我拆剧本" />
        </Notice>
      )}
      {options.length === 0 ? (
        <AddFirst kind="text" settings={settings} />
      ) : (
        <Select
          label="用哪个模型"
          value={own ?? ''}
          options={[
            { value: '', label: '模拟模型（不联网，不花钱）' },
            ...options.map(({ provider, model, off }) => ({
              value: model.id,
              label: `${provider.name} · ${model.name}${off ? '（已停用）' : ''}`,
            })),
          ]}
          onChange={choose}
        />
      )}
      {used?.off && (
        <Notice tone="warning">
          <p>这个模型或它的供应商已经停用，现在不能拆剧本。请恢复它，或者换一个。</p>
        </Notice>
      )}
      {used && !used.off && !used.model.lastTest?.ok && (
        <p className="hint warning-text">
          {used.model.lastTest ? '这个模型最近一次测试没有通过' : '这个模型还没有测试过'}
          ，先测试连接再用更稳妥。
        </p>
      )}
      {used && <TextPriceLine model={used.model} />}
    </Card>
  );
}

function textState(
  used: { provider: Provider; model: TextModelSettings; off: boolean } | undefined,
) {
  if (!used) return SIMULATED;
  if (isTextBroken(used.provider, used.model)) return UNUSABLE;
  if (!used.model.lastTest) return { text: '没测试过' };
  return used.model.lastTest.ok ? USABLE : { tone: 'bad' as const, text: '测试没有通过' };
}

function TextPriceLine({ model }: { model: TextModelSettings }) {
  const { inputPerMillionCents: input, outputPerMillionCents: output } = model;
  if (suspectPrice(model)) {
    return (
      <div className="price-line">
        <p className="warning-text">
          单价填的是输入 {formatUnitPrice(input)}、输出 {formatUnitPrice(output)}
          ，可能把美元当成了元，花费会少算。
        </p>
        <JumpButton to={priceNoticeId(model.id)}>去看看</JumpButton>
      </div>
    );
  }
  return (
    <p className="hint">
      {input === null || output === null
        ? '没有填齐单价，只记用量，不算花费。'
        : `每百万 token：输入 ${formatUnitPrice(input)}，输出 ${formatUnitPrice(output)}。`}
    </p>
  );
}

const PICTURE_PURPOSE_NOTES: Record<PicturePurpose, { icon: LucideIcon; what: string }> = {
  look_image: { icon: UserRound, what: '画角色造型的正面、侧面和脸部特写，挑好了再定稿。' },
  location_image: { icon: MapPin, what: '画地点的全景和其他角度，挑好了再定稿。' },
};

function PictureCard({
  purpose,
  saved,
  settings,
  onChanged,
}: CardProps & { purpose: PicturePurpose; saved: PurposeSettings }) {
  const { save, busy, problem } = useSaveChoice(onChanged);
  const { icon, what } = PICTURE_PURPOSE_NOTES[purpose];
  const title = PURPOSE_LABELS[purpose];
  const all = settings.providers.flatMap((provider) =>
    settings.imageModels
      .filter((model) => model.protocol === provider.protocol && model.cents[purpose] !== null)
      .map((model) => ({
        provider,
        model,
        key: `${provider.id}/${model.id}`,
        off: provider.disabledAt !== null,
      })),
  );
  const ownKey = saved.image ? `${saved.image.providerId}/${saved.image.modelId}` : '';
  const used = all.find(({ key }) => key === ownKey);
  const options = all.filter(({ key, off }) => !off || key === ownKey);
  const isUnusable = used && isImageBroken(used.provider);

  const choose = (key: string) => {
    if (key === ownKey) return;
    const chosen = all.find((one) => one.key === key);
    const image = chosen ? { providerId: chosen.provider.id, modelId: chosen.model.id } : null;
    const to = chosen ? ` ${chosen.model.label}` : '模拟模型';
    void save(`/api/purposes/${purpose}`, saved, { image }, `${title}改用${to}`);
  };
  return (
    <Card
      {...{ title, what, icon, busy, problem }}
      state={!saved.image ? SIMULATED : !used || isUnusable ? UNUSABLE : undefined}
    >
      {!saved.image && (
        <Notice tone="warning">
          <p>
            <strong>现在是模拟的，不会真的画。</strong>
            出来的图只用来试流程，不能当定稿用。
          </p>
        </Notice>
      )}
      {options.length === 0 && !saved.image ? (
        <AddFirst kind="image" settings={settings} />
      ) : (
        <Select
          label="用哪个模型"
          value={ownKey}
          options={[
            { value: '', label: '模拟模型（不联网，不花钱）' },
            ...(saved.image && !used ? [{ value: ownKey, label: '以前选的，已经不能用了' }] : []),
            ...options.map(({ provider, model, key, off }) => ({
              value: key,
              label: `${provider.name} · ${model.label}${off ? '（现在不能用）' : ''}`,
            })),
          ]}
          onChange={choose}
        />
      )}
      {saved.image && !used && (
        <Notice tone="warning">
          <p>
            <strong>以前选的图片模型已经不能用了，请重新选一个。</strong>
            选好之前不能出图。以前出好的图、定稿和花费都还在。
          </p>
          {options.length === 0 && <AddFirst kind="image" settings={settings} />}
        </Notice>
      )}
      {isUnusable && (
        <Notice tone="warning">
          <p>供应商“{used.provider.name}”已经停用，或者密钥要重新填，现在不能出图。</p>
        </Notice>
      )}
      {used && (
        <p className="hint">
          {used.model.free
            ? `${FREE_NOTE}。`
            : `每张 ${describeImagePrice(used.model, purpose)}（${used.model.priceNote}）。`}
        </p>
      )}
    </Card>
  );
}

const MUSIC_CARDS: Record<MusicMakes, { title: string; what: string; icon: LucideIcon }> = {
  song: {
    title: '出歌',
    what: '照写好的歌词和风格出带人声的歌，一次几首，听过选一首。给上传的歌对歌词、分人声也用它。',
    icon: MicVocal,
  },
  score: {
    title: '出配乐',
    what: '照描述和秒数出没有人声的配乐，垫在台词下面。',
    icon: Music,
  },
};

/** 歌和配乐各一台机器。没有模拟的：没有填地址，就还不能做。 */
function MusicCards({ settings }: { settings: ModelSettings }) {
  return settings.musicModels.map(({ id, makes, label, problem, protocol }) => {
    const provider = settings.providers.find((one) => one.protocol === protocol);
    return (
      <Card
        key={id}
        {...MUSIC_CARDS[makes]}
        state={problem === null ? { text: '已填地址' } : provider ? UNUSABLE : { text: '还没有' }}
        busy={false}
        problem=""
      >
        {!provider && (
          <div className="actions">
            <ButtonLink to={`/models/music/new/${protocol}`} size="small" icon={Plus}>
              填 {label} 的地址
            </ButtonLink>
          </div>
        )}
        {provider && problem && <p className="hint warning-text">{problem}</p>}
        {provider && !problem && (
          <p className="hint">
            {provider.name}。{FREE_NOTE}。机器平常关着也不要紧，用的时候开。
          </p>
        )}
      </Card>
    );
  });
}

/** 已有的作品最多直接列这么多部，其余的收起来。 */
const WORKS_SHOWN = 3;

function VideoCard({ settings, onChanged }: CardProps) {
  const confirm = useConfirm();
  const { save, busy, problem } = useSaveChoice(onChanged);
  const { videoModels, videoDefault, providers, works } = settings;
  const current = defaultVideoModel(settings);
  const labelOf = (id: string) => {
    const model = videoModels.find((one) => one.id === id);
    const provider = providers.find(({ protocol }) => protocol === model?.protocol);
    if (!model) return '已经没有的模型';
    return provider ? `${provider.name} · ${model.label}` : model.label;
  };
  const change = (changes: Pick<VideoDefaultChanges, 'videoModel' | 'videoMode'>, done: string) =>
    save('/api/video-default', videoDefault, changes, done);

  async function choose(id: string) {
    const next = videoModels.find((one) => one.id === id);
    if (!next || id === videoDefault.videoModel) return;
    if (isPaidModel(next)) {
      const agreed = await confirm({
        title: `以后的新作品都默认用 ${next.label} 吗？`,
        body: '它会真的花钱。只影响以后新建和导入的作品，已有的不变。每部作品第一次生成之前，还会再问你一次。',
        confirm: `默认用 ${next.label}`,
      });
      if (!agreed) return;
    }
    await change({ videoModel: id }, `新作品默认用 ${next.label}`);
  }
  const others = works.filter(({ videoModel }) => videoModel !== videoDefault.videoModel);
  const workItem = ({ id, name, videoModel }: (typeof works)[number]) => (
    <li key={id}>
      <Link to={`/works/${id}`}>{name}</Link>
      <span className="muted">{labelOf(videoModel)}</span>
    </li>
  );
  const hasProvider = providers.some(({ protocol }) =>
    kindsOf(protocol, settings).includes('video'),
  );
  /** 有供应商，但停用了或者密钥有问题，所以选不了。 */
  const blocked = videoModels.filter((one) => hasProvider && !one.available && one !== current);
  return (
    <Card
      title="视频候选"
      what="给镜头生成视频。这里选的是新作品的默认，以后新建和导入的作品都照它来；作品和镜头里可以另选。"
      icon={Video}
      state={!current?.available ? UNUSABLE : current.simulated ? SIMULATED : USABLE}
      busy={busy}
      problem={problem}
    >
      {current?.simulated && (
        <Notice tone="warning">
          <p>
            <strong>现在是模拟的，新作品不会真的生成视频。</strong>
            出来的是写着“模拟画面”的画面，不代表真实效果。
          </p>
        </Notice>
      )}
      {!hasProvider && <AddFirst kind="video" settings={settings} />}
      <Select
        label="新作品用哪个模型"
        value={videoDefault.videoModel}
        options={[
          ...(current ? [] : [{ value: videoDefault.videoModel, label: '已经没有的模型' }]),
          ...videoModels.map((model) => videoOption(model, labelOf(model.id))),
        ]}
        onChange={(id) => void choose(id)}
      />
      {blocked.map(({ id, problem: why }) => (
        <p key={id} className="hint">
          {why}
        </p>
      ))}
      {current && !current.available && (
        <Notice tone="warning">
          <p>{current.problem}。新作品仍会照它建好，但不能生成视频，除非换一个。</p>
        </Notice>
      )}
      {current?.available && !current.simulated && (
        <p className="hint">
          {current.free ? FREE_NOTE : '会真的花钱。每部作品第一次生成之前，会先问你一次。'}
        </p>
      )}
      <ModeChoice
        label="新作品用哪种生成方式"
        model={current}
        value={videoDefault.videoMode}
        onChange={(videoMode) => void change({ videoMode }, '已经改好，新作品照它来')}
      />
      {others.length > 0 && (
        <div className="other-works">
          <p>
            <strong>已有的作品不跟着改。</strong>有 {others.length}{' '}
            部用的不是上面这个，要换请到作品设置里改：
          </p>
          <ul>{others.slice(0, WORKS_SHOWN).map(workItem)}</ul>
          {others.length > WORKS_SHOWN && (
            <details>
              <summary>还有 {others.length - WORKS_SHOWN} 部</summary>
              <ul>{others.slice(WORKS_SHOWN).map(workItem)}</ul>
            </details>
          )}
        </div>
      )}
    </Card>
  );
}
