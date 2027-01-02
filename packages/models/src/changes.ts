import { isDeepStrictEqual } from 'node:util';
import {
  CAMERA_MOVE_LABELS,
  type ContentChange,
  cutInVideo,
  SHOT_SIZE_LABELS,
  SHOT_TEXT_FIELDS,
  SHOT_TEXT_LABELS,
  SPEECH_PAUSE_MS,
  STYLE_TYPE_LABELS,
  seconds,
} from '@green-fruit/shared';
import { hideNames } from './names.ts';
import { filmedSeconds } from './segment-video.ts';
import { filmedFrames } from './self-hosted-h3.ts';
import type {
  ApprovedSnapshot,
  CharacterSnapshot,
  LineSnapshot,
  SegmentSnapshot,
  ShotSnapshot,
} from './snapshot.ts';

/** 一版定稿是哪个造型或地点的第几版。number 为 null 表示还没有定稿。 */
export interface Origin {
  ownerId: string;
  number: number | null;
}

/** 参加比较的一份内容：生成时的，或者现在的。 */
export interface ComparedSegment {
  segment: SegmentSnapshot;
  location: Origin;
  /** 出场角色的造型，按角色编号。 */
  looks: ReadonlyMap<string, Origin>;
  /** 实际会发送的参考图。没有发送的图换了，不影响结果。 */
  imageIds: ReadonlySet<string>;
  /** 模型看不看英文的拍摄说明。不看的，写没写、改没改都不影响结果。 */
  readsEnglish: boolean;
  /** 发不发白模的画面。模型不收参考视频时不发，这时只有写进提示词的按秒动作算数。 */
  followsPreviz: boolean;
  /** 做出来的视频有多长。现在的那一份没有。 */
  videoMs?: number;
  /** 每句台词的配音，按台词编号。 */
  speech: ReadonlyMap<string, LineSpeechState>;
}

export interface LineSpeechState {
  /** 角色选的音色。对生成时的内容，是当时那次配音的音色。 */
  voice: string;
  /** 用的是哪一次。usable 为 false 表示它过期了，还没有人确认继续用。 */
  take: { jobId: string; voice: string; durationMs: number; usable: boolean } | null;
}

/** 一处改动。key 和 value 用来判断是不是同一处、改成了同样的内容，不给人看。 */
export interface DetectedChange extends ContentChange {
  key: string;
  value: string;
  /**
   * 属于哪一处改动（它的 key）。例如换上的地点现在是什么样子：平时不用单独说，但人确认的时候看的就是它，
   * 所以要算进确认的内容。确认之后它又变了，才单独说明。
   */
  within?: string;
  /** 只有参考图的那一处有：定稿的全部图，包括这次没有发送的。value 只记发送的。 */
  approvedImages?: string[];
  /** 只有台词先后的那一处有：全部台词的编号，包括新加的。 */
  lineOrder?: string[];
  /** 和生成时一样，例如还是那一次配音。只记下来，不能写成换了。 */
  asGenerated?: true;
}

/**
 * 找出会影响结果的改动。只看会写进提示词、会作为素材发送的内容，所以这些都不算：
 * 集、场和镜头的顺序，改了还没有重新定稿的草稿，没有写进提示词的名称和别名，
 * 重新定稿但内容相同，出场角色的先后（只影响“人物1”“人物2”是谁）。
 */
