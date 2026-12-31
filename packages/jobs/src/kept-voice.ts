import { sql } from 'kysely';

/**
 * 接好的这一条（revoicings），主人在成片里听过、选定了没有。选定的跟着这一条声音走：他自己点了重做的才换，程序自动重做的
 * 不换，见 ADR 0031。
 */
export const isKeptVoice = sql<boolean>`exists (
  select from final_cuts, jsonb_array_elements(final_cuts.settings -> 'voices') as choice
  where final_cuts.work_id = revoicings.work_id and choice ->> 'use' = 'revoiced'
    and choice ->> 'soundId' = revoicings.media_id::text
)`;
