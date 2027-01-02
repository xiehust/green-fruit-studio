import {
  AUTH_METHOD_LABELS,
  type AuthMethod,
  allowsLoopback,
  hasFixedModels,
  hasFixedUrl,
  MINIMAX_SITE_LABELS,
  MINIMAX_SITE_NOTES,
  MINIMAX_SITES,
  type MinimaxSite,
  needsKey,
  normalizeBaseUrl,
  PROTOCOL_AUTH_METHODS,
  PROTOCOL_LABELS,
  type Protocol,
  type SavedKey,
  TEXT_PROTOCOLS,
} from '@green-fruit/shared';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { Button } from '../ui/Button.tsx';
import { Segmented, TextField } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Select } from '../ui/Select.tsx';
import { PROTOCOL_GUIDES } from './describe.ts';

export interface ProviderForm {
  name: string;
  protocol: Protocol;
  auth: AuthMethod;
  baseUrl: string;
  region: string;
  /**
   * 新密钥的记号：没填是 0，每改一次就换一个数。密钥本身不放在表单里：表单的内容会拿去比较、合并和
   * 说明冲突，密钥只在输入框和要发出的那次请求里。只记“填没填”不够，从一把改成另一把会看不出来。
   */
  newKey: number;
}

export const emptyProvider = (protocol: Protocol): ProviderForm => ({
  name: '',
  protocol,
  auth: PROTOCOL_AUTH_METHODS[protocol][0] as AuthMethod,
  baseUrl: PROTOCOL_GUIDES[protocol].baseUrl,
  // 国内站在前，不用另外选。
  region: protocol === 'minimax' ? MINIMAX_SITES[0] : '',
  newKey: 0,
});

/** 发给接口的写法：用不到的那一项写 null，地址整理成保存时的写法。 */
export function connectionOf({ protocol, auth, baseUrl, region }: ProviderForm) {
  // 固定的地址由接口服务填，所以不发。
  if (protocol === 'sand_ai') return { protocol, auth };
  if (protocol === 'minimax') return { protocol, auth, region };
  if (protocol === 'bedrock') return { protocol, auth, baseUrl: null, region: region.trim() };
  return {
    protocol,
    auth,
    baseUrl: normalizeBaseUrl(baseUrl, protocol) ?? baseUrl.trim(),
    region: null,
  };
}

const AUTH_HINTS: Partial<Record<Protocol, string>> = {
  openai: '自己运行、不检查密钥的服务，选“不需要密钥”',
  anthropic: '官方用 x-api-key；兼容服务照它的文档选',
  bedrock: '用服务器的身份就不用保存密钥',
  self_hosted_magi: '部署时没有设密钥，就选“不需要密钥”',
  self_hosted_h3: '部署时没有设密钥，就选“不需要密钥”',
  self_hosted_h3_image: '部署时没有设密钥，就选“不需要密钥”',
  self_hosted_yue2: '照 deploy/yue2 部署的没有密钥，选“不需要密钥”',
  self_hosted_stable_audio: '照 deploy/music 部署的没有密钥，选“不需要密钥”',
};

