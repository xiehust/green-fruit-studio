import {
  AUTO_LINE,
  type Character,
  characterChangesSchema,
  describeDelivery,
  IMAGE_PURPOSE_LABELS,
  lacksVoice,
  locationChangesSchema,
  type Reference,
  type ReferenceSummary,
  type ReferenceVoices,
  referenceChangesSchema,
  VOICE_GROUP_LABELS,
  type Voice,
  type VoiceDelivery,
  type VoiceState,
  type VoiceStep,
  voiceStepOf,
  type WorkSettings,
} from '@green-fruit/shared';
import { z } from 'zod';
import { ApiError } from '../../errors.ts';
import type { Call } from '../call.ts';
import type { UndoDraft } from '../undo.ts';
import { toVoiceDelivery, usualDeliverySchema } from './delivery.ts';
import { edit } from './edit.ts';
import {
  cut,
  DATA_MAX_LENGTH,
  describeChanges,
  fromSchema,
  pageOf,
  readTool,
  type Tool,
  writeTool,
} from './tool.ts';

/** 音色列表最多占多少字。 */
const VOICES_LENGTH = 4000;
const CHARACTER_LABELS = {
  name: '称呼',
  aliases: '别名',
  appearance: '关键外貌',
  voiceId: '音色',
  delivery: '平常怎么念',
};
const REFERENCE_LABELS = { name: '名称', description: '描述' };
const LOCATION_LABELS = { ...REFERENCE_LABELS, sound: '听得到什么' };

const characterFields = z.object(characterChangesSchema.shape);
const referenceFields = z.object(referenceChangesSchema.shape);
const locationFields = z.object(locationChangesSchema.shape);

const STATUS_TEXT: Record<Reference['status'], string> = {
  none: '还没有定稿',
  approved: '已定稿',
  changed: '定稿之后又改过',
};
const describeReference = ({ id, name, status, missing, disabledAt }: ReferenceSummary) => ({
  id,
  name,
  status: STATUS_TEXT[status],
  ...(missing.length > 0
    ? { missingImages: missing.map((purpose) => IMAGE_PURPOSE_LABELS[purpose]) }
    : {}),
  ...(disabledAt ? { disabled: true } : {}),
});

const VOICE_STEPS: Record<VoiceStep, string> = {
  pick: '还没有选音色',
  audition: '选了音色，标准音还没有做，由主人来',
  make: '标准音还没有做，由主人来',
  listen: '标准音做好了，等主人听过定稿',
  ready: '标准音定稿了',
  remake: '标准音定稿之后换过音色，要主人重做，以前的还用着',
};
const describeVoiceStep = (state: VoiceState) => {
  const step = voiceStepOf(state);
  return step === 'pick' && state.voiceId
    ? '选的是模拟的提示音，要换成真的音色'
    : VOICE_STEPS[step];
};

