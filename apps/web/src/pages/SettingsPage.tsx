import type { Character, ReferenceSummary, WorkSettings } from '@green-fruit/shared';
import { MapPin, Mic, MicOff, Plus, UserRound } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { DisabledBadge, ReferenceState } from '../ApprovalBadge.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { ImageThumb } from '../MediaPlayer.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { Page } from '../shell/Page.tsx';
import { Badge } from '../ui/Badge.tsx';
import { ButtonLink } from '../ui/Button.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Notice } from '../ui/Notice.tsx';
import { PanelHeader } from '../ui/Panel.tsx';
import { changesInWork, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';

/** 一部作品的角色和地点，以及各自有没有定稿。 */
export function SettingsPage() {
  const { id = '' } = useParams();
  const url = `/api/works/${encodeURIComponent(id)}/settings`;
  const { state, reload } = useLoad<WorkSettings>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Settings key={loaded.work.id} loaded={loaded} url={url} />}
    </LoadedView>
  );
}

function Settings({ loaded, url }: { loaded: WorkSettings; url: string }) {
  const { latest: settings, read, refresh, problem } = useLatest(loaded, url);
  useKeepFresh(read, changesInWork(settings.work.id, 'settings'), { loaded });
  return (
    <Page title="设定">
      <RefreshProblem problem={problem} refresh={refresh} />
      <Progress settings={settings} />
      <Characters settings={settings} />
      <Locations settings={settings} />
    </Page>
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
      <Notice tone="warning">
        <p>
          还有 {waiting.length} 个没有定稿：{waiting.join('、')}
        </p>
      </Notice>
    );
  }
  if (settings.characters.length + settings.locations.length === 0) return null;
  return (
    <Notice tone="success">
      <p>使用中的角色和地点都已定稿。</p>
    </Notice>
  );
}

function Characters({ settings: { work, characters } }: { settings: WorkSettings }) {
  return (
    <section className="group">
      <PanelHeader
        title="角色"
        note={characters.length > 0 && `${characters.length} 个`}
        actions={
          <ButtonLink edits to={`/works/${work.id}/characters/new`} size="small" icon={Plus}>
            新建角色
          </ButtonLink>
        }
      />
      {characters.length === 0 ? (
        <EmptyState icon={UserRound}>还没有角色。</EmptyState>
      ) : (
        <ul className="characters">
          {characters.map((character) => (
            <CharacterCard key={character.id} character={character} />
          ))}
        </ul>
      )}
    </section>
  );
}

function CharacterCard({ character }: { character: Character }) {
  return (
    <li className="panel character">
      <header className="character-header">
        <h3>
          <Link to={`/characters/${character.id}`} className="strong-link">
            {character.name}
          </Link>
        </h3>
        {character.disabledAt && <DisabledBadge />}
        <Badge icon={character.voiceId ? Mic : MicOff}>
          {character.voiceId ? '音色已选' : '暂未选音色'}
        </Badge>
      </header>
      {character.looks.length === 0 ? (
        <Badge tone="warn">还没有造型</Badge>
      ) : (
        <ul className="looks">
          {character.looks.map((look) => (
            <SettingTile key={look.id} item={look} to={`/looks/${look.id}`} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** 一个造型或地点：图、名称和定稿状态，整块都能点。 */
export function SettingTile({ item, to }: { item: ReferenceSummary; to: string }) {
  return (
    <li className="tile">
      <ImageThumb imageId={item.imageId} />
      <div className="tile-text">
        <Link to={to} className="strong-link">
          {item.name}
        </Link>
        <ReferenceState item={item} />
      </div>
    </li>
  );
}

function Locations({ settings: { work, locations } }: { settings: WorkSettings }) {
  return (
    <section className="group">
      <PanelHeader
        title="地点"
        note={locations.length > 0 && `${locations.length} 个`}
        actions={
          <ButtonLink edits to={`/works/${work.id}/locations/new`} size="small" icon={Plus}>
            新建地点
          </ButtonLink>
        }
      />
      {locations.length === 0 ? (
        <EmptyState icon={MapPin}>还没有地点。</EmptyState>
      ) : (
        <ul className="locations">
          {locations.map((location) => (
            <SettingTile key={location.id} item={location} to={`/locations/${location.id}`} />
          ))}
        </ul>
      )}
    </section>
  );
}