export function compareSegments(before: ComparedSegment, after: ComparedSegment): DetectedChange[] {
  if (isUnchanged(before, after)) return [];
  const changes: DetectedChange[] = [];
  const [old, now] = hideTogether(before.segment, after.segment);
  /** 不用配音、照标准音拍的，声音和画面一起出来，配音换不换都不影响它。 */
  const isSpoken = before.segment.voice !== undefined;
  const usesSound = isSpoken || after.segment.shots.every(({ lines }) => lines.length === 0);
  /** 比较换掉称呼之后的文字，显示时用原来的。 */
  const text = (
    key: string,
    where: string,
    raw: [string, string],
    hidden: [string, string],
    suffix = '改了',
  ) => {
    if (hidden[0] === hidden[1]) return;
    // 文字没动，但别名或称呼变了，认出来的人不同。
    const sameText = raw[0].trim() === raw[1].trim();
    changes.push({
      key,
      value: hidden[1],
      what: sameText ? `${where}里，称呼指的人变了` : `${where}${suffix}`,
      before: sameText ? now.reveal(hidden[0]) : raw[0],
      after: sameText ? now.reveal(hidden[1]) : raw[1],
    });
  };
  const plain = (key: string, what: string, values: [string, string]) => {
    if (values[0] === values[1]) return;
    changes.push({ key, value: values[1], what, before: values[0], after: values[1] });
  };
  /** 一处改动里，确认时看到的具体内容。 */
  const within = (parent: string, key: string, what: string, value: unknown, after: string) =>
    changes.push({ key, within: parent, value: JSON.stringify(value), what, before: '', after });
  const [a, b] = [before.segment, after.segment];
  const nameOf = (id: string) =>
    [...b.characters, ...a.characters].find((one) => one.characterId === id)?.name ??
    b.names.find((one) => one.characterId === id && one.current && !one.alias)?.name ??
    '';

  const spoken = ({ characterId, text: words }: LineSnapshot) => `${nameOf(characterId)}：${words}`;

  plain('style', '作品的画风类型改了', [
    STYLE_TYPE_LABELS[a.style.type],
    STYLE_TYPE_LABELS[b.style.type],
  ]);
  text(
    'style.description',
    '作品的画风描述',
    [a.style.description, b.style.description],
    [old.segment.style.description, now.segment.style.description],
  );
  text('time', '这一场的时间和光线', [a.time, b.time], [old.segment.time, now.segment.time]);
  text(
    'blocking',
    '开场站位',
    [a.blocking, b.blocking],
    [old.segment.blocking, now.segment.blocking],
  );

  comparePlaces();
  compareLooks();
  compareShots();
  comparePreviz();
  compareVoice();
  compareOpening();
  return changes;

  function compareVoice() {
    const [was, is] = [a.voice, b.voice];
    if (!was || was.referenceId === is?.referenceId) return;
    const isSame = was.characterId === is?.characterId;
    changes.push({
      key: 'voice',
      value: is?.referenceId ?? '',
      what: isSame ? `${nameOf(was.characterId)}的标准音换了` : '拍的时候照谁的标准音说变了',
      before: nameOf(was.characterId),
      after: is ? nameOf(is.characterId) : '',
    });
  }

  /** 只有照开场图拍的才看。图是以前照定稿画好的，这里只看换没换。 */
  function compareOpening() {
    const [was, is] = [a.opening, b.opening];
    if (!was || was.mediaId === is?.mediaId) return;
    changes.push({
      key: 'opening',
      value: is?.mediaId ?? '',
      what: is ? '换了开场图' : '选好的开场图不用了',
      before: `第 ${was.number} 张`,
      after: is ? `第 ${is.number} 张` : '没有选',
      beforeImages: [was.mediaId],
      ...(is ? { afterImages: [is.mediaId] } : {}),
    });
  }

  function comparePlaces() {
    if (before.location.ownerId !== after.location.ownerId) {
      changes.push({
        key: 'location',
        value: after.location.ownerId,
        what: '地点换了',
        before: a.location.name,
        after: another(a.location.name, b.location.name, '地点'),
      });
      const { name, description } = b.location;
      const hidden = now.segment.location.description;
      within('location', 'location.description', `“${name}”的描述改了`, hidden, description);
      withinImages('location', `“${name}”的参考图换了`, b.location);
      return;
    }
    compareApproved(
      'location.approved',
      `地点“${b.location.name}”`,
      after.location,
      [a.location, b.location],
      [{ 描述: a.location.description }, { 描述: b.location.description }],
      [{ 描述: old.segment.location.description }, { 描述: now.segment.location.description }],
    );
  }

  /** 白模存下之后不再变，所以换了一版才算改过。 */
  function comparePreviz() {
    const [was, is] = [a.previz, b.previz];
    if (was?.id === is?.id) return;
    const beatsOf = ({ segment }: { segment: SegmentSnapshot }) =>
      JSON.stringify(segment.previz?.beats ?? []);
    const beats = [old, now].map(beatsOf) as [string, string];
    const follows = (was && before.followsPreviz) || (is && after.followsPreviz);
    if (!follows && beats[0] === beats[1]) return;
    const version = (one: SegmentSnapshot['previz']) => (one ? `第 ${one.number} 版` : '没有白模');
    changes.push({
      key: 'previz',
      value: follows ? (is?.id ?? '') : beats[1],
      what: !was ? '加上了白模' : !is ? '去掉了白模' : '白模改过了',
      before: version(was),
      after: version(is),
    });
  }

  function compareLooks() {
    for (const { characterId, look } of a.characters) {
      const current = b.characters.find((one) => one.characterId === characterId);
      const [then, today] = [before.looks.get(characterId), after.looks.get(characterId)];
      if (!look || !current?.look || !then || !today) continue;
      const name = nameOf(characterId);
      if (then.ownerId !== today.ownerId) {
        const key = `look:${characterId}`;
        changes.push({
          key,
          value: today.ownerId,
          what: `${name}换了造型`,
          before: look.name,
          after: another(look.name, current.look.name, '造型'),
        });
        describeLook(key, characterId);
        continue;
      }
      const textsOf = (one: CharacterSnapshot | undefined) => ({
        关键外貌: one?.look?.appearance ?? '',
        描述: one?.look?.description ?? '',
      });
      const hiddenOf = (side: SegmentSnapshot) =>
        textsOf(side.characters.find((one) => one.characterId === characterId));
      compareApproved(
        `look:${characterId}.approved`,
        `${name}的造型“${current.look.name}”`,
        today,
        [look, current.look],
        [textsOf({ characterId, name, look }), textsOf(current)],
        [hiddenOf(old.segment), hiddenOf(now.segment)],
      );
    }
  }

  /** 名称相同，但不是同一个。 */
  function another(old: string, name: string, kind: string): string {
    return old === name ? `${name}（同名的另一个${kind}）` : name;
  }

  function withinImages(
    parent: string,
    what: string,
    { images }: ApprovedSnapshot,
    beforeImages?: string[],
  ) {
    const approved = images.map(({ id }) => id).sort();
    const sent = approved.filter((id) => after.imageIds.has(id));
    changes.push({
      key: `${parent}.images`,
      within: parent,
      value: sent.join(),
      what,
      before: '',
      after: '',
      ...(beforeImages ? { beforeImages } : {}),
      afterImages: sent,
      approvedImages: approved,
    });
  }

  /** 一个人现在的造型是什么样子。 */
  function describeLook(parent: string, characterId: string) {
    const look = b.characters.find((one) => one.characterId === characterId)?.look;
    const hidden = now.segment.characters.find((one) => one.characterId === characterId)?.look;
    if (!look) return;
    const name = nameOf(characterId);
    within(
      parent,
      `${parent}.appearance`,
      `${name}的关键外貌改了`,
      hidden?.appearance,
      look.appearance,
    );
    within(
      parent,
      `${parent}.description`,
      `${name}的造型描述改了`,
      hidden?.description,
      look.description,
    );
    withinImages(parent, `${name}的参考图换了`, look);
  }

  /** 原来没有画面的人，现在穿哪个造型、是什么样子。原来就有的，造型的改动已经单独比较过。 */
  function describeNewcomers(parent: string, cast: string[]) {
    for (const characterId of [...cast].sort()) {
      if (a.characters.some((one) => one.characterId === characterId && one.look)) continue;
      const look = b.characters.find((one) => one.characterId === characterId)?.look;
      const key = `${parent}.look:${characterId}`;
      const { ownerId = '' } = after.looks.get(characterId) ?? {};
      within(parent, key, `${nameOf(characterId)}的造型换了`, ownerId, look?.name ?? '');
      describeLook(key, characterId);
    }
  }

  /** 同一个造型或地点的两版定稿。内容相同就不算，哪怕编号不同。 */
  function compareApproved(
    key: string,
    label: string,
    { number }: Origin,
    [first, second]: [ApprovedSnapshot, ApprovedSnapshot],
    [rawBefore, rawAfter]: [Record<string, string>, Record<string, string>],
    [hiddenBefore, hiddenAfter]: [Record<string, string>, Record<string, string>],
  ) {
    const fields = Object.keys(rawBefore).filter(
      (field) => hiddenBefore[field] !== hiddenAfter[field],
    );
    const idsOf = ({ images }: ApprovedSnapshot) => images.map((image) => image.id).sort();
    const sent = (ids: string[], side: ComparedSegment) =>
      ids.filter((id) => side.imageIds.has(id));
    const [oldIds, newIds] = [idsOf(first), idsOf(second)];
    const [oldSent, newSent] = [sent(oldIds, before), sent(newIds, after)];
    // 定稿的图没变，只是这次挑了别的几张发送，是出场人数变了引起的，在那里说明。
    const imagesChanged = !same(oldIds, newIds) && !same(oldSent, newSent);
    if (fields.length === 0 && !imagesChanged) return;
    const show = (texts: Record<string, string>) =>
      fields.map((field) => `${field}：${texts[field] || '（空）'}`).join('\n');
    changes.push({
      key,
      // 第二项以前记图，现在另外记。保留它，已经确认过的才不会失效。
      value: JSON.stringify([fields.map((field) => [field, hiddenAfter[field]]), null]),
      what: `${label}重新定稿到第 ${number} 版`,
      before: show(rawBefore),
      after: show(rawAfter),
      ...(imagesChanged
        ? {
            beforeImages: oldSent.filter((id) => !newSent.includes(id)),
            afterImages: newSent.filter((id) => !oldSent.includes(id)),
          }
        : {}),
    });
    if (imagesChanged) withinImages(key, `${label}的参考图换了`, second, oldSent);
  }

  function compareShots() {
    const [oldIds, newIds] = [a.shots.map(({ id }) => id), b.shots.map(({ id }) => id)];
    const numbers = (shots: ShotSnapshot[]) =>
      shots.map(({ number }) => `镜头 ${number}`).join('、');
    if (!same(oldIds, newIds)) {
      changes.push({
        key: 'shots',
        value: newIds.join(),
        what: '这一段包含的镜头变了',
        before: numbers(a.shots),
        after: numbers(b.shots),
      });
      for (const [index, shot] of b.shots.entries()) {
        if (oldIds.includes(shot.id)) continue;
        const hidden = now.segment.shots[index];
        const content = {
          ...hidden,
          number: undefined,
          english: after.readsEnglish ? englishOf(hidden, usesSound) : undefined,
          cast: [...shot.cast].sort(),
          lines: hidden?.lines.map(({ durationMs, speech, ...line }) => line),
        };
        const what = `镜头 ${shot.number} 的内容改了`;
        within('shots', `shots.${shot.id}`, what, content, describeShot(shot));
        describeNewcomers(`shots.${shot.id}`, shot.cast);
        for (const line of shot.lines) withinSpeech(`shots.${shot.id}`, line, `“${line.text}”`);
      }
    }
    const several = a.shots.length > 1 || b.shots.length > 1;
    for (const shot of a.shots) {
      const index = b.shots.findIndex(({ id }) => id === shot.id);
      const current = b.shots[index];
      const hidden = [
        old.segment.shots.find(({ id }) => id === shot.id),
        now.segment.shots[index],
      ] as const;
      if (!current || !hidden[0] || !hidden[1]) continue;
      compareShot(shot, current, [hidden[0], hidden[1]], several ? `镜头 ${shot.number} 的` : '');
    }
  }

  function describeShot(shot: ShotSnapshot): string {
    return [shot.action, ...shot.lines.map(spoken)].filter(Boolean).join('\n');
  }

  /** 照歌切的，切点在拍好的范围里挪不算改。盖不住新的一截才要重拍。 */
  function compareSpan(
    was: NonNullable<SegmentSnapshot['span']>,
    is: NonNullable<SegmentSnapshot['span']>,
    shot: ShotSnapshot,
    current: ShotSnapshot,
    key: string,
  ) {
    const { videoMs = was.endMs - was.startMs } = before;
    if (cutInVideo({ ...is, singerId: null }, was, videoMs)) return;
    plain(`${key}.span`, '切点挪了，拍好的视频不够长', [
      `${seconds(shot.durationMs)} 秒`,
      `${seconds(current.durationMs)} 秒`,
    ]);
  }

  function compareShot(
    shot: ShotSnapshot,
    current: ShotSnapshot,
    hidden: [ShotSnapshot, ShotSnapshot],
    prefix: string,
  ) {
    const key = `shot:${shot.id}`;
    // 从开场图开始拍的，短的也照 4 秒拍。拍好的够长，改了时长不用重拍，成片里多用或者少用一点就行。
    const isCovered =
      a.opening !== undefined &&
      current.durationMs <= filmedFrames(filmedSeconds(shot.durationMs)).seconds * 1000;
    if (a.span && b.span) compareSpan(a.span, b.span, shot, current, key);
    else if (!isCovered) {
      plain(`${key}.duration`, `${prefix}时长改了`, [
        `${seconds(shot.durationMs)} 秒`,
        `${seconds(current.durationMs)} 秒`,
      ]);
    }
    plain(`${key}.size`, `${prefix}景别改了`, [
      shot.size ? SHOT_SIZE_LABELS[shot.size] : '不指定',
      current.size ? SHOT_SIZE_LABELS[current.size] : '不指定',
    ]);
    plain(`${key}.camera`, `${prefix}运镜改了`, [
      shot.cameraMove ? CAMERA_MOVE_LABELS[shot.cameraMove] : '不指定',
      current.cameraMove ? CAMERA_MOVE_LABELS[current.cameraMove] : '不指定',
    ]);
    for (const field of SHOT_TEXT_FIELDS) {
      text(
        `${key}.${field}`,
        `${prefix}${SHOT_TEXT_LABELS[field]}`,
        [shot[field], current[field]],
        [hidden[0][field], hidden[1][field]],
      );
    }
    compareEnglish(shot, current, hidden, prefix, key);
    const castOf = (cast: string[]) => cast.map(nameOf).join('、') || '没有人';
    if (!same([...shot.cast].sort(), [...current.cast].sort())) {
      changes.push({
        key: `${key}.cast`,
        value: [...current.cast].sort().join(),
        what: `${prefix}出场角色变了`,
        before: castOf(shot.cast),
        after: castOf(current.cast),
      });
      const added = current.cast.filter((id) => !shot.cast.includes(id));
      describeNewcomers(`${key}.cast`, added);
    }
    compareLines(shot.lines, current.lines, hidden, prefix, key);
  }

  /** 中文后来改了、英文对不上了的，只说中文改了什么。 */
  function compareEnglish(
    shot: ShotSnapshot,
    current: ShotSnapshot,
    hidden: [ShotSnapshot, ShotSnapshot],
    prefix: string,
    key: string,
  ) {
    if (!after.readsEnglish || current.english?.stale) return;
    const [was, is] = [englishOf(shot, usesSound), englishOf(current, usesSound)];
    const what = '英文的拍摄说明';
    text(
      `${key}.english`,
      was && is ? `${prefix}${what}` : is ? `加上了${prefix}${what}` : `去掉了${prefix}${what}`,
      [was, is],
      [englishOf(hidden[0], usesSound), englishOf(hidden[1], usesSound)],
      was && is ? '改了' : '',
    );
  }

  function compareLines(
    lines: LineSnapshot[],
    current: LineSnapshot[],
    hidden: [ShotSnapshot, ShotSnapshot],
    prefix: string,
    shotKey: string,
  ) {
    const toneOf = (side: ShotSnapshot, lineId: string) =>
      side.lines.find(({ id }) => id === lineId)?.tone ?? '';
    // 删掉之后又原样加回来的，算新的一句，但要说明内容相同，不然看不懂。
    const removed = lines.filter((line) => !current.some(({ id }) => id === line.id));
    const again = new Map<string, LineSnapshot>();
    for (const next of current) {
      if (lines.some(({ id }) => id === next.id)) continue;
      const contentOf = (line: LineSnapshot, side: ShotSnapshot) =>
        JSON.stringify([
          line.characterId,
          line.text,
          toneOf(side, line.id),
          line.offscreen,
          pauseOf(line),
        ]);
      const twin = removed.find(
        (line) =>
          ![...again.values()].includes(line) &&
          contentOf(line, hidden[0]) === contentOf(next, hidden[1]),
      );
      if (twin) again.set(next.id, twin);
    }
    for (const line of lines) {
      const next = current.find(({ id }) => id === line.id);
      const key = `line:${line.id}`;
      if (!next) {
        // 有一句一样的顶上时不单独说，但要记下：那一句如果是先加的，确认时还没有少。
        const [replacement] = [...again].find(([, twin]) => twin === line) ?? [];
        changes.push({
          key,
          ...(replacement ? { within: `line:${replacement}` } : {}),
          value: '（已删除）',
          what: `${prefix}台词少了一句`,
          before: spoken(line),
          after: '（已删除）',
        });
        continue;
      }
      const tones = hidden.map((side) => toneOf(side, line.id));
      plain(`${key}.text`, `${prefix}台词改了`, [line.text, next.text]);
      if (line.characterId !== next.characterId) {
        changes.push({
          key: `${key}.speaker`,
          // 不用称呼：以后改了称呼，不算又换了人。
          value: next.characterId,
          what: `${prefix}台词换了人说`,
          before: nameOf(line.characterId),
          after: nameOf(next.characterId),
        });
      }
      text(
        `${key}.tone`,
        `${prefix}台词的语气`,
        [line.tone, next.tone],
        [tones[0] ?? '', tones[1] ?? ''],
      );
      plain(`${key}.offscreen`, `${prefix}台词的画外音设置改了`, [
        line.offscreen ? '画外音' : '画面里说',
        next.offscreen ? '画外音' : '画面里说',
      ]);
      plain(`${key}.pause`, `${prefix}台词说之前停多久改了`, [pauseOf(line), pauseOf(next)]);
      compareSpeech(line, next, prefix);
    }
    for (const line of current) {
      if (lines.some(({ id }) => id === line.id)) continue;
      const key = `line:${line.id}`;
      const twin = again.get(line.id);
      const note = `（算新的一句${line.speech || isSpoken ? '' : '，还没有配音'}）`;
      changes.push({
        key,
        value: '',
        what: twin ? `${prefix}台词删掉后又重新加了一句，内容相同` : `${prefix}台词多了一句`,
        before: twin ? spoken(twin) : '（没有这一句）',
        after: twin ? `${spoken(line)}${note}` : spoken(line),
      });
      const it = `${prefix}“${line.text}”`;
      // 停多久和字记在一起，和平常一样时不写：这样以前确认过的，不会因为多了一项又要确认。
      const { characterId, text: words, pauseMs } = line;
      within(
        key,
        `${key}.content`,
        `${it}${pauseMs === undefined ? '' : '或者说之前停多久'}改了`,
        [characterId, words, ...(pauseMs === undefined ? [] : [pauseMs])],
        pauseMs === undefined ? spoken(line) : `${spoken(line)}（说之前停 ${pauseOf(line)}）`,
      );
      within(key, `${key}.tone`, `${it}的语气改了`, toneOf(hidden[1], line.id), line.tone);
      within(
        key,
        `${key}.offscreen`,
        `${it}的画外音设置改了`,
        line.offscreen,
        line.offscreen ? '画外音' : '画面里说',
      );
      withinSpeech(`${key}.content`, line, it);
    }
    // 重新加的同一句，算作原来的那句，比较它有没有换地方。
    const lineOrder = current.map(({ id }) => id);
    const moved = !sameOrder(
      lines.map(({ id }) => id),
      lineOrder.map((id) => again.get(id)?.id ?? id),
    );
    if (!moved && lineOrder.every((id) => lines.some((line) => line.id === id))) return;
    changes.push({
      key: `${shotKey}.order`,
      // 只加了新的一句时不单独说先后，但要记下：确认之后把它挪到别处，提示词就变了。
      ...(moved ? {} : { within: NOT_SHOWN }),
      value: lineOrder.join(),
      what: `${prefix}台词的先后改了`,
      before: lines.map(spoken).join('\n'),
      after: current.map(spoken).join('\n'),
      lineOrder,
    });
  }

  /**
   * 一句台词现在用哪次配音，角色选的是什么音色。只记这两样，不记那次配音有没有过期、有没有确认过：
   * 确认配音“继续用”只是允许用它，声音没有变，不能让视频的确认失效。
   */
  function withinSpeech(parent: string, line: LineSnapshot, it: string) {
    if (isSpoken) return;
    const { take, voice } = after.speech.get(line.id) ?? NO_SPEECH;
    const then = before.speech.get(line.id);
    changes.push({
      key: `line:${line.id}.speech.take`,
      within: parent,
      value: JSON.stringify(take?.jobId ?? ''),
      what: `${it}的配音换了`,
      before: then?.take ? describeTake(then.take) : '',
      after: take ? describeTake(take) : '还没有配音',
      ...(take && take.jobId === then?.take?.jobId ? { asGenerated: true } : {}),
    });
    // 有能用的配音时，声音已经定了，和角色现在选的音色无关。
    if (take?.usable) return;
    changes.push({
      key: `line:${line.id}.speech.voice`,
      within: parent,
      value: JSON.stringify(voice),
      what: `${nameOf(line.characterId)}的音色换了`,
      before: then?.voice ?? '',
      after: voice,
      ...(voice === then?.voice ? { asGenerated: true } : {}),
    });
  }

  function compareSpeech(line: LineSnapshot, next: LineSnapshot, prefix: string) {
    if (isSpoken) return;
    const [then, today] = [before, after].map(({ speech }) => speech.get(line.id) ?? NO_SPEECH) as [
      LineSpeechState,
      LineSpeechState,
    ];
    // 能用的就是生成时的那一次，声音完全一样。
    if (today.take?.usable && today.take.jobId === then.take?.jobId) return;
    const it = `${prefix}台词`;
    // 原文或说话人改了，配音自然要换，上面已经说明，不重复。
    if (line.text !== next.text) return withinSpeech(`line:${line.id}.text`, next, it);
    if (line.characterId !== next.characterId) {
      return withinSpeech(`line:${line.id}.speaker`, next, it);
    }
    const key = `line:${line.id}.speech`;
    const voice = today.take?.usable ? today.take.voice : today.voice;
    if (then.voice !== voice) {
      changes.push({
        key,
        value: '',
        what: `${nameOf(line.characterId)}的音色换了`,
        before: then.voice,
        after: voice,
      });
    } else {
      changes.push({
        key,
        value: '',
        what: `${it}的配音换了`,
        before: `生成候选时用的那次，${seconds(line.durationMs)} 秒`,
        after: today.take?.usable
          ? `现在用的另一次，${seconds(next.durationMs)} 秒`
          : '现在没有能用的配音',
      });
    }
    withinSpeech(key, next, it);
  }
}