export const settingTools: Tool[] = [
  readTool({
    name: 'read_settings',
    title: '看角色和地点',
    description:
      '只填 workId 时列出全部角色、造型和地点，描述只有开头。填了 characterId、lookId 或 locationId 时，看其中一个的完整内容和 version；修改之前要这样先读。',
    input: z.strictObject({
      workId: z.uuid().optional(),
      characterId: z.uuid().optional(),
      lookId: z.uuid().optional(),
      locationId: z.uuid().optional(),
      withVoices: z.boolean().default(false).describe('同时列出能选的音色'),
      from: fromSchema,
    }),
    run: async ({ call }, { workId, characterId, lookId, locationId, withVoices, from }) => {
      const voices = withVoices
        ? { voices: describeVoices(await call<Voice[]>('GET', '/api/voices')) }
        : {};
      if (characterId) {
        const url = `/api/characters/${characterId}`;
        const character = await call<Character>('GET', url);
        const state = await call<ReferenceVoices>('GET', `${url}/reference-voice`);
        return {
          text: '要改的用 save_character，带上 version。',
          data: {
            characterId,
            workId: character.work.id,
            version: character.version,
            name: character.name,
            aliases: character.aliases,
            appearance: character.appearance,
            voiceId: character.voiceId,
            standardVoice: describeVoiceStep(state),
            delivery: describeDelivery({ ...AUTO_LINE, ...character.delivery }) || '自动',
            looks: character.looks.slice(0, 20).map(describeReference),
            ...voices,
          },
        };
      }
      if (lookId || locationId) {
        const url = lookId ? `/api/looks/${lookId}` : `/api/locations/${locationId}`;
        const reference = await call<Reference>('GET', url);
        return {
          text: `要改的用 ${lookId ? 'save_character' : 'save_location'}，带上 version。`,
          data: {
            [lookId ? 'lookId' : 'locationId']: reference.id,
            workId: reference.work.id,
            version: reference.version,
            name: reference.name,
            description: reference.description,
            ...(reference.kind === 'location' ? { sound: reference.sound } : {}),
            character: reference.characterName,
            status: STATUS_TEXT[reference.status],
            images: reference.images.map(({ purpose }) => IMAGE_PURPOSE_LABELS[purpose]),
          },
        };
      }
      if (!workId) throw new ApiError(400, 'invalid_input', '请填 workId，或者其中一个的编号');
      const {
        characters,
        locations,
        voices: speakers,
      } = await call<WorkSettings>('GET', `/api/works/${workId}/settings`);
      const people = speakers?.people ?? [];
      const voiceOf = (id: string) => {
        const found = people.find(({ characterId }) => characterId === id);
        return found && found.shots + Number(found.approved !== null) > 0
          ? { standardVoice: describeVoiceStep(found) }
          : {};
      };
      const silent = people.filter(lacksVoice).length;
      const all = [
        ...characters.map(({ id, name, aliases, appearance, looks, disabledAt }) => ({
          characterId: id,
          name,
          aliases,
          appearance: cut(appearance, 60),
          looks: looks.map(describeReference),
          ...voiceOf(id),
          ...(disabledAt ? { disabled: true } : {}),
        })),
        ...locations.map((location) => {
          const { id, ...rest } = describeReference(location);
          return { locationId: id, ...rest };
        }),
      ];
      const { items, next } = pageOf(
        all,
        from,
        withVoices ? DATA_MAX_LENGTH - VOICES_LENGTH : undefined,
      );
      return {
        text:
          all.length === 0
            ? '还没有角色和地点。确认剧本时会自动建好，也可以用 save_character 和 save_location 新建。'
            : `没有写外貌或者描述的，用 save_character、save_location 补上，写完请主人看。${silent > 0 ? `还差 ${silent} 个人定稿的标准音，见 standardVoice，有台词的镜头拍不了：只有主人能做，用 show_owner 的 voices 带他去。` : ''}`,
        data: {
          characters: characters.length,
          locations: locations.length,
          items,
          next,
          ...voices,
        },
      };
    },
  }),

  writeTool({
    name: 'save_character',
    title: '新建或修改角色和造型',
    description:
      '角色写长相里不变的部分（年龄、脸、头发、体态、标记），造型写这一身的衣服和配饰。不填 characterId 是新建角色，要填 workId 和 name；只改造型时填 characterId 和 look。只填要改的，已经有的内容会整个换掉。写的都是看得见的，不写性格和经历。',
    input: z.strictObject({
      workId: z.uuid().optional().describe('新建角色时必填'),
      characterId: z.uuid().optional(),
      version: z.int().positive().optional().describe('修改角色本身时必填'),
      name: characterFields.shape.name,
      aliases: characterFields.shape.aliases.describe('剧本里对同一个人的别的叫法，填完整的一份'),
      appearance: characterFields.shape.appearance.describe('关键外貌，所有造型都一样的部分'),
      voiceId: characterFields.shape.voiceId.describe(
        '用 read_settings 的 withVoices 读到的编号，只写“｜”前面的部分。换音色不花钱；换成真的声音，以后给他配音要花钱，要主人批准',
      ),
      delivery: usualDeliverySchema
        .optional()
        .describe('他平常怎么念，写法和 set_delivery 一样，没有填的是自动'),
      look: z
        .strictObject({
          lookId: z.uuid().optional().describe('不填是给这个角色新建一套造型'),
          version: z.int().positive().optional().describe('修改造型时必填'),
          name: referenceFields.shape.name,
          description: referenceFields.shape.description,
        })
        .optional(),
    }),
    destructive: true,
    run: async ({ call }, { workId, characterId, version, look, delivery, ...others }) => {
      const fields = { ...others, delivery: delivery && toVoiceDelivery(delivery) };
      const undo: UndoDraft[] = [];
      const changes = [];
      let id = characterId;
      const isNew = !id;
      if (!id) {
        const { name, appearance = '', ...rest } = fields;
        if (!workId || !name) {
          throw new ApiError(400, 'invalid_input', '新建角色要有 workId 和 name');
        }
        const requestId = crypto.randomUUID();
        const body = { requestId, name, appearance };
        const created = await call<Character>('POST', `/api/works/${workId}/characters`, body);
        id = created.id;
        if (Object.values(rest).some((value) => value !== undefined)) {
          await call('PATCH', `/api/characters/${id}`, {
            version: created.version,
            saveId: crypto.randomUUID(),
            ...rest,
          });
        }
        undo.push({ kind: 'create', what: 'characters', id });
        const [named] = await withVoiceNames(call, fields);
        changes.push(...describeChanges(CHARACTER_LABELS, null, { ...named }));
      } else if (Object.values(fields).some((value) => value !== undefined)) {
        const edited = await edit<Character>(call, 'characters', id, version, fields);
        undo.push(edited.undo);
        const [before, after] = await withVoiceNames(call, edited.before, edited.after);
        changes.push(...describeChanges(CHARACTER_LABELS, { ...before }, { ...after }));
      } else if (!look) {
        throw new ApiError(400, 'invalid_input', '没有要修改的内容');
      }
      let savedLook: Reference | null = null;
      if (look) {
        const { lookId, version: lookVersion, ...lookFields } = look;
        if (lookId) {
          const edited = await edit<Reference>(call, 'looks', lookId, lookVersion, lookFields);
          if (edited.after.character?.id !== id) {
            throw new ApiError(400, 'invalid_input', '这个造型不是这个角色的');
          }
          savedLook = edited.after;
          undo.push(edited.undo);
          changes.push(
            ...describeChanges(REFERENCE_LABELS, { ...edited.before }, { ...edited.after }).map(
              ofLook,
            ),
          );
        } else {
          const { name, description = '' } = lookFields;
          if (!name) throw new ApiError(400, 'invalid_input', '新建造型要有 name');
          savedLook = await call<Reference>('POST', `/api/characters/${id}/looks`, {
            requestId: crypto.randomUUID(),
            name,
            description,
          });
          // 角色也是这一步新建的，改回去时跟着角色一起删。
          if (!isNew) undo.push({ kind: 'create', what: 'looks', id: savedLook.id });
          changes.push(
            ...describeChanges(REFERENCE_LABELS, null, { name, description }).map(ofLook),
          );
        }
      }
      const character = await call<Character>('GET', `/api/characters/${id}`);
      return {
        text: '存好了。写完全部角色之后，请主人在网页上看一遍。',
        data: {
          characterId: id,
          version: character.version,
          ...(savedLook ? { lookId: savedLook.id, lookVersion: savedLook.version } : {}),
        },
        activity: {
          workId: character.work.id,
          summary: isNew
            ? `新建了角色“${character.name}”`
            : `改了角色“${character.name}”${savedLook ? `的造型“${savedLook.name}”` : ''}`,
          target: savedLook ? { page: 'look', id: savedLook.id } : { page: 'character', id },
          changes,
          undo,
        },
      };
    },
  }),

  writeTool({
    name: 'save_location',
    title: '新建或修改地点',
    description:
      '写这个地方看得见的样子：空间、陈设、材质、光线，不写人和剧情。不填 locationId 是新建，要填 workId 和 name；填了是修改，带上 version，只填要改的。',
    input: z.strictObject({
      workId: z.uuid().optional().describe('新建时必填'),
      locationId: z.uuid().optional(),
      version: z.int().positive().optional().describe('修改时必填'),
      name: referenceFields.shape.name,
      description: referenceFields.shape.description,
      sound: locationFields.shape.sound.describe('没有人时听得到什么，只写英文，做环境声用'),
    }),
    destructive: true,
    run: async ({ call }, { workId, locationId, version, ...fields }) => {
      if (!locationId) {
        const { name, description = '', sound = '' } = fields;
        if (!workId || !name) {
          throw new ApiError(400, 'invalid_input', '新建地点要有 workId 和 name');
        }
        const created = await call<Reference>('POST', `/api/works/${workId}/locations`, {
          requestId: crypto.randomUUID(),
          name,
          description,
          ...(sound ? { sound } : {}),
        });
        return {
          text: '建好了。',
          data: { locationId: created.id, version: created.version },
          activity: {
            workId,
            summary: `新建了地点“${created.name}”`,
            target: { page: 'location', id: created.id },
            changes: describeChanges(LOCATION_LABELS, null, { name, description, sound }),
            undo: [{ kind: 'create', what: 'locations', id: created.id }],
          },
        };
      }
      const { before, after, undo } = await edit<Reference>(
        call,
        'locations',
        locationId,
        version,
        fields,
      );
      return {
        text: '改好了。',
        data: { locationId, version: after.version },
        activity: {
          workId: after.work.id,
          summary: `改了地点“${after.name}”`,
          target: { page: 'location', id: locationId },
          changes: describeChanges(LOCATION_LABELS, { ...before }, { ...after }),
          undo: [undo],
        },
      };
    },
  }),
];