/** 名称和连接方式。新建和修改共用。 */
export function ProviderFields({
  form,
  onChange,
  fixedProtocol = false,
  original,
}: {
  form: ProviderForm;
  onChange: (form: ProviderForm) => void;
  /** 新建时已经选好了接口类型。 */
  fixedProtocol?: boolean;
  /** 已经保存的内容。接口类型切走再切回来时，恢复成原来的地址。 */
  original?: ProviderForm;
}) {
  const guide = PROTOCOL_GUIDES[form.protocol];
  const auths = PROTOCOL_AUTH_METHODS[form.protocol];
  // 模型固定的，用过之后不能改成别的接口。
  const isOwnKind = hasFixedModels(form.protocol);
  const isFixed = hasFixedUrl(form.protocol);
  return (
    <div className="columns provider-fields">
      <TextField
        label="名称"
        value={form.name}
        placeholder={`例如 ${guide.name}`}
        maxLength={50}
        autoComplete="off"
        required
        onChange={(name) => onChange({ ...form, name })}
      />
      {!fixedProtocol && !isOwnKind && (
        <Select
          label="接口类型"
          value={form.protocol}
          options={TEXT_PROTOCOLS.map((value) => ({
            value: value as Protocol,
            label: PROTOCOL_LABELS[value],
          }))}
          onChange={(protocol) => {
            if (protocol === form.protocol) return;
            const next = protocol === original?.protocol ? original : emptyProvider(protocol);
            onChange({ ...next, name: form.name, newKey: form.newKey });
          }}
        />
      )}
      {form.protocol === 'minimax' && (
        <Segmented
          label="站点"
          value={form.region as MinimaxSite}
          options={MINIMAX_SITES.map((site) => ({
            value: site,
            label: MINIMAX_SITE_LABELS[site],
          }))}
          hint={`${MINIMAX_SITE_NOTES[form.region as MinimaxSite]}两个站点的密钥不能混用。`}
          onChange={(region) => onChange({ ...form, region })}
        />
      )}
      {isFixed ? null : form.protocol === 'bedrock' ? (
        <TextField
          label="区域"
          value={form.region}
          hint={guide.address}
          autoComplete="off"
          spellCheck={false}
          required
          onChange={(region) => onChange({ ...form, region })}
        />
      ) : (
        <TextField
          label="接口地址"
          value={form.baseUrl}
          placeholder={allowsLoopback(form.protocol) ? 'http://127.0.0.1:8000' : 'https://'}
          hint={guide.address}
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          required
          onChange={(baseUrl) => onChange({ ...form, baseUrl })}
        />
      )}
      {!isFixed && (
        <Select
          label="鉴权方式"
          value={form.auth}
          hint={AUTH_HINTS[form.protocol]}
          options={auths.map((value) => ({
            value,
            label:
              form.protocol === 'bedrock' && value === 'bearer'
                ? 'Bedrock API 密钥'
                : AUTH_METHOD_LABELS[value],
          }))}
          onChange={(auth) => onChange({ ...form, auth })}
        />
      )}
    </div>
  );
}

/** 密钥，或者不用密钥时要准备什么。 */
export function KeyFields({
  auth,
  protocol,
  saved,
  moved = false,
  works = false,
  replacing = false,
  dropped = false,
  keyProblem,
  value,
  onChange,
  onReplace,
  onKeep,
}: {
  auth: AuthMethod;
  protocol: Protocol;
  /** 已经保存的密钥，没有时为 null。 */
  saved: SavedKey | null;
  /** 改了会影响密钥发到哪里的设置。 */
  moved?: boolean;
  /** 现在保存的连接方式测试通过了。 */
  works?: boolean;
  /** 点了“更换”，正在填新的。 */
  replacing?: boolean;
  /** 别人改了密钥会发到哪里，刚填的已经清空。 */
  dropped?: boolean;
  /** 服务器不能保存密钥的原因，能保存时为 null。 */
  keyProblem: string | null;
  value: string;
  onChange: (key: string) => void;
  onReplace?: () => void;
  /** 不换了，接着用已经保存的。 */
  onKeep?: () => void;
}) {
  if (!needsKey(auth)) {
    return (
      <div className="group">
        {saved && (
          <Notice tone="warning" role="status">
            <p>
              <strong>
                保存之后，会删除已经保存的密钥{saved.last4 && `（尾号 ${saved.last4}）`}。
              </strong>
              不能恢复，以后要用得重新填。
            </p>
          </Notice>
        )}
        {auth === 'aws' ? <AwsNote works={works} /> : <NoKeyNote protocol={protocol} />}
      </div>
    );
  }
  const keep = saved?.usable && !moved && !replacing && !dropped && value === '';
  return (
    <div className="group">
      {saved && !saved.usable && (
        <Notice tone="error">
          <p>{saved.problem}</p>
        </Notice>
      )}
      {dropped && (
        <Notice tone="warning" role="alert">
          <p>
            <strong>你刚填的密钥没有保存，已经清空。</strong>
            别人改了接口类型、地址、区域或鉴权方式，密钥会发到和你填的时候不同的地方。请先核对上面的内容，再重新填写。
          </p>
        </Notice>
      )}
      {saved?.usable && moved && (
        <Notice tone="warning" role="status">
          <p>
            <strong>要重新填写密钥。</strong>
            你改了接口类型、地址、区域或鉴权方式，密钥会发到新的地方。如果沿用旧密钥，别人进到这一页，把地址改成自己的，就能收到它。
          </p>
        </Notice>
      )}
      {keyProblem && <MissingSecretsKey />}
      {keep ? (
        <div className="field">
          <p className="field-label">密钥</p>
          <div className="key-row">
            <p className="input saved-key">
              <KeyRound size={14} aria-hidden />
              <span aria-hidden="true" className="key-dots">
                ••••••••••••••••
              </span>
              <span>{saved.last4 ? `尾号 ${saved.last4}` : '已保存'}</span>
            </p>
            <Button onClick={onReplace}>更换</Button>
          </div>
        </div>
      ) : (
        <div className="key-row">
          {/* 不用密码框：浏览器会提出保存密码，还会把上面的名称当成用户名一起记住。
              浏览器不能把普通输入框遮住时才用，总比直接显示出来好。 */}
          <TextField
            type={canMask() ? 'text' : 'password'}
            autoComplete={canMask() ? 'off' : 'new-password'}
            label={saved ? '新密钥' : '密钥'}
            className="secret"
            value={value}
            autoCapitalize="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            required
            // 点了“更换”之后直接就能粘贴。
            autoFocus={replacing}
            onChange={onChange}
          />
          {saved?.usable && !moved && (
            <Button variant="quiet" onClick={onKeep}>
              不换了
            </Button>
          )}
        </div>
      )}
      <p className="hint with-icon">
        <ShieldCheck size={15} aria-hidden />
        密钥加密保存在服务器上，保存后只显示尾号，不发给浏览器，也不写进日志
        {protocol === 'bedrock' && '。它也需要 bedrock:InvokeModelWithResponseStream 权限'}
      </p>
    </div>
  );
}