/**
 * 两边一模一样，不用再逐项比较。绝大多数候选都是这样，首页一次要看几千个，省下的时间很可观。
 * 台词的配音也在内容里：两边是同一次，而且现在能用，声音就没有变。
 */
function isUnchanged(before: ComparedSegment, after: ComparedSegment): boolean {
  return (
    (after.segment.voice !== undefined ||
      after.segment.shots.every((shot) => shot.lines.every((line) => line.speech !== null))) &&
    isDeepStrictEqual(before.segment, after.segment)
  );
}

/** 不属于哪一处看得见的改动，只记下来，确认之后又变了才说明。 */
const NOT_SHOWN = 'not-shown';
/** 用得上的英文，连同要有的声音。锁着配音拍的用不上声音，补现场声时才用，所以不算。 */
const englishOf = (shot: ShotSnapshot | undefined, usesSound: boolean) => {
  // 只写了声音的，拍的时候没有用。
  if (!shot?.english?.text.trim() || shot.english.stale) return '';
  const { text, sound } = shot.english;
  return usesSound ? `${text}\n声音：${sound || '（没有写）'}` : text;
};
const pauseOf = ({ pauseMs = SPEECH_PAUSE_MS }: LineSnapshot) => `${pauseMs / 1000} 秒`;
const NO_SPEECH: LineSpeechState = { voice: '没有选音色', take: null };
const describeTake = ({ voice, durationMs }: { voice: string; durationMs: number }) =>
  `${voice}，${seconds(durationMs)} 秒`;

