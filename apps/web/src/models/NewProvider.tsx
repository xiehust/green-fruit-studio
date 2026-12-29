import {
  isVideoProtocol,
  type ModelSettings,
  needsKey,
  PROTOCOL_LABELS,
  type Protocol,
  type Provider,
  TEXT_PROTOCOLS,
  VIDEO_PROTOCOLS,
} from '@green-fruit/shared';
import { ChevronRight } from 'lucide-react';
import { type FormEvent, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { CreateProblems } from '../Problems.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { useCreate } from '../useCreate.ts';
import { contains } from '../useVersionedForm.ts';
import { PROTOCOL_GUIDES, suggestName } from './describe.ts';
import { connectionOf, emptyProvider, KeyFields, ProviderFields } from './ProviderFields.tsx';
import { ProviderMark } from './ProviderMark.tsx';

/** 先选接口类型。第一次打开、还没有供应商时，也从这里开始。 */
export function ChooseProtocol({
  first,
  search,
  added,
}: {
  /** 还没有接入文字模型。 */
  first: boolean;
  search: string;
  /** 已经加过的视频供应商，每种只能有一个。 */
  added: readonly Protocol[];
}) {
  const videos = VIDEO_PROTOCOLS.filter((protocol) => !added.includes(protocol));
  return (
    <div className="group new-provider">
      <header className="group">
        <h1>{first ? '接入你自己的文字模型' : '添加供应商'}</h1>
        {first ? (
          <>
            <p className="lead">
              拆剧本需要一个文字模型。没有接入之前用模拟模型：它只认格式，不理解剧情，但不花钱，可以先试流程。
            </p>
            <ol className="start-steps">
              <li>选接口类型，填地址和密钥</li>
              <li>加一个模型</li>
              <li>测试连接</li>
              <li>让“拆剧本”用它</li>
            </ol>
          </>
        ) : (
          <p className="lead">先选接口类型。不确定的话，看供应商的文档写的是兼容哪一种。</p>
        )}
      </header>
      <section className="group" aria-labelledby="text-title">
        <h2 id="text-title">文字模型</h2>
        <Protocols protocols={TEXT_PROTOCOLS} search={search} />
      </section>
      {videos.length > 0 && (
        <section className="group" aria-labelledby="video-title">
          <h2 id="video-title">视频模型（会真的花钱）</h2>
          <Protocols protocols={videos} search={search} />
        </section>
      )}
    </div>
  );
}

function Protocols({ protocols, search }: { protocols: readonly Protocol[]; search: string }) {
  return (
    <ul className="protocols">
      {protocols.map((protocol) => (
        <li key={protocol} className="protocol">
          <ProviderMark kind={protocol} name={PROTOCOL_LABELS[protocol]} size="large" />
          <div className="protocol-text">
            <h3>
              <Link to={{ pathname: `/models/new/${protocol}`, search }}>
                {PROTOCOL_LABELS[protocol]}
              </Link>
            </h3>
            <p>{PROTOCOL_GUIDES[protocol].fits}</p>
            <p className="muted">要准备：{PROTOCOL_GUIDES[protocol].prepare}</p>
          </div>
          <ChevronRight size={18} aria-hidden />
        </li>
      ))}
    </ul>
  );
}

export function NewProvider({
  protocol,
  settings,
  search,
  onCreated,
}: {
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
    await navigate({ pathname: `/models/${provider.id}`, search });
  }

  return (
    <form className="panel form new-provider" onSubmit={submit} inert={busy} noValidate>
      <header className="provider-header">
        <ProviderMark kind={protocol} name={PROTOCOL_LABELS[protocol]} size="large" />
        <div className="provider-title">
          <h1>添加供应商：{PROTOCOL_LABELS[protocol]}</h1>
          <p className="muted">{PROTOCOL_GUIDES[protocol].fits}</p>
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
      <ProviderFields form={form} onChange={setForm} fixedProtocol />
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
        earlier={earlier && { name: earlier.name, path: `/models/${earlier.id}` }}
      />
      <div className="actions">
        <Button
          type="submit"
          variant="primary"
          disabled={busy || (withKey && !settings.canSaveKeys)}
        >
          {isVideoProtocol(protocol) ? '保存' : '保存，下一步加模型'}
        </Button>
        <ButtonLink to={{ pathname: '/models/new', search }} variant="quiet">
          换一种接口
        </ButtonLink>
      </div>
    </form>
  );
}
