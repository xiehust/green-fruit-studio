import type { CurrentUser } from '@green-fruit/shared';
import { createContext, useContext } from 'react';

interface SessionValue {
  user: CurrentUser;
  /** 为 false 时没有退出和成员，见 docs/adr/0026。 */
  needsSignIn: boolean;
  /** 会话已经失效，回到登录页。 */
  expire: () => void;
}

export const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('只能在登录后的页面里使用');
  return value;
}