/**
 * 确认时记下的改动里，有些现在不用再比较：
 *
 * - 现在有能用的配音，声音就定了，角色当时选了什么音色不再算。是不是换了一次，另外比较。
 * - 当时那次配音过期、还没有确认，现在确认可以用了，而且就是生成时的那一次：声音完全没有变。
 * - 定稿的图没变，只是这次挑了别的几张发送，例如图太多时，出场的人换了先后。
 */
export function withoutSettled(
  accepted: readonly DetectedChange[],
  now: readonly DetectedChange[],
  before: ComparedSegment,
  after: ComparedSegment,
): DetectedChange[] {
  const dropped = new Set<string>();
  for (const [lineId, { take }] of after.speech) {
    const key = `line:${lineId}.speech`;
    const seen = accepted.find((change) => change.key === `${key}.take`);
    if (!take?.usable) continue;
    dropped.add(`${key}.voice`);
    const isOriginal = before.speech.get(lineId)?.take?.jobId === take.jobId;
    if (isOriginal && seen?.value === JSON.stringify(take.jobId)) {
      dropped.add(key).add(`${key}.take`);
    }
  }
  return accepted.flatMap((change) => {
    if (dropped.has(change.key)) return [];
    const current = now.find(({ key }) => key === change.key);
    if (change.approvedImages && same(change.approvedImages, imagesNow(change.key) ?? [])) {
      return current ? [{ ...change, value: current.value }] : [];
    }
    // 重新定稿只换了图，而现在带的几张和生成时一样，这一处就没有了。
    const images = accepted.find(({ key }) => key === `${change.key}.images`);
    const onlyImages = change.value === '[[],null]' && !current;
    return onlyImages && same(images?.approvedImages ?? [], imagesNow(`${change.key}.images`) ?? [])
      ? []
      : [change];
  });

  /** 这一处改动说的造型或地点，现在的定稿有哪些图。 */
  function imagesNow(key: string): string[] | undefined {
    const characterId = /look:([^.]+)/.exec(key)?.[1];
    const approved = characterId
      ? after.segment.characters.find((one) => one.characterId === characterId)?.look
      : after.segment.location;
    return approved?.images.map(({ id }) => id).sort();
  }
}