/** 能用的音色，按男女分开，每个写“编号｜名字”。用不了的不列：选了也配不出来。 */
function describeVoices(voices: readonly Voice[]) {
  const list = (isSimulated: boolean) => {
    const own = voices.filter((one) => one.problem === null && one.simulated === isSimulated);
    return Object.fromEntries(
      Map.groupBy(own, ({ group }) => VOICE_GROUP_LABELS[group])
        .entries()
        .map(([group, some]) => [group, some.map(({ id, name }) => `${id}｜${name}`)]),
    );
  };
  const real = list(false);
  return {
    ...(Object.keys(real).length > 0 ? { 真的声音_配音要花钱: real } : {}),
    模拟的提示音_不花钱: list(true),
  };
}

/** 记录里写音色的名字和怎么念，不写编号。 */
async function withVoiceNames<
  T extends { voiceId?: string | null | undefined; delivery?: VoiceDelivery | undefined },
>(call: Call, ...characters: T[]): Promise<T[]> {
  const voices = characters.some(({ voiceId }) => voiceId)
    ? await call<Voice[]>('GET', '/api/voices')
    : [];
  const nameOf = (id: string) => {
    const voice = voices.find((one) => one.id === id);
    return voice ? `${voice.name}${voice.simulated ? '（模拟）' : '（真的声音，配音要花钱）'}` : id;
  };
  return characters.map((one) => ({
    ...one,
    ...(one.voiceId ? { voiceId: nameOf(one.voiceId) } : {}),
    ...(one.delivery
      ? { delivery: describeDelivery({ ...AUTO_LINE, ...one.delivery }) || '自动' }
      : {}),
  }));
}

const ofLook = <T extends { label: string }>(change: T): T => ({
  ...change,
  label: `造型的${change.label}`,
});
