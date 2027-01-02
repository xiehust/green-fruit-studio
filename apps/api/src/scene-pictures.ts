import { randomInt } from 'node:crypto';
import type { Database } from '@green-fruit/db';
import {
  imageInputOf,
  isWorkerRunning,
  type NewImageJob,
  pickSeenImages,
  readBudget,
  readJobs,
} from '@green-fruit/jobs';
import {
  type ImageInput,
  type ImageReference,
  markPictures,
  type OpeningFigure,
  openingPrompt,
  type PlateBasis,
  platePrompt,
  promptProblems,
  reviseOpeningPrompt,
  SEED_MAX,
  sizeOf,
  sourceProblem,
} from '@green-fruit/models';
import { findOpeningMachine } from '@green-fruit/models/images';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import { aimOf, framePlate, reviewStage, standingIn } from '@green-fruit/previz';
import {
  compareOpenings,
  type OpeningPerson,
  type OpeningSnapshot,
  PICTURE_TARGET_LABELS,
  type Picture,
  type PictureSlot,
  PLATE_SIDE_LABELS,
  PLATE_SIDES,
  PREVIZ_SIZES,
  peopleCountProblem,
  type pictureChoiceSchema,
  type pictureSubmissionSchema,
  type Reference,
  type ReferenceImage,
  type ScenePictures,
  type ScenePlate,
  type ShotOpening,
  type Stage,
  type StyleType,
  toStable,
} from '@green-fruit/shared';
import type { Kysely, Transaction } from 'kysely';
import type { z } from 'zod';
import { anyOf } from './any-of.ts';
import { readConsistently } from './consistent-read.ts';
import { ApiError } from './errors.ts';
import { fingerprintOf } from './freshness.ts';
import { findSimulated } from './image-generation.ts';
import { readReferences } from './references.ts';
import { readStageIn } from './scene-stages.ts';

/** 一共不超过这么多个人时，每人多带一张脸，画得更像。机器最多收 16 张。 */
const FACES_FOR = 4;

/** 做一张要用的，除了种子和主人这一次说的。 */
interface Recipe {
  title: string;
  owner: NewImageJob['reference'];
  target: NewImageJob['target'];
  seen: string[];
  /** 提示词，note 是这一次另外说的。 */
  write: (note: string, peopleCount: number | null) => string;
  input: Pick<
    ImageInput,
    'base' | 'basis' | 'references' | 'size' | 'aspectRatio' | 'opening' | 'still' | 'plate'
  >;
  style: { type: StyleType; description: string };
}
type Machine = Exclude<Awaited<ReturnType<typeof findOpeningMachine>>, { problem: string }>;
interface Plan {
  view: Omit<ScenePictures, 'jobs' | 'budget' | 'workerRunning'>;
  stage: Stage;
  machine: Machine | null;
  /** 现在能出的，按面或者镜头的编号。不能出的不在里面。 */
  recipes: Map<string, Recipe>;
  /** 现在是什么样，OpeningSnapshot 或者 PlateBasis。摆不出来的是 null。 */
  now: Map<string, object | null>;
  /** 出好的每一张，出的时候写定的内容。 */
  inputs: Map<string, ImageInput>;
}

export const readScenePictures = (
  db: Kysely<Database>,
  runtime: ModelRuntime,
  sceneId: string,
): Promise<ScenePictures> =>
  readConsistently(db, async (snapshot) => {
    const { view } = await planPictures(snapshot, runtime, sceneId);
    return {
      ...view,
      jobs: await readJobs(snapshot, { sceneId }),
      budget: await readBudget(snapshot, view.workId),
      workerRunning: await isWorkerRunning(snapshot),
    };
  });

