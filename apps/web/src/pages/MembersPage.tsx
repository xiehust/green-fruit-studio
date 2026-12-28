import { type Account, PASSWORD_MIN_LENGTH, ROLE_LABELS } from '@green-fruit/shared';
import { type FormEvent, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import { useSession } from '../session.tsx';
import { useLoad } from '../useLoad.ts';

export function MembersPage() {
  const { user } = useSession();
  const { state, reload } = useLoad<Account[]>('/api/members');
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

  function disable(account: Account) {
    const question = `停用 ${account.username}？对方会立即退出，之后不能再登录。目前没有恢复账号的功能。`;
    if (window.confirm(question)) {
      void run(() => api('POST', `/api/members/${account.id}/disable`));
    }
  }

  return (
    <>
      <h1>成员</h1>
      {problem && (
        <p className="notice error" role="alert">
          {problem}
        </p>
      )}
      <LoadedView state={state} reload={reload}>
        {(accounts) => (
          <table>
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
                  <td>{account.username}</td>
                  <td>{ROLE_LABELS[account.role]}</td>
                  <td>{account.disabledAt ? '已停用' : '使用中'}</td>
                  <td>
                    {!account.disabledAt && account.id !== user.id && (
                      <button type="button" disabled={busy} onClick={() => disable(account)}>
                        停用
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </LoadedView>

      <form className="card" onSubmit={add} inert={busy}>
        <h2>新增成员</h2>
        <label>
          用户名
          <input
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoComplete="off"
            required
          />
        </label>
        <label>
          初始密码（至少 {PASSWORD_MIN_LENGTH} 个字符，请私下告诉对方）
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="new-password"
            minLength={PASSWORD_MIN_LENGTH}
            required
          />
        </label>
        <div className="actions">
          <button type="submit" className="primary" disabled={busy}>
            新增
          </button>
        </div>
      </form>
    </>
  );
}
