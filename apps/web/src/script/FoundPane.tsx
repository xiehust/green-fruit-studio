import {
  type BreakdownContent,
  type KnownSettings,
  locationsOf,
  matchKnown,
  summarizeCharacters,
} from '@green-fruit/shared';
import { ChevronRight, MapPin, Package, Plus } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { Speaker } from './ShotCard.tsx';

/** 识别到的角色、地点和道具。点开可以改名、合并。 */
export function FoundPane({
  content,
  known,
  readOnly,
  onCharacter,
  onLocations,
  onProps,
}: {
  content: BreakdownContent;
  known: KnownSettings;
  readOnly: boolean;
  /** null 是新加一个。 */
  onCharacter: (characterId: string | null) => void;
  onLocations: () => void;
  onProps: () => void;
}) {
  const locations = locationsOf(content);
  const summaries = summarizeCharacters(content);
  return (
    <section className="script-found" aria-label="识别到的角色、地点和道具">
      <header className="script-pane-header">
        <h2>识别到的</h2>
        {!readOnly && (
          <Button size="small" variant="quiet" icon={Plus} onClick={() => onCharacter(null)}>
            加角色
          </Button>
        )}
      </header>
      {content.characters.length === 0 && <p className="muted">没有识别到角色。</p>}
      <ul>
        {content.characters.map((character, index) => {
          const { shots, lines, innerLines, offscreenLines } = summaries[index] ?? {
            shots: 0,
            lines: 0,
            innerLines: 0,
            offscreenLines: 0,
          };
          const facts = [
            `${shots} 个镜头`,
            [
              lines > 0 && `${lines} 句台词`,
              innerLines > 0 && `${innerLines} 句心声`,
              offscreenLines > 0 && `${offscreenLines} 句画外音`,
            ]
              .filter(Boolean)
              .join('，'),
          ].filter(Boolean);
          const aliases = character.aliases.map((alias) => alias.name);
          return (
            <Row
              key={character.id}
              icon={<Speaker characters={content.characters} id={character.id} large />}
              title={character.name}
              note={`${facts.join(' · ')}${aliases.length > 0 ? ` · 也叫${aliases.join('、')}` : ''}`}
              badge={!readOnly && matchKnown(known, character).length > 0 ? '已有' : null}
              disabled={readOnly}
              onClick={() => onCharacter(character.id)}
            />
          );
        })}
        {locations.length > 0 && (
          <Row
            icon={
              <span className="script-avatar large place" aria-hidden="true">
                <MapPin size={16} />
              </span>
            }
            title={locations.join('、')}
            note={`${locations.length} 个地点`}
            badge={null}
            disabled={readOnly}
            onClick={onLocations}
          />
        )}
        <Row
          icon={
            <span className="script-avatar large prop" aria-hidden="true">
              <Package size={16} />
            </span>
          }
          title={content.props.join('、') || '没有道具'}
          note={
            content.props.length > 0
              ? `${content.props.length} 件反复出现的道具，先记在拆分稿里`
              : '反复出现、样子要一致的东西'
          }
          badge={null}
          disabled={readOnly}
          onClick={onProps}
        />
      </ul>
    </section>
  );
}

function Row({
  icon,
  title,
  note,
  badge,
  disabled,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  note: string;
  badge: string | null;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <li>
      <button type="button" className="script-found-row" disabled={disabled} onClick={onClick}>
        {icon}
        <span className="script-found-text">
          <span className="script-found-title">{title}</span>
          <span className="script-found-note">{note}</span>
        </span>
        {badge && <Badge>{badge}</Badge>}
        {!disabled && <ChevronRight size={14} aria-hidden />}
      </button>
    </li>
  );
}