/** 一场的空景和开场图现在怎么样，每一样能不能出、照着什么出。页面、提交、批准和选用都用它。 */
export async function planPictures(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  sceneId: string,
): Promise<Plan> {
  const stage = await readStageIn(db, sceneId);
  const scene = await db
    .selectFrom('scenes')
    .innerJoin('works', 'works.id', 'scenes.work_id')
    .select(['scenes.location_id', 'scenes.time', 'works.style_type', 'works.style_description'])
    .where('scenes.id', '=', sceneId)
    .executeTakeFirstOrThrow();
  const style = { type: scene.style_type, description: scene.style_description };
  const shotIds = stage.infos.map(({ shotId }) => shotId);
  const [location] = await readReferences(db, 'location', { ids: [scene.location_id] });
  const looks = await readLooks(db, stage);
  const rows = await readRows(db, sceneId, shotIds);
  const choices = await readChoices(db, sceneId, shotIds);
  const found = await findOpeningMachine(db, runtime);
  const machine = 'problem' in found ? null : found;
  const isMade = rows.some(({ media_id }) => media_id !== null);
  /** 没有机器时为什么不能出，和现在还能做什么。 */
  const noMachine =
    'problem' in found
      ? `${found.problem}，${isMade ? '不能再出。已经出好的照样能看、能选' : '现在只能看站位图，照以前的办法拍'}`
      : null;
  const place = location?.approved[0]?.images.find(({ purpose }) => purpose === 'wide');
  const simulated = await findSimulated(db, [
    ...(place ? [place.id] : []),
    ...[...looks.values()].flatMap(({ approved }) =>
      (approved[0]?.images ?? []).map(({ id }) => id),
    ),
  ]);
  const recipes: Plan['recipes'] = new Map();
  const now: Plan['now'] = new Map();
  const inputs: Plan['inputs'] = new Map();

  /** 选过哪一张、出过哪些，两种图都一样。 */
  const slotOf = (
    key: string,
    own: readonly PictureRow[],
    recipe: Recipe | { problem: string },
    changesOf: (basis: object | null) => string[],
  ): PictureSlot => {
    const choice = choices.get(key);
    const candidates: Picture[] = [];
    for (const row of own.toReversed()) {
      const input = imageInputOf(row);
      if (row.status !== 'succeeded' || !row.media_id || !input) continue;
      inputs.set(row.id, input);
      candidates.push({
        ...{ jobId: row.id, number: candidates.length + 1, mediaId: row.media_id },
        ...{ width: row.width ?? 0, height: row.height ?? 0 },
        createdAt: row.created_at.toISOString(),
        ...{ prompt: input.prompt, note: input.note ?? '' },
        peopleCount: input.peopleCount ?? null,
        changes: changesOf(input.opening ?? input.plate ?? null),
      });
    }
    const problem = 'problem' in recipe ? recipe.problem : null;
    const isReady = !('problem' in recipe) && machine !== null;
    if (isReady) recipes.set(key, recipe);
    const chosen = choice?.job_id ?? null;
    return {
      problem: noMachine ?? problem,
      fingerprint: fingerprintOf(
        isReady
          ? [
              key,
              toStable(withoutUnseen(recipe.input)),
              recipe.write('', null),
              machine.model.id,
              machine.provider.id,
              recipe.seen,
            ]
          : [key, 'blocked'],
      ),
      candidates,
      choiceId: choice?.id ?? null,
      chosen,
      changes: chosen && choice ? changesOf(choice.basis) : [],
    };
  };
  const common = { aspectRatio: stage.aspectRatio, style };

  // ---- 空景 ----

  const plates: ScenePlate[] = [];
  for (const side of PLATE_SIDES) {
    const own = rows.filter(
      ({ scene_id, input }) => scene_id === sceneId && (input as ImageInput).plate?.side === side,
    );
    const front = plates[0]?.current ?? null;
    const from = side === 'front' ? (place ?? null) : front;
    const fromId = from && ('mediaId' in from ? from.mediaId : from.id);
    const isFrontOwn = side === 'back' && front?.isLocation === false;
    const basis: PlateBasis | null = fromId ? { side, from: fromId, time: scene.time } : null;
    const recipe: Recipe | { problem: string } =
      !basis || !fromId
        ? {
            problem:
              side === 'front'
                ? `地点“${location?.name ?? ''}”还没有定稿的全景，空景要照着它画`
                : '先有正面的空景，反方向的要照着它画',
          }
        : simulated.has(fromId)
          ? { problem: '地点的定稿图是模拟的，不能照着它画。请先换成真的' }
          : {
              title: `${stage.label} · ${PICTURE_TARGET_LABELS.plate}（${PLATE_SIDE_LABELS[side]}）`,
              owner: { kind: 'scene', id: sceneId },
              target: 'plate',
              // 两面一起看：都记在这一场上。
              seen: pickSeenImages(rows.filter(({ scene_id }) => scene_id === sceneId)),
              write: (note) => platePrompt({ side, time: scene.time, isFrontOwn, style, note }),
              input: {
                base: { mediaId: fromId },
                basis: side === 'front' ? '照着地点的定稿图' : '照着正面的空景',
                size: sizeOf('wide', stage.aspectRatio),
                aspectRatio: stage.aspectRatio,
                plate: basis,
              },
              style,
            };
    now.set(side, basis);
    const slot = slotOf(side, own, recipe, (old) => comparePlates(old as PlateBasis | null, basis));
    const chosen = slot.candidates.find(({ jobId }) => jobId === slot.chosen);
    plates.push({
      ...slot,
      side,
      current: chosen
        ? {
            ...{ mediaId: chosen.mediaId, view: null },
            ...{ width: chosen.width, height: chosen.height, isLocation: false },
          }
        : side === 'front' && place
          ? {
              ...{ mediaId: place.id, view: null },
              ...{ width: place.width, height: place.height, isLocation: true },
            }
          : null,
    });
  }

  // ---- 开场图 ----

  // 照得到的都画，没有写出场的也画，所以比站位图上的人可能多。
  const { inFrame } = reviewStage(stage, stage.aspectRatio);
  const openings = stage.infos.map((info, index): ShotOpening => {
    const { shotId } = info;
    const shot = stage.shots[index];
    if (!shot) throw new Error('舞台上少了一个镜头');
    const visible = (inFrame.get(shotId) ?? []).map(({ characterId }) => characterId);
    const people = visible.map((characterId) => ({
      characterId,
      name: nameOf(stage, characterId),
      isExtra: !info.cast.includes(characterId),
    }));
    const framed = framePlate(shot, stage.aspectRatio);
    const plate = plates.find(({ side }) => side === framed.side)?.current ?? null;
    const placed = plate && {
      ...{ mediaId: plate.mediaId, view: plate.view, side: framed.side },
      crop: framePlate(shot, stage.aspectRatio, plate.width / plate.height).crop,
    };
    const snapshot = placed && toSnapshot(stage, index, visible, looks, placed);
    const recipe = ((): Recipe | { problem: string } => {
      if (!placed || !snapshot) {
        return {
          problem:
            framed.side === 'back'
              ? '这个镜头朝着反方向，先出反方向的空景'
              : (plates[0]?.problem ?? '还没有空景'),
        };
      }
      const missing = people.filter(
        ({ characterId }) => !looks.get(key(shotId, characterId))?.approved[0],
      );
      if (missing.length > 0) {
        return { problem: `${missing.map(({ name }) => name).join('、')}的造型还没有定稿` };
      }
      const figures: OpeningFigure[] = [];
      const references: ImageReference[] = [];
      for (const person of snapshot.people) {
        const look = looks.get(key(shotId, person.characterId));
        const approved = look?.approved[0];
        if (!look || !approved) continue;
        const images = pickImages(approved.images, snapshot.people.length <= FACES_FOR);
        if (images.some(({ id }) => simulated.has(id))) {
          return { problem: `${person.name}的定稿是模拟的图，画不出真的样子。请先换成真的` };
        }
        const text = {
          appearance: approved.characterAppearance ?? '',
          description: approved.description,
          style,
        };
        const problem = sourceProblem('look', text);
        if (problem) return { problem };
        const color = stage.people.find((one) => one.characterId === person.characterId)?.color;
        figures.push({
          ...{ name: person.name, color: color ?? 'tan', pose: person.pose },
          isOwnPose: person.joints !== undefined,
          item: shot.actors.find((one) => one.characterId === person.characterId)?.item,
          ...{ appearance: text.appearance, look: text.description, images: images.length },
        });
        references.push(
          ...images.map(({ id }) => ({ mediaId: id, label: `“${person.name}·${look.name}”定稿` })),
        );
      }
      return {
        title: `镜头 ${info.number} · ${PICTURE_TARGET_LABELS.opening}`,
        owner: { kind: 'opening', id: shotId },
        target: 'opening',
        seen: pickSeenImages(rows.filter((row) => row.opening_shot_id === shotId)),
        write: (note, peopleCount) =>
          openingPrompt({
            ...{ people: figures, action: info.action, style, note, peopleCount },
            hasOwnPlate: plate?.isLocation === false,
          }),
        input: {
          base: { mediaId: placed.mediaId },
          basis: `照着站位图，背景是${PLATE_SIDE_LABELS[placed.side]}的空景`,
          references,
          size: videoSize(stage),
          aspectRatio: stage.aspectRatio,
          opening: snapshot,
          still: { people: stage.people, shot, shows: visible },
        },
        style: common.style,
      };
    })();
    const own = rows.filter((row) => row.opening_shot_id === shotId);
    now.set(shotId, snapshot);
    return {
      ...slotOf(shotId, own, recipe, (old) =>
        old ? compareOpenings(old as OpeningSnapshot, snapshot) : [],
      ),
      ...{ shotId, people, plate: placed },
    };
  });

  return {
    view: {
      ...{ sceneId, workId: stage.workId, stageVersion: stage.version },
      model: machine && {
        ...{ id: machine.model.id, label: machine.model.label, free: machine.model.free },
        where: machine.provider.name,
      },
      problem: noMachine,
      ...{ plates, openings },
    },
    ...{ stage, machine, recipes, now, inputs },
  };
}

