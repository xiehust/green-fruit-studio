import {
  ACTIVE_STATUSES,
  ALIAS_SEPARATORS,
  AUTO_LINE,
  type Character,
  describeDelivery,
  type Voice,
  type VoiceDelivery,
} from '@green-fruit/shared';
import { Plus, Shirt } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useParams } from 'react-router';
import { DisabledBadge } from '../ApprovalBadge.tsx';
import { api } from '../api.ts';
import { ItemActions } from '../ItemActions.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { SettingFields, type SettingForm, ShortNameHint } from '../SettingFields.tsx';
import { Workspace } from '../shell/Page.tsx';
import { useEnterWork } from '../shell/place.tsx';
import { ButtonLink } from '../ui/Button.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Checkbox, TextField } from '../ui/Field.tsx';
import { PanelHeader } from '../ui/Panel.tsx';
import { changesInWork, changesOf, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { usePolling } from '../usePolling.ts';
import { sameContent, useVersionedForm } from '../useVersionedForm.ts';
import { UsualDelivery } from '../voices/DeliveryFields.tsx';
import { ReferenceVoiceSection } from '../voices/ReferenceVoiceSection.tsx';
import { VoiceField, voiceName } from '../voices/VoiceField.tsx';
import { SettingTile } from './SettingsPage.tsx';

export function CharacterPage() {
  const { id = '' } = useParams();
  const { state, reload } = useLoad<Character>(`/api/characters/${encodeURIComponent(id)}`);
  const voices = useLoad<Voice[]>('/api/voices');
  return (
    <LoadedView state={state} reload={reload}>
      {(character) => (
        <LoadedView state={voices.state} reload={voices.reload}>
          {(list) => <CharacterEditor key={character.id} loaded={character} voices={list} />}
        </LoadedView>
      )}
    </LoadedView>
  );
}

interface CharacterForm extends SettingForm {
  /** 几个别名写在一起，用顿号隔开。 */
  aliases: string;
  /** 空字符串表示暂不选。 */
  voiceId: string;
  delivery: VoiceDelivery;
}

const toForm = (character: Character): CharacterForm => ({
  name: character.name,
  description: character.appearance,
  aliases: character.aliases.join('、'),
  voiceId: character.voiceId ?? '',
  delivery: character.delivery,
});

/** 拆开写在一起的别名，去掉空的和重复的。 */
const splitAliases = (text: string) => [
  ...new Set(
    text
      .split(new RegExp(ALIAS_SEPARATORS, 'g'))
      .map((alias) => alias.trim())
      .filter((alias) => alias !== ''),
  ),
];

/** 在写在一起的别名里加上或去掉一个。 */
function withAlias(text: string, alias: string, included: boolean): string {
  const others = splitAliases(text).filter((one) => one !== alias);
  return (included ? [...others, alias] : others).join('、');
}

/** 只提交改过的字段。 */
function toChanges(form: CharacterForm, saved: Character) {
  const next = {
    name: form.name.trim(),
    aliases: splitAliases(form.aliases),
    appearance: form.description.trim(),
    voiceId: form.voiceId || null,
    delivery: form.delivery,
  };
  const changed = Object.entries(next).filter(
    ([field, value]) => !sameContent(value, saved[field as keyof Character]),
  );
  return { changes: Object.fromEntries(changed) };
}

/** 能选的音色和试听。供应商改了、正在做的试听好了，都会变。 */
function useVoices(loaded: Voice[]) {
  const voices = useLatest(loaded, '/api/voices');
  // 等人处理的不会自己变，在“生成记录”里处理完回来时会再读。
  const isMaking = voices.latest.some(
    ({ sample }) => sample?.pending && ACTIVE_STATUSES.includes(sample.pending.status),
  );
  usePolling(isMaking ? 'busy' : null, voices.refresh);
  // 试听可能是在别的作品里点的，所以不看是哪一部。
  const affects = changesOf('models', ...(isMaking ? (['jobs'] as const) : []));
  useKeepFresh(voices.read, affects, { loaded });
  return voices;
}

function CharacterEditor({ loaded, voices: list }: { loaded: Character; voices: Voice[] }) {
  const voices = useVoices(list);
  const url = `/api/characters/${loaded.id}`;
  useEnterWork(loaded.work.id);
  // 称呼、外貌和音色以表单为准，造型和有没有停用以这里为准。
  const { latest, read, refresh, problem } = useLatest(loaded, url);
  useKeepFresh(read, changesInWork(loaded.work.id, 'settings'), { loaded });
  const disabled = latest.disabledAt !== null;
  const editor = useVersionedForm<Character, CharacterForm>({
    loaded,
    toForm,
    toChanges,
    send: (body) => api('PATCH', url, { body }),
  });
  // 在别处改过、这里没有写到一半的，直接换成最新的。
  useEffect(() => editor.adopt(latest));
  const { form, edit, saved } = editor;
  const renamed = form.name.trim() !== saved.name;
  /** 称呼刚改动时，把旧称呼加进别名，镜头里原来的写法就不用改；改回原样时去掉。 */
  function editFields(fields: SettingForm) {
    const renaming = fields.name.trim() !== saved.name;
    const aliases =
      renaming === renamed ? form.aliases : withAlias(form.aliases, saved.name, renaming);
    edit({ ...form, ...fields, aliases });
  }
  return (
    <Workspace
      title={saved.name}
      inspectorLabel="角色资料"
      inspector={
        <>
          <form
            className="inspector-section"
            onSubmit={(event) => {
              event.preventDefault();
              void editor.save();
            }}
          >
            <h2>固定资料</h2>
            <SettingFields kind="character" form={form} onChange={editFields} />
            {renamed && (
              <Checkbox
                checked={splitAliases(form.aliases).includes(saved.name)}
                onChange={(checked) =>
                  edit({ ...form, aliases: withAlias(form.aliases, saved.name, checked) })
                }
              >
                把旧称呼“{saved.name}”留作别名（“女孩”这样的普通词语建议不留）
              </Checkbox>
            )}
            <p className="hint">
              修改称呼或外貌后，这个角色的造型需要重新定稿；在那之前，镜头仍用原来的定稿，也不会提示可能过期。改别名和音色不用。
            </p>
            <TextField
              label="别名（可以不填，几个之间用顿号隔开）"
              value={form.aliases}
              onChange={(aliases) => edit({ ...form, aliases })}
              placeholder="例如林小雨的别名：小雨、小林"
              hint="写镜头时，别名和称呼一样会认成这个角色。"
            />
            <ShortNameHint names={splitAliases(form.aliases)} />
            <VoiceField
              workId={loaded.work.id}
              voices={voices.latest}
              value={form.voiceId}
              onChange={(voiceId) => edit({ ...form, voiceId })}
              read={voices.read}
              from={`/characters/${loaded.id}`}
            />
            <UsualDelivery
              value={form.delivery}
              onChange={(delivery) => edit({ ...form, delivery })}
              isUsed={voices.latest.some(({ id, simulated }) => id === form.voiceId && !simulated)}
            />
            <RefreshProblem problem={voices.problem} refresh={voices.refresh} />
            <SaveSection
              editor={editor}
              describe={(character) => [
                { label: '固定称呼', value: character.name },
                { label: '别名', value: character.aliases.join('、') },
                { label: '关键外貌描述', value: character.appearance },
                { label: '音色', value: voiceName(voices.latest, character.voiceId) },
                {
                  label: '平常怎么念',
                  value: describeDelivery({ ...AUTO_LINE, ...character.delivery }),
                },
              ]}
            />
          </form>
          <ItemActions
            label="角色"
            name={saved.name}
            url={url}
            disabled={disabled}
            hasApproved={latest.looks.some((look) => look.status !== 'none')}
            parentPath={`/works/${loaded.work.id}/settings`}
            onChanged={() => void refresh()}
          />
        </>
      }
    >
      <div className="back">
        <Link to={`/works/${loaded.work.id}/settings`}>← {loaded.work.name}：角色和地点</Link>
      </div>
      <header className="page-header">
        <h1>
          {saved.name}
          {disabled && <DisabledBadge />}
        </h1>
      </header>
      <RefreshProblem problem={problem} refresh={refresh} />
      <section className="group">
        <PanelHeader
          title="造型"
          actions={
            <ButtonLink edits to={`/characters/${loaded.id}/looks/new`} size="small" icon={Plus}>
              新建造型
            </ButtonLink>
          }
        />
        {latest.looks.length === 0 ? (
          <EmptyState icon={Shirt}>还没有造型。新建造型后，上传参考图并定稿。</EmptyState>
        ) : (
          <ul className="look-cards">
            {latest.looks.map((look) => (
              <SettingTile key={look.id} item={look} to={`/looks/${look.id}`} />
            ))}
          </ul>
        )}
      </section>
      <ReferenceVoiceSection workId={loaded.work.id} characterId={loaded.id} />
    </Workspace>
  );
}
