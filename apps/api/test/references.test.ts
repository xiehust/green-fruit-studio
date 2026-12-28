import type { Reference } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { makeImage } from '../../../test/support/images.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { change, settingsClient } from './support.ts';

let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let other: ReturnType<typeof settingsClient>;
let workId: string;

beforeAll(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('member', 'member'));
  other = settingsClient(await studio.signedIn('other', 'member'));
  workId = (await me.newWork()).id;
});
afterAll(() => studio.stop());

let count = 0;
/** 每个测试用自己的角色，名称不会撞上。 */
const newCharacter = () => {
  count += 1;
  return me.newCharacter(workId, `角色${count}`);
};
const newLocation = () => {
  count += 1;
  return me.newLocation(workId, `地点${count}`);
};
const imageOf = (reference: { images: { purpose: string; id: string }[] }, purpose: string) =>
  reference.images.find((image) => image.purpose === purpose)?.id;

test('定稿存下当时的文字和图片；之后改文字或换图，定稿不变，状态变为有改动', async () => {
  const character = await newCharacter();
  const ready = await me.readyLook(character.id);
  expect(ready.status).toBe('none');
  const first = await me.approve(ready);
  expect(first).toMatchObject({
    status: 'approved',
    approved: [
      {
        number: 1,
        name: '校服',
        description: '白衬衫',
        characterName: character.name,
        characterAppearance: '左眼下有一颗痣',
        images: ready.images,
        approvedBy: 'member',
      },
    ],
  });

  await me.send('PATCH', `/api/looks/${ready.id}`, { body: change(1, { description: '毛衣' }) });
  const changed = await me.read(ready);
  expect(changed).toMatchObject({ status: 'changed', description: '毛衣' });
  expect(changed.approved).toEqual(first.approved);

  // 改回原样，就和定稿一致了。
  await me.send('PATCH', `/api/looks/${ready.id}`, { body: change(2, { description: '白衬衫' }) });
  expect((await me.read(ready)).status).toBe('approved');

  const replaced = await me.upload(ready, 'front', { replaces: imageOf(ready, 'front') });
  expect(replaced.status).toBe('changed');
  expect(replaced.approved).toEqual(first.approved);

  const second = await me.approve(replaced);
  expect(second.status).toBe('approved');
  expect(second.approved.map((version) => version.number)).toEqual([2, 1]);
  expect(second.approved[1]).toEqual(first.approved[0]);
  // 换下来的旧图还在历史定稿里，仍然能看。
  const old = await me.send('GET', `/api/media/${imageOf(ready, 'front')}`);
  expect(old.statusCode).toBe(200);
});

test('改角色的称呼或关键外貌后，它的造型显示有改动', async () => {
  const character = await newCharacter();
  const look = await me.approve(await me.readyLook(character.id));
  await me.send('PATCH', `/api/characters/${character.id}`, {
    body: change(1, { appearance: '痣在右眼下' }),
  });
  const changed = await me.read(look);
  expect(changed.status).toBe('changed');
  expect(changed.approved[0]?.characterAppearance).toBe('左眼下有一颗痣');
});

test('数据库拒绝修改、删除定稿和它的图片，也不能事后再加图片', async () => {
  const look = await me.approve(await me.readyLook((await newCharacter()).id));
  const approvedId = look.approved[0]?.id as string;
  const extra = await me.upload(await newLocation(), 'wide');
  const db = studio.db as unknown as Kysely<unknown>;

  for (const statement of [
    sql`update approved_references set description = '改掉' where id = ${approvedId}`,
    sql`delete from approved_references where id = ${approvedId}`,
    sql`update approved_reference_images set purpose = 'side' where approved_id = ${approvedId}`,
    sql`delete from approved_reference_images where approved_id = ${approvedId}`,
    sql`insert into approved_reference_images (approved_id, media_id, work_id, purpose)
        values (${approvedId}, ${extra.images[0]?.id}, ${workId}, 'front')`,
    sql`update media_files set width = 1 where id = ${look.images[0]?.id}`,
  ]) {
    await expect(statement.execute(db)).rejects.toMatchObject({ code: '23001' });
  }
  await expect(
    sql`delete from media_files where id = ${look.images[0]?.id}`.execute(db),
  ).rejects.toMatchObject({ code: '23503' });
  expect(await me.read(look)).toEqual(look);
});