/**
 * 只留画面里看得到的人，算指纹用。别的人虽然也要给后台摆机位，可是怎样动都不影响这一张；机位真的跟着变了的，写在 opening
 * 里。
 */
function withoutUnseen({ still, ...input }: Recipe['input']): object {
  if (!still) return input;
  const isSeen = ({ characterId }: { characterId: string }) =>
    still.shows?.includes(characterId) ?? true;
  const { people, shot } = still;
  return {
    ...input,
    still: {
      people: people.filter(isSeen),
      shot: { ...shot, actors: shot.actors.filter(isSeen) },
    },
  };
}

const nameOf = ({ characters }: Stage, id: string) =>
  characters.find(({ characterId }) => characterId === id)?.name ?? '';
const videoSize = ({ aspectRatio }: Stage) => {
  const { width, height } = PREVIZ_SIZES[aspectRatio];
  return `${width}x${height}`;
};
const key = (shotId: string, characterId: string) => `${shotId} ${characterId}`;

/** 全身一张。人不多时再带一张脸，放在前面。 */
function pickImages(images: readonly ReferenceImage[], withFace: boolean): ReferenceImage[] {
  const find = (purpose: ReferenceImage['purpose']) =>
    images.find((image) => image.purpose === purpose);
  const [front, face] = [find('front') ?? images[0], find('face')];
  return [...(withFace && face ? [face] : []), ...(front && front !== face ? [front] : [])];
}

