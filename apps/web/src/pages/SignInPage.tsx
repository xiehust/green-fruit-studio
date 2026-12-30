import { type FormEvent, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { Problem } from '../Problems.tsx';
import { Logo } from '../shell/Logo.tsx';
import { useTitle } from '../shell/Page.tsx';
import { Button } from '../ui/Button.tsx';
import { TextField } from '../ui/Field.tsx';

export function SignInPage({ onSignedIn }: { onSignedIn: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  useTitle('登录');

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setProblem('');
    try {
      await api('POST', '/api/session', { body: { username, password } });
      onSignedIn();
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      // 刚在命令行里改成了不用登录。
      if (error.code === 'not_found') return onSignedIn();
      setProblem(error.message);
      setBusy(false);
    }
  }

  return (
    <main className="sign-in">
      <form className="panel" onSubmit={submit}>
        <div className="sign-in-title">
          <Logo size={44} />
          <h1>漫剧创作</h1>
          <p className="muted">把剧本做成一集集可发布的漫剧</p>
        </div>
        <TextField
          label="用户名"
          value={username}
          onChange={setUsername}
          autoComplete="username"
          required
        />
        <TextField
          label="密码"
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
          required
        />
        <Problem text={problem} />
        <Button type="submit" variant="primary" size="large" disabled={busy}>
          登录
        </Button>
        <p className="muted">没有账号或忘记密码，请联系管理员。</p>
      </form>
    </main>
  );
}
