import { COLORS } from '@green-fruit/previz';
import {
  SHOT_SIZE_LABELS,
  STAGE_CAMERA_LIMITS,
  STAGE_COLORS,
  STAGE_ITEM_LABELS,
  STAGE_ITEMS,
  STAGE_POSE_LABELS,
  STAGE_POSES,
  type StageActor,
  type StageCamera,
  type StageCharacter,
  type StageItem,
  type StagePerson,
  type StagePose,
  type StageShot,
  type StageShotInfo,
  seconds,
} from '@green-fruit/shared';
import { Link } from 'react-router';
import { shotPagePath } from '../links.ts';
import { Checkbox } from '../ui/Field.tsx';
import { Select } from '../ui/Select.tsx';
import { Slider } from '../ui/Slider.tsx';
import { describeAngle, describeFacing } from './form.ts';
import { colorOf } from './TopView.tsx';
import { moveIn, round } from './top-view.ts';

const LENSES: Record<string, string> = { 24: '广', 50: '平常', 85: '长' };
/** 焦距的说法，不懂摄影的也知道往哪边拖。 */
const describeLens = (lens: number) => {
  const [, kind] = Object.entries(LENSES).find(([most]) => lens <= Number(most)) ?? ['', '很长'];
  return `${lens} 毫米，${kind}`;
};

/** 机位的几条。 */
const CAMERA_FIELDS: readonly {
  field: keyof typeof STAGE_CAMERA_LIMITS;
  label: string;
  step: number;
  format: (value: number) => string;
}[] = [
  { field: 'angle', label: '从哪边拍', step: 1, format: describeAngle },
  { field: 'distance', label: '远近', step: 0.05, format: (value) => `${value} 米` },
  { field: 'height', label: '镜头高低', step: 0.05, format: (value) => `离地 ${value} 米` },
  { field: 'aimHeight', label: '对着多高', step: 0.05, format: (value) => `${value} 米` },
  { field: 'lens', label: '焦距', step: 1, format: describeLens },
];

/** 右边：这个镜头的机位，和这个镜头里各人的样子。 */
export function ShotStand({
  info,
  shot,
  people,
  characters,
  onShot,
  onPerson,
}: {
  info: StageShotInfo;
  shot: StageShot;
  people: readonly StagePerson[];
  characters: readonly StageCharacter[];
  onShot: (shot: StageShot) => void;
  onPerson: (person: StagePerson) => void;
}) {
  const setCamera = (next: Partial<StageCamera>) =>
    onShot({ ...shot, camera: { ...shot.camera, ...next } });
  return (
    <>
      <header className="stand-heading">
        <h2>镜头 {info.number}</h2>
        <span className="muted">
          {info.size && `${SHOT_SIZE_LABELS[info.size]}，`}
          {seconds(info.durationMs)} 秒
        </span>
        <Link to={shotPagePath(info.shotId)}>打开这个镜头</Link>
      </header>
      {info.action && <p className="muted stand-action">{info.action}</p>}
      <section className="stand-group" aria-label="机位">
        <h3 className="field-label">机位</h3>
        {CAMERA_FIELDS.map(({ field, label, step, format }) => (
          <div key={field} className="stand-slider">
            <span aria-hidden>{label}</span>
            <span aria-hidden>{format(shot.camera[field])}</span>
            <Slider
              label={label}
              {...STAGE_CAMERA_LIMITS[field]}
              step={step}
              value={shot.camera[field]}
              format={format}
              onChange={(value) => setCamera({ [field]: round(value, step) })}
            />
          </div>
        ))}
      </section>
      {people.map((person) => (
        <Actor
          key={person.characterId}
          name={characters.find((one) => one.characterId === person.characterId)?.name ?? ''}
          person={person}
          shot={shot}
          onShot={onShot}
          onPerson={onPerson}
        />
      ))}
    </>
  );
}