function toSnapshot(
  stage: Stage,
  index: number,
  visible: readonly string[],
  looks: ReadonlyMap<string, Reference>,
  plate: OpeningSnapshot['plate'],
): OpeningSnapshot | null {
  const shot = stage.shots[index];
  if (!shot) return null;
  const standing = standingIn(stage.people, shot);
  const [x, up, z] = aimOf(shot.camera, standing);
  const { angle, distance, height, lens } = shot.camera;
  const turned = (angle * Math.PI) / 180;
  const fine = (value: number) => Math.round(value * 1000) / 1000;
  return {
    aspectRatio: stage.aspectRatio,
    camera: {
      at: [fine(x + Math.sin(turned) * distance), height, fine(z + Math.cos(turned) * distance)],
      aim: [fine(x), up, fine(z)],
      lens,
    },
    people: visible.flatMap((characterId): OpeningPerson[] => {
      const at = standing.find((one) => one.characterId === characterId);
      if (!at) return [];
      const actor = shot.actors.find((one) => one.characterId === characterId);
      const look = looks.get(key(shot.shotId, characterId));
      return [
        {
          ...{ characterId, name: nameOf(stage, characterId) },
          ...{ x: at.x, z: at.z, facing: at.facing, height: at.height },
          pose: actor?.pose ?? 'stand',
          ...(actor?.joints ? { joints: actor.joints } : {}),
          ...(actor?.item ? { item: actor.item } : {}),
          ...{ lookId: look?.id ?? '', approvedId: look?.approved[0]?.id ?? '' },
        },
      ];
    }),
    plate,
  };
}

