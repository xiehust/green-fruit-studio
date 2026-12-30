import { COLORS, type Color } from '@green-fruit/previz';
import type { Previz } from '@green-fruit/shared';
import './previz.css';

/** 哪个颜色的小人是谁。 */
export function PrevizPeople({ people }: Pick<Previz, 'people'>) {
  if (people.length === 0) return null;
  return (
    <ul className="previz-people" aria-label="小人是谁">
      {people.map(({ name, color, characterId }) => {
        const known = COLORS[color as Color];
        return (
          <li key={name}>
            <span
              className="previz-swatch"
              style={{ backgroundColor: `#${known.hex.toString(16).padStart(6, '0')}` }}
            />
            {name}（{known.label}）{!characterId && <span className="muted">不是作品里的角色</span>}
          </li>
        );
      })}
    </ul>
  );
}
