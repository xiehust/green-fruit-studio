import { type Kysely, sql } from 'kysely';

/**
 * 用主人自己机器的不收钱，agent 不用等批准，见 ADR 0036。
 *
 * 原来的约束只认“模拟的”和“批准过的”。现在多认一种：交给主人自己机器的。机器写在 providers 里，约束看不到别的表，
 * 所以换成触发器。认法和程序的 findPaid（packages/jobs）一样严，own-machine.test.ts 把两边逐种比过：哪一种任务、
 * 哪个模型、哪种接口都要对得上，不认识的都当作收费。再接一个自部署的模型，要另写一条迁移，在这里也加上。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table jobs drop constraint jobs_agent_needs_approval`.execute(db);
  // 拆剧本用哪个模型只看 text_model_id，不看 provider_id，所以写着它的一律不算。
  await sql`
    create function is_on_own_machine(
      kind text, model text, text_model_id uuid, provider_id uuid, cents integer
    ) returns boolean language sql stable as $$
      select cents = 0 and text_model_id is null and exists (
        select from providers
          where providers.id = provider_id and coalesce(providers.base_url, '') <> ''
            and providers.protocol = case
              when kind in ('video', 'sound') then case model
                when 'self-hosted-magi-2' then 'self_hosted_magi'
                when 'self-hosted-fasth3' then 'self_hosted_h3'
                when 'self-hosted-h3' then 'self_hosted_h3'
              end
              when kind = 'image' and model = 'self-hosted-h3-image' then 'self_hosted_h3_image'
            end
      )
    $$`.execute(db);
  await sql`
    create function require_approval_of_agent() returns trigger language plpgsql as $$
    begin
      if new.simulated or new.agent_activity_id is null or new.approval_id is not null then
        return new;
      end if;
      -- 它自己拆的剧本没有花钱。
      if new.kind = 'breakdown' and new.text_model_id is null and new.provider_id is null
        and new.estimated_cents = 0 and new.cost_cents = 0
      then
        return new;
      end if;
      if is_on_own_machine(
        new.kind, new.model, new.text_model_id, new.provider_id,
        greatest(new.estimated_cents, new.cost_cents)
      ) then
        return new;
      end if;
      raise exception '要花钱的任务没有主人的批准（jobs_agent_needs_approval）'
        using errcode = 'check_violation', constraint = 'jobs_agent_needs_approval', table = 'jobs';
    end $$`.execute(db);
  await sql`
    create trigger require_approval_of_agent before insert or update of
        kind, model, simulated, provider_id, text_model_id, agent_activity_id, approval_id,
        estimated_cents, cost_cents
      on jobs for each row execute function require_approval_of_agent()`.execute(db);

  // 额度里“用自己的机器也不用问”没有用了。只放开了机器、没有给钱的那几笔，也就不用留着。
  await sql`
    update agent_allowances set ended_at = now() where ended_at is null and limit_cents = 0
  `.execute(db);
  await sql`
    alter table agent_allowances
      drop column includes_free,
      add constraint agent_allowances_has_money check (limit_cents > 0 or ended_at is not null)
  `.execute(db);
}