function comparePlates(old: PlateBasis | null, now: PlateBasis | null): string[] {
  if (!old) return [];
  if (!now) return ['现在没有能照着画的图'];
  return [
    ...(old.from === now.from
      ? []
      : [now.side === 'front' ? '地点的定稿图换过' : '正面的空景换过']),
    ...(old.time === now.time ? [] : ['这一场的时间和光线改过']),
  ];
}

/**
 * 每个镜头里的每个人穿什么。镜头的出场里没有写、照站位又拍得到的，照这一场里离得最近的那个镜头的造型。
 */
async function readLooks(
  db: Kysely<Database>,
  { infos, people }: Stage,
): Promise<Map<string, Reference>> {
  const cast = await db
    .selectFrom('shot_cast')
    .select(['shot_id', 'character_id', 'look_id'])
    .where('shot_id', '=', anyOf(infos.map(({ shotId }) => shotId)))
    .execute();
  const references = await readReferences(db, 'look', {
    ids: [...new Set(cast.map(({ look_id }) => look_id))],
  });
  const found = new Map<string, Reference>();
  for (const [index, { shotId }] of infos.entries()) {
    for (const { characterId } of people) {
      const near = cast
        .filter(({ character_id }) => character_id === characterId)
        .map((one) => ({
          lookId: one.look_id,
          far: Math.abs(infos.findIndex((info) => info.shotId === one.shot_id) - index),
        }))
        .toSorted((a, b) => a.far - b.far)[0];
      const look = references.find(({ id }) => id === near?.lookId);
      if (look) found.set(key(shotId, characterId), look);
    }
  }
  return found;
}

type PictureRow = Awaited<ReturnType<typeof readRows>>[number];
/** 这一场的全部出图任务，新的在前。 */
const readRows = (db: Kysely<Database>, sceneId: string, shotIds: readonly string[]) =>
  db
    .selectFrom('jobs')
    .leftJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .leftJoin('media_files as media', 'media.id', 'file.media_id')
    .select(['jobs.id', 'jobs.status', 'jobs.scene_id', 'jobs.opening_shot_id', 'jobs.input'])
    .select(['jobs.final_input', 'jobs.prompt_job_id', 'jobs.created_at'])
    .select(['media.id as media_id', 'media.width', 'media.height'])
    .where('jobs.kind', '=', 'image')
    .where((eb) =>
      eb.or([
        eb('jobs.scene_id', '=', sceneId),
        eb('jobs.opening_shot_id', '=', anyOf([...shotIds])),
      ]),
    )
    .orderBy('jobs.created_at', 'desc')
    .orderBy('jobs.id', 'desc')
    .execute();

/** 最后一次选的，按面或者镜头。 */
async function readChoices(db: Kysely<Database>, sceneId: string, shotIds: readonly string[]) {
  const rows = await db
    .selectFrom('picture_choices')
    .select(['id', 'side', 'shot_id', 'job_id', 'basis'])
    .where((eb) => eb.or([eb('scene_id', '=', sceneId), eb('shot_id', '=', anyOf([...shotIds]))]))
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  return new Map(rows.map((row) => [row.side ?? row.shot_id ?? '', row]));
}

// ---- 出图 ----

type Submission = z.output<typeof pictureSubmissionSchema>;
export const keyOfItem = (
  item: { kind: 'plate'; side: string } | { kind: 'opening'; shotId: string },
) => (item.kind === 'plate' ? item.side : item.shotId);
const slotsOf = ({ plates, openings }: Plan['view']) =>
  new Map<string, PictureSlot>([
    ...plates.map((plate) => [plate.side, plate] as const),
    ...openings.map((opening) => [opening.shotId, opening] as const),
  ]);

