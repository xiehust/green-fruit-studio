import { type Kysely, sql } from 'kysely';

/** 供应商、它的文字模型，以及每个用途的默认模型。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table providers (
      -- 由接口服务生成：加密密钥时就要用到它。
      id uuid primary key,
      request_id uuid not null unique,
      name text not null check (name <> ''),
      protocol text not null check (protocol in ('openai', 'anthropic', 'bedrock')),
      auth text not null check (auth in ('bearer', 'x_api_key', 'aws', 'none')),
      base_url text,
      region text,
      -- 加密后的密钥，末尾是校验码。编号、接口类型、鉴权方式和地址是附加的校验内容，
      -- 所以密文不能挪给别的供应商用，单独改地址也会解不开。
      key_ciphertext bytea,
      key_nonce bytea,
      -- 加密时用的主密钥的指纹，换过主密钥时能认出来。
      key_master text,
      key_last4 text,
      disabled_at timestamptz,
      version integer not null default 1,
      save_id uuid not null,
      created_at timestamptz not null default now(),
      constraint providers_name_unique unique (name),
      check ((protocol = 'bedrock') = (region is not null)),
      check ((protocol = 'bedrock') = (base_url is null)),
      check (num_nulls(key_ciphertext, key_nonce, key_master, key_last4) in (0, 4)),
      check ((key_ciphertext is not null) = (auth in ('bearer', 'x_api_key'))),
      check (
        case protocol
          when 'openai' then auth in ('bearer', 'none')
          when 'anthropic' then auth in ('x_api_key', 'bearer', 'none')
          else auth in ('aws', 'bearer')
        end
      )
    )`.execute(db);

  // 使用过某个模型的任务，要用外键引用它，并且不级联删除。这样用过的模型和供应商就删不掉，只能停用。
  await sql`
    create table text_models (
      id uuid primary key default uuidv7(),
      request_id uuid not null unique,
      provider_id uuid not null references providers (id) on delete cascade,
      name text not null check (name <> ''),
      sees_images boolean not null,
      input_per_million_cents integer check (input_per_million_cents >= 0),
      output_per_million_cents integer check (output_per_million_cents >= 0),
      -- 由系统记录，不是人填的，所以不影响 version。改了连接方式或模型名就清空。
      format_level text check (format_level in ('json_schema', 'json_object', 'prompt')),
      last_test jsonb,
      disabled_at timestamptz,
      version integer not null default 1,
      save_id uuid not null,
      created_at timestamptz not null default now(),
      constraint text_models_name_unique unique (provider_id, name)
    )`.execute(db);

  await sql`
    create table purpose_models (
      purpose text primary key check (purpose in ('split_script')),
      model_id uuid references text_models (id),
      version integer not null default 1,
      save_id uuid not null
    )`.execute(db);
  await sql`create index purpose_models_model on purpose_models (model_id)`.execute(db);
  await sql`
    insert into purpose_models (purpose, save_id) values ('split_script', uuidv7())`.execute(db);
}
