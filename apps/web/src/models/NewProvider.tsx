import {
  type ModelSettings,
  needsKey,
  PROTOCOL_LABELS,
  PROTOCOLS,
  type Protocol,
  type Provider,
} from '@green-fruit/shared';
import { ChevronRight } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { CreateProblems } from '../Problems.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { useCreate } from '../useCreate.ts';
import { PROTOCOL_GUIDES } from './describe.ts';
import { connectionOf, emptyProvider, KeyFields, ProviderFields } from './ProviderFields.tsx';
import { ProviderMark } from './ProviderMark.tsx';

/** 先选接口类型。第一次打开、还没有供应商时，也从这里开始。 */
export function ChooseProtocol({ first, search }: { first: boolean; search: string }) {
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
      <ul className="protocols">
        {PROTOCOLS.map((protocol) => (
          <li key={protocol} className="protocol">
            <ProviderMark kind={protocol} name={PROTOCOL_LABELS[protocol]} size="large" />
            <div className="protocol-text">
              <h2>
                <Link to={{ pathname: `/models/new/${protocol}`, search }}>
                  {PROTOCOL_LABELS[protocol]}
                </Link>
              </h2>
              <p>{PROTOCOL_GUIDES[protocol].fits}</p>
              <p className="muted">要准备：{PROTOCOL_GUIDES[protocol].prepare}</p>
            </div>
            <ChevronRight size={18} aria-hidden />
          </li>
        ))}
      </ul>
    </div>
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
  const [form, setForm] = useState(() => emptyProvider(protocol));
  // 密钥不放进表单，离开这一页就没有了。
  const [key, setKey] = useState('');
  const { create, busy, problem, setProblem, earlier } = useCreate<Provider>(
    '/api/providers',
    form,
  );
  const withKey = needsKey(form.auth);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const typed = key.trim();
    if (withKey && !typed) return setProblem('请填写密钥');
    const content = { name: form.name.trim(), ...connectionOf(form) };
    const provider = await create(content, {
      secrets: withKey ? { key: typed } : {},
      // 地址会整理成统一的写法，密钥只返回末 4 位，所以不能逐项比较。
      matches: (created) =>
        created.name === content.name &&
        created.protocol === content.protocol &&
        created.auth === content.auth &&
        created.region === content.region &&
        (content.baseUrl ?? '').toLowerCase().startsWith((created.baseUrl ?? '').toLowerCase()) &&
        (!created.key?.last4 || typed.endsWith(created.key.last4)),
    });
    if (!provider) return;
    setKey('');
    await onCreated();
    await navigate({ pathname: `/models/${provider.id}`, search });
  }

  return (
    <form className="panel form new-provider" onSubmit={submit} inert={busy}>
      <header className="provider-header">
        <ProviderMark kind={protocol} name={PROTOCOL_LABELS[protocol]} size="large" />
        <div className="provider-title">
          <h1>添加供应商：{PROTOCOL_LABELS[protocol]}</h1>
          <p className="muted">{PROTOCOL_GUIDES[protocol].fits}</p>
        </div>
      </header>
      <ProviderFields form={form} onChange={setForm} fixedProtocol />
      <KeyFields
        auth={form.auth}
        protocol={protocol}
        saved={null}
        keyProblem={settings.keyProblem}
        value={key}
        onChange={(next) => {
          setKey(next);
          setForm({ ...form, newKey: next.trim() !== '' });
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
          保存，下一步加模型
        </Button>
        <ButtonLink to={{ pathname: '/models/new', search }} variant="quiet">
          换一种接口
        </ButtonLink>
      </div>
    </form>
  );
}