/** 要建的任务。有一样不能出，或者和看到的不一样，就都不出。 */
export function toPictureJobs(plan: Plan, submission: Submission): NewImageJob[] {
  const { machine, recipes, view, inputs } = plan;
  const { items, count, note, reviseJobId, peopleCount } = submission;
  const problems = promptProblems([note]);
  if (problems.length > 0) throw new ApiError(400, 'invalid_input', problems.join('；'));
  const slots = slotsOf(view);
  return items.flatMap((item): NewImageJob[] => {
    const own = keyOfItem(item);
    const slot = slots.get(own);
    if (!slot) throw new ApiError(404, 'not_found', '有一个镜头不在这一场里，可能刚刚删掉了');
    if (slot.problem) throw new ApiError(409, 'not_ready', slot.problem);
    const recipe = recipes.get(own);
    if (!recipe || !machine || slot.fingerprint !== item.fingerprint) throw isOutdated();
    const from = reviseJobId && slot.candidates.find(({ jobId }) => jobId === reviseJobId);
    if (reviseJobId && !from) throw new ApiError(404, 'not_found', '没有要照着改的那一张');
    const { base, references, ...rest } = recipe.input;
    // 照着哪一张改的，算那一张出的时候的样子，不算现在的。
    const old = from ? inputs.get(from.jobId) : undefined;
    const { opening, plate } = old || recipe.input;
    const figures = opening?.people.length ?? 0;
    const wrong = peopleCountProblem(peopleCount, { figures, note });
    if (wrong) throw new ApiError(400, 'invalid_input', wrong);
    // 照着一张改、没有另外写的，那一张里有几个还是几个。
    const total = peopleCount ?? old?.peopleCount ?? figures;
    const input: Omit<ImageInput, 'seed' | 'prompt'> = {
      ...{ title: recipe.title, operation: 'edit', note: note || null, avoid: '' },
      scenario: 'success',
      ...(total > figures ? { peopleCount: total } : {}),
      written: {
        ...{ description: note, layout: '', finish: '', avoid: '', sheet: null },
        ...{ picked: false, manual: false },
        source: { appearance: null, description: '', style: recipe.style },
      },
      ...(from
        ? {
            ...{ size: rest.size ?? null, aspectRatio: rest.aspectRatio },
            ...(opening ? { opening } : {}),
            ...(plate ? { plate } : {}),
            base: { mediaId: from.mediaId },
            basis: `在第 ${from.number} 张上改`,
          }
        : { ...rest, base, references: references ?? [] }),
    };
    const written = from ? reviseOpeningPrompt(note, peopleCount) : recipe.write(note, peopleCount);
    const prompt = markPictures(machine.model, written, 1 + (input.references?.length ?? 0));
    const endpoint = machine.model.operations.edit;
    if (!endpoint) throw new Error('图片机器不能照着图改');
    return Array.from({ length: count }, (_, index) => ({
      item: `${own} ${index + 1}`,
      kind: 'image',
      model: { model: endpoint.model, label: endpoint.label, simulated: false },
      providerId: machine.provider.id,
      reference: recipe.owner,
      target: recipe.target,
      seen: recipe.seen,
      estimatedCents: endpoint.cents,
      input: { ...input, prompt, seed: randomInt(1, SEED_MAX) },
    }));
  });
}
const isOutdated = () =>
  new ApiError(409, 'quote_changed', '舞台、定稿或者出过的图刚刚变了，没有提交。请看过最新的再出');

/** 锁住出图要看的内容：正在存舞台、重新定稿的，等它写完再看。作品已经由 submitJobs 锁住，先后和 lockContent 一样。 */
export async function lockPictures(
  trx: Transaction<Database>,
  { sceneId, workId }: { sceneId: string; workId: string },
): Promise<void> {
  await trx.selectFrom('scenes').select('id').where('id', '=', sceneId).forShare().execute();
  for (const table of ['characters', 'looks', 'locations'] as const) {
    await trx
      .selectFrom(table)
      .select('id')
      .where('work_id', '=', workId)
      .orderBy('id')
      .forShare()
      .execute();
  }
}

