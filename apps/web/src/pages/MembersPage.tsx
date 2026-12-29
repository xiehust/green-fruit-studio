import { type Account, PASSWORD_MIN_LENGTH, ROLE_LABELS } from '@green-fruit/shared';
import { Ban, UserPlus } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import { Problem } from '../Problems.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { useSession } from '../session.tsx';
import { Page } from '../shell/Page.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { TextField } from '../ui/Field.tsx';
import { changesOf, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';

const URL = '/api/members';

export function MembersPage() {
  const { state, reload } = useLoad<Account[]>(URL);
  const confirm = useConfirm();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setProblem('');
    try {
      await action();
      reload();
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setProblem(error.message);
    } finally {
      setBusy(false);
    }
  }

  function add(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      await api('POST', '/api/members', { body: { username, password } });
      setUsername('');
      setPassword('');
    });
  }

  async function disable(account: Account) {
    const confirmed = await confirm({
      title: `停用 ${account.username}？`,
      body: '对方会立即退出，之后不能再登录。目前没有恢复账号的功能。',
      confirm: '停用账号',
      danger: true,
    });
    if (confirmed) await run(() => api('POST', `/api/members/${account.id}/disable`));
  }

  return (
    <Page title="成员">
      <Problem text={problem} />
      <div className="split">
        <LoadedView state={state} reload={reload}>
          {(accounts) => (
            <Accounts loaded={accounts} busy={busy} onDisable={(one) => void disable(one)} />
          )}
        </LoadedView>

        <form className="panel" onSubmit={add} inert={busy}>
          <h2>新增成员</h2>
          <TextField
            label="用户名"
            value={username}
            onChange={setUsername}
            autoComplete="off"
            required
          />
          <TextField
            label={`初始密码（至少 ${PASSWORD_MIN_LENGTH} 个字符，请私下告诉对方）`}
            type="password"
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            minLength={PASSWORD_MIN_LENGTH}
            required
          />
          <div className="actions">
            <Button type="submit" variant="primary" icon={UserPlus} disabled={busy}>
              新增
            </Button>
          </div>
        </form>
      </div>
    </Page>
  );
}

function Accounts({
  loaded,
  busy,
  onDisable,
}: {
  loaded: Account[];
  busy: boolean;
  onDisable: (account: Account) => void;
}) {
  const { user } = useSession();
  const { latest: accounts, read, refresh, problem } = useLatest(loaded, URL);
  useKeepFresh(read, changesOf('members'), { loaded });
  return (
    <div>
      <RefreshProblem problem={problem} refresh={refresh} />
      <table className="table">
        <thead>
          <tr>
            <th>用户名</th>
            <th>角色</th>
            <th>状态</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((account) => (
            <tr key={account.id}>
              <td>
                <strong>{account.username}</strong>
                {account.id === user.id && <span className="muted">（你自己）</span>}
              </td>
              <td>{ROLE_LABELS[account.role]}</td>
              <td>
                {account.disabledAt ? <Badge>已停用</Badge> : <Badge tone="ok">使用中</Badge>}
              </td>
              <td>
                {!account.disabledAt && account.id !== user.id && (
                  <Button
                    size="small"
                    icon={Ban}
                    disabled={busy}
                    onClick={() => onDisable(account)}
                  >
                    停用
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
