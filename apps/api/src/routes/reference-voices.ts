import type { Database } from '@green-fruit/db';
import { limitConcurrency, type MediaStore } from '@green-fruit/media';
import { newReferenceVoiceSchema, type ReferenceVoices } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { currentUser } from '../access.ts';
import { violatesUnique } from '../database-errors.ts';
import {
  approveReferenceVoice,
  makeReferenceVoice,
  readReferenceVoices,
} from '../reference-voices.ts';
import { idParamsSchema } from './settings.ts';

/** 同时做几段。每段要开几次 FFmpeg，其余的排队。 */
const MAKING_MAX = 2;
const versionParamsSchema = z.object({ id: z.uuid(), voiceId: z.uuid() });

/** 角色的标准音，见 ADR 0031。做出来先听，定稿只有主人能做。 */
export function referenceVoiceRoutes(
  app: FastifyInstance,
  { db, media }: { db: Kysely<Database>; media: MediaStore },
) {
  const inTurn = limitConcurrency(MAKING_MAX);

  app.get(
    '/api/characters/:id/reference-voice',
    async (request): Promise<ReferenceVoices> =>
      readReferenceVoices(db, idParamsSchema.parse(request.params).id),
  );

  app.post(
    '/api/characters/:id/reference-voices',
    async (request, reply): Promise<ReferenceVoices> => {
      const { id: characterId } = idParamsSchema.parse(request.params);
      const { requestId, source } = newReferenceVoiceSchema.parse(request.body);
      const isMade = async () =>
        (await db
          .selectFrom('reference_voices')
          .select('id')
          .where('request_id', '=', requestId)
          .executeTakeFirst()) !== undefined;
      if (!(await isMade())) {
        const input = { characterId, requestId, userId: currentUser(request).id, source };
        const { signal } = new AbortController();
        await inTurn(() => makeReferenceVoice({ db, media }, input, signal), signal).catch(
          (error) => {
            // 同一个请求几乎同时到了两次。
            if (!violatesUnique(error, 'reference_voices_request_id_key')) throw error;
          },
        );
        reply.code(201);
      }
      return readReferenceVoices(db, characterId);
    },
  );

  app.post(
    '/api/characters/:id/reference-voices/:voiceId/approve',
    async (request): Promise<ReferenceVoices> => {
      const { id: characterId, voiceId } = versionParamsSchema.parse(request.params);
      await approveReferenceVoice(db, {
        ...{ characterId, id: voiceId, userId: currentUser(request).id },
      });
      return readReferenceVoices(db, characterId);
    },
  );
}