/** 给人看的部分。 */
export const toContentChange = ({
  key,
  value,
  within,
  approvedImages,
  lineOrder,
  asGenerated,
  ...change
}: DetectedChange): ContentChange => change;

/** 上次确认不影响之后，又改了什么。before 是确认时的样子。 */
export function changesSince(
  accepted: readonly DetectedChange[],
  now: readonly DetectedChange[],
): ContentChange[] {
  const [then, current] = [accepted, now].map(
    (list) => new Map(list.map((change) => [change.key, change])),
  ) as [Map<string, DetectedChange>, Map<string, DetectedChange>];
  const differs = (key: string) => then.get(key)?.value !== current.get(key)?.value;
  /** 它所属的那一处已经变了，会一起说明。 */
  const covered = ({ within }: DetectedChange): boolean => {
    if (within === undefined) return false;
    const parent = current.get(within) ?? then.get(within);
    return differs(within) || (parent !== undefined && covered(parent));
  };
  const again = now.flatMap((change): ContentChange[] => {
    if (!differs(change.key) || covered(change)) return [];
    const seen = then.get(change.key);
    if (!seen) {
      // 新加了一句，或者和生成时一样：别处已经说明，这里没有什么变了。
      return change.within === NOT_SHOWN || change.asGenerated ? [] : [toContentChange(change)];
    }
    if (seen.lineOrder && change.lineOrder && sameOrder(seen.lineOrder, change.lineOrder))
      return [];
    const images = swap(seen.afterImages, change.afterImages);
    // 换过两次，换上的名称都一样，但不是同一个。
    const isOwner = change.key === 'location' || /look:[^.]+$/.test(change.key);
    const name = change.after.replace(/（同名的另一个.*）$/, '');
    const after = isOwner && seen.after === change.after ? `${name}（同名的另一个）` : change.after;
    return [{ what: change.what, before: seen.after, after, ...images }];
  });
  const undone = accepted.flatMap((change): ContentChange[] => {
    if (current.has(change.key) || covered(change) || change.within === NOT_SHOWN) return [];
    const { what, before, after, beforeImages, afterImages } = change;
    return [
      {
        what: `${what}，后来又改回去了`,
        before: after,
        after: before,
        ...swap(afterImages, beforeImages),
      },
    ];
  });
  return [...again, ...undone];
}