// ---- 选用 ----

/** 选一张，或者不用了。别处刚选过别的就不动。 */
export async function choosePicture(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  sceneId: string,
  userId: string,
  choice: z.output<typeof pictureChoiceSchema>,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx
      .selectFrom('scenes')
      .select('id')
      .where('id', '=', sceneId)
      .forNoKeyUpdate()
      .execute();
    const { view, now, inputs } = await planPictures(trx, runtime, sceneId);
    const own = choice.kind === 'plate' ? choice.side : choice.shotId;
    const slot = slotsOf(view).get(own);
    if (!slot) throw new ApiError(404, 'not_found', '这个镜头不在这一场里，可能刚刚删掉了');
    const { jobId, replaces } = choice;
    if (slot.choiceId !== replaces) {
      // 没收到回答又选了一次的，已经选好了。
      if (slot.chosen === jobId && slot.changes.length === 0) return;
      throw new ApiError(409, 'version_conflict', '刚在别处选过别的，没有换。请看过再选');
    }
    if (jobId && !slot.candidates.some((one) => one.jobId === jobId)) {
      throw new ApiError(404, 'not_found', '没有这张图');
    }
    // 主人看着现在的样子选的，所以照现在的记；现在摆不出来的，照出图那时候的。
    const made = jobId ? inputs.get(jobId) : undefined;
    const basis =
      jobId &&
      ((choice.restores && (await readOldBasis(trx, choice.restores, jobId))) ||
        (now.get(own) ?? made?.opening ?? made?.plate ?? null));
    await trx
      .insertInto('picture_choices')
      .values({
        work_id: view.workId,
        ...(choice.kind === 'plate'
          ? { scene_id: sceneId, side: choice.side }
          : { shot_id: choice.shotId }),
        ...{ job_id: jobId, chosen_by: userId },
        basis: basis ? JSON.stringify(basis) : null,
      })
      .execute();
  });
}

async function readOldBasis(
  db: Kysely<Database>,
  choiceId: string,
  jobId: string,
): Promise<object | null> {
  const row = await db
    .selectFrom('picture_choices')
    .select('basis')
    .where('id', '=', choiceId)
    .where('job_id', '=', jobId)
    .executeTakeFirst();
  return row?.basis ?? null;
}

// ---- 给别处用的 ----

/** 提出来的时候和现在比，变了什么。basis 是 planPictures 的 now 里的。 */
export function describePictureChanges(old: object | null, now: object | null): string[] {
  if (!old || !now) return now ? [] : ['现在摆不出来了'];
  return 'people' in old
    ? compareOpenings(old as OpeningSnapshot, now as OpeningSnapshot)
    : comparePlates(old as PlateBasis, now as PlateBasis);
}

/** 这几场、这几个镜头上有几张空景和开场图、选过几次。删掉之前、改回去之前要看。没有时是 null。 */
export async function countPictures(
  db: Kysely<Database>,
  { sceneIds, shotIds }: { sceneIds: readonly string[]; shotIds: readonly string[] },
): Promise<{ made: number; chosen: number } | null> {
  const made = await db
    .selectFrom('jobs')
    .select('id')
    // 没有画成的不算。不收钱，也没有东西要留。
    .where('status', 'not in', ['failed', 'cancelled'])
    .where((eb) =>
      eb.or([
        eb('scene_id', '=', anyOf([...sceneIds])),
        eb('opening_shot_id', '=', anyOf([...shotIds])),
      ]),
    )
    .execute();
  const chosen = await db
    .selectFrom('picture_choices')
    .select('id')
    .where((eb) =>
      eb.or([eb('scene_id', '=', anyOf([...sceneIds])), eb('shot_id', '=', anyOf([...shotIds]))]),
    )
    .execute();
  return made.length + chosen.length > 0 ? { made: made.length, chosen: chosen.length } : null;
}
