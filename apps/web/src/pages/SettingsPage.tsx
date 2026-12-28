import type { Character, ReferenceSummary, WorkSettings } from '@green-fruit/shared';
import { Link, useParams } from 'react-router';
import { ReferenceState } from '../ApprovalBadge.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { useLoad } from '../useLoad.ts';
import { WorkTabs } from '../WorkTabs.tsx';

/** 一部作品的角色和地点，以及各自有没有定稿。 */
export function SettingsPage() {
  const { id = '' } = useParams();
  const { state, reload } = useLoad<WorkSettings>(`/api/works/${encodeURIComponent(id)}/settings`);
  return (
    <>
      <p>
        <Link to="/works">← 全部作品</Link>
      </p>
      <LoadedView state={state} reload={reload}>
        {(settings) => (
          <>
            <h1>{settings.work.name}</h1>
            <WorkTabs workId={settings.work.id} />
            <Progress settings={settings} />
            <Characters settings={settings} />
            <Locations settings={settings} />
          </>
        )}
      </LoadedView>
    </>
  );
}

/** 列出还没定稿的造型和地点，以及还没有造型的角色。停用的不算。 */
function Progress({ settings }: { settings: WorkSettings }) {
  const isWaiting = (item: ReferenceSummary) => !item.disabledAt && item.status !== 'approved';
  const waiting = [
    ...settings.characters
      .filter((character) => !character.disabledAt)
      .flatMap((character) =>
        character.looks.length === 0
          ? [`${character.name}（还没有造型）`]
          : character.looks.filter(isWaiting).map((look) => `${character.name} · ${look.name}`),
      ),
    ...settings.locations.filter(isWaiting).map((location) => location.name),
  ];
  if (waiting.length > 0) {
    return (
      <p className="notice warning">
        还有 {waiting.length} 个没有定稿：{waiting.join('、')}
      </p>
    );
  }
  if (settings.characters.length + settings.locations.length === 0) return null;
  return <p className="notice success">使用中的角色和地点都已定稿。</p>;
}

function Characters({ settings: { work, characters } }: { settings: WorkSettings }) {
  return (
    <section className="block">
      <div className="title-row">
        <h2>角色</h2>
        <Link to={`/works/${work.id}/characters/new`} className="button">
          新建角色
        </Link>
      </div>
      {characters.length === 0 ? (
        <p className="empty">还没有角色。</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>角色</th>
              <th>造型和定稿</th>
              <th>音色</th>
            </tr>
          </thead>
          <tbody>
            {characters.map((character) => (
              <CharacterRow key={character.id} character={character} />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function CharacterRow({ character }: { character: Character }) {
  return (
    <tr>
      <td>
        <Link to={`/characters/${character.id}`}>{character.name}</Link>
        {character.disabledAt && <span className="badge">已停用</span>}
      </td>
      <td>
        {character.looks.length === 0 ? (
          <span className="badge none">还没有造型</span>
        ) : (
          <ul className="plain">
            {character.looks.map((look) => (
              <li key={look.id}>
                <Link to={`/looks/${look.id}`}>{look.name}</Link>
                <ReferenceState item={look} />
              </li>
            ))}
          </ul>
        )}
      </td>
      <td>{character.voiceId ? '已选' : <span className="muted">暂未选</span>}</td>
    </tr>
  );
}

function Locations({ settings: { work, locations } }: { settings: WorkSettings }) {
  return (
    <section className="block">
      <div className="title-row">
        <h2>地点</h2>
        <Link to={`/works/${work.id}/locations/new`} className="button">
          新建地点
        </Link>
      </div>
      {locations.length === 0 ? (
        <p className="empty">还没有地点。</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>地点</th>
              <th>定稿</th>
            </tr>
          </thead>
          <tbody>
            {locations.map((location) => (
              <tr key={location.id}>
                <td>
                  <Link to={`/locations/${location.id}`}>{location.name}</Link>
                </td>
                <td>
                  <ReferenceState item={location} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