/** 一个人在这个镜头里的样子，和他全场共用的颜色、身高。 */
function Actor({
  name,
  person,
  shot,
  onShot,
  onPerson,
}: {
  name: string;
  person: StagePerson;
  shot: StageShot;
  onShot: (shot: StageShot) => void;
  onPerson: (person: StagePerson) => void;
}) {
  const { characterId } = person;
  const { aims } = shot.camera;
  const actor = shot.actors.find((one) => one.characterId === characterId);
  const { pose = 'stand', joints, item, away } = actor ?? {};
  const isMoved = actor?.x !== undefined;
  const facing = actor?.facing ?? person.facing;
  /** 和平常一样的不留着。 */
  const change = ({ ...next }: StageActor) => {
    const isPlain = Object.keys(next).length === 2 && next.pose === 'stand';
    const others = shot.actors.filter((one) => one !== actor);
    onShot({ ...shot, actors: isPlain ? others : [...others, next] });
  };
  const now: StageActor = actor ?? { characterId, pose: 'stand' };
  return (
    <fieldset className="stand-group stand-actor">
      <legend>
        <span className="previz-swatch" style={{ backgroundColor: colorOf(person.color) }} />
        {name}
      </legend>
      {!away && (
        <>
          <div className="stand-pair">
            <Select<StagePose | 'own'>
              label="姿势"
              value={joints ? 'own' : pose}
              options={[
                ...(joints ? [{ value: 'own' as const, label: '自己摆的' }] : []),
                ...STAGE_POSES.map((value) => ({ value, label: STAGE_POSE_LABELS[value] })),
              ]}
              onChange={(value) => {
                if (value === 'own') return;
                const { joints: _, ...rest } = now;
                change({ ...rest, pose: value });
              }}
            />
            <Select<StageItem | ''>
              label="手里拿着"
              value={item ?? ''}
              options={[
                { value: '', label: '没有' },
                ...STAGE_ITEMS.map((value) => ({ value, label: STAGE_ITEM_LABELS[value] })),
              ]}
              onChange={(value) => {
                const { item: _, ...rest } = now;
                change(value === '' ? rest : { ...rest, item: value });
              }}
            />
          </div>
          <div className="stand-slider">
            <span aria-hidden>朝向</span>
            <span aria-hidden>
              {describeFacing(facing)}
              {isMoved && '，只这个镜头'}
            </span>
            <Slider
              label="朝向"
              {...{ min: 0, max: 355, step: 5 }}
              value={facing}
              format={(value) => `${value} 度，${describeFacing(value)}`}
              onChange={(value) => {
                const next = moveIn(shot, person, { facing: value });
                if ('shotId' in next) onShot(next);
                else onPerson(next);
              }}
            />
          </div>
          <Checkbox
            checked={aims.includes(characterId)}
            onChange={(isAimed) =>
              onShot({
                ...shot,
                camera: {
                  ...shot.camera,
                  aims: isAimed
                    ? [...aims, characterId]
                    : aims.filter((one) => one !== characterId),
                },
              })
            }
          >
            镜头对着他
          </Checkbox>
          <Checkbox
            checked={isMoved}
            onChange={(own) => {
              const { x: _x, z: _z, facing: _facing, ...rest } = now;
              const { x, z } = person;
              change(own ? { ...rest, x, z, facing } : rest);
            }}
          >
            只在这个镜头里站到别处
          </Checkbox>
        </>
      )}
      <Checkbox
        checked={away === true}
        onChange={(isAway) => {
          if (!isAway) return change({ characterId, pose: 'stand' });
          onShot({
            ...shot,
            camera: { ...shot.camera, aims: aims.filter((one) => one !== characterId) },
            actors: [
              ...shot.actors.filter((one) => one !== actor),
              { characterId, pose: 'stand', away: true },
            ],
          });
        }}
      >
        这个镜头里他不在
      </Checkbox>
      <details>
        <summary>身高和小人的颜色（全场一样）</summary>
        <div className="stand-pair">
          <div className="stand-slider">
            <span aria-hidden>身高</span>
            <span aria-hidden>{person.height} 米</span>
            <Slider
              label={`${name}的身高`}
              {...{ min: 0.6, max: 3, step: 0.05 }}
              value={person.height}
              format={(value) => `${value} 米`}
              onChange={(value) => onPerson({ ...person, height: round(value) })}
            />
          </div>
          <Select
            label="颜色"
            value={person.color}
            options={STAGE_COLORS.map((value) => ({ value, label: COLORS[value].label }))}
            onChange={(color) => onPerson({ ...person, color })}
          />
        </div>
      </details>
    </fieldset>
  );
}
