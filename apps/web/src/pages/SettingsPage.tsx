import {
  type Character,
  lacksVoice,
  type ReferenceSummary,
  type SpeakerVoice,
  type WorkSettings,
} from '@green-fruit/shared';
import { CircleCheck, MapPin, Mic, Plus, UserRound } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { DisabledBadge, ReferenceState } from '../ApprovalBadge.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { voicesPath } from '../links.ts';
import { ImageThumb } from '../MediaPlayer.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { Page } from '../shell/Page.tsx';
import { Badge } from '../ui/Badge.tsx';
import { ButtonLink } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Notice } from '../ui/Notice.tsx';
import { PanelHeader } from '../ui/Panel.tsx';
import { changesInWork, changesOf, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { CharacterVoices } from '../voices/CharacterVoices.tsx';
import { describeChip, listNames } from '../voices/words.ts';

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
  // 谁说话、怎么拍、接没接机器、试听做好没有，都影响还差谁的声音。
  const inWork = changesInWork(settings.work.id, 'settings', 'shots', 'works', 'choices', 'jobs');
  const anywhere = changesOf('models');
  useKeepFresh(read, (change) => inWork(change) || anywhere(change), { loaded });
  // 用不到标准音的作品，这一块放在最后，不挡着角色和地点。
  const voices = <CharacterVoices settings={settings} read={read} />;
  const isNeeded = settings.voices?.isNeeded ?? false;
  return (
    <Page title="设定">
      <RefreshProblem problem={problem} refresh={refresh} />
      <Progress settings={settings} />
      {isNeeded && voices}
      <Characters settings={settings} />
      <Locations settings={settings} />
      {!isNeeded && voices}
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
  const silent = (settings.voices?.people ?? []).filter(lacksVoice);
  if (waiting.length > 0 || silent.length > 0) {
    return (
      <Notice tone="warning">
        {waiting.length > 0 ? (
          <p>
            还有 {waiting.length} 个没有定稿：{waiting.join('、')}
          </p>
        ) : (
          <p>角色和地点的画面都已定稿，只差声音。</p>
        )}
        {silent.length > 0 && (
          <p>
            <strong>还差 {silent.length} 个人的音色没有定</strong>，他们有台词的镜头还拍不了：
            {listNames(silent.map(({ name }) => name))}。{' '}
            <Link to={voicesPath(settings.work.id)}>去选音色、听一下、定稿</Link>
          </p>
        )}
      </Notice>
    );
  }
  if (settings.characters.length + settings.locations.length === 0) return null;
  return (
    <Notice tone="success">
      <p>使用中的角色和地点都已定稿{settings.voices?.isNeeded && '，说话的人音色也都定了'}。</p>
    </Notice>
  );
}

function Characters({ settings: { work, characters, voices } }: { settings: WorkSettings }) {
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
            <CharacterCard
              key={character.id}
              character={character}
              speaker={voices?.people.find(({ characterId }) => characterId === character.id)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function CharacterCard({
  character,
  speaker,
}: {
  character: Character;
  /** 有台词、又接了能照标准音说的机器时才有。 */
  speaker: SpeakerVoice | undefined;
}) {
  const { text, tone } = describeChip(character.voiceId, speaker);
  return (
    <li className="panel character">
      <header className="character-header">
        <h3>
          <Link to={`/characters/${character.id}`} className="strong-link named-link">
            {character.name}
          </Link>
        </h3>
        {character.disabledAt && <DisabledBadge />}
        <Link
          to={speaker ? voicesPath(character.work.id, character.id) : `/characters/${character.id}`}
          className={classes('voice-chip', tone)}
          aria-label={`${text}：${character.name}`}
          title="选音色、听一下、定稿"
        >
          {tone === 'ok' ? <CircleCheck size={13} aria-hidden /> : <Mic size={13} aria-hidden />}
          {text}
        </Link>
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
