import { type Kysely, sql } from 'kysely';

/**
 * 用主人自己机器的不收钱，agent 不用等批准，见 ADR 0036。
 *
 * 原来的约束只认“模拟的”和“批准过的”。现在多认一种：交给主人填了地址的自部署机器、一分钱都不记的。机器写在
 * providers 里，约束看不到别的表，所以换成触发器。程序照模型再认一遍，见 packages/jobs 的 findPaid。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table jobs drop constraint jobs_agent_needs_approval`.execute(db);
  await sql`
    create function require_approval_of_agent() returns trigger language plpgsql as $$
    begin
      if new.simulated or new.agent_activity_id is null or new.approval_id is not null then
        return new;
      end if;
      -- 它自己拆的剧本没有花钱。
      if new.kind = 'breakdown' and new.text_model_id is null and new.estimated_cents = 0 then
        return new;
      end if;
      if new.estimated_cents = 0 and new.cost_cents = 0 and exists (
        select from providers where id = new.provider_id and base_url is not null
          and protocol in ('self_hosted_magi', 'self_hosted_h3', 'self_hosted_h3_image')
      ) then
        return new;
      end if;
      raise exception '要花钱的任务没有主人的批准（jobs_agent_needs_approval）'
        using errcode = 'check_violation', constraint = 'jobs_agent_needs_approval', table = 'jobs';
    end $$`.execute(db);
  await sql`
    create trigger require_approval_of_agent before insert or update of
        kind, simulated, provider_id, text_model_id, agent_activity_id, approval_id,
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