const swap = (beforeImages?: string[], afterImages?: string[]) =>
  beforeImages || afterImages
    ? { beforeImages: beforeImages ?? [], afterImages: afterImages ?? [] }
    : {};

const same = (one: readonly string[], other: readonly string[]) =>
  JSON.stringify(one) === JSON.stringify(other);

/** 两边都有的，先后是不是一样。只在一边有的不管。 */
function sameOrder(one: readonly string[], other: readonly string[]): boolean {
  return same(
    one.filter((id) => other.includes(id)),
    other.filter((id) => one.includes(id)),
  );
}

/**
 * 把两份内容里的称呼换成同一套身份，这样只要指的是同一个人，写哪个称呼都算相同。
 * 两边出场的人不一样时，先合成同一份名单，身份才不会错开。
 */
function hideTogether(before: SegmentSnapshot, after: SegmentSnapshot) {
  const ids = [
    ...new Set([...before.characters, ...after.characters].map((one) => one.characterId)),
  ];
  const hide = (segment: SegmentSnapshot, other: SegmentSnapshot) => {
    const characters = ids.flatMap((id): CharacterSnapshot[] => {
      const own = segment.characters.find((one) => one.characterId === id);
      if (own) return [own];
      const absent = other.characters.find((one) => one.characterId === id);
      return absent ? [{ ...absent, look: null }] : [];
    });
    return {
      segment: hideNames({ ...segment, characters }).segment,
      /** 把身份换回名字，给人看。 */
      reveal: (hidden: string) =>
        hidden.replace(/人物(\d+)/g, (identity, number) => {
          const name = characters[Number(number) - 1]?.name;
          return name ? `【${name}】` : identity;
        }),
    };
  };
  return [hide(before, after), hide(after, before)] as const;
}
