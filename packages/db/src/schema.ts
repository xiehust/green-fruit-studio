import type { AspectRatio, Role, StyleType } from '@green-fruit/shared';
import type { ColumnType, Generated, JSONColumnType } from 'kysely';

type CreatedAt = ColumnType<Date, never, never>;

export interface UsersTable {
  id: Generated<string>;
  username: string;
  password_hash: string;
  role: Role;
  disabled_at: ColumnType<Date | null, never, Date>;
  created_at: CreatedAt;
}

export interface SessionsTable {
  id: string;
  user_id: string;
  data: JSONColumnType<Record<string, unknown>>;
  expires_at: Date;
}

/** 由 rate-limiter-flexible 读写，列名和顺序由它决定。 */
export interface SignInAttemptsTable {
  key: string;
  points: number;
  expire: string | null;
}

export interface WorksTable {
  id: Generated<string>;
  request_id: ColumnType<string, string, never>;
  name: string;
  aspect_ratio: ColumnType<AspectRatio, AspectRatio, never>;
  style_type: StyleType;
  style_description: string;
  budget_limit_cents: number | null;
  version: Generated<number>;
  created_at: CreatedAt;
  updated_at: ColumnType<Date, never, Date>;
}

export interface Database {
  users: UsersTable;
  sessions: SessionsTable;
  sign_in_attempts: SignInAttemptsTable;
  works: WorksTable;
}
