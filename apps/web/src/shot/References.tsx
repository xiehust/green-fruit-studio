import {
  IMAGE_PURPOSE_LABELS,
  mediaUrl,
  type ReferenceImage,
  type SegmentReference,
} from '@green-fruit/shared';
import { CircleDashed, Lock } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { classes } from '../ui/classes.ts';

export const referencePath = ({ kind, id }: SegmentReference) =>
  `/${kind === 'look' ? 'looks' : 'locations'}/${id}`;

/** 定稿里最该对照的：人看脸和正面，地点看全景。 */
const SHOWN: Record<SegmentReference['kind'], readonly ReferenceImage['purpose'][]> = {
  look: ['face', 'front'],
  location: ['wide'],
};

/** 现在的定稿，放在候选旁边，边看边比。点开放大，和候选并排看。 */
export function References({
  references,
  onZoom,
}: {
  references: readonly SegmentReference[];
  onZoom: (imageId: string) => void;
}) {
  const people = references.filter(({ kind }) => kind === 'look');
  const [chosen, setChosen] = useState<string | null>(null);
  const person = people.find(({ id }) => id === chosen) ?? people[0];
  const place = references.find(({ kind }) => kind === 'location');
  return (
    <aside className="compare-references" aria-label="定稿">
      {people.length > 1 && (
        <fieldset className="reference-people" aria-label="看谁的定稿">
          {people.map((one) => (
            <button
              key={one.id}
              type="button"
              className={classes(one === person && 'active')}
              aria-pressed={one === person}
              title={one.characterName}
              onClick={() => setChosen(one.id)}
            >
              {one.characterName}
            </button>
          ))}
        </fieldset>
      )}
      {[person, place].map((one) => one && <Card key={one.id} reference={one} onZoom={onZoom} />)}
    </aside>
  );
}

function Card({
  reference,
  onZoom,
}: {
  reference: SegmentReference;
  onZoom: (imageId: string) => void;
}) {
  const { kind, characterName, name, number, images } = reference;
  const title = kind === 'look' ? characterName : name;
  const shown = SHOWN[kind].flatMap(
    (purpose) => images.find((one) => one.purpose === purpose) ?? [],
  );
  return (
    <section className="reference-card" aria-label={`${title}的定稿`}>
      <p>
        <Link to={referencePath(reference)} className="cut" title={`${title} · ${name}`}>
          {title}
        </Link>
        {number === null ? (
          <span className="tone-warn">
            <CircleDashed size={11} aria-hidden />
            没定稿
          </span>
        ) : (
          <span className="tone-ok">
            <Lock size={11} aria-hidden />第 {number} 版
          </span>
        )}
      </p>
      {shown.map(({ id, purpose }) => (
        <button
          key={id}
          type="button"
          className={classes('reference-picture', purpose)}
          aria-label={`放大${title}的${IMAGE_PURPOSE_LABELS[purpose]}，和候选对照`}
          onClick={() => onZoom(id)}
        >
          <img src={mediaUrl(id)} alt="" />
          <span>{IMAGE_PURPOSE_LABELS[purpose]}</span>
        </button>
      ))}
    </section>
  );
}
