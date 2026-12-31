import {
  CAMERA_MOVE_LABELS,
  type CameraMove,
  ENGLISH_SOUND_MAX_LENGTH,
  ENGLISH_SOURCE_LABELS,
  ENGLISH_TEXT_MAX_LENGTH,
  ENGLISH_TONE_MAX_LENGTH,
  type EnglishSourceField,
  englishSourceOf,
  SHOT_SIZE_LABELS,
  type ShotSize,
  staleSources,
} from '@green-fruit/shared';
import { Check } from 'lucide-react';
import { useLocation } from 'react-router';
import { ENGLISH_ID } from '../links.ts';
import type { ShotForm } from '../ShotFields.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { TextArea, TextField } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { useShot } from './ShotProvider.tsx';

/** 景别和运镜存的是编号，换成给人看的名称。 */
const show = (field: EnglishSourceField, value: string) =>
  field === 'size'
    ? SHOT_SIZE_LABELS[value as ShotSize]
    : field === 'cameraMove'
      ? CAMERA_MOVE_LABELS[value as CameraMove]
      : value;

/** 正在写的英文，和现在的中文哪几样对不上。 */
function useEnglish() {
  const { shot, editor, blocking } = useShot();
  const { form } = editor;
  const { english } = form;
  const now = englishSourceOf(form, {
    time: shot.scene.time,
    blocking: blocking.form.blocking,
  });
  const isFirst = shot.segment.shots[0]?.id === shot.id;
  const stale =
    english.text.trim() && english.source
      ? staleSources({ ...english, source: english.source }, now, { isFirst })
      : [];
  return { english, now, isFirst, stale };
}

/**
 * 用着英文时，选的景别和运镜就不再加进提示词。英文对不上、不能用的，提示词照选的写；照着白模拍的，本来就只照白模。这时
 * 都不说。
 */
export function useCameraNote(): string {
  const { shot, editor, preview } = useShot();
  const { english, stale } = useEnglish();
  const text = english.text.trim();
  if (!preview?.readsEnglish || !text || stale.length > 0) return '';
  if (preview.request?.materials.some(({ kind }) => kind === 'video')) return '';
  // 刚写的还没有存，不知道能不能用，先照能用的说。
  const isSaved = text === editor.saved.english?.text;
  return !isSaved || preview.inEnglish.includes(shot.id)
    ? '写了英文，拍的时候景别和运镜只照英文，看看那里写了没有。在这里改了，英文也要跟着改。'
    : '';
}

/** 给模型看的英文：动作、光线、站位写成一段，再写要有什么声音。旁边放着中文原文，中文改了就标成对不上。 */
export function EnglishFields() {
  const { editor, preview } = useShot();
  const { form, edit } = editor;
  const { english, now, isFirst, stale } = useEnglish();
  /** 从别处的“去写英文”“去处理”过来的。 */
  const isWanted = useLocation().hash === `#${ENGLISH_ID}`;
  const tones = english.tones ?? [];
  const way = preview?.speaking;
  const isOwn = way != null && (way.own ?? way.workDefault) === 'own';
  const isWritten = english.text !== '' || english.sound !== '' || tones.length > 0;
  // 只有认得它的模型才用得上。写过的总要看得到；选好了开场图的，换成能从它开始拍的模型就要用，也先放着。
  const isNeeded = preview?.readsEnglish || preview?.opening?.use.fromOpening;
  if (!isNeeded && !isWritten && !isWanted) return null;
  const change = (changes: Partial<ShotForm['english']>) =>
    edit({ ...form, english: { ...english, ...changes } });
  const originals = (Object.keys(now) as EnglishSourceField[]).filter(
    (field) => now[field] && (field !== 'blocking' || isFirst),
  );
  return (
    <details id={ENGLISH_ID} tabIndex={-1} open={isWritten || isWanted}>
      <summary>
        给模型看的英文 {stale.length > 0 && <Badge tone="warn">和现在的中文对不上</Badge>}
      </summary>
      <div className="fields">
        <p className="hint">
          自部署的 H3 用英文拍得更准，景别和镜头怎样动也只照英文，不再另外加。
          {form.lines.length > 0
            ? isOwn
              ? '这一段照标准音说，画面、声音和语气都照这里的英文拍，要写齐；照标准音拍好之后再改，拍好的会标成可能过期。'
              : '照配音拍时，拍出来只有配音；要有的声音和语气在成片页补现场声、重说台词时用，可以只写这两样，照配音拍好的视频不会过期。'
            : '整段没有台词、每个镜头都写齐了英文和声音时，会拍出打斗声、环境声；缺一样就没有声音。'}
          可以让 agent 写。
        </p>
        {originals.length > 0 && (
          <dl className="english-source">
            {originals.map((field) => (
              <div key={field}>
                <dt>{ENGLISH_SOURCE_LABELS[field]}</dt>
                <dd>{show(field, now[field] ?? '')}</dd>
              </div>
            ))}
          </dl>
        )}
        {stale.length > 0 && (
          <Notice tone="warning">
            <p>
              写好英文之后，{stale.map((field) => ENGLISH_SOURCE_LABELS[field]).join('、')}
              又改过。改好英文之前不会拿它去拍。
            </p>
            <div className="actions">
              <Button size="small" icon={Check} onClick={() => change({ source: now })}>
                英文不用改，还对得上
              </Button>
            </div>
          </Notice>
        )}
        <TextArea
          label="英文的拍摄说明"
          value={english.text}
          onChange={(text) => change({ text, source: now })}
          maxLength={ENGLISH_TEXT_MAX_LENGTH}
          rows={4}
          lang="en"
          hint="上面这些中文都要写进去，秒数从这个镜头开头算。角色照样写中文称呼，会换成编号；别的地方不能有中文，会被念出来。"
        />
        <TextArea
          label="要有的声音（英文）"
          value={english.sound}
          onChange={(sound) => change({ sound, ...(english.source ? {} : { source: now }) })}
          maxLength={ENGLISH_SOUND_MAX_LENGTH}
          rows={2}
          lang="en"
          placeholder="fast footsteps on gravel, a sharp whoosh, a heavy metallic clang"
        />
        {form.lines.map(({ id, text }, index) => (
          <TextField
            key={id}
            label={`第 ${index + 1} 句的语气（英文）`}
            value={tones.find(({ lineId }) => lineId === id)?.tone ?? ''}
            onChange={(tone) =>
              change({
                tones: [...tones.filter(({ lineId }) => lineId !== id), { lineId: id, tone }],
                ...(english.source ? {} : { source: now }),
              })
            }
            maxLength={ENGLISH_TONE_MAX_LENGTH}
            placeholder="quiet, holding back anger"
            hint={`“${text}”照标准音拍、照角色的声音重说时用。`}
          />
        ))}
      </div>
    </details>
  );
}
