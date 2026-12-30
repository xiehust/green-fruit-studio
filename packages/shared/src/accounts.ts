import { z } from 'zod';
import { textSchema } from './text.ts';

export const ROLES = ['admin', 'member'] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABELS: Record<Role, string> = { admin: '管理员', member: '成员' };

export const PASSWORD_MIN_LENGTH = 15;
export const PASSWORD_MAX_LENGTH = 128;

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{1,31}$/, '用户名为 2 到 32 个字符，只能用字母、数字和 . _ -');

export const newPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `密码至少 ${PASSWORD_MIN_LENGTH} 个字符`)
  .max(PASSWORD_MAX_LENGTH, `密码最多 ${PASSWORD_MAX_LENGTH} 个字符`);

export const signInInputSchema = z.strictObject({
  // 登录时不提示格式问题，只限制长度，避免透露账号规则。
  username: textSchema().toLowerCase().min(1).max(100),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type SignInInput = z.input<typeof signInInputSchema>;

export const newMemberInputSchema = z.strictObject({
  username: usernameSchema,
  password: newPasswordSchema,
});
export type NewMemberInput = z.input<typeof newMemberInputSchema>;

/** 当前登录的人。 */
export interface CurrentUser {
  id: string;
  username: string;
  role: Role;
}

/** 打开网页时先问的：是谁在用，要不要登录。 */
export interface SignedIn extends CurrentUser {
  /** 不用登录时没有退出和成员，也没有登录页。 */
  needsSignIn: boolean;
}

/** 管理员在成员列表里看到的账号。 */
export interface Account extends CurrentUser {
  createdAt: string;
  /** 为 null 表示仍在使用。 */
  disabledAt: string | null;
}