/** 浏览器能不能把普通输入框里的字遮成圆点。 */
const canMask = () => CSS.supports('-webkit-text-security', 'disc');

const NoKeyNote = ({ protocol }: { protocol: Protocol }) => (
  <p className="hint">
    {allowsLoopback(protocol) && '不会发送密钥。本机的地址可以直接用；内网的地址，'}
    {!allowsLoopback(protocol) && '不会发送密钥。本机或内网的地址，'}
    要先在服务器的环境变量 <code>MODEL_ALLOWED_HOSTS</code> 里放行，例如{' '}
    <code>127.0.0.1:11434</code>，再重新启动。
  </p>
);

function AwsNote({ works }: { works: boolean }) {
  if (works) {
    return <p className="hint">用服务器自己的 AWS 身份，不用填密钥。测试已经通过，不用再设置。</p>;
  }
  return (
    <Notice tone="info" label="用服务器的 AWS 身份">
      <p>
        <strong>用服务器自己的 AWS 身份，不用填密钥。</strong>要先准备好两件事：
      </p>
      <ul>
        <li>
          服务器上有身份：在运行接口服务的机器上执行 <code>aws sts get-caller-identity</code>
          ，能看到现在用的是哪一个。没有的话，给服务器绑定一个 IAM 角色。
        </li>
        <li>
          这个身份有 <code>bedrock:InvokeModelWithResponseStream</code>{' '}
          权限，范围包括要用的模型和它的推理配置。在 AWS 的 IAM 控制台里加。
        </li>
      </ul>
      <p>用 Docker Compose 运行时，容器看不到你在宿主机上登录的身份，见 docs/models.md。</p>
    </Notice>
  );
}

/** 没有主密钥时怎么办。 */
function MissingSecretsKey() {
  return (
    <Notice tone="warning" label="还不能保存密钥">
      <p>
        <strong>服务器还没有配置主密钥，所以不能保存密钥。</strong>在服务器上做三步：
      </p>
      <ol>
        <li>
          生成一个：<code>openssl rand -hex 32</code>
        </li>
        <li>
          写进 studio 目录里的 <code>.env</code> 文件：<code>SECRETS_KEY=刚才生成的内容</code>
        </li>
        <li>
          重新启动服务，再刷新这一页。用 Docker Compose 的，执行 <code>docker compose up -d</code>
        </li>
      </ol>
      <p>主密钥要单独保管，不要和数据库备份放在一起。丢了它，保存过的密钥都要重新填。</p>
    </Notice>
  );
}