test('数据库拒绝清空定稿，连带清空也不行', async () => {
  const look = await me.approve(await me.readyLook((await newCharacter()).id));
  const db = studio.db as unknown as Kysely<unknown>;
  for (const statement of [
    sql`truncate approved_reference_images`,
    sql`truncate approved_references cascade`,
    sql`truncate characters cascade`,
    sql`truncate media_files cascade`,
  ]) {
    await expect(statement.execute(db)).rejects.toMatchObject({ code: '23001' });
  }
  expect(await me.read(look)).toEqual(look);
});

test('绕过接口直接写数据库时，图片不齐或用途不对的定稿不能提交', async () => {
  const look = await me.readyLook((await newCharacter()).id);
  const location = await me.upload(await me.upload(await newLocation(), 'wide'), 'other');
  const [front, side, face] = look.images.map((image) => image.id);
  const [wide, other] = location.images.map((image) => image.id);

  /** 在一次事务里写入一版定稿和它的图片。 */
  const write = (target: Reference, images: [string | undefined, string][]) =>
    studio.db.transaction().execute(async (trx) => {
      const isLook = target.kind === 'look';
      const { id } = await trx
        .insertInto('approved_references')
        .values({
          work_id: workId,
          [isLook ? 'look_id' : 'location_id']: target.id,
          number: 1,
          name: target.name,
          description: '',
          character_name: isLook ? '' : null,
          character_appearance: isLook ? '' : null,
          approved_by: me.account.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      for (const [mediaId, purpose] of images) {
        await sql`insert into approved_reference_images (approved_id, media_id, work_id, purpose)
          values (${id}, ${mediaId}, ${workId}, ${purpose})`.execute(trx);
      }
    });

  const incomplete: [Reference, [string | undefined, string][]][] = [
    [look, []],
    [
      look,
      [
        [front, 'front'],
        [side, 'side'],
      ],
    ],
    [
      look,
      [
        [front, 'front'],
        [side, 'side'],
        [face, 'side'],
      ],
    ],
    [
      look,
      [
        [front, 'front'],
        [side, 'side'],
        [face, 'face'],
        [wide, 'wide'],
      ],
    ],
    [
      look,
      [
        [front, 'front'],
        [side, 'side'],
        [face, '随便写'],
      ],
    ],
    [location, []],
    [location, [[other, 'other']]],
    [
      location,
      [
        [wide, 'wide'],
        [other, 'wide'],
      ],
    ],
    [
      location,
      [
        [wide, 'wide'],
        [front, 'front'],
      ],
    ],
  ];
  for (const [target, images] of incomplete) {
    await expect(write(target, images)).rejects.toMatchObject({ code: '23514' });
  }
  expect((await me.read(look)).approved).toEqual([]);
  expect((await me.read(location)).approved).toEqual([]);

  await write(look, [
    [front, 'front'],
    [side, 'side'],
    [face, 'face'],
  ]);
  await write(location, [
    [wide, 'wide'],
    [other, 'other'],
  ]);
  expect((await me.read(look)).approved).toHaveLength(1);
  expect((await me.read(location)).approved).toHaveLength(1);
});

test('缺少必需图片时不能定稿，并说明缺哪些', async () => {
  let look = await me.newLook((await newCharacter()).id);
  for (const [purpose, missing] of [
    ['front', '侧面、脸部特写'],
    ['side', '脸部特写'],
  ] as const) {
    look = await me.upload(look, purpose);
    const response = await me.tryApprove(look);
    expect([response.statusCode, response.json().error]).toEqual([409, 'images_missing']);
    expect(response.json().message).toContain(`还缺${missing}图`);
  }
  await me.approve(await me.upload(look, 'face'));

  const location = await me.upload(await newLocation(), 'other');
  expect((await me.tryApprove(location)).json().error).toBe('images_missing');
  const approved = await me.approve(await me.upload(location, 'wide'));
  expect(approved.approved[0]?.images.map((image) => image.purpose)).toEqual(['wide', 'other']);
});

test('确认时，看到的内容已经不是最新的就不能定稿', async () => {
  const character = await newCharacter();
  const seen = await me.readyLook(character.id);
  const refused = async () => {
    const response = await me.tryApprove(seen);
    expect([response.statusCode, response.json().error]).toEqual([409, 'version_conflict']);
    expect(response.json().latest).toEqual(await me.read(seen));
  };

  // 别人换了一张图。
  const replaced = await other.upload(seen, 'side', { replaces: imageOf(seen, 'side') });
  await refused();
  // 别人改了描述，图片和看到的一致。
  await other.send('PATCH', `/api/looks/${seen.id}`, { body: change(1, { description: '外套' }) });
  const stale = await me.tryApprove(replaced);
  expect(stale.statusCode).toBe(409);
  // 别人改了角色的关键外貌。
  const beforeAppearance = await me.read(seen);
  await other.send('PATCH', `/api/characters/${character.id}`, {
    body: change(1, { appearance: '长发' }),
  });
  expect((await me.tryApprove(beforeAppearance)).statusCode).toBe(409);

  expect((await me.read(seen)).approved).toEqual([]);
  expect((await me.approve(await me.read(seen))).approved[0]).toMatchObject({
    description: '外套',
    characterAppearance: '长发',
  });
});

test('造型定稿必须带角色的版本，缺了就不能定稿', async () => {
  const seen = await me.readyLook((await newCharacter()).id);
  const response = await me.tryApprove(seen, { characterVersion: undefined });
  expect(response.statusCode).toBe(409);
});

test('同时换图和定稿，定稿里的图一定是确认时看到的', async () => {
  const character = await newCharacter();
  for (const name of ['一', '二', '三', '四', '五']) {
    const seen = await me.readyLook(character.id, name);
    const [approved] = await Promise.all([
      me.tryApprove(seen),
      other.upload(seen, 'front', { replaces: imageOf(seen, 'front') }),
    ]);
    const latest = await me.read(seen);
    if (approved.statusCode === 200) {
      expect(latest.approved[0]?.images).toEqual(seen.images);
      expect(latest.status).toBe('changed');
    } else {
      expect([approved.statusCode, latest.approved]).toEqual([409, []]);
    }
  }
});

test('重复确认同样的内容只有一版，同时确认也一样', async () => {
  const seen = await me.readyLook((await newCharacter()).id);
  const responses = await Promise.all([me.tryApprove(seen), other.tryApprove(seen)]);
  expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
  await me.approve(seen);
  expect((await me.read(seen)).approved).toHaveLength(1);
});

test('停用的造型，以及停用角色的造型，不能定稿', async () => {
  const character = await newCharacter();
  const look = await me.readyLook(character.id);
  for (const url of [`/api/looks/${look.id}`, `/api/characters/${character.id}`]) {
    await me.send('POST', `${url}/disable`);
    expect((await me.tryApprove(look)).json().error).toBe('disabled');
    await me.send('POST', `${url}/restore`);
  }
  await me.approve(look);
});

test('两人同时换同一张图，只有一个成功，另一个看到最新的图', async () => {
  const look = await me.readyLook((await newCharacter()).id);
  const replaces = imageOf(look, 'front');
  const responses = await Promise.all([
    me.tryUpload(look, 'front', { replaces }),
    other.tryUpload(look, 'front', { replaces }),
  ]);
  expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
  const conflict = responses.find((response) => response.statusCode === 409)?.json();
  const latest = await me.read(look);
  expect(conflict).toMatchObject({ error: 'version_conflict', latest });
  expect(latest.images).toHaveLength(3);

  // 以为还没有图，其实别人已经传了一张。
  const blind = await me.tryUpload(look, 'side');
  expect(blind.statusCode).toBe(409);
});

test('上传没收到回答后用同一个编号重试，不会多出一张，也不会换掉别人后来的图', async () => {
  const location = await newLocation();
  const requestId = crypto.randomUUID();
  const first = await me.upload(location, 'other', { requestId });
  await Promise.all([1, 2, 3].map(() => me.upload(location, 'other', { requestId })));
  expect((await me.read(location)).images).toEqual(first.images);

  const wideRequest = crypto.randomUUID();
  const mine = await me.upload(location, 'wide', { requestId: wideRequest });
  const theirs = await other.upload(location, 'wide', { replaces: imageOf(mine, 'wide') });
  const retried = await me.upload(location, 'wide', { requestId: wideRequest });
  expect(imageOf(retried, 'wide')).toBe(imageOf(theirs, 'wide'));
});

test('其他角度最多 4 张，移除后可以再加；用途要和造型或地点相符', async () => {
  const location = await newLocation();
  const responses = await Promise.all(
    Array.from({ length: 6 }, () => me.tryUpload(location, 'other')),
  );
  expect(responses.map((response) => response.statusCode).sort()).toEqual([
    200, 200, 200, 200, 409, 409,
  ]);
  const [image] = (await me.read(location)).images;
  const url = `/api/locations/${location.id}/images/${image?.id}`;
  expect((await me.send('DELETE', url)).json().images).toHaveLength(3);
  await me.upload(location, 'other');

  expect((await me.tryUpload(location, 'front')).statusCode).toBe(400);
  const look = await me.newLook((await newCharacter()).id);
  expect((await me.tryUpload(look, 'wide')).statusCode).toBe(400);
});

test('不能通过别的造型移除图片', async () => {
  const character = await newCharacter();
  const [mine, theirs] = [
    await me.readyLook(character.id, '甲'),
    await me.readyLook(character.id, '乙'),
  ];
  await me.send('DELETE', `/api/looks/${mine.id}/images/${theirs.images[0]?.id}`);
  expect(await me.read(theirs)).toEqual(theirs);
});

test('数据库拒绝引用别的作品的角色、图片和定稿', async () => {
  const otherWork = await me.newWork();
  const character = await newCharacter();
  const look = await me.approve(await me.readyLook(character.id));
  const foreignLook = await me.newLook((await me.newCharacter(otherWork.id)).id);
  const foreign = await me.approve(await me.upload(await me.newLocation(otherWork.id), 'wide'));
  const foreignImage = foreign.images[0]?.id;
  const db = studio.db as unknown as Kysely<unknown>;
  // 让这两张图没有被使用，这样拒绝的原因只能是跨作品。
  const imageIds = [foreignImage, look.images[0]?.id].map((id) => sql`${id}`);
  await sql`delete from reference_images where media_id in (${sql.join(imageIds)})`.execute(db);

  for (const statement of [
    // 造型放到别的作品的角色下面。
    sql`insert into looks (request_id, save_id, work_id, character_id, name, description)
        values (gen_random_uuid(), gen_random_uuid(), ${otherWork.id}, ${character.id}, '越界', '')`,
    // 用别的作品的图片，或把图片放到别的作品的造型上。
    sql`insert into reference_images (media_id, work_id, look_id, purpose)
        values (${foreignImage}, ${workId}, ${look.id}, 'front')`,
    sql`insert into reference_images (media_id, work_id, look_id, purpose)
        values (${look.images[0]?.id}, ${workId}, ${foreignLook.id}, 'front')`,
    // 为别的作品的造型定稿。
    sql`insert into approved_references
          (work_id, look_id, number, name, description, character_name, character_appearance,
           approved_by)
        values (${workId}, ${foreignLook.id}, 1, '', '', '', '', ${me.account.id})`,
    // 在一次事务里新建定稿，放进别的作品的图片。
    sql`with approved as (
          insert into approved_references
            (work_id, look_id, number, name, description, character_name, character_appearance,
             approved_by)
          values (${workId}, ${look.id}, 99, '', '', '', '', ${me.account.id}) returning id
        )
        insert into approved_reference_images (approved_id, media_id, work_id, purpose)
        select id, ${foreignImage}, ${workId}, 'front' from approved`,
  ]) {
    await expect(statement.execute(db)).rejects.toMatchObject({ code: '23503' });
  }
});

test('一张图不能同时属于造型和地点，用途也要相符', async () => {
  const location = await me.upload(await newLocation(), 'wide');
  const look = await me.newLook((await newCharacter()).id);
  const db = studio.db as unknown as Kysely<unknown>;
  const mediaId = location.images[0]?.id;
  await sql`delete from reference_images where media_id = ${mediaId}`.execute(db);
  for (const [lookId, locationId, purpose] of [
    [look.id, location.id, 'front'],
    [null, null, 'front'],
    [look.id, null, 'wide'],
    [null, location.id, 'front'],
  ]) {
    await expect(
      sql`insert into reference_images (media_id, work_id, look_id, location_id, purpose)
          values (${mediaId}, ${workId}, ${lookId}, ${locationId}, ${purpose})`.execute(db),
    ).rejects.toMatchObject({ code: '23514' });
  }
});

test('图片尺寸和格式随图片一起返回', async () => {
  const bytes = await makeImage({ width: 900, height: 300, format: 'webp' });
  const { images } = await me.upload(await newLocation(), 'wide', { bytes });
  expect(images).toEqual([
    {
      id: expect.any(String),
      purpose: 'wide',
      contentType: 'image/webp',
      byteSize: bytes.length,
      width: 900,
      height: 300,
    },
  ]);
});
