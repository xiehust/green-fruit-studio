import {
  hasFixedModels,
  MINIMAX_SITE_LABELS,
  type MinimaxSite,
  type ModelSettings,
  needsKey,
  PROTOCOL_LABELS,
  PROTOCOLS,
  type Protocol,
  type Provider,
} from '@green-fruit/shared';
import { ChevronRight } from 'lucide-react';
import { type FormEvent, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { CreateProblems } from '../Problems.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { Notice } from '../ui/Notice.tsx';
import { useCreate } from '../useCreate.ts';
import { contains } from '../useVersionedForm.ts';
import { describeAddress, PROTOCOL_GUIDES, suggestName } from './describe.ts';
import { KIND_LABELS, kindsOf, type ModelKind } from './kinds.ts';
import { MusicLicense } from './MusicLicense.tsx';
import {
  connectionOf,
  emptyProvider,
  KeyFields,
  ProviderFields,
  type ProviderForm,
} from './ProviderFields.tsx';
import { ProviderMark } from './ProviderMark.tsx';

const MINIMAX_PLATFORMS: Record<MinimaxSite, string> = {
  cn: 'https://platform.minimax.cn',
  intl: 'https://platform.minimax.io',
};

const LEADS: Record<ModelKind, string> = {
  text: '先选接口类型。不确定的话，看供应商的文档写的是兼容哪一种。',
  image: '官方的接口会真的花钱，按用量收费；自己部署的不另外收费。也可以不加，自己上传图片。',
  video: '官方的接口会真的花钱，按秒收费；自己部署的不另外收费。',
  music:
    '歌和配乐是两个服务，各填各的地址，只要做其中一种的，填一个就行。机器怎样开，看仓库里 deploy 的说明。',
  speech: '真的声音会花钱，按字数收费。加好之后，在角色的页面选音色。',
};

/** 这一类里先选接口类型。已经加过的列在前面，不要重复添加。 */
export function ChooseProtocol({
  kind,
  settings,
  search,
}: {
  kind: ModelKind;
  settings: ModelSettings;
  search: string;
}) {
  const label = KIND_LABELS[kind];
  const existing = settings.providers.filter(({ protocol }) =>
    kindsOf(protocol, settings).includes(kind),
  );
  // 模型固定的，每种只能有一个。
  const available = PROTOCOLS.filter(
    (protocol) =>
      kindsOf(protocol, settings).includes(kind) &&
      !(hasFixedModels(protocol) && existing.some((one) => one.protocol === protocol)),
  );
  return (
    <div className="group new-provider">
      <header className="group">
        <h2>添加{label}供应商</h2>
        {available.length > 0 && <p className="lead">{LEADS[kind]}</p>}
      </header>
      {existing.length > 0 && (
        <section className="group" aria-labelledby="existing-title">
          <h3 id="existing-title">已经添加过的，直接用，不用再添加</h3>
          <ul className="existing-providers">
            {existing.map((provider) => (
              <li key={provider.id}>
                <ProviderMark kind={provider.protocol} name={provider.name} />
                <Link to={{ pathname: `/models/${kind}/${provider.id}`, search }}>
                  {provider.name}
                </Link>
                <span className="muted">
                  {PROTOCOL_LABELS[provider.protocol]} · {describeAddress(provider)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {available.length > 0 && (
        <section className="group" aria-labelledby="new-title">
          <h3 id="new-title">{existing.length > 0 ? '添加新的' : '选接口类型'}</h3>
          <Protocols protocols={available} kind={kind} search={search} />
        </section>
      )}
    </div>
  );
}

function Protocols({
  protocols,
  kind,
  search,
}: {
  protocols: readonly Protocol[];
  kind: ModelKind;
  search: string;
}) {
  return (
    <ul className="protocols">
      {protocols.map((protocol) => (
        <li key={protocol} className="protocol">
          <ProviderMark kind={protocol} name={PROTOCOL_LABELS[protocol]} size="large" />
          <div className="protocol-text">
            <h4>
              <Link to={{ pathname: `/models/${kind}/new/${protocol}`, search }}>
                {PROTOCOL_LABELS[protocol]}
              </Link>
            </h4>
            <p>{fitsOf(protocol, kind)}</p>
            <p className="muted">要准备：{PROTOCOL_GUIDES[protocol].prepare}</p>
          </div>
          <ChevronRight size={18} aria-hidden />
        </li>
      ))}
    </ul>
  );
}

/** 许可协议限制了地区的开源权重。 */
const OPEN_WEIGHTS: Partial<Record<Protocol, string>> = {
  self_hosted_h3: 'MiniMax-H3',
  self_hosted_h3_image: 'MiniMax-H3-Image',
};

const IMAGE_FITS: Partial<Record<Protocol, string>> = {
  minimax:
    '用 MiniMax-H3-Image 给角色和地点出图，直接看中文描述，一张大约两毛钱。和配音是同一个密钥。',
};
const fitsOf = (protocol: Protocol, kind: ModelKind) =>
  (kind === 'image' && IMAGE_FITS[protocol]) || PROTOCOL_GUIDES[protocol].fits;

/** 正在填的和已经有的是同一家：地址或区域一样。 */
function findSame(settings: ModelSettings, form: ProviderForm) {
  const { protocol, ...connection } = connectionOf(form);
  const { baseUrl, region } = { baseUrl: null, region: null, ...connection };
  if (!baseUrl && !region) return undefined;
  return settings.providers.find(
    (one) => one.protocol === protocol && one.baseUrl === baseUrl && one.region === region,
  );
}

export function NewProvider({
  kind,
  protocol,
  settings,
  search,
  onCreated,
}: {
  /** 从哪一类里添加的，建好后回到那一类。 */
  kind: ModelKind;
  protocol: Protocol;
  settings: ModelSettings;
  search: string;
  onCreated: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const [form, setForm] = useState(() => ({
    ...emptyProvider(protocol),
    name: suggestName(protocol, settings.providers),
  }));
  // 密钥不放进表单，离开这一页就没有了。
  const [key, setKey] = useState('');
  const edits = useRef(0);
  const { create, busy, problem, setProblem, earlier } = useCreate<Provider>(
    '/api/providers',
    form,
  );
  const withKey = needsKey(form.auth);
  const same = findSame(settings, form);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // 浏览器自己的提示很快就消失，还可能看不到，所以写在页面里。
    const [first, ...others] = [
      ...event.currentTarget.querySelectorAll<HTMLInputElement>('input:required'),
    ].filter((input) => input.value.trim() === '');
    if (first) {
      first.focus();
      const labels = [first, ...others].map((input) => input.labels?.[0]?.textContent);
      return setProblem(`还没有填：${labels.join('、')}`);
    }
    const typed = key.trim();
    const content = { name: form.name.trim(), ...connectionOf(form) };
    const provider = await create(content, {
      secrets: withKey ? { key: typed } : {},
      // 接口只返回密钥的末 4 位，太短的连末 4 位也没有，所以能比较的才比较。
      matches: (created) =>
        contains(created, content) && (!created.key?.last4 || typed.endsWith(created.key.last4)),
    });
    if (!provider) return;
    setKey('');
    await onCreated();
    await navigate({ pathname: `/models/${kind}/${provider.id}`, search });
  }

  return (
    <form className="panel form new-provider" onSubmit={submit} inert={busy} noValidate>
      <header className="provider-header">
        <ProviderMark kind={protocol} name={PROTOCOL_LABELS[protocol]} size="large" />
        <div className="provider-title">
          <h2>添加供应商：{PROTOCOL_LABELS[protocol]}</h2>
          <p className="muted">{fitsOf(protocol, kind)}</p>
        </div>
      </header>
      {protocol === 'sand_ai' && (
        <p>
          到{' '}
          <a href="https://platform.sandai.cn" target="_blank" rel="noreferrer">
            Sand.ai 开放平台
          </a>
          实名认证、充值，再新建一个 API 密钥，粘贴到下面。
        </p>
      )}
      {protocol === 'minimax' && (
        <p>
          到{' '}
          <a href={MINIMAX_PLATFORMS[form.region as MinimaxSite]} target="_blank" rel="noreferrer">
            MiniMax 开放平台（{MINIMAX_SITE_LABELS[form.region as MinimaxSite]}）
          </a>
          实名认证、充值，再新建一个按量付费的 API 密钥，粘贴到下面。
        </p>
      )}
      {OPEN_WEIGHTS[protocol] && (
        <p>
          {OPEN_WEIGHTS[protocol]} 的开源权重不授权在美国、欧盟、英国和韩国使用，见{' '}
          <a
            href={`https://huggingface.co/MiniMaxAI/${OPEN_WEIGHTS[protocol]}/blob/main/LICENSE`}
            target="_blank"
            rel="noreferrer"
          >
            它的许可协议
          </a>
          。
        </p>
      )}
      <MusicLicense protocol={protocol} />
      <ProviderFields form={form} onChange={setForm} fixedProtocol />
      {same && (
        <Notice tone="warning" role="status">
          <p>
            <strong>“{same.name}”已经是这一家了，</strong>
            {same.baseUrl ? '地址' : '区域'}一样。直接用它就行，除非这次要用另一个账户。
          </p>
          <p>
            <Link to={{ pathname: `/models/${kind}/${same.id}`, search }}>用“{same.name}”</Link>
          </p>
        </Notice>
      )}
      <KeyFields
        auth={form.auth}
        protocol={protocol}
        saved={null}
        keyProblem={settings.keyProblem}
        value={key}
        onChange={(next) => {
          setKey(next);
          edits.current += 1;
          setForm({ ...form, newKey: next.trim() === '' ? 0 : edits.current });
        }}
      />
      <CreateProblems
        problem={problem}
        earlier={earlier && { name: earlier.name, path: `/models/${kind}/${earlier.id}` }}
      />
      <div className="actions">
        <Button
          type="submit"
          variant="primary"
          disabled={busy || (withKey && !settings.canSaveKeys)}
        >
          {kind === 'text' ? '保存，下一步加模型' : '保存'}
        </Button>
        <ButtonLink to={{ pathname: `/models/${kind}/new`, search }} variant="quiet">
          换一种接口
        </ButtonLink>
      </div>
    </form>
  );
}
